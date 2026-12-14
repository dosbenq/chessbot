"""Position evaluation for the evaluation bar of the second play interface.

The number comes from this repository's own engine only, run by the server as
a separate analysis player that is never the opponent's player object:

* ``CoreAnalyzer``: the compiled core (``core/chessbot-core``) in a process of
  its own, with the options it is given (the launcher passes the shipped
  network and the baseline options) and a fixed node budget;
* ``PythonAnalyzer``: the Python engine (``chessbot.engine``), hand-written
  evaluation, a fixed node budget; used when the core has not been built.

Limits are node counts, never time. ``evaluate`` returns the score from
white's point of view. ``share`` and ``label`` turn it into what the bar shows.

The bar is the engine's opinion, shown to the human at the human's request. It
never changes a move, and the opponent never sees it.
"""

from __future__ import annotations

import math
import time
from dataclasses import dataclass

import chess
import chess.engine

#: Centipawns at which the bar is 10:1 for one side (the Elo curve, see share()).
SCALE = 400.0
#: The bar never fills completely for a non-mate score, so a mate always reads as more.
CLAMP = 0.97


@dataclass(frozen=True)
class Evaluation:
    """A score from white's point of view: ``cp`` in centipawns, or ``mate`` in
    full moves (positive: white mates). ``winner`` is set instead when the
    position on the board is already checkmate."""

    cp: int | None
    mate: int | None
    nodes: int
    ms: float
    engine: str
    winner: str | None = None  # "white" or "black" when the game is over by mate
    best: str | None = None  # the engine's move (UCI); never sent during a game
    pv: tuple[str, ...] = ()  # the engine's line from here (UCI); never sent during a game

    def public(self) -> dict:
        return {
            "cp": self.cp,
            "mate": self.mate,
            "winner": self.winner,
            "share": share(self.cp, self.mate, self.winner),
            "label": label(self.cp, self.mate, self.winner),
            "nodes": self.nodes,
            "ms": self.ms,
        }


def share(cp: int | None, mate: int | None, winner: str | None = None) -> float:
    """White's share of the bar, from 0 to 1.

    ``1 / (1 + 10 ** (-cp / 400))``: the Elo expected-score curve on the
    centipawn score, so +400 is a 10:1 bar. It is clamped to [0.03, 0.97] so
    only a forced mate fills the bar (1 when white mates, 0 when black does).
    """
    if winner is not None:
        return 1.0 if winner == "white" else 0.0
    if mate is not None:
        return 1.0 if mate > 0 else 0.0
    value = 1.0 / (1.0 + math.pow(10.0, -(cp or 0) / SCALE))
    return round(min(CLAMP, max(1.0 - CLAMP, value)), 4)


def label(cp: int | None, mate: int | None, winner: str | None = None) -> str:
    """The number on the bar: pawns to one decimal from white's side (+1.3),
    M5 (white mates in 5) or -M5 (black does), 1-0 or 0-1 once it is mate."""
    if winner is not None:
        return "1-0" if winner == "white" else "0-1"
    if mate is not None:
        return ("M" if mate > 0 else "-M") + str(abs(mate))
    pawns = (cp or 0) / 100.0
    if abs(pawns) < 0.05:
        return "0.0"
    return f"{pawns:+.1f}"


def bottom_share(white_share: float, orientation: str) -> float:
    """The part of the bar, measured from the bottom of the board as it is
    oriented, that belongs to the side at the bottom. The page draws the white
    part from the bottom when white is at the bottom and from the top when the
    board is flipped; this is the same rule, for tests."""
    return white_share if orientation == "white" else 1.0 - white_share


def game_over_evaluation(board: chess.Board, engine: str) -> Evaluation | None:
    """A finished position needs no search."""
    if board.is_checkmate():  # the side to move is mated
        return Evaluation(None, None, 0, 0.0, engine, winner="black" if board.turn == chess.WHITE else "white")
    if board.is_stalemate() or board.is_insufficient_material():
        return Evaluation(0, None, 0, 0.0, engine)
    return None


# ------------------------------------------------------------------ game review

#: Labels by the share of winning chances a move gave away (see move_loss), worst first.
#: Measured on the same curve as the bar, so in a position that is already lost
#: (a share near 0.03) a further bad move costs little and is not called a blunder.
THRESHOLDS = (("blunder", 0.20), ("mistake", 0.10), ("inaccuracy", 0.05))
LABELS = ("best", "good", "inaccuracy", "mistake", "blunder")


def move_loss(before: Evaluation, after: Evaluation, mover_is_white: bool) -> float:
    """Winning chances the mover gave away with a move: the bar's share for the
    mover before the move minus after it, never below 0."""
    b = before.public()["share"]
    a = after.public()["share"]
    if not mover_is_white:
        b, a = 1.0 - b, 1.0 - a
    return max(0.0, b - a)


