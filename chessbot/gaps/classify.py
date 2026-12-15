"""Put one gap label on each flagged move (see ``docs/site/gaps.md``).

The labels, in order of precedence (the first whose facts hold wins; the others
that also held are kept in ``Gap.also``):

1. ``time_trouble``: the player had less than 10% of the starting time left on
   the clock after the move (``%clk`` and ``TimeControl`` from the PGN).
2. ``hung_piece``: the move left a piece en prise (the engine's reply takes it at
   once and wins at least two pawns of material by exchange), or the engine's
   best move was a capture that wins at least two pawns by exchange.
3. ``missed_tactic``: the engine's best move mates in one, or mates in two along
   its own line checked on the board, or creates a fork, pin, skewer or
   discovered attack and its line wins material; or the move played allowed the
   opponent such a tactic and the punishing line wins material with it.
4. ``king_safety``: the punishing line mates on the board, or the move weakened
   the king (a pawn of the king's shelter moved, or the king stepped out without
   castling) and the punishing line then checks the king or captures next to it.
5. ``threw_away_win``: the player's expected score was at least 0.85 before the
   move and either fell below 0.70 with it, or the player did not win the game.
   Coming after the concrete causes, it names the winning positions that were
   spoiled without a hung piece, tactic or king attack to show for it.
6. ``opening_trouble``: the move was made within the first 12 full moves.
7. ``other``: none of the above was verified.

The rule of ``chessbot.web2.explain`` holds here: **say only what has been
checked**. Every board fact comes from that module's functions (exchanges,
motifs, the engine's lines played out with ``Line``) on the positions of the
game and of the engine's own lines. No engine is run here.
"""

from __future__ import annotations

from dataclasses import dataclass, field

import chess

from chessbot.gaps.analyse import MoveRecord
from chessbot.web2.explain import Fact, Line, exchange_gain, explain_move

#: The gap types in order of precedence; "other" is last and only used when no other holds.
GAP_TYPES = ("time_trouble", "hung_piece", "missed_tactic", "king_safety", "threw_away_win",
             "opening_trouble", "other")
#: Less than this share of the starting time left after the move is time trouble.
TIME_TROUBLE_SHARE = 0.10
#: An expected score at least this high is winning; below LOST_WIN after the move the win is gone.
WINNING = 0.85
LOST_WIN = 0.70
#: Material (pawns) a hung piece or a missed free capture must be worth, by exchange.
HUNG_MATERIAL = 2
#: Moves up to this full-move number count as the opening.
OPENING_MOVES = 12
#: Longest mate (in moves of the mating side) that counts as a missed or allowed short mate.
SHORT_MATE = 2
TACTICS = ("fork", "pin", "skewer", "discovered")


@dataclass
class Gap:
    """The label of one flagged move, with the reason in words and the facts behind it."""

    label: str
    reason: str
    also: tuple[str, ...] = ()
    facts: list[dict] = field(default_factory=list)

    def public(self) -> dict:
        return {"label": self.label, "reason": self.reason, "also": list(self.also), "facts": self.facts}


@dataclass
class _Context:
    record: MoveRecord
    board: chess.Board
    move: chess.Move
    after: chess.Board
    better: Line
    reply: Line
    played: list[Fact]
    better_facts: list[Fact]

    @property
    def mover(self) -> chess.Color:
        return self.board.turn

    def played_kinds(self) -> dict[str, Fact]:
        return {f.kind: f for f in self.played}

    def better_kinds(self) -> dict[str, Fact]:
        return {f.kind: f for f in self.better_facts}


def _context(record: MoveRecord) -> _Context:
    board = record.board()
    move = chess.Move.from_uci(record.move)
    after = board.copy(stack=False)
    after.push(move)
    better = Line.from_ucis(board, record.best_line)
    reply = Line.from_ucis(after, record.reply_line)
    label = record.severity if record.severity in ("mistake", "blunder") else "mistake"
    try:
        explanation = explain_move(board, move, label, record.before, record.after, record.best_line,
                                   record.reply_line)
    except Exception:  # facts that cannot be built are not stated: the move is labelled from what remains
        explanation = None
    facts = explanation.facts if explanation is not None else []
    played = [f for f in facts if f.side == "played"]
    better_facts = [f for f in facts if f.side == "better"]
    return _Context(record, board, move, after, better, reply, played, better_facts)


# ------------------------------------------------------------------ rules (each returns a reason or None)


def _time_trouble(c: _Context) -> str | None:
    r = c.record
    if r.clock is None or not r.initial_clock:
        return None
    if r.clock < TIME_TROUBLE_SHARE * r.initial_clock:
        return f"{r.san} was played with {r.clock:.0f}s of {r.initial_clock:.0f}s left on the clock."
    return None


def _threw_away_win(c: _Context) -> str | None:
    r = c.record
    if r.expected_before < WINNING:
        return None
    if r.expected_after < LOST_WIN:
        return (f"{r.san} took the expected score from {r.expected_before:.2f} (winning) "
                f"to {r.expected_after:.2f}.")
    if r.result in ("draw", "loss"):
        return (f"{r.san} took the expected score from {r.expected_before:.2f} (winning) "
                f"to {r.expected_after:.2f}, and the game was a {r.result}.")
    return None


