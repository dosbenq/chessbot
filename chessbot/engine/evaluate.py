"""Hand-written static evaluation: material plus tapered piece-square tables.

Why this exists
---------------
A search needs a number at its leaves that says "how good is this position?".
The simplest evaluation that plays reasonable chess has two parts:

* **Material** - a queen is worth more than a rook, and so on.
* **Piece-square tables (PST)** - a small bonus or penalty for *where* a piece
  stands (knights like the centre, rooks like the seventh rank, ...).

Why "tapered"
-------------
The right square for a piece depends on the phase of the game. A king should
hide behind its pawns in the middlegame but walk to the centre in the
endgame, and an advanced pawn is worth much more when few pieces remain.
So every term has a middlegame value and an endgame value, and we blend them
with a *phase* number computed from the non-pawn material left on the board
(24 = full set of pieces, 0 = only kings and pawns).

Conventions
-----------
* The result is in centipawns from the **side to move's** perspective
  (positive = good for the player whose turn it is). Negamax search relies on
  that convention, and the hook ``EnginePlayer(evaluate=...)`` requires it
  from any replacement (for example a neural network later).
* The function is symmetric: ``evaluate(board) == evaluate(board.mirror())``.
  The tables are written from White's point of view and Black reads them
  flipped vertically. The taper is applied *after* switching to the mover's
  perspective so integer rounding cannot break the symmetry.

The material values are the ones published with the PeSTO evaluation
(Ronald Friederich's "PeSTO's Evaluation Function" on the Chess Programming
Wiki); the piece-square tables use the layout and numbers of the widely
published "simplified evaluation function", with separate endgame tables for
pawns and kings. They are a baseline to be beaten, not tuned weights.
"""

from __future__ import annotations

import chess

# Material values (middlegame, endgame) in centipawns, indexed by piece type
# (1 = pawn ... 6 = king; index 0 is unused).
_MG_VALUE = (0, 82, 337, 365, 477, 1025, 0)
_EG_VALUE = (0, 94, 281, 297, 512, 936, 0)

# Contribution of each piece type to the game phase; the starting set of
# non-pawn pieces sums to 24.
_PHASE_WEIGHT = (0, 0, 1, 1, 2, 4, 0)
_MAX_PHASE = 24

