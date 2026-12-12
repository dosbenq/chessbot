"""The feature contract and the target contract for the learned evaluation.

Binding for the dataset, the network and the engine integration.  NumPy and
python-chess only: this module is imported while the bot plays, so it must never
import PyTorch.

Features
--------
A position is shown to the network from two points of view.  Each view is a sorted
list of at most 32 distinct integers in ``[0, 768)``, one per piece on the board::

    index(piece, perspective) = (0 if piece.color == perspective else 384)
                                + (piece_type - 1) * 64          # pawn=0 ... king=5
                                + (square if perspective is White else square ^ 56)

``us`` is the view of the side to move, ``them`` the view of the other side.  For
Black the board is flipped vertically (``square ^ 56``), so a view always has its own
pieces moving "up the board".  Consequently ``features(board) == features(board.mirror())``
exactly.  Only piece placement and the side to move matter: no castling rights, no
en-passant square, no move counters, no history.  Batches pad each list to 32 with
``PAD`` (768, one past the last real index).

This is the simplest published NNUE input, the 768-feature "A" set (colour x piece type x
square, at most 32 active), with two perspectives, a vertical flip for Black and the side
to move first, as in the Stockfish NNUE documentation.  It has no king-square term
(HalfKP/HalfKA) and no horizontal mirroring or king buckets; see the pull request.

Target
------
One integer per position: the engine score in centipawns from the point of view of the
side to move, clipped to ``[-TARGET_CLIP, TARGET_CLIP]``.  A forced mate for the side to
move is ``+TARGET_CLIP``, a forced mate against it ``-TARGET_CLIP`` (distance to mate is
discarded).  The Lichess evaluation database stores scores from **White's** point of
view whatever the side to move (proved in the pull request, pinned by tests), so the
conversion is ``cp if white to move else -cp``; see ``score_to_target``.
"""

from __future__ import annotations

import chess
import numpy as np

NUM_FEATURES = 768  # 2 colours (own, opponent) x 6 piece types x 64 squares
PAD = NUM_FEATURES  # padding sentinel for batches
MAX_ACTIVE = 32  # at most 32 pieces on a board
TARGET_CLIP = 2000  # centipawns; also the value mapped from a forced mate

_OPPONENT_OFFSET = 384
_PIECE_TYPES = (chess.PAWN, chess.KNIGHT, chess.BISHOP, chess.ROOK, chess.QUEEN, chess.KING)


def feature_index(piece_type: int, piece_color: chess.Color, square: int, perspective: chess.Color) -> int:
    """Index of one piece in the view of ``perspective`` (the contract formula, verbatim)."""
    offset = 0 if piece_color == perspective else _OPPONENT_OFFSET
    sq = square if perspective == chess.WHITE else square ^ 56
    return offset + (piece_type - 1) * 64 + sq


def features_reference(board: chess.Board) -> tuple[list[int], list[int]]:
    """Reference implementation: one obvious loop over the pieces.  Slow, clearly correct."""
    views = []
    for perspective in (board.turn, not board.turn):
        indices = [
            feature_index(piece.piece_type, piece.color, square, perspective)
            for square, piece in board.piece_map().items()
        ]
        views.append(sorted(indices))
    return views[0], views[1]


def _view(board: chess.Board, perspective: chess.Color) -> list[int]:
    """Fast path for one view, straight from the bitboards, already in ascending order."""
    indices: list[int] = []
    for own in (True, False):
        color = perspective if own else not perspective
        offset = 0 if own else _OPPONENT_OFFSET
        for piece_type in _PIECE_TYPES:
            bits = board.pieces_mask(piece_type, color)
            if perspective == chess.BLACK:
                bits = chess.flip_vertical(bits)  # square ^ 56 for every square at once
            base = offset + (piece_type - 1) * 64
            while bits:
                low = bits & -bits
                indices.append(base + low.bit_length() - 1)
                bits ^= low
    return indices


def features(board: chess.Board) -> tuple[list[int], list[int]]:
    """``(us, them)``: the fast implementation used for data building and at play time.

    Equal to ``features_reference(board)``.  Each list is sorted ascending, has no
    duplicates, and (for a position with both kings) contains at least one king index.
    """
    return _view(board, board.turn), _view(board, not board.turn)


def pad(indices: list[int]) -> list[int]:
    """Pad one view to ``MAX_ACTIVE`` entries with ``PAD``."""
    if len(indices) > MAX_ACTIVE:
        raise ValueError(f"{len(indices)} active features, at most {MAX_ACTIVE} allowed")
    return indices + [PAD] * (MAX_ACTIVE - len(indices))


def encode(board: chess.Board) -> np.ndarray:
    """One position as a ``(2, 32)`` ``uint16`` array: row 0 is ``us``, row 1 is ``them``."""
    us, them = features(board)
    return np.array([pad(us), pad(them)], dtype=np.uint16)


def score_to_target(cp: int | None, mate: int | None, white_to_move: bool) -> int:
    """Convert a Lichess evaluation (White's point of view) to the training target.

    Exactly one of ``cp`` / ``mate`` is given.  ``mate`` follows the same sign as ``cp``:
    positive means White delivers mate, negative means Black does (verified against the
    principal variations in the pull request).  The result is from the side to move's point
    of view, in ``[-TARGET_CLIP, TARGET_CLIP]``; any forced mate maps to the clip value.
    """
    if (cp is None) == (mate is None):
        raise ValueError("give exactly one of cp and mate")
    if mate is not None:
        if mate == 0:
            raise ValueError("mate 0 has no side: the position is already checkmate")
        white_pov = TARGET_CLIP if mate > 0 else -TARGET_CLIP
    else:
        white_pov = max(-TARGET_CLIP, min(TARGET_CLIP, int(cp)))
    return white_pov if white_to_move else -white_pov