def _hung_piece(c: _Context) -> str | None:
    played = c.played_kinds()
    lost = played.get("loses_material")
    if lost is not None and lost.data.get("how") and lost.data["piece"] != "pawn" \
            and lost.data["loss"] >= HUNG_MATERIAL and c.reply.moves:
        square = chess.parse_square(lost.data["square"])
        first = c.reply.moves[0]
        work = c.after.copy(stack=False)
        if first.to_square == square and work.is_capture(first) and exchange_gain(work, first) >= HUNG_MATERIAL:
            return (f"{c.record.san} left the {lost.data['piece']} on {lost.data['square']} en prise: "
                    f"{lost.data['by']} wins {lost.data['loss']} pawns of material by exchange.")
    best = c.better.moves[0] if c.better.moves else None
    if best is not None and best != c.move and c.board.is_capture(best):
        wins = c.better_kinds().get("wins_material")
        work = c.board.copy(stack=False)
        gain = exchange_gain(work, best)
        if wins is not None and "takes" in wins.data and gain >= HUNG_MATERIAL:
            return (f"{c.record.san} missed a free capture: {c.better.sans[0]} takes the {wins.data['taken']} "
                    f"on {wins.data['takes']} and wins {gain} pawns of material by exchange.")
    return None


def _mate_length(line: Line, mater: chess.Color) -> int | None:
    """Moves of ``mater`` in ``line`` up to checkmate on the board; None if the line does not mate."""
    if not line.moves or not line.end.is_checkmate() or line.end.turn == mater:
        return None
    return sum(1 for b in line.boards[:-1] if b.turn == mater)


def _missed_tactic(c: _Context) -> str | None:
    better = c.better_kinds()
    best_san = c.better.sans[0] if c.better.sans else None
    if best_san is not None and c.better.moves[0] != c.move:
        if "mates" in better:
            return f"{c.record.san} missed mate in one: {best_san}."
        length = _mate_length(c.better, c.mover)
        if length is not None and length <= SHORT_MATE:
            return f"{c.record.san} missed mate in {length}: {c.better.numbered()}."
        if "wins_material" in better:
            for kind in TACTICS:
                if kind in better:
                    gain = better["wins_material"].data["gain"]
                    return f"{c.record.san} missed a {kind}: {c.better.numbered()} wins {gain} pawns of material."
    played = c.played_kinds()
    if "loses_material" in played:
        for kind in TACTICS:
            if kind in played:
                return (f"{c.record.san} allowed a {kind}: {played[kind].data['by']} "
                        f"({c.reply.numbered()}) wins {played['loses_material'].data['loss']} pawns of material.")
    return None


def shelter(board: chess.Board, color: chess.Color) -> int:
    """``color``'s pawns on the king's file and the files beside it, one or two ranks in front of it."""
    king = board.king(color)
    if king is None:
        return 0
    step = 1 if color == chess.WHITE else -1
    kf, kr = chess.square_file(king), chess.square_rank(king)
    count = 0
    for f in (kf - 1, kf, kf + 1):
        for d in (1, 2):
            r = kr + step * d
            if 0 <= f < 8 and 0 <= r < 8 and board.piece_at(chess.square(f, r)) == chess.Piece(chess.PAWN, color):
                count += 1
    return count


def _king_hit(line: Line, victim: chess.Color) -> str | None:
    """The first move of the other side in ``line`` that checks ``victim``'s king or captures
    next to it, in notation; None if there is none."""
    for board, move, san in zip(line.boards, line.moves, line.sans):
        if board.turn == victim:
            continue
        if board.gives_check(move):
            return san
        king = board.king(victim)
        if king is not None and board.is_capture(move) and chess.square_distance(king, move.to_square) <= 1:
            return san
    return None


def _king_safety(c: _Context) -> str | None:
    length = _mate_length(c.reply, not c.mover)
    if length is not None:
        return f"{c.record.san} allowed mate: {c.reply.numbered()}."
    piece = c.board.piece_type_at(c.move.from_square)
    weakened = None
    if piece == chess.PAWN and shelter(c.after, c.mover) < shelter(c.board, c.mover):
        weakened = "moved a pawn of the king's shelter"
    elif piece == chess.KING and not c.board.is_castling(c.move):
        weakened = "stepped the king out" + (" and gave up castling" if c.board.has_castling_rights(c.mover) else "")
    if weakened is None:
        return None
    hit = _king_hit(c.reply, c.mover)
    if hit is None:
        return None
    return f"{c.record.san} {weakened}, and {hit} ({c.reply.numbered()}) goes for the king."


def _opening_trouble(c: _Context) -> str | None:
    if c.record.move_number > OPENING_MOVES:
        return None
    habits = [f.kind for f in c.played if f.kind in ("early_queen", "knight_rim", "same_piece_twice", "gives_up_castling")]
    extra = f" ({', '.join(k.replace('_', ' ') for k in habits)})" if habits else ""
    return f"{c.record.san} on move {c.record.move_number} cost {c.record.drop:.2f} of the expected score{extra}."


RULES = (("time_trouble", _time_trouble), ("hung_piece", _hung_piece), ("missed_tactic", _missed_tactic),
         ("king_safety", _king_safety), ("threw_away_win", _threw_away_win), ("opening_trouble", _opening_trouble))


def classify_move(record: MoveRecord) -> Gap:
    """The gap label of one flagged move (any record works; unflagged ones are treated as mistakes)."""
    c = _context(record)
    found = [(name, reason) for name, rule in RULES if (reason := rule(c)) is not None]
    facts = [f.public() for f in c.played + c.better_facts]
    if not found:
        return Gap("other", f"{record.san} cost {record.drop:.2f} of the expected score; no gap was verified.",
                   (), facts)
    (label, reason), rest = found[0], found[1:]
    return Gap(label, reason, tuple(name for name, _ in rest), facts)


def classify_game(analysis) -> list[tuple[MoveRecord, Gap]]:
    """Every flagged move of a ``GameAnalysis`` with its gap."""
    return [(record, classify_move(record)) for record in analysis.flagged]


__all__ = ["GAP_TYPES", "Gap", "classify_game", "classify_move", "shelter"]
