"""Reader for Leela Chess Zero's open training files (record version 6), for training time only.

NumPy and python-chess only.  Nothing in the engine or in ``chessbot.nn.infer`` imports this
module; it is used by ``scripts/build_lc0_data.py`` and the tests.  It was written from the
published record layout (field names, types and sizes), not from Leela's source code; every rule
about how the planes are stored was established by experiment and is proved by ``verify_game``
(see ``results/lc0-data/``).

The files
---------
A training file is a tar of gzip members, one self-play game each.  A game is a sequence of
fixed-size, little-endian, packed records of ``RECORD_SIZE`` = 8356 bytes, one per position in
the order played.  A record holds:

* ``probabilities``: float32[1858], the search's visit distribution over Leela's fixed list of
  1858 moves, ``-1`` for an illegal move;
* ``planes``: uint64[104] = 8 history positions x 13 planes (our P N B R Q K, their P N B R Q K,
  a repetition plane).  History 0 is the position itself, history ``h`` the position ``h`` plies
  earlier, all in the frame of the side to move now (see below);
* castling rights, the side to move, the fifty-move counter, and a block of float32 values
  (``root_q``, ``best_q``, ... ``result_q``, ``result_d``, ...), all from the side to move.

What was established (and is tested)
------------------------------------
* **Square order.**  Bit ``b`` of a plane is the square with rank ``b // 8`` (0 = first rank) and
  file ``7 - b % 8``.  The files run backwards inside every rank: a plane with the bits of a
  rook on a1 and h1 is ``0x81``, the queen (d1) is bit 4 and the king (e1) bit 3.  In python-chess
  terms ``chess_bitboard = chess.flip_horizontal(plane)``.
* **Flip.**  The planes are in the frame of the side to move: "our" planes first, and for Black
  the board is mirrored vertically (rank ``r`` becomes ``7 - r``; files are not touched).  So a
  plane never needs to know the colour, and the dataset's features (see ``chessbot.nn.features``,
  which are also relative to the side to move and flipped for Black) are built from the planes
  directly: the ``us`` view is the 12 planes as they are, the ``them`` view swaps the two sets of
  six and flips the ranks.
* **History** planes ``h = 1..7`` are in the *same* frame as history 0 ("our" is still the side
  to move now, not the side that was to move then).  Before the game started they are empty
  (see ``verify_game`` for the exact count).
* **Castling**: ``castling_us_ooo``, ``castling_us_oo``, ``castling_them_ooo``,
  ``castling_them_oo`` are 1 when the right is still held (queen side = "ooo", king side =
  "oo"), "us" being the side to move.
* **Side to move and en passant.**  For input format 1 the byte ``side_to_move_or_enpassant`` is
  the side to move (0 White, 1 Black).  The en-passant square is not stored: it is derived from
  history 0 and 1, a pawn of the side that just moved that went two squares.  A record with no
  earlier history (the first of a game) has no en-passant square.
* **Moves**: ``played_idx`` and ``best_idx`` index Leela's list of 1858 moves, built here by
  ``policy_moves``: the 1792 (from, to) pairs a queen or a knight could make on an empty board, in
  order of from-square then to-square (python-chess square numbers, in the side-to-move frame),
  then queen, rook and bishop promotions for each of the 22 pairs from the seventh to the eighth
  rank.  The *plain* entry of such a pair is the knight promotion.
* **Values** (``root_q``, ``best_q``, ``result_q`` ...) are from the side to move: ``q`` is win
  probability minus loss probability, in ``[-1, 1]``; ``root_d`` is the draw probability;
  ``result_q`` / ``result_d`` are the final game result in the same frame (so ``result_q`` flips
  sign from one record to the next in a decisive game).
"""

from __future__ import annotations

import io
import tarfile
import zlib
from dataclasses import dataclass, field
from typing import BinaryIO, Iterator

import chess
import numpy as np

from chessbot.nn.features import MAX_ACTIVE, NUM_FEATURES, PAD, TARGET_CLIP

RECORD_SIZE = 8356
VERSION = 6
INPUT_FORMAT = 1
NUM_MOVES = 1858
NUM_PLANES = 104
PLANES_PER_POSITION = 13  # 12 piece planes + the repetition plane
HISTORY = 8
MAX_GAME_BYTES = 256 << 20  # a game is about 1 MB; refuse anything larger than this once decompressed
MAX_MEMBER_BYTES = 64 << 20  # and anything larger than this while compressed

