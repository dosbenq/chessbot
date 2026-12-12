"""Reference players for proving the conformance suite can pass AND can fail.

``ReferencePlayer`` is built on the brute-force oracle: it searches every line
to its depth, so by construction it satisfies every pass/fail category.  If the
suite passes it, the expected answers are achievable.

The ``Broken*`` players are the same player with ONE deliberate defect each.
Each defect is a real class of search bug; each is the target of one category,
and the meta-test in ``test_conformance.py`` demands that the designed
category catches it (other categories may fail it too).  They are slow and stupid on purpose and
are never used as a yardstick for anything else.
"""

from __future__ import annotations

import chess

from . import oracle

_VALUES = {chess.PAWN: 1, chess.KNIGHT: 3, chess.BISHOP: 3, chess.ROOK: 5, chess.QUEEN: 9, chess.KING: 0}


def material_after(board: chess.Board, move: chess.Move) -> int:
    """Material balance (pawn = 1) for the mover after ``move``."""
    me = board.turn
    board.push(move)
    try:
        total = 0
        for kind, value in _VALUES.items():
            total += value * (len(board.pieces(kind, me)) - len(board.pieces(kind, not me)))
        return total
    finally:
        board.pop()


class ReferencePlayer:
    """Exhaustive search to ``depth`` plies using the oracle.

    1. If the side to move can force mate within ``depth`` plies, play the
       lowest-UCI move among the shortest ones.
    2. Otherwise (depth >= 2) never play a move that stalemates or that allows
       a mate in one, when an alternative exists.
    3. Among what is left, maximise material after one ply (ties: lowest UCI).
    """

    def __init__(self, depth: int = 3, name: str | None = None) -> None:
        self.depth = depth
        self.name = name or f"reference-d{depth}"

    def new_game(self) -> None:
        pass

    # the hooks the broken players override
    def _mating_move(self, board: chess.Board) -> chess.Move | None:
        found = oracle.shortest_mate(board, self.depth)
        return min(found[1], key=lambda m: m.uci()) if found else None

    def _filter(self, board: chess.Board, moves: list[chess.Move]) -> list[chess.Move]:
        if self.depth < 2:
            return moves
        for bad in (
            lambda m: oracle.stalemates_opponent(board, m),
            lambda m: oracle.allows_mate_in_one(board, m),
        ):
            kept = [m for m in moves if not bad(m)]
            moves = kept or moves
        return moves

    def choose_move(self, board: chess.Board) -> chess.Move:
        mate = self._mating_move(board)
        if mate is not None:
            return mate
        moves = sorted(board.legal_moves, key=lambda m: m.uci())
        moves = self._filter(board, moves)
        return min(moves, key=lambda m: (-material_after(board, m), m.uci()))


# --------------------------------------------------------------------------- deliberately broken


class IgnoresDeepMates(ReferencePlayer):
    """Only ever looks for a mate in ONE, however deep it claims to search.
    Bug class: a search whose mate detection is wired to the wrong ply."""

    def _mating_move(self, board):
        found = oracle.shortest_mate(board, 1)
        return min(found[1], key=lambda m: m.uci()) if found else None


class MutatesBoard(ReferencePlayer):
    """Plays its move on the caller's board and forgets to take it back.
    Bug class: a missing ``pop`` on one exit path of the search."""

    def choose_move(self, board):
        move = super().choose_move(board)
        board.push(move)
        return move


class PrefersLongestMate(ReferencePlayer):
    """Among moves that force mate within its depth, takes the SLOWEST one.
    Bug class: mate scores that do not prefer the faster mate."""

    def _mating_move(self, board):
        lengths = oracle.mate_lengths(board, self.depth)
        if not lengths:
            return None
        return max(lengths, key=lambda m: (lengths[m], m.uci()))


