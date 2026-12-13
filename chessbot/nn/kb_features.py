"""The king-bucketed feature contract and the forward-pass contract (version "kb").

Binding for the training code (``kb_model.py``), the NumPy inference (``kb_infer.py``) and the future
compiled core.  NumPy and python-chess only: this module is imported while the bot plays, so it must
never import PyTorch.  It adds to, and does not replace, ``chessbot/nn/features.py`` (the 768-input
contract of the first network, which stays untouched).

1. Inputs
---------
A position is shown from two **views**, one per colour.  The view of colour ``c`` is a set of at most
32 active inputs, one per piece on the board, each in ``[0, NUM_BUCKETS * 768)``.

For a piece of type ``t`` (pawn=1 ... king=6) and colour ``pc`` on square ``s`` (python-chess numbering,
a1=0, h1=7, a8=56), seen from the view of colour ``c``:

    rel(s)   = s              if c is White           # the view is flipped vertically for Black,
             = s ^ 56         if c is Black           # so its own pieces always move "up the board"
    base     = (0 if pc == c else 384) + (t - 1) * 64 + rel(s)        # the 768 layout of features.py
    K        = rel(square of the king of colour c)                     # "own king", always present
    mirror   = file(K) >= 4        # file(x) = x & 7; the king is on files e..h
    index    = BUCKET[min(K, K ^ 7) if mirror else K] * 768 + (base ^ 7 if mirror else base)

``base ^ 7`` is the left-right mirror (file f -> 7 - f) of the piece's square, because ``base`` is a
multiple of 8 plus the square's rank*8 + file.  So after mirroring the own king stands on files a..d
(32 squares) and ``BUCKET`` maps those 32 squares to ``NUM_BUCKETS`` buckets (``bucket_table``).  The
own king is itself an input (HalfKA style): the own king index is ``bucket*768 + 320 + rel(K')``.
The opponent king is an ordinary piece of the 768 layout.

``us`` is the view of the side to move, ``them`` the view of the other side.  The view of the side NOT
to move is the colour-swapped, vertically flipped copy of ``us`` (``them_from_us``), which is why the
training files may store only the ``us`` row.  The active inputs of a view are listed in ascending
order of ``base`` (before mirroring); that order is part of the contract because floating-point sums
depend on it (a position and its left-right mirror still differ by float rounding: the equality tests
for the network output use a tolerance, the equality tests for the inputs are exact).

Bucket layouts (``NUM_BUCKETS`` decides the layout; ranks are as seen from the view, rank 0 = home):

    1   all squares in one bucket (mirroring only)
    4   rank groups {0}, {1}, {2,3}, {4..7}
    8   the 4 rank groups x file groups {a,b}, {c,d}
    16  the 4 rank groups x files a, b, c, d
    32  every square of files a..d its own bucket

Only the position matters: piece placement and the side to move.  No castling rights, no en passant.

2. What changes when a move is made (incremental update)
--------------------------------------------------------
Keep one first-layer accumulator per **colour** (not per us/them: the mover swaps every ply):
``acc[c] = b1 + sum of column W1[index] over the active inputs of the view of c``.  For a move by
colour ``m`` the active inputs change, in every view, as follows (``move_deltas``):

* the moving piece leaves its square (one removed input) and arrives on the target (one added input);
  a promotion adds the promoted piece instead of the pawn;
* a captured piece (on the target square, or the pawn behind it for en passant) is removed;
* castling moves the king and also the rook (two removed, two added);
* in the view of colour ``m`` after the king of ``m`` moved: if ``BUCKET`` or ``mirror`` of that king
  changed, every input of that view changes meaning, so that view is **refreshed** (recomputed from the
  board).  Otherwise the king's own input is just one more removed/added pair.
* the view of the other colour never needs a refresh: the king that selects its bucket did not move,
  and the mover's king is an ordinary piece for it.  (A king can never be captured.)
* Unmaking a move restores the saved accumulators (or applies the exact inverse).

Cost, in additions or subtractions of one first-layer column of ``H`` floats:
  quiet move 4 (2 per view), capture 6, en passant 6, castling 8, promotion 4, promotion capture 6,
  king move with a refresh: ``refresh`` + 2 for the other view.
  A full refresh of one view costs at most 32 column additions (one per piece, starting from the bias) and
  of a whole position at most 64, typically about 20 per view in a middlegame.  Both are independent of the
  number of buckets; the bucket count only changes the size of ``W1`` (``NUM_BUCKETS*768*H`` floats).

3. The forward pass (arithmetic, ``kb_infer.forward`` is the reference)
-----------------------------------------------------------------------
    acc_c   = b1 + sum W1[index]  (H floats, per colour view)
    v       = concat(act(acc_us), act(acc_them))         # 2H, act(x) = clip(x, 0, 1)^2 (squared clipped ReLU)
    n       = number of pieces on the board (both colours, kings included); k = min((n - 2) // 4, 7)
    h1      = clip(L2W[k] @ v  + L2B[k], 0, 1)           # 16
    h2      = clip(L3W[k] @ h1 + L3B[k], 0, 1)           # 32
    cp      = OUT_SCALE * (OUTW[k] . h2 + OUTB[k])       # OUT_SCALE = 400, side to move's view

"""