# Piece-square tables, written the way a board diagram is printed: the first
# row is rank 8 and the last is rank 1, files a..h left to right, seen from
# White's side of the board.
_PST_MG = {
    chess.PAWN: (
        0, 0, 0, 0, 0, 0, 0, 0,
        50, 50, 50, 50, 50, 50, 50, 50,
        10, 10, 20, 30, 30, 20, 10, 10,
        5, 5, 10, 25, 25, 10, 5, 5,
        0, 0, 0, 20, 20, 0, 0, 0,
        5, -5, -10, 0, 0, -10, -5, 5,
        5, 10, 10, -20, -20, 10, 10, 5,
        0, 0, 0, 0, 0, 0, 0, 0,
    ),
    chess.KNIGHT: (
        -50, -40, -30, -30, -30, -30, -40, -50,
        -40, -20, 0, 0, 0, 0, -20, -40,
        -30, 0, 10, 15, 15, 10, 0, -30,
        -30, 5, 15, 20, 20, 15, 5, -30,
        -30, 0, 15, 20, 20, 15, 0, -30,
        -30, 5, 10, 15, 15, 10, 5, -30,
        -40, -20, 0, 5, 5, 0, -20, -40,
        -50, -40, -30, -30, -30, -30, -40, -50,
    ),
    chess.BISHOP: (
        -20, -10, -10, -10, -10, -10, -10, -20,
        -10, 0, 0, 0, 0, 0, 0, -10,
        -10, 0, 5, 10, 10, 5, 0, -10,
        -10, 5, 5, 10, 10, 5, 5, -10,
        -10, 0, 10, 10, 10, 10, 0, -10,
        -10, 10, 10, 10, 10, 10, 10, -10,
        -10, 5, 0, 0, 0, 0, 5, -10,
        -20, -10, -10, -10, -10, -10, -10, -20,
    ),
    chess.ROOK: (
        0, 0, 0, 0, 0, 0, 0, 0,
        5, 10, 10, 10, 10, 10, 10, 5,
        -5, 0, 0, 0, 0, 0, 0, -5,
        -5, 0, 0, 0, 0, 0, 0, -5,
        -5, 0, 0, 0, 0, 0, 0, -5,
        -5, 0, 0, 0, 0, 0, 0, -5,
        -5, 0, 0, 0, 0, 0, 0, -5,
        0, 0, 0, 5, 5, 0, 0, 0,
    ),
    chess.QUEEN: (
        -20, -10, -10, -5, -5, -10, -10, -20,
        -10, 0, 0, 0, 0, 0, 0, -10,
        -10, 0, 5, 5, 5, 5, 0, -10,
        -5, 0, 5, 5, 5, 5, 0, -5,
        0, 0, 5, 5, 5, 5, 0, -5,
        -10, 5, 5, 5, 5, 5, 0, -10,
        -10, 0, 5, 0, 0, 0, 0, -10,
        -20, -10, -10, -5, -5, -10, -10, -20,
    ),
    chess.KING: (
        -30, -40, -40, -50, -50, -40, -40, -30,
        -30, -40, -40, -50, -50, -40, -40, -30,
        -30, -40, -40, -50, -50, -40, -40, -30,
        -30, -40, -40, -50, -50, -40, -40, -30,
        -20, -30, -30, -40, -40, -30, -30, -20,
        -10, -20, -20, -20, -20, -20, -20, -10,
        20, 20, 0, 0, 0, 0, 20, 20,
        20, 30, 10, 0, 0, 10, 30, 20,
    ),
}
# Endgame tables differ for pawns (advancement is worth much more) and for
# the king (it should centralise); other pieces reuse the middlegame table.
_PST_EG = dict(_PST_MG)
_PST_EG[chess.PAWN] = (
    0, 0, 0, 0, 0, 0, 0, 0,
    90, 90, 90, 90, 90, 90, 90, 90,
    55, 55, 55, 55, 55, 55, 55, 55,
    30, 30, 30, 30, 30, 30, 30, 30,
    15, 15, 15, 15, 15, 15, 15, 15,
    5, 5, 5, 5, 5, 5, 5, 5,
    0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0,
)
_PST_EG[chess.KING] = (
    -50, -40, -30, -20, -20, -30, -40, -50,
    -30, -20, -10, 0, 0, -10, -20, -30,
    -30, -10, 20, 30, 30, 20, -10, -30,
    -30, -10, 30, 40, 40, 30, -10, -30,
    -30, -10, 30, 40, 40, 30, -10, -30,
    -30, -10, 20, 30, 30, 20, -10, -30,
    -30, -30, 0, 0, 0, 0, -30, -30,
    -50, -30, -30, -30, -30, -30, -30, -50,
)


def _build(values: tuple, pst: dict) -> tuple[list, list]:
    """Fold material into the tables: ``table[piece_type][square]`` per colour.

    White squares index the printed table with the rank flipped (``sq ^ 56``)
    because the table's first row is rank 8; Black reads the same table
    unflipped, which is exactly a vertical mirror.
    """
    white = [[0] * 64 for _ in range(7)]
    black = [[0] * 64 for _ in range(7)]
    for piece_type in range(1, 7):
        for sq in range(64):
            white[piece_type][sq] = values[piece_type] + pst[piece_type][sq ^ 56]
            black[piece_type][sq] = values[piece_type] + pst[piece_type][sq]
    return white, black


_MG_WHITE, _MG_BLACK = _build(_MG_VALUE, _PST_MG)
_EG_WHITE, _EG_BLACK = _build(_EG_VALUE, _PST_EG)
_PIECE_TYPES = range(1, 7)


