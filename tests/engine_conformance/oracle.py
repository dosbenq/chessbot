"""A deliberately boring, obviously-correct brute-force chess solver.

There is no evaluation function, no pruning that could change an answer, no
move ordering and no cache.  It is plain exhaustive recursion over
``board.legal_moves`` with ``push``/``pop``.  It is slow; that is the price of
being easy to trust.

Vocabulary
----------
* A **ply** is one move by one side.  "Mate in 1" is 1 ply, "mate in 2" is
  3 plies (our move, their reply, our mating move), "mate in 3" is 5 plies.
* ``mate_in(board, plies)`` asks whether the side to move can **force**
  checkmate, delivering it on one of its own moves no later than ``plies``
  plies from now, **against every defence**.
* "Shortest mate" is the minimum number of plies for which that is true.

The only short-circuiting used is the logical definition itself: "there exists
a move" stops at the first witness, "for every reply" stops at the first
refutation.  Neither can change a True/False answer.

Rules not modelled (stated so nobody is surprised): threefold repetition and
the fifty-move rule are ignored inside the search.  The data in this package
only contains positions with a small halfmove clock and mates of at most five
plies, and a position with no history cannot repeat three times within five
plies, so this changes no answer.  Checkmate takes precedence over those draws
anyway.
"""

from __future__ import annotations

import chess


def _attacker_forces_mate(board: chess.Board, plies: int) -> bool:
    """Attacker is to move.  Can he mate within ``plies`` plies, against every defence?"""
    if plies < 1:
        return False
    for move in list(board.legal_moves):
        board.push(move)
        try:
            if board.is_checkmate():
                return True
            if plies >= 3 and _defender_cannot_escape(board, plies - 1):
                return True
        finally:
            board.pop()
    return False


def _defender_cannot_escape(board: chess.Board, plies: int) -> bool:
    """Defender is to move (and is not mated).  Does every legal reply still
    lose by force within the ``plies`` plies that remain (the reply counts)?"""
    replies = list(board.legal_moves)
    if not replies:
        # The caller already ruled out checkmate, so this is stalemate: a
        # draw, not a mate.  Without this guard "for every reply" would hold
        # vacuously, which is exactly the classic bug.
        return False
    for reply in replies:
        board.push(reply)
        try:
            if not _attacker_forces_mate(board, plies - 1):
                return False
        finally:
            board.pop()
    return True


def mate_in(board: chess.Board, plies: int) -> bool:
    """True iff the side to move can force checkmate within ``plies`` plies."""
    return _attacker_forces_mate(board.copy(stack=False), plies)


def move_forces_mate(board: chess.Board, move: chess.Move, plies: int) -> bool:
    """True iff playing ``move`` now (ply 1) forces mate within ``plies`` plies in total."""
    if plies < 1:
        return False
    work = board.copy(stack=False)
    work.push(move)
    if work.is_checkmate():
        return True
    return plies >= 3 and _defender_cannot_escape(work, plies - 1)


def shortest_mate(board: chess.Board, max_plies: int = 5) -> tuple[int, frozenset[chess.Move]] | None:
    """Shortest forced mate for the side to move, or ``None`` if there is none
    within ``max_plies``.

    Returns ``(plies, first_moves)`` where ``first_moves`` is the set of EVERY
    legal move that forces mate in exactly that many plies (and so not fewer).
    A player that plays any member has found a shortest mate.
    """
    work = board.copy(stack=False)
    legal = list(work.legal_moves)
    for plies in range(1, max_plies + 1, 2):
        winners = frozenset(m for m in legal if move_forces_mate(work, m, plies))
        if winners:
            return plies, winners
    return None


def mate_lengths(board: chess.Board, max_plies: int = 5) -> dict[chess.Move, int]:
    """For every legal move that forces mate within ``max_plies``, the fewest
    plies in which it does so (the move itself counts as ply 1)."""
    work = board.copy(stack=False)
    result: dict[chess.Move, int] = {}
    for move in list(work.legal_moves):
        for plies in range(1, max_plies + 1, 2):
            if move_forces_mate(work, move, plies):
                result[move] = plies
                break
    return result


def best_defence(board: chess.Board, horizon: int) -> chess.Move:
    """The defender's most stubborn reply.

    ``board`` has the defender to move.  Each legal reply is scored by how many
    plies the attacker then needs to mate (searching up to ``horizon`` plies
    after the reply); a reply after which no mate exists within the horizon
    scores highest.  Ties go to the lowest UCI string, so the choice is
    deterministic.
    """
    work = board.copy(stack=False)
    best_move: chess.Move | None = None
    best_needed = -1
    for reply in sorted(work.legal_moves, key=lambda m: m.uci()):
        work.push(reply)
        found = shortest_mate(work, horizon)
        work.pop()
        needed = 10**6 if found is None else found[0]
        if needed > best_needed:
            best_needed, best_move = needed, reply
    assert best_move is not None, "best_defence needs a legal move"
    return best_move


# --- yes/no facts -----------------------------------------------------------


def allows_mate_in_one(board: chess.Board, move: chess.Move) -> bool:
    """After ``move``, can the opponent checkmate on their very next move?

    A move that itself checkmates (or stalemates) leaves the opponent with no
    move at all, so it never "allows" mate.
    """
    work = board.copy(stack=False)
    work.push(move)
    for reply in list(work.legal_moves):
        work.push(reply)
        mated = work.is_checkmate()
        work.pop()
        if mated:
            return True
    return False


def stalemates_opponent(board: chess.Board, move: chess.Move) -> bool:
    """Does ``move`` leave the opponent stalemated (no legal move, not in check)?"""
    work = board.copy(stack=False)
    work.push(move)
    return work.is_stalemate()


def gives_checkmate(board: chess.Board, move: chess.Move) -> bool:
    work = board.copy(stack=False)
    work.push(move)
    return work.is_checkmate()


def moves_avoiding_mate_in_one(board: chess.Board) -> list[chess.Move]:
    """Every legal move after which the opponent has no mate in one."""
    return [m for m in board.legal_moves if not allows_mate_in_one(board, m)]
