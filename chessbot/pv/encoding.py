"""Position and move encoding for the policy-and-value pilot.  NumPy and python-chess only.

Position
--------
The network sees one position, no history, from the side to move's point of view:

* *compact form*: twelve 64-bit bitboards (our pawns, knights, bishops, rooks, queens, king, then
  theirs), in python-chess square numbering (``a1 = 0``) **in the side-to-move frame**: for Black the
  board is mirrored vertically (rank ``r`` becomes ``7 - r``, files are untouched), so "our" pieces
  always move up the board; four castling flags (our queen side, our king side, their queen side,
  their king side); the en-passant file (the target square is always on rank index 5 of the frame);
  and the fifty-move counter.
* *planes*: ``NUM_PLANES`` = 19 channels of 8x8 (``[rank, file]``): 0-5 our pieces, 6-11 theirs,
  12-15 the castling flags (constant planes), 16 the en-passant target square, 17 the fifty-move
  counter divided by 100 (constant), 18 all ones (so the border is visible to the convolutions).

The compact form built from a ``chess.Board`` (play) equals the one built from a Leela training
record (training); ``tests/test_pv.py`` proves it on every record of the fixture games.  Repetition is
not an input: the search scores repetition draws exactly instead.

Moves
-----
Leela's 1,858-move list, through ``chessbot.nn.lc0_format.move_to_index`` / ``move_from_index``
(tested there and re-tested here by round trip).  Indices are in the same side-to-move frame as the
planes.
"""

from __future__ import annotations

import chess
import numpy as np

from chessbot.nn import lc0_format as L

NUM_MOVES = L.NUM_MOVES
NUM_PLANES = 19
_PIECES = (chess.PAWN, chess.KNIGHT, chess.BISHOP, chess.ROOK, chess.QUEEN, chess.KING)

Compact = tuple[tuple[int, ...], int, int, int]


def board_to_compact(board: chess.Board) -> Compact:
    """``(bitboards[12], castle_bits, ep_file_plus_1, rule50)`` of ``board`` in the side-to-move frame.

    ``castle_bits``: bit 0 our queen side, bit 1 our king side, bit 2 their queen side, bit 3 their
    king side.  ``ep_file_plus_1`` is 0 when ``board.ep_square`` is empty.
    """
    us = board.turn
    black = us == chess.BLACK
    boards = []
    for color in (us, not us):
        for piece in _PIECES:
            bb = board.pieces_mask(piece, color)
            boards.append(chess.flip_vertical(bb) if black else bb)
    castle = (
        int(board.has_queenside_castling_rights(us))
        | int(board.has_kingside_castling_rights(us)) << 1
        | int(board.has_queenside_castling_rights(not us)) << 2
        | int(board.has_kingside_castling_rights(not us)) << 3
    )
    ep = board.ep_square
    ep_file = 0 if ep is None else chess.square_file(ep) + 1
    return tuple(boards), castle, ep_file, min(board.halfmove_clock, 255)


def record_to_compact(record) -> Compact:
    """The same compact form from one Leela record (a ``RECORD_DTYPE`` scalar).  No board is built."""
    bbs = tuple(int(v) for v in L.view_bitboards(np.asarray(record["planes"])[:12]))
    castle = (
        int(record["castling_us_ooo"])
        | int(record["castling_us_oo"]) << 1
        | int(record["castling_them_ooo"]) << 2
        | int(record["castling_them_oo"]) << 3
    )
    ep = L.derive_en_passant(record["planes"], bool(record["side_to_move"]))
    ep_file = 0 if ep is None else chess.square_file(ep) + 1
    return bbs, castle, ep_file, int(record["rule50_count"])


def records_to_compact(records: np.ndarray) -> dict[str, np.ndarray]:
    """Vectorised compact form of many records: ``planes`` (n, 12) uint64, ``castle``, ``ep``, ``rule50`` (uint8)."""
    planes = L.view_bitboards(records["planes"][:, :12]).astype("<u8")
    castle = (
        records["castling_us_ooo"].astype(np.uint8)
        | (records["castling_us_oo"].astype(np.uint8) << 1)
        | (records["castling_them_ooo"].astype(np.uint8) << 2)
        | (records["castling_them_oo"].astype(np.uint8) << 3)
    )
    return {
        "planes": planes,
        "castle": castle.astype(np.uint8),
        "ep": batch_ep_files(records),
        "rule50": np.minimum(records["rule50_count"], 255).astype(np.uint8),
    }


def batch_ep_files(records: np.ndarray) -> np.ndarray:
    """En-passant file + 1 for each record, from history planes 0 and 1 (the rule of ``derive_en_passant``)."""
    now = L.view_bitboards(records["planes"][:, 6]).astype("<u8")  # their pawns, history 0
    before = L.view_bitboards(records["planes"][:, L.PLANES_PER_POSITION + 6]).astype("<u8")  # history 1
    left, arrived = before & ~now, now & ~before
    out = np.zeros(len(records), dtype=np.uint8)
    one = (np.bitwise_count(left) == 1) & (np.bitwise_count(arrived) == 1)
    for i in np.nonzero(one)[0]:
        src = chess.lsb(int(left[i]))
        dst = chess.msb(int(arrived[i]))
        if chess.square_rank(src) == 6 and dst == src - 16:
            out[i] = chess.square_file(src) + 1
    return out


def compact_to_planes(planes: np.ndarray, castle: np.ndarray, ep: np.ndarray, rule50: np.ndarray) -> np.ndarray:
    """Network input ``(n, NUM_PLANES, 8, 8)`` float32 from arrays of compact positions."""
    planes = np.ascontiguousarray(planes, dtype="<u8")
    n = len(planes)
    bits = np.unpackbits(planes.view(np.uint8).reshape(n, 12, 8), axis=-1, bitorder="little")
    x = np.zeros((n, NUM_PLANES, 64), dtype=np.float32)
    x[:, :12] = bits
    for k in range(4):
        x[:, 12 + k] = ((castle >> k) & 1)[:, None]
    rows = np.nonzero(ep > 0)[0]
    x[rows, 16, 40 + ep[rows].astype(np.int64) - 1] = 1.0
    x[:, 17] = (rule50.astype(np.float32) / 100.0)[:, None]
    x[:, 18] = 1.0
    return x.reshape(n, NUM_PLANES, 8, 8)


def stack_compact(items: list[Compact]) -> dict[str, np.ndarray]:
    """A list of ``board_to_compact`` results as arrays."""
    return {
        "planes": np.array([it[0] for it in items], dtype="<u8").reshape(len(items), 12),
        "castle": np.array([it[1] for it in items], dtype=np.uint8),
        "ep": np.array([it[2] for it in items], dtype=np.uint8),
        "rule50": np.array([it[3] for it in items], dtype=np.uint8),
    }


def legal_move_indices(board: chess.Board) -> tuple[list[chess.Move], np.ndarray]:
    """Legal moves of ``board`` ordered by Leela index, and their indices (ascending, unique)."""
    moves = list(board.legal_moves)
    idx = [L.move_to_index(m, board) for m in moves]
    order = sorted(range(len(moves)), key=idx.__getitem__)
    return [moves[i] for i in order], np.array([idx[i] for i in order], dtype=np.int64)


def move_to_index(move: chess.Move, board: chess.Board) -> int:
    return L.move_to_index(move, board)


def move_from_index(index: int, board: chess.Board) -> chess.Move | None:
    return L.move_from_index(index, board)
