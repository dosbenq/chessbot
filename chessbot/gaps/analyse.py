"""Score one game from one player's side and flag the moves that cost them.

This is the first half of the gap finder (see ``docs/site/gaps.md``); the second
half, ``chessbot.gaps.classify``, puts a label on each flagged move.

The engine is this repository's own, used through the analysers of the second
play interface (``chessbot.web2.analysis``): the compiled core in its own process
when it has been built (``CoreAnalyzer``, given the same options as web2's game
review), otherwise the Python engine (``PythonAnalyzer``). Any object with the
same two methods, ``evaluate(board) -> Evaluation`` and ``next_move(board, nodes)``,
can stand in for them; the tests use a scripted one. Limits are node counts,
never time, so the same game gives the same flags on any machine.

How a move is scored
--------------------

The engine scores the position before the player's move and the position after
it, each at the analyser's fixed node budget. A centipawn score ``cp`` (from the
player's side) becomes an expected score with the logistic curve that the Elo
system uses::

    E(cp) = 1 / (1 + 10 ** (-cp / 400))

so +400 centipawns is an expected score of 10/11 (about 0.91). A forced mate
counts as 1 (or 0 against), a finished game as its result. The *drop* of a move
is ``E(before) - E(after)``, never below 0. A move is flagged as a ``mistake``
when the drop is at least 0.15 and as a ``blunder`` when it is at least 0.30.

The endgame guard
-----------------

The engine's evaluation is known to call some drawn endgames clearly winning
(king and rook's pawn, wrong-coloured bishop, many king and pawn endings). Where
the position before or after the move has only kings and pawns plus at most one
knight or bishop per side, the thresholds are raised to 0.30 and 0.45. Such a
record carries ``endgame_guard=True``.

For flagged moves only, the engine's preferred line from the position before
the move (``best_line``) and its line against the move played (``reply_line``)
are spelt out to four plies at a tenth of the budget, the same way web2's review
does, so the classifier can check them on the board.
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass, field

import chess
import chess.pgn

from chessbot.web2.analysis import Evaluation, spell_line

#: The logistic's scale in centipawns (the Elo curve; the same constant as web2's evaluation bar).
SCALE = 400.0
#: Drops of expected score that flag a move (normal positions).
MISTAKE = 0.15
BLUNDER = 0.30
#: The same in positions under the endgame guard (see the module docstring).
GUARDED_MISTAKE = 0.30
GUARDED_BLUNDER = 0.45
#: Plies spelt out after the engine's first move in ``best_line`` and ``reply_line``.
LINE_PLIES = 3


def expected(cp: float) -> float:
    """The expected score of a side ``cp`` centipawns ahead: ``1 / (1 + 10 ** (-cp / 400))``."""
    return 1.0 / (1.0 + math.pow(10.0, -cp / SCALE))


def expected_for(evaluation: Evaluation, color: chess.Color) -> float:
    """``color``'s expected score from an evaluation (which is from white's point of view)."""
    if evaluation.winner is not None:
        white = 1.0 if evaluation.winner == "white" else 0.0
    elif evaluation.mate is not None:
        white = 1.0 if evaluation.mate > 0 else 0.0
    else:
        white = expected(evaluation.cp or 0)
    return white if color == chess.WHITE else 1.0 - white


def endgame_guard(board: chess.Board) -> bool:
    """Only kings and pawns, plus at most one knight or bishop for each side."""
    if board.pieces(chess.QUEEN, chess.WHITE) or board.pieces(chess.QUEEN, chess.BLACK):
        return False
    if board.pieces(chess.ROOK, chess.WHITE) or board.pieces(chess.ROOK, chess.BLACK):
        return False
    for color in (chess.WHITE, chess.BLACK):
        if len(board.pieces(chess.KNIGHT, color)) + len(board.pieces(chess.BISHOP, color)) > 1:
            return False
    return True


def severity(drop: float, guarded: bool) -> str | None:
    """``blunder``, ``mistake`` or None (not flagged) for a drop of expected score."""
    mistake, blunder = (GUARDED_MISTAKE, GUARDED_BLUNDER) if guarded else (MISTAKE, BLUNDER)
    if drop >= blunder:
        return "blunder"
    if drop >= mistake:
        return "mistake"
    return None


def initial_seconds(time_control: str | None) -> float | None:
    """The starting time in seconds from a PGN ``TimeControl`` header ("600+5", "180", "300+0").
    None for daily games ("1/86400"), "-", "?" or anything else."""
    if not time_control:
        return None
    match = re.fullmatch(r"\s*(\d+)(?:\+(\d+(?:\.\d+)?))?\s*", time_control)
    if not match:
        return None
    seconds = float(match.group(1))
    return seconds if seconds > 0 else None


def player_color(game: chess.pgn.Game, name: str) -> chess.Color | None:
    """The colour ``name`` played in ``game`` (names compared without case); None if neither."""
    wanted = name.strip().casefold()
    if game.headers.get("White", "").strip().casefold() == wanted:
        return chess.WHITE
    if game.headers.get("Black", "").strip().casefold() == wanted:
        return chess.BLACK
    return None


def player_result(game: chess.pgn.Game, color: chess.Color) -> str:
    """``win``, ``draw``, ``loss`` or ``unknown`` for the player of ``color``."""
    result = game.headers.get("Result", "*")
    if result == "1/2-1/2":
        return "draw"
    if result in ("1-0", "0-1"):
        return "win" if (result == "1-0") == (color == chess.WHITE) else "loss"
    return "unknown"


@dataclass
class MoveRecord:
    """One of the player's moves, scored. ``severity`` is None when it was not flagged."""

    ply: int  # index in the game's main line: 0 is white's first move
    move_number: int  # the full-move number shown in the game score
    color: chess.Color
    fen: str  # the position before the move
    move: str  # UCI
    san: str
    before: Evaluation
    after: Evaluation
    expected_before: float  # the player's expected score before the move
    expected_after: float
    drop: float
    severity: str | None
    endgame_guard: bool
    clock: float | None = None  # seconds left on the player's clock after the move (from %clk)
    initial_clock: float | None = None  # the game's starting time in seconds (from TimeControl)
    result: str = "unknown"  # the game's result for the player: win, draw, loss or unknown
    best_line: tuple[str, ...] = ()  # the engine's line from ``fen`` (UCI); flagged moves only
    reply_line: tuple[str, ...] = ()  # the engine's line against the move played (UCI); flagged moves only

    @property
    def flagged(self) -> bool:
        return self.severity is not None

    @property
    def best(self) -> str | None:
        return self.before.best

    def board(self) -> chess.Board:
        return chess.Board(self.fen)

    def public(self) -> dict:
        return {
            "ply": self.ply, "move_number": self.move_number, "color": "white" if self.color else "black",
            "fen": self.fen, "move": self.move, "san": self.san, "best": self.best,
            "best_line": list(self.best_line), "reply_line": list(self.reply_line),
            "expected_before": round(self.expected_before, 4), "expected_after": round(self.expected_after, 4),
            "drop": round(self.drop, 4), "severity": self.severity, "endgame_guard": self.endgame_guard,
            "clock": self.clock, "initial_clock": self.initial_clock, "result": self.result,
        }