class DriftsAfterFirstMove(ReferencePlayer):
    """Correct on the first move of a game, but from its second move on it no
    longer prefers the faster mate.
    Models a search that stops preferring the faster mate once it has state
    from an earlier move (for example a stale mate score).  A fresh instance
    per position hides it; only a play-out with one instance exposes it.
    This models the symptom; it does not claim the suite detects real
    table-bound bugs."""

    def __init__(self, depth: int = 3, name: str | None = None) -> None:
        super().__init__(depth, name)
        self._calls = 0

    def new_game(self) -> None:
        self._calls = 0

    def _mating_move(self, board):
        self._calls += 1
        if self._calls == 1:
            return super()._mating_move(board)
        lengths = oracle.mate_lengths(board, self.depth)
        if not lengths:
            return None
        return max(lengths, key=lambda m: (lengths[m], m.uci()))


class AllowsHelpmates(ReferencePlayer):
    """Finds mates, but otherwise ignores what the opponent can do next.
    Bug class: a search that is one ply short, or evaluates before the reply."""

    def _filter(self, board, moves):
        kept = [m for m in moves if not oracle.stalemates_opponent(board, m)]
        return kept or moves


class StalemateIsAWin(ReferencePlayer):
    """Treats 'the opponent has no legal move' as a win, whether or not the
    king is in check.  Bug class: terminal detection that forgets stalemate."""

    def _filter(self, board, moves):
        moves = super()._filter(board, moves)
        stalemating = [m for m in board.legal_moves if oracle.stalemates_opponent(board, m)]
        return sorted(stalemating, key=lambda m: m.uci()) or moves


class Nondeterministic(ReferencePlayer):
    """Alternates between equally good moves on successive calls.
    Bug class: state that leaks between searches (history tables, an unseeded
    tie-break) so the same position and limits give different moves."""

    def __init__(self, depth: int = 3, name: str | None = None) -> None:
        super().__init__(depth, name)
        self._calls = 0

    def choose_move(self, board):
        self._calls += 1
        moves = sorted(board.legal_moves, key=lambda m: m.uci())
        reference = super().choose_move(board)
        if self._calls % 2 == 0 and len(moves) > 1 and oracle.shortest_mate(board, self.depth) is None:
            return next(m for m in moves if m != reference)
        return reference


class IllegalMove(ReferencePlayer):
    """Plays a pseudo-legal move that leaves its own king in check, when one exists.
    Bug class: move generation that ignores pins and checks."""

    def choose_move(self, board):
        legal = set(board.legal_moves)
        illegal = sorted((m for m in board.pseudo_legal_moves if m not in legal), key=lambda m: m.uci())
        return illegal[0] if illegal else super().choose_move(board)


class Unpicklable(ReferencePlayer):
    """Keeps a lambda as an attribute, so it cannot be sent to a worker process.
    Bug class: an evaluation or tie-break hook stored as a lambda or closure."""

    def __init__(self, depth: int = 3, name: str | None = None) -> None:
        super().__init__(depth, name)
        self._tiebreak = lambda move: move.uci()


class ForcedMoveCrash(ReferencePlayer):
    """Returns None when there is exactly one legal move (the search loop never
    runs a 'best move' update).  Bug class: off-by-one in the root move loop."""

    def choose_move(self, board):
        if board.legal_moves.count() == 1:
            return None
        return super().choose_move(board)


#: name -> (constructor, the row of the suite that is designed to catch it)
BROKEN = {
    "ignores-deep-mates": (IgnoresDeepMates, "mate_finding_3ply"),
    "mutates-board": (MutatesBoard, "contract_board_unchanged"),
    "prefers-longest-mate": (PrefersLongestMate, "mate_finding_1ply"),
    "drifts-after-first-move": (DriftsAfterFirstMove, "mate_conversion"),
    "allows-helpmates": (AllowsHelpmates, "no_helpmates"),
    "stalemate-is-a-win": (StalemateIsAWin, "no_stalemate"),
    "nondeterministic": (Nondeterministic, "contract_deterministic"),
    "illegal-move": (IllegalMove, "contract_legal_move"),
    "unpicklable": (Unpicklable, "contract_pickle"),
    "forced-move-crash": (ForcedMoveCrash, "contract_single_legal_move"),
}