def evaluate_classic(board: chess.Board) -> int:
    """Material plus tapered piece-square tables, with no mop-up term.

    Static evaluation in centipawns from the side to move's perspective. This
    is the evaluation the engine used before issue #43, unchanged.

    It does not detect checkmate, stalemate or draws; the search does that
    because it already knows the legal moves and the game history.
    """
    mg = 0  # White minus Black, middlegame terms
    eg = 0  # White minus Black, endgame terms
    phase = 0
    white = board.occupied_co[chess.WHITE]
    black = board.occupied_co[chess.BLACK]
    bitboards = (
        0,
        board.pawns,
        board.knights,
        board.bishops,
        board.rooks,
        board.queens,
        board.kings,
    )
    for pt in _PIECE_TYPES:
        bb = bitboards[pt]
        mg_w = _MG_WHITE[pt]
        eg_w = _EG_WHITE[pt]
        mg_b = _MG_BLACK[pt]
        eg_b = _EG_BLACK[pt]
        weight = _PHASE_WEIGHT[pt]
        for sq in chess.scan_forward(bb & white):
            mg += mg_w[sq]
            eg += eg_w[sq]
            phase += weight
        for sq in chess.scan_forward(bb & black):
            mg -= mg_b[sq]
            eg -= eg_b[sq]
            phase += weight

    if board.turn == chess.BLACK:
        mg = -mg
        eg = -eg
    if phase > _MAX_PHASE:  # promotions can create extra pieces
        phase = _MAX_PHASE
    return (mg * phase + eg * (_MAX_PHASE - phase)) // _MAX_PHASE


# ---------------------------------------------------------------------------
# Mop-up term (issue #43)
# ---------------------------------------------------------------------------
#
# The search finds every mate inside its horizon, but with king and queen
# against a bare king the mate can be many plies away, and the evaluation then
# gives it nothing to climb: every position with the same material scores
# about the same, and (worse) the endgame king table rewards the *losing* king
# for standing in the centre. The mop-up term is a small general rule: when one
# side is far ahead and the other has almost nothing left, reward driving the
# losing king towards the edge and bringing the winning king close to it.
#
# The term is active only when ALL of these hold (``S`` strong, ``W`` weak):
#   1. W has no pawns. Pawn endings are about promotion, not king driving, and
#      a weak-side pawn gives it counterplay the term knows nothing about.
#   2. W's pieces (knights, bishops, rooks, queens) are worth at most a rook
#      (500 cp, values 100/300/300/500/900). "Little material remains" is
#      stated about the loser's resources, not about the total, on purpose: a
#      total-material limit would switch the term off when the winner promotes
#      a pawn, and the engine would then stop promoting. With this gate,
#      promoting, capturing W's pieces or trading down only keeps the term on.
#   3. S's total material (pieces and pawns) exceeds W's by at least 500 cp,
#      a rook: a decisive advantage. Smaller edges (a minor piece, a pawn or
#      two, rook against bishop) are left to the ordinary evaluation.
#   4. S owns a queen or a rook (issue #53; the first version only asked for 500
#      cp of pieces). With minor pieces only the term is exactly zero: two
#      knights cannot force mate at all, two same-coloured bishops cannot either,
#      and a bonus worth more than a pawn made the strong side's last pawn
#      expendable, so the engine gave it up into a drawn or unconverted ending
#      (positions in tests/test_engine_mopup.py). Capping the bonus below a
#      pawn was tried and still lost those games, because the pawn is not
#      compared with the bonus alone but with the whole change in the
#      evaluation it brings. A queen or a rook is the material that mates a bare
#      king by force and that the classic evaluation converts badly at low depth,
#      which is what the term is for. A pure pawn ending, or a pile of pawns
#      against a bare king, is left to the pawn tables (promotion matters more).
# Any ordinary middlegame has pawns on both sides, which fails test 1 after two
# bitboard ANDs, so the cost outside endgames is a handful of operations.
#
# Size: 20 cp per step of the losing king's Manhattan distance from the four
# centre squares (0 to 6 steps) and 8 cp per step the kings are closer than the
# furthest possible (14 minus the Manhattan distance of the kings). At most
# about 224 cp. That is below the 500 cp lead that switches it on, so it cannot
# make giving up a rook look attractive, but it is MORE than a pawn (100 cp), so
# it can make a pawn look expendable (see issue #53: with minor pieces only, the
# engine can give up its last pawn into a drawn ending). The bound that matters
# for safety is a pawn, not a rook. The size is large enough to outweigh the
# endgame king table, which pulls both kings towards the centre by up to about
# 90 cp.
#
# Symmetry: the signed term is "white strong minus black strong" and is negated
# when Black is to move, built only from material and distances that a colour
# swap plus vertical mirror leave unchanged, so ``evaluate(b) ==
# evaluate(b.mirror())`` holds exactly. It is an integer added after the taper,
# so the new evaluation minus the classic one is exactly this term.

