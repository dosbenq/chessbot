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


def evaluate(board: chess.Board) -> int:
    """Static evaluation in centipawns from the side to move's perspective.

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