RECORD_DTYPE = np.dtype(
    [
        ("version", "<u4"),
        ("input_format", "<u4"),
        ("probabilities", "<f4", (NUM_MOVES,)),
        ("planes", "<u8", (NUM_PLANES,)),
        ("castling_us_ooo", "u1"),
        ("castling_us_oo", "u1"),
        ("castling_them_ooo", "u1"),
        ("castling_them_oo", "u1"),
        ("side_to_move", "u1"),  # "side_to_move_or_enpassant"; for input format 1 the side to move
        ("rule50_count", "u1"),
        ("invariance_info", "u1"),
        ("dummy", "u1"),
        ("root_q", "<f4"),
        ("best_q", "<f4"),
        ("root_d", "<f4"),
        ("best_d", "<f4"),
        ("root_m", "<f4"),
        ("best_m", "<f4"),
        ("plies_left", "<f4"),
        ("result_q", "<f4"),
        ("result_d", "<f4"),
        ("played_q", "<f4"),
        ("played_d", "<f4"),
        ("played_m", "<f4"),
        ("orig_q", "<f4"),
        ("orig_d", "<f4"),
        ("orig_m", "<f4"),
        ("visits", "<u4"),
        ("played_idx", "<u2"),
        ("best_idx", "<u2"),
        ("policy_kld", "<f4"),
        ("q_st", "<f4"),
    ]
)
assert RECORD_DTYPE.itemsize == RECORD_SIZE


class Lc0FormatError(ValueError):
    """The input is not a well-formed training file."""


# --------------------------------------------------------------------------- reading files


def parse_records(data: bytes | bytearray | memoryview) -> np.ndarray:
    """A game's decompressed bytes as a structured array.  Does not check the field values."""
    if len(data) == 0 or len(data) % RECORD_SIZE:
        raise Lc0FormatError(f"{len(data)} bytes is not a whole number of {RECORD_SIZE}-byte records")
    return np.frombuffer(data, dtype=RECORD_DTYPE)


def gunzip_game(data: bytes, limit: int = MAX_GAME_BYTES) -> bytes:
    """Decompress one gzip member in memory, refusing anything that inflates beyond ``limit``."""
    d = zlib.decompressobj(wbits=31)
    try:
        out = d.decompress(data, limit + 1)
        if len(out) > limit:
            raise Lc0FormatError("game inflates beyond the size limit")
        if not d.eof:
            out += d.flush()
    except zlib.error as exc:
        raise Lc0FormatError(f"bad gzip data: {exc}") from exc
    if not d.eof or d.unused_data:
        raise Lc0FormatError("truncated gzip member or trailing data")
    if len(out) > limit:
        raise Lc0FormatError("game inflates beyond the size limit")
    return out


def iter_tar_members(fileobj: BinaryIO, max_member: int = MAX_MEMBER_BYTES) -> Iterator[tuple[str, int, "tarfile.ExFileObject"]]:
    """Walk a tar stream (never extracting to disk) and yield ``(name, size, reader)`` for regular files.

    ``reader`` is only valid until the next iteration; call ``reader.read()`` to get the bytes,
    or do nothing to skip the member cheaply.  Directories and other special members are skipped;
    members larger than ``max_member`` are an error.
    """
    with tarfile.open(fileobj=fileobj, mode="r|") as tf:
        for member in tf:
            if not member.isfile():
                continue
            if member.size > max_member:
                raise Lc0FormatError(f"member {member.name!r} has {member.size} bytes, more than {max_member}")
            yield member.name, member.size, tf.extractfile(member)


def iter_games(fileobj: BinaryIO) -> Iterator[tuple[str, bytes]]:
    """``(member name, decompressed game bytes)`` for every game in a tar stream."""
    for name, _, reader in iter_tar_members(fileobj):
        yield name, gunzip_game(reader.read())


# --------------------------------------------------------------------------- the 1858 moves