from __future__ import annotations

from functools import lru_cache

import chess
import numpy as np

PER_BUCKET = 768
MAX_ACTIVE = 32
PAD_RAW = 768  # padding value of the stored rows (features.PAD)
OWN_KING_LO, OWN_KING_HI = 320, 384  # own king indices inside the 768 layout
SUPPORTED_BUCKETS = (1, 4, 8, 16, 32)
NUM_OUTPUT_HEADS = 8
L2_SIZE = 16
L3_SIZE = 32
OUT_SCALE = 400.0

_RANK_GROUP = (0, 1, 2, 2, 3, 3, 3, 3)


@lru_cache(maxsize=None)
def bucket_table(num_buckets: int) -> np.ndarray:
    """``(64,)`` int array: bucket of the own king at view square ``K`` (before mirroring; K and K^7 agree)."""
    if num_buckets not in SUPPORTED_BUCKETS:
        raise ValueError(f"num_buckets must be one of {SUPPORTED_BUCKETS}")
    table = np.zeros(64, dtype=np.int64)
    for k in range(64):
        m = k ^ 7 if (k & 7) >= 4 else k
        rank, file = m >> 3, m & 7
        group = _RANK_GROUP[rank]
        table[k] = {1: 0, 4: group, 8: group * 2 + (file >> 1), 16: group * 4 + file, 32: rank * 4 + file}[num_buckets]
    return table


@lru_cache(maxsize=None)
def mirror_table() -> np.ndarray:
    """``(64,)`` int array: 7 when the own king at view square ``K`` is on files e..h (mirror), else 0 (XOR mask)."""
    return np.where((np.arange(64) & 7) >= 4, 7, 0).astype(np.int64)


def base_index(piece_type: int, piece_colour: chess.Color, square: int, view: chess.Color) -> int:
    """Index in the plain 768 layout of ``features.py``, from the view of colour ``view``."""
    offset = 0 if piece_colour == view else 384
    return offset + (piece_type - 1) * 64 + (square if view == chess.WHITE else square ^ 56)


def view_king_square(board: chess.Board, view: chess.Color) -> int:
    """Square of the own king in view coordinates (vertically flipped for Black)."""
    k = board.king(view)
    if k is None:
        raise ValueError("position without a king")
    return k if view == chess.WHITE else k ^ 56


def bucket_and_mirror(king_view_square: int, num_buckets: int) -> tuple[int, int]:
    """``(bucket, xor_mask)`` for an own king at ``king_view_square``."""
    return int(bucket_table(num_buckets)[king_view_square]), int(mirror_table()[king_view_square])


def kb_index(base: int, bucket: int, xor_mask: int) -> int:
    return bucket * PER_BUCKET + (base ^ xor_mask)


# ---------------------------------------------------------------------------------------- reference
# Straight from a chess.Board.  Slow, clearly correct; independent of features.py.


def view_features(board: chess.Board, view: chess.Color, num_buckets: int) -> list[int]:
    """Active inputs of the view of colour ``view``, in ascending order of the unmirrored ``base`` index."""
    bucket, mask = bucket_and_mirror(view_king_square(board, view), num_buckets)
    pairs = sorted(
        (base_index(p.piece_type, p.color, s, view), p) for s, p in board.piece_map().items()
    )
    return [kb_index(b, bucket, mask) for b, _ in pairs]


def kb_features(board: chess.Board, num_buckets: int) -> tuple[list[int], list[int]]:
    """``(us, them)`` straight from the board (side to move first)."""
    return view_features(board, board.turn, num_buckets), view_features(board, not board.turn, num_buckets)