_PIECE_CP = (0, 100, 300, 300, 500, 900, 0)
_MOPUP_DECISIVE = 500  # lead (cp) that switches the term on
_MOPUP_WEAK_PIECES_MAX = 500  # most piece material (cp) the losing side may hold
_MOPUP_EDGE_WEIGHT = 20  # cp per step of the losing king's distance from the centre
_MOPUP_KING_WEIGHT = 8  # cp per step the kings are closer than the maximum distance
_MAX_KING_DISTANCE = 14  # Manhattan distance of opposite corners

# Manhattan distance from a square to the nearest of d4, e4, d5, e5 (0..6).
_CENTRE_DISTANCE = tuple(
    max(3 - (sq & 7), (sq & 7) - 4) + max(3 - (sq >> 3), (sq >> 3) - 4) for sq in range(64)
)


def mopup_term(board: chess.Board) -> int:
    """The mop-up bonus in centipawns from the side to move's perspective.

    Zero unless one side has a decisive material lead against a pawnless,
    nearly empty opponent (see the notes above). Always an ``int``.
    """
    pawns = board.pawns
    white = board.occupied_co[chess.WHITE]
    black = board.occupied_co[chess.BLACK]
    white_pawns = (pawns & white).bit_count()
    black_pawns = (pawns & black).bit_count()
    if white_pawns and black_pawns:
        return 0  # the usual case: any position with pawns on both sides
    pieces_w = pieces_b = 0
    for pt in (chess.KNIGHT, chess.BISHOP, chess.ROOK, chess.QUEEN):
        bb = board.pieces_mask(pt, chess.WHITE) | board.pieces_mask(pt, chess.BLACK)
        value = _PIECE_CP[pt]
        pieces_w += value * (bb & white).bit_count()
        pieces_b += value * (bb & black).bit_count()
    lead = pieces_w + 100 * white_pawns - pieces_b - 100 * black_pawns
    heavy = board.rooks | board.queens
    if (
        lead >= _MOPUP_DECISIVE
        and not black_pawns
        and pieces_b <= _MOPUP_WEAK_PIECES_MAX
        and heavy & white
    ):
        strong_is_white = True
    elif (
        -lead >= _MOPUP_DECISIVE
        and not white_pawns
        and pieces_w <= _MOPUP_WEAK_PIECES_MAX
        and heavy & black
    ):
        strong_is_white = False
    else:
        return 0
    wk = board.king(chess.WHITE)
    bk = board.king(chess.BLACK)
    if wk is None or bk is None:
        return 0
    distance = abs((wk & 7) - (bk & 7)) + abs((wk >> 3) - (bk >> 3))
    weak_king = bk if strong_is_white else wk
    bonus = (
        _MOPUP_EDGE_WEIGHT * _CENTRE_DISTANCE[weak_king]
        + _MOPUP_KING_WEIGHT * (_MAX_KING_DISTANCE - distance)
    )
    return bonus if strong_is_white == (board.turn == chess.WHITE) else -bonus


def evaluate_mopup(board: chess.Board) -> int:
    """The classic evaluation plus the mop-up term (exactly zero when inactive)."""
    return evaluate_classic(board) + mopup_term(board)


# The evaluation the engine uses by default (``Searcher``, ``EnginePlayer`` and
# ``chessbot.engine.evaluate`` all resolve to this name). Flipping the default
# for issue #43 is this one line; the experiment passes both functions
# explicitly so its result does not depend on it.
#
# Issue #43 result (results/mop-up-v1): at 20,000 nodes the match showed no
# measurable Elo change and the point estimate was not positive, so the ship
# rule is not met and the default stays the classic evaluation. To adopt the
# mop-up term later, change this line to ``evaluate = evaluate_mopup``.
evaluate = evaluate_classic