def policy_moves() -> list[tuple[int, int, int | None]]:
    """Leela's move list as ``(from, to, promotion)`` in the side-to-move frame (python-chess squares).

    ``promotion`` is the python-chess piece type for the 66 promotion entries at the end (queen,
    rook, bishop) and ``chess.KNIGHT`` is *not* used: a knight promotion is the plain entry of its
    pair, which is therefore listed with ``promotion = None`` and resolved by ``move_from_index``.
    """
    moves: list[tuple[int, int, int | None]] = []
    for a in range(64):
        for b in range(64):
            if a == b:
                continue
            df, dr = abs(b % 8 - a % 8), abs(b // 8 - a // 8)
            if df == 0 or dr == 0 or df == dr or (df, dr) in ((1, 2), (2, 1)):
                moves.append((a, b, None))
    assert len(moves) == 1792
    for a in range(48, 56):
        for fb in (a % 8 - 1, a % 8, a % 8 + 1):
            if 0 <= fb < 8:
                for piece in (chess.QUEEN, chess.ROOK, chess.BISHOP):
                    moves.append((a, 56 + fb, piece))
    assert len(moves) == NUM_MOVES
    return moves


POLICY_MOVES = policy_moves()
_POLICY_FROM = np.array([m[0] for m in POLICY_MOVES], dtype=np.int64)
_POLICY_TO = np.array([m[1] for m in POLICY_MOVES], dtype=np.int64)
_POLICY_IS_PROMOTION = np.array([m[2] is not None for m in POLICY_MOVES])
_POLICY_INDEX = {(a, b): i for i, (a, b, p) in enumerate(POLICY_MOVES) if p is None}
_POLICY_PROMO_INDEX = {(a, b, p): i for i, (a, b, p) in enumerate(POLICY_MOVES) if p is not None}


def move_to_index(move: chess.Move, board: chess.Board) -> int:
    """Index of a legal python-chess move (absolute squares) in Leela's list, for ``board``'s side to move.

    Leela writes castling as the king capturing its own rook (e1h1, e1a1 in the side-to-move frame);
    python-chess writes the king's two-square move (e1g1, e1c1) in standard chess, and the same
    king-takes-rook move in Chess960 mode.  This function converts for standard boards.
    """
    a, b = move.from_square, move.to_square
    if not board.chess960 and board.is_castling(move):
        b = chess.square(7 if chess.square_file(b) > chess.square_file(a) else 0, chess.square_rank(a))
    if board.turn == chess.BLACK:
        a, b = a ^ 56, b ^ 56
    if move.promotion in (chess.QUEEN, chess.ROOK, chess.BISHOP):
        return _POLICY_PROMO_INDEX[(a, b, move.promotion)]
    return _POLICY_INDEX[(a, b)]  # includes knight promotions


def move_from_index(index: int, board: chess.Board) -> chess.Move | None:
    """The move with this index for ``board`` (absolute squares), or None if the index is invalid.

    The result is not checked for legality; callers that need that test ``move in board.legal_moves``.
    A king "capturing" its own corner rook is returned as python-chess's two-square castling move.
    """
    if not 0 <= index < NUM_MOVES:
        return None
    a, b, promo = POLICY_MOVES[index]
    if board.turn == chess.BLACK:
        a, b = a ^ 56, b ^ 56
    piece = board.piece_at(a)
    if promo is None and piece is not None:
        if piece.piece_type == chess.PAWN and chess.square_rank(b) in (0, 7):
            promo = chess.KNIGHT
        elif piece.piece_type == chess.KING and not board.chess960 and abs(chess.square_file(b) - chess.square_file(a)) >= 3:
            b = chess.square(6 if chess.square_file(b) > chess.square_file(a) else 2, chess.square_rank(a))
    return chess.Move(a, b, promo)


# --------------------------------------------------------------------------- planes


_REVERSE_BITS = np.array([int(f"{i:08b}"[::-1], 2) for i in range(256)], dtype=np.uint8)


def view_bitboards(planes: np.ndarray) -> np.ndarray:
    """Plane words ``(..., k)`` as python-chess bitboards (``uint64``) in the side-to-move frame.

    Reverses the bits inside every byte (the files run backwards in the stored planes).  The ranks
    are left alone: for Black they are still flipped, which is exactly the frame the features use.
    """
    words = np.ascontiguousarray(planes, dtype="<u8")
    flipped = _REVERSE_BITS[words.view(np.uint8)]
    return flipped.view("<u8").reshape(words.shape)


def planes_to_squares(planes: np.ndarray) -> np.ndarray:
    """Plane words ``(..., k)`` as a boolean array ``(..., k, 64)`` indexed by square in the side-to-move frame."""
    words = np.ascontiguousarray(planes, dtype="<u8")
    bits = np.unpackbits(words.view(np.uint8).reshape(*words.shape, 8), axis=-1, bitorder="big")
    return bits.reshape(*words.shape, 64).astype(bool)


def encode_features(planes: np.ndarray) -> np.ndarray:
    """Feature rows ``(n, 2, 32)`` ``uint16`` (``chessbot.nn.features.encode`` layout) from history-0 planes.

    ``planes`` is ``(n, 104)`` or ``(n, >= 12)``; only the first 12 planes of each row are used.  Equal,
    for every legal position, to ``features.encode(decode_board(record))``.
    """
    n = len(planes)
    a = planes_to_squares(np.asarray(planes)[:, :12])  # (n, 12, 64): our P..K, their P..K, by view square
    us = a.reshape(n, NUM_FEATURES)
    # Their view: their own pieces first, and the ranks flipped (square ^ 56).
    swapped = a[:, [6, 7, 8, 9, 10, 11, 0, 1, 2, 3, 4, 5], :]
    them = swapped.reshape(n, 12, 8, 8)[:, :, ::-1, :].reshape(n, NUM_FEATURES)
    x = np.full((n, 2, MAX_ACTIVE), PAD, dtype=np.uint16)
    for view, active in enumerate((us, them)):
        rows, cols = np.nonzero(active)
        counts = active.sum(axis=1)
        if counts.size and counts.max() > MAX_ACTIVE:
            raise Lc0FormatError("more than 32 pieces on a board")
        starts = np.cumsum(counts) - counts
        x[rows, view, np.arange(len(rows)) - starts[rows]] = cols
    return x


# --------------------------------------------------------------------------- values


def q_to_expected_score(q: np.ndarray | float) -> np.ndarray:
    """Leela's ``q`` (win - loss, from the side to move, in [-1, 1]) as an expected score in [0, 1].

    ``q = W - L`` and a draw counts half, so ``score = W + D / 2 = (q + 1) / 2`` whatever the draw share.
    """
    return (np.asarray(q, dtype=np.float64) + 1.0) / 2.0


def q_to_cp(q: np.ndarray | float, k: float = 400.0, clip: int = TARGET_CLIP) -> np.ndarray:
    """The centipawn target for Leela's ``q``: the score whose ``sigmoid(cp / k)`` equals ``(q + 1) / 2``.

    The training loss compares ``sigmoid(cp / 400)`` with ``sigmoid(target / 400)`` (``scripts/train_nn.py``),
    so the target is the logit of the expected score, ``k * ln(s / (1 - s))``, rounded to a whole
    centipawn and clipped to ``[-clip, clip]`` (the target contract in ``chessbot.nn.features``).  Exactly
    +-1, which Leela writes for a won or lost game, is infinite and lands on the clip.  Returned as
    ``int16``; it is odd in ``q`` (``q_to_cp(-q) == -q_to_cp(q)``) and 0 at ``q = 0``.
    """
    s = q_to_expected_score(q)
    s = np.clip(s, 1e-9, 1.0 - 1e-9)
    cp = k * np.log(s / (1.0 - s))
    return np.clip(np.rint(cp), -clip, clip).astype(np.int16)


# --------------------------------------------------------------------------- validity of a batch


def validate_records(records: np.ndarray) -> np.ndarray:
    """Boolean mask ``(n,)``: True where the record passes every cheap structural check.

    Checks the version and input format, the side to move and the castling bytes, finite values
    in range (``result_q`` a whole -1, 0 or 1, ``best_idx`` a real move), exactly one king per side, no square holding two pieces, and no pawn on the first
    or last rank.
    """
    ok = (records["version"] == VERSION) & (records["input_format"] == INPUT_FORMAT)
    ok &= records["side_to_move"] <= 1
    for name in ("castling_us_ooo", "castling_us_oo", "castling_them_ooo", "castling_them_oo"):
        ok &= records[name] <= 1
    for name in ("root_q", "best_q", "result_q"):
        v = records[name]
        ok &= np.isfinite(v) & (np.abs(v) <= 1.0 + 1e-4)
    ok &= np.abs(records["result_q"] - np.rint(records["result_q"])) < 1e-6  # a game result: -1, 0 or 1
    ok &= records["best_idx"] < NUM_MOVES
    for name in ("root_d", "best_d", "result_d"):
        v = records[name]
        ok &= np.isfinite(v) & (v >= -1e-4) & (v <= 1.0 + 1e-4)
    p = np.ascontiguousarray(records["planes"][:, :12], dtype="<u8")
    union = np.bitwise_or.reduce(p, axis=1)
    ok &= np.bitwise_count(p).sum(axis=1) == np.bitwise_count(union)  # no overlap
    ok &= (np.bitwise_count(p[:, 5]) == 1) & (np.bitwise_count(p[:, 11]) == 1)  # one king each
    edge_ranks = np.uint64(0xFF000000000000FF)
    ok &= ((p[:, 0] | p[:, 6]) & edge_ranks) == 0
    return ok


def in_check(planes_row: np.ndarray) -> bool:
    """Is the side to move in check?  Works in the side-to-move frame, where "us" always moves up the board."""
    bb = [int(v) for v in view_bitboards(np.asarray(planes_row)[:12])]
    board = chess.Board(None)
    ours, theirs = bb[:6], bb[6:]
    board.pawns, board.knights, board.bishops = ours[0] | theirs[0], ours[1] | theirs[1], ours[2] | theirs[2]
    board.rooks, board.queens, board.kings = ours[3] | theirs[3], ours[4] | theirs[4], ours[5] | theirs[5]
    board.occupied_co[chess.WHITE] = ours[0] | ours[1] | ours[2] | ours[3] | ours[4] | ours[5]
    board.occupied_co[chess.BLACK] = theirs[0] | theirs[1] | theirs[2] | theirs[3] | theirs[4] | theirs[5]
    board.occupied = board.occupied_co[chess.WHITE] | board.occupied_co[chess.BLACK]
    board.turn = chess.WHITE
    return board.is_check()


def best_move_is_capture_or_promotion(records: np.ndarray) -> np.ndarray:
    """Boolean ``(n,)``: the record's ``best_idx`` move captures (en passant included) or promotes.

    Uses the planes only (no board object).  An out-of-range ``best_idx`` counts as False here; the
    converter drops those as malformed before calling this.
    """
    idx = records["best_idx"].astype(np.int64)
    valid = idx < NUM_MOVES
    idx = np.where(valid, idx, 0)
    frm, to = _POLICY_FROM[idx], _POLICY_TO[idx]
    a = planes_to_squares(records["planes"][:, :12])  # (n, 12, 64)
    rows = np.arange(len(records))
    their_piece_on_to = a[rows, 6:12, :][rows[:, None], np.arange(6)[None, :], to[:, None]].any(axis=1)
    pawn_on_from = a[rows, 0, frm]
    ep = pawn_on_from & ((frm % 8) != (to % 8)) & ~their_piece_on_to  # a diagonal pawn move to an empty square
    promotion = _POLICY_IS_PROMOTION[idx] | (pawn_on_from & (to // 8 == 7))
    return valid & (their_piece_on_to | ep | promotion)


# --------------------------------------------------------------------------- decoding a record to a board


def _frame_bitboards(planes_row: np.ndarray, history: int) -> list[int]:
    """The 12 piece bitboards of one history position, ours first, in the side-to-move frame."""
    words = np.asarray(planes_row)[history * PLANES_PER_POSITION : history * PLANES_PER_POSITION + 12]
    return [int(v) for v in view_bitboards(words)]


def absolute_bitboards(planes_row: np.ndarray, history: int, black_to_move: bool) -> list[int]:
    """The 12 bitboards of one history position as real squares: ours first, ranks flipped back for Black."""
    bb = _frame_bitboards(planes_row, history)
    return [chess.flip_vertical(v) for v in bb] if black_to_move else bb


def derive_en_passant(planes_row: np.ndarray, black_to_move: bool) -> int | None:
    """The en-passant target square (absolute), or None, from history 0 and 1.

    The side that just moved ("them") made a double pawn step exactly when one of their pawns left a
    square on its starting rank and another stands two ranks ahead of it on the same file.  A record
    whose history 1 is empty (the first of a game) has no en-passant square.
    """
    now = _frame_bitboards(planes_row, 0)[6]
    before = _frame_bitboards(planes_row, 1)[6]
    left, arrived = before & ~now, now & ~before
    if chess.popcount(left) != 1 or chess.popcount(arrived) != 1:
        return None
    src, dst = chess.lsb(left), chess.msb(arrived)
    # In the side-to-move frame their pawns move down the board: start on rank index 6, land on 4.
    if chess.square_rank(src) != 6 or dst != src - 16:
        return None
    ep = src - 8
    return ep ^ 56 if black_to_move else ep


def _castling_rights(board: chess.Board, record, chess960: bool) -> int:
    """Rook squares of the castling rights the record holds.

    Standard chess: the corner rooks.  Chess960: the outermost rook of that colour on its back rank,
    on the queen side (files below the king) or the king side (files above it).

    The record only says that a right is held, not which rook holds it.  In Chess960 a second rook
    can later arrive further out on the back rank, and then "outermost" names the wrong rook (one
    link in 271,000 of the sampled games, see ``results/lc0-data/verification.json``).  This does
    not touch the features, which ignore castling.
    """
    black = board.turn == chess.BLACK
    flags = (
        (board.turn, record["castling_us_ooo"], True),
        (board.turn, record["castling_us_oo"], False),
        (not board.turn, record["castling_them_ooo"], True),
        (not board.turn, record["castling_them_oo"], False),
    )
    rights = 0
    for color, flag, queen_side in flags:
        if not flag:
            continue
        rank_mask = chess.BB_RANK_8 if color == chess.BLACK else chess.BB_RANK_1
        if not chess960:
            rights |= (chess.BB_FILE_A if queen_side else chess.BB_FILE_H) & rank_mask
            continue
        king = board.king(color)
        rooks = board.rooks & board.occupied_co[color] & rank_mask
        if king is None or chess.square_rank(king) != (7 if color == chess.BLACK else 0):
            continue  # a right without a king on the back rank cannot be held; leave it out
        side = [sq for sq in chess.scan_forward(rooks) if (chess.square_file(sq) < chess.square_file(king)) == queen_side]
        if side:
            rights |= chess.BB_SQUARES[min(side) if queen_side else max(side)]
    del black
    return rights


def decode_board(record, chess960: bool = False) -> chess.Board:
    """A ``chess.Board`` for one record (a numpy structured scalar of ``RECORD_DTYPE``).

    Pieces, side to move, castling rights, en-passant square (derived), the fifty-move counter.
    The full-move number is not stored and is left at 1.  ``chess960`` selects the castling
    convention for games that did not start from the standard position.
    """
    black = bool(record["side_to_move"])
    planes = record["planes"]
    bb = absolute_bitboards(planes, 0, black)
    board = chess.Board(None, chess960=chess960)
    us = chess.BLACK if black else chess.WHITE
    them = not us
    ours, theirs = bb[:6], bb[6:]
    board.pawns, board.knights, board.bishops = ours[0] | theirs[0], ours[1] | theirs[1], ours[2] | theirs[2]
    board.rooks, board.queens, board.kings = ours[3] | theirs[3], ours[4] | theirs[4], ours[5] | theirs[5]
    board.occupied_co[us] = ours[0] | ours[1] | ours[2] | ours[3] | ours[4] | ours[5]
    board.occupied_co[them] = theirs[0] | theirs[1] | theirs[2] | theirs[3] | theirs[4] | theirs[5]
    board.occupied = board.occupied_co[chess.WHITE] | board.occupied_co[chess.BLACK]
    board.turn = us
    board.castling_rights = _castling_rights(board, record, chess960)
    board.ep_square = derive_en_passant(planes, black)
    board.halfmove_clock = int(record["rule50_count"])
    return board


def starts_from_standard_position(record) -> bool:
    """Is this record (the first of a game) the standard starting position, with all four castling rights?"""
    return bool(
        record["side_to_move"] == 0
        and all(record[k] == 1 for k in ("castling_us_ooo", "castling_us_oo", "castling_them_ooo", "castling_them_oo"))
        and np.array_equal(record["planes"][:12], STANDARD_START_PLANES)
    )


def _standard_start_planes() -> np.ndarray:
    """The 12 history-0 planes of the standard start, built from python-chess by the documented bit order."""
    board = chess.Board()
    out = []
    for color in (chess.WHITE, chess.BLACK):
        for piece_type in range(1, 7):
            out.append(_to_plane(board.pieces_mask(piece_type, color)))
    return np.array(out, dtype="<u8")


def _to_plane(chess_bitboard: int) -> int:
    """A python-chess bitboard as a stored plane word (bits reversed inside every byte)."""
    return int(view_bitboards(np.array([chess_bitboard], dtype="<u8"))[0])


STANDARD_START_PLANES = _standard_start_planes()


# --------------------------------------------------------------------------- proof of the decoding


@dataclass
class GameCheck:
    """What ``verify_game`` found in one game.  All counts are over records."""

    records: int = 0
    starts_at_standard_position: bool = False
    chess960_game: bool = False  # the first position is not the standard one: checked with Chess960 castling rules
    chain_links: int = 0  # consecutive pairs examined
    chain_ok: int = 0  # the position follows from the previous by exactly one legal move, the one played
    chain_ambiguous: int = 0  # more than one legal move leads to the position
    chain_unreachable: int = 0  # no legal move leads to it
    played_move_mismatch: int = 0  # the decoded played_idx is not the move found
    played_move_illegal: int = 0
    castling_mismatch: int = 0
    rule50_mismatch: int = 0
    policy_set_mismatch: int = 0  # records whose probabilities >= 0 are not exactly the legal moves
    history_checked: int = 0  # (record, h) pairs with h plies of history that exist in the game
    history_mismatch: int = 0
    history_empty_before_start: int = 0  # (record, h) pairs asking for plies before the game began, all-zero planes
    history_other_before_start: int = 0
    repetition_plane_checked: int = 0
    repetition_plane_mismatch: int = 0
    en_passant_derived: int = 0  # records where an en-passant square was derived
    en_passant_legal: int = 0  # ... and the capture is legal (python-chess keeps it in the position key)
    value_flip_checked: int = 0
    value_flip_failed: int = 0
    side_to_move_failed: int = 0  # side to move byte differs from the chain's alternation
    final_result_checked: int = 0  # games ending in mate or stalemate
    final_result_failed: int = 0
    failures: list[str] = field(default_factory=list)

    def add(self, other: "GameCheck") -> None:
        for name, value in other.__dict__.items():
            if name == "failures":
                self.failures.extend(value[: max(0, 20 - len(self.failures))])
            elif isinstance(value, bool):
                setattr(self, name, getattr(self, name) + int(value))  # becomes a count over games
            else:
                setattr(self, name, getattr(self, name) + value)


def verify_game(records: np.ndarray) -> GameCheck:
    """Prove the decoding on one game (``records`` from ``parse_records``).

    * the first position is the standard start;
    * every position follows from the previous by exactly one legal move (python-chess), which is
      also the move named by the previous record's ``played_idx``;
    * castling rights, the fifty-move counter and the side to move agree with the chain;
    * history planes 1..7 equal the earlier positions of the game (empty before the game began);
    * the repetition plane equals "this position occurred before in the game";
    * the probabilities are ``>= 0`` on exactly the legal moves (so the 1858-move list is right);
    * ``result_q`` flips sign from one record to the next in a decisive game, and a game that ends
      in mate or stalemate has that result.
    """
    n = len(records)
    c = GameCheck(records=n)
    standard = starts_from_standard_position(records[0])
    boards = [decode_board(records[i], chess960=not standard) for i in range(n)]
    c.starts_at_standard_position = standard and boards[0]._transposition_key() == chess.Board()._transposition_key()
    c.chess960_game = not standard

    def fail(i: int, what: str) -> None:
        if len(c.failures) < 20:
            c.failures.append(f"record {i}: {what}")

    seen: dict = {}
    for i in range(n):
        rec, board = records[i], boards[i]
        # Probabilities >= 0 are exactly the legal moves.
        legal_idx = {move_to_index(m, board) for m in board.legal_moves}
        probs = rec["probabilities"]
        if set(np.nonzero(probs >= 0)[0].tolist()) != legal_idx:
            c.policy_set_mismatch += 1
            fail(i, "probabilities >= 0 differ from the legal moves")
        # Repetition plane (history 0): has this position occurred earlier in the game?
        key = board._transposition_key()
        c.repetition_plane_checked += 1
        if int(rec["planes"][12] != 0) != int(key in seen):
            c.repetition_plane_mismatch += 1
        seen[key] = seen.get(key, 0) + 1
        if board.ep_square is not None:
            c.en_passant_derived += 1
            if board.has_legal_en_passant():
                c.en_passant_legal += 1
        # History planes against the chain.
        black = bool(rec["side_to_move"])
        cur = absolute_bitboards(rec["planes"], 0, black)
        for h in range(1, HISTORY):
            planes_h = [int(v) for v in view_bitboards(rec["planes"][h * PLANES_PER_POSITION : h * PLANES_PER_POSITION + 12])]
            if i - h >= 0:
                earlier = boards[i - h]
                us = chess.BLACK if black else chess.WHITE
                expected = [earlier.pieces_mask(pt, us) for pt in range(1, 7)] + [earlier.pieces_mask(pt, not us) for pt in range(1, 7)]
                if black:
                    expected = [chess.flip_vertical(v) for v in expected]
                c.history_checked += 1
                if planes_h != expected:
                    c.history_mismatch += 1
                    fail(i, f"history {h} differs from the position {h} plies earlier")
            else:
                if not any(planes_h) and not rec["planes"][h * PLANES_PER_POSITION + 12]:
                    c.history_empty_before_start += 1
                else:
                    c.history_other_before_start += 1
        # Chain.
        if i == 0:
            continue
        prev = boards[i - 1]
        c.chain_links += 1
        if int(rec["side_to_move"]) != int(prev.turn == chess.WHITE):
            c.side_to_move_failed += 1
        matches = []
        scratch = prev.copy(stack=False)
        for move in list(scratch.legal_moves):
            scratch.push(move)
            if scratch._transposition_key() == key:
                matches.append((move, scratch.castling_rights, scratch.halfmove_clock))
            scratch.pop()
        if not matches:
            c.chain_unreachable += 1
            fail(i, "no legal move from the previous position leads here")
            continue
        if len(matches) > 1:
            c.chain_ambiguous += 1
            fail(i, f"{len(matches)} legal moves lead here")
            continue
        move, rights, clock = matches[0]
        c.chain_ok += 1
        played = move_from_index(int(records[i - 1]["played_idx"]), prev)
        if played is None or played not in prev.legal_moves:
            c.played_move_illegal += 1
            fail(i - 1, f"played_idx {int(records[i - 1]['played_idx'])} is not a legal move")
        elif played != move:
            c.played_move_mismatch += 1
            fail(i - 1, f"played_idx names {played.uci()}, the chain says {move.uci()}")
        if rights != board.castling_rights:
            c.castling_mismatch += 1
            fail(i, "castling rights differ from the chain")
        if clock != board.halfmove_clock:
            c.rule50_mismatch += 1
            fail(i, "fifty-move counter differs from the chain")
        # Values: result_q flips with the side to move (decisive games).
        a, b = float(records[i - 1]["result_q"]), float(rec["result_q"])
        c.value_flip_checked += 1
        if abs(a + b) > 1e-6:
            c.value_flip_failed += 1
            fail(i, f"result_q {b} does not flip {a}")
    # The game's end: apply the last played move and look at the final position.
    last = records[n - 1]
    final = boards[n - 1].copy(stack=False)
    move = move_from_index(int(last["played_idx"]), final)
    if move is not None and move in final.legal_moves:
        final.push(move)
        mover_q = float(last["result_q"])  # the side that made the last move is the side to move of the last record
        if final.is_checkmate():
            c.final_result_checked += 1
            if mover_q != 1.0:
                c.final_result_failed += 1
                fail(n - 1, "game ends in mate but result_q is not a win for the mover")
        elif final.is_stalemate() or final.is_insufficient_material():
            c.final_result_checked += 1
            if mover_q != 0.0 or float(last["result_d"]) != 1.0:
                c.final_result_failed += 1
                fail(n - 1, "game ends in a draw by position but the result is not a draw")
    else:
        c.played_move_illegal += 1
        fail(n - 1, "last played_idx is not a legal move")
    return c