@dataclass
class GameAnalysis:
    """Every move of the player in one game, scored; ``flagged`` are those that cost them."""

    headers: dict
    color: chess.Color
    engine: str
    moves: list[MoveRecord] = field(default_factory=list)

    @property
    def flagged(self) -> list[MoveRecord]:
        return [m for m in self.moves if m.flagged]


def analyse_game(game: chess.pgn.Game, color: chess.Color, analyzer, line_nodes: int | None = None) -> GameAnalysis:
    """Score every move ``color`` made in ``game`` with ``analyzer`` and flag the costly ones.

    ``line_nodes`` is the budget per move when spelling out lines (default: a tenth of
    the analyser's ``nodes``, at least 1).
    """
    if line_nodes is None:
        line_nodes = max(1, getattr(analyzer, "nodes", 10_000) // 10)
    initial = initial_seconds(game.headers.get("TimeControl"))
    result = player_result(game, color)
    analysis = GameAnalysis(dict(game.headers), color, getattr(analyzer, "description", type(analyzer).__name__))

    boards: list[chess.Board] = []
    nodes: list[chess.pgn.ChildNode] = []
    board = game.board()
    for node in game.mainline():
        boards.append(board.copy(stack=False))
        nodes.append(node)
        board.push(node.move)
    boards.append(board.copy(stack=False))

    cache: dict[int, Evaluation] = {}

    def evaluation(index: int) -> Evaluation:
        if index not in cache:
            cache[index] = analyzer.evaluate(boards[index])
        return cache[index]

    for ply, node in enumerate(nodes):
        before_board = boards[ply]
        if before_board.turn != color:
            continue
        before, after = evaluation(ply), evaluation(ply + 1)
        e_before, e_after = expected_for(before, color), expected_for(after, color)
        drop = max(0.0, e_before - e_after)
        guarded = endgame_guard(before_board) or endgame_guard(boards[ply + 1])
        level = severity(drop, guarded)
        if before.best is not None and before.best == node.move.uci():
            level = None  # the engine's own choice is never flagged, whatever the second search says
        record = MoveRecord(
            ply=ply, move_number=before_board.fullmove_number, color=color, fen=before_board.fen(),
            move=node.move.uci(), san=before_board.san(node.move), before=before, after=after,
            expected_before=e_before, expected_after=e_after, drop=drop, severity=level, endgame_guard=guarded,
            clock=node.clock(), initial_clock=initial, result=result,
        )
        if level is not None:
            if before.best:
                record.best_line = tuple(before.pv) if len(before.pv) > 1 else \
                    spell_line(analyzer, before_board, before.best, LINE_PLIES, line_nodes)
            after_board = boards[ply + 1]
            if after.best and not after_board.is_game_over():
                record.reply_line = tuple(after.pv) if len(after.pv) > 1 else \
                    spell_line(analyzer, after_board, after.best, LINE_PLIES, line_nodes)
        analysis.moves.append(record)
    return analysis