def classify(loss: float, played_best: bool = False) -> str:
    """``best`` for the engine's own move; otherwise ``good``, ``inaccuracy``,
    ``mistake`` or ``blunder`` by the loss (0.05, 0.10 and 0.20 of the bar)."""
    if played_best:
        return "best"
    for name, threshold in THRESHOLDS:
        if loss >= threshold:
            return name
    return "good"


class CoreAnalyzer:
    """The compiled core in its own process, default options, ``nodes`` per position."""

    def __init__(self, binary: str, nodes: int, options: dict | None = None, evaluation: str = "classic") -> None:
        if nodes < 1:
            raise ValueError("nodes must be at least 1")
        self.binary = str(binary)
        self.nodes = nodes
        self.options = dict(options or {})
        what = "shipped network" if evaluation == "neural" else "classic evaluation"
        self.description = f"compiled core ({what}), {nodes:,} nodes per position"
        self._engine: chess.engine.SimpleEngine | None = None

    def evaluate(self, board: chess.Board) -> Evaluation:
        done = game_over_evaluation(board, self.description)
        if done is not None:
            return done
        started = time.monotonic()
        if self._engine is None:
            self._engine = chess.engine.SimpleEngine.popen_uci([self.binary], timeout=30)
            if self.options:
                self._engine.configure(self.options)
        try:
            # play(), not analyse(): the core reports its move with "bestmove" but no line.
            played = self._engine.play(board, chess.engine.Limit(nodes=self.nodes), info=chess.engine.INFO_ALL)
        except (chess.engine.EngineError, chess.engine.EngineTerminatedError):
            self.close()  # started again for the next position
            raise
        info = played.info
        score = info["score"].white()
        pv = tuple(m.uci() for m in info.get("pv", [])) or ((played.move.uci(),) if played.move else ())
        return Evaluation(
            None if score.is_mate() else score.score(),
            score.mate() if score.is_mate() else None,
            int(info.get("nodes", 0)),
            round((time.monotonic() - started) * 1000, 1),
            self.description,
            best=pv[0] if pv else None,
            pv=pv,
        )

    def next_move(self, board: chess.Board, nodes: int) -> chess.Move | None:
        """The engine's move in ``board`` at ``nodes`` (used to spell out a line)."""
        if self._engine is None:
            self._engine = chess.engine.SimpleEngine.popen_uci([self.binary], timeout=30)
            if self.options:
                self._engine.configure(self.options)
        return self._engine.play(board, chess.engine.Limit(nodes=nodes)).move

    def close(self) -> None:
        if self._engine is not None:
            try:
                self._engine.quit()
            except Exception:
                pass
            self._engine = None


class PythonAnalyzer:
    """The Python engine with its hand-written evaluation, ``nodes`` per position."""

    def __init__(self, nodes: int) -> None:
        from chessbot.engine import EnginePlayer

        self.nodes = nodes
        self.description = f"Python engine (hand-written evaluation), {nodes:,} nodes per position"
        self._player = EnginePlayer(nodes=nodes, name="web2-analysis")

    def evaluate(self, board: chess.Board) -> Evaluation:
        done = game_over_evaluation(board, self.description)
        if done is not None:
            return done
        started = time.monotonic()
        self._player.choose_move(board)
        result = self._player.last_result
        mate = result.mate_in
        white = 1 if board.turn == chess.WHITE else -1  # the search scores for the side to move
        return Evaluation(
            None if mate is not None else white * result.score,
            None if mate is None else white * mate,
            result.nodes,
            round((time.monotonic() - started) * 1000, 1),
            self.description,
            best=result.move.uci(),
            pv=(result.move.uci(),),  # the search reports its move; review() spells out the line
        )

    def next_move(self, board: chess.Board, nodes: int) -> chess.Move | None:
        from chessbot.engine import EnginePlayer

        return EnginePlayer(nodes=nodes, name="web2-line").choose_move(board)

    def close(self) -> None:
        pass


def spell_line(analyzer, board: chess.Board, first: str, plies: int, nodes: int) -> tuple[str, ...]:
    """The engine's line starting with its move ``first``: neither engine reports a principal
    variation, so the next ``plies`` moves are asked of the same engine, at ``nodes`` each."""
    line = [first]
    work = board.copy()
    try:
        work.push(chess.Move.from_uci(first))
        for _ in range(plies):
            if work.is_game_over():
                break
            move = analyzer.next_move(work, nodes)
            if move is None or move not in work.legal_moves:
                break
            line.append(move.uci())
            work.push(move)
    except (ValueError, chess.engine.EngineError, chess.engine.EngineTerminatedError):
        pass
    return tuple(line)