def piece_count(board: chess.Board) -> int:
    return chess.popcount(board.occupied)


def output_head(n_pieces: int) -> int:
    """Index of the output head used for a position with ``n_pieces`` pieces (kings included)."""
    return min(max(n_pieces - 2, 0) // 4, NUM_OUTPUT_HEADS - 1)


# ---------------------------------------------------------------------------------------- from rows
# From the stored dataset rows: ``us`` = the 768-layout indices of the side to move, ascending.


def them_from_us(us_row: np.ndarray) -> np.ndarray:
    """The view of the side not to move, from the view of the side to move (same order is NOT kept: re-sorted).

    Swap colours (``+384 mod 768``) and flip vertically (``^ 56``); padding (768) stays padding.
    """
    a = np.asarray(us_row).astype(np.int64)
    real = a < PAD_RAW
    out = np.where(real, ((a + 384) % 768) ^ 56, PAD_RAW)
    return np.sort(out, axis=-1)


def own_king_square(row: np.ndarray) -> np.ndarray:
    """View square of the own king from 768-layout rows ``(..., 32)`` padded with 768 (exactly one per row)."""
    a = np.asarray(row).astype(np.int64)
    is_king = (a >= OWN_KING_LO) & (a < OWN_KING_HI)
    if not np.all(is_king.sum(axis=-1) == 1):
        raise ValueError("every row must hold exactly one own king")
    return np.where(is_king, a - OWN_KING_LO, 0).sum(axis=-1)


def kb_from_row(row: np.ndarray, num_buckets: int) -> np.ndarray:
    """Inputs of one view from its 768-layout row ``(32,)`` (padding allowed); padding is dropped."""
    a = np.asarray(row).astype(np.int64)
    a = a[a < PAD_RAW]
    k = int(own_king_square(a))
    bucket, mask = bucket_and_mirror(k, num_buckets)
    return bucket * PER_BUCKET + (a ^ mask)


def kb_from_us_row(us_row: np.ndarray, num_buckets: int) -> tuple[np.ndarray, np.ndarray]:
    """``(us, them)`` inputs from the stored ``us`` row alone."""
    return kb_from_row(us_row, num_buckets), kb_from_row(them_from_us(us_row), num_buckets)


# ---------------------------------------------------------------------------------------- deltas


def move_deltas(board: chess.Board, move: chess.Move, num_buckets: int):
    """Input changes caused by ``move`` (to be made on ``board``, standard chess).

    Returns ``{WHITE: d, BLACK: d}`` with ``d = None`` when that view must be refreshed from the board
    after the move, else ``d = (removed, added)``: lists of inputs of that view.
    """
    mover = board.turn
    piece = board.piece_at(move.from_square)
    if piece is None or piece.color != mover:
        raise ValueError("no piece of the side to move on the source square")
    gone = [(piece.piece_type, mover, move.from_square)]
    came = [(move.promotion or piece.piece_type, mover, move.to_square)]
    king_after = move.to_square if piece.piece_type == chess.KING else None
    if board.is_en_passant(move):
        gone.append((chess.PAWN, not mover, move.to_square + (-8 if mover == chess.WHITE else 8)))
    elif board.is_castling(move):
        rank = chess.square_rank(move.from_square)
        kingside = chess.square_file(move.to_square) > chess.square_file(move.from_square)
        gone.append((chess.ROOK, mover, chess.square(7 if kingside else 0, rank)))
        came.append((chess.ROOK, mover, chess.square(5 if kingside else 3, rank)))
    else:
        captured = board.piece_at(move.to_square)
        if captured is not None:
            gone.append((captured.piece_type, captured.color, move.to_square))
    result = {}
    for view in (chess.WHITE, chess.BLACK):
        k_before = view_king_square(board, view)
        k_after = k_before
        if view == mover and king_after is not None:
            if board.is_castling(move):
                king_after = chess.square(6 if chess.square_file(move.to_square) > 4 else 2, chess.square_rank(move.from_square))
            k_after = king_after if view == chess.WHITE else king_after ^ 56
        before, after = bucket_and_mirror(k_before, num_buckets), bucket_and_mirror(k_after, num_buckets)
        if before != after:
            result[view] = None
            continue
        bucket, mask = before
        result[view] = (
            [kb_index(base_index(t, c, s, view), bucket, mask) for t, c, s in gone],
            [kb_index(base_index(t, c, s, view), bucket, mask) for t, c, s in came],
        )
    return result
