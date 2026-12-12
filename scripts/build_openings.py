"""Build the deterministic opening test set from the arena's existing lines."""

from __future__ import annotations

import argparse
import random
import sys
from collections import defaultdict
from pathlib import Path

import chess

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from chessbot.arena.openings import get_openings  # noqa: E402

OUTPUT = ROOT / "chessbot" / "arena" / "data" / "openings.txt"
SEED = 58
COUNT = 5_120
PIECE_VALUES = {
    chess.PAWN: 100,
    chess.KNIGHT: 320,
    chess.BISHOP: 330,
    chess.ROOK: 500,
    chess.QUEEN: 900,
    chess.KING: 0,
}
CENTER = chess.BB_D4 | chess.BB_E4 | chess.BB_D5 | chess.BB_E5
HOME_MINORS = (chess.B1, chess.C1, chess.F1, chess.G1)


def position_key(board: chess.Board) -> tuple[str, ...]:
    """Identify a position by pieces, turn, castling rights and legal en passant."""
    return tuple(board.fen(en_passant="legal").split()[:4])


def replay(line: tuple[str, ...]) -> chess.Board:
    board = chess.Board()
    for move in line:
        board.push_uci(move)
    return board


def exchange_gain(board: chess.Board, move: chess.Move) -> int:
    """Material gained in an optional sequence of legal captures on one square."""
    target = move.to_square
    victim = board.piece_type_at(target) or chess.PAWN  # En passant has an empty target.
    gain = PIECE_VALUES[victim]
    if move.promotion:
        gain += PIECE_VALUES[move.promotion] - PIECE_VALUES[chess.PAWN]
    board.push(move)
    reply = best_capture(board, chess.BB_SQUARES[target])
    board.pop()
    return gain - reply


def best_capture(board: chess.Board, targets: chess.Bitboard = chess.BB_ALL) -> int:
    gains = (exchange_gain(board, move) for move in board.generate_legal_captures(to_mask=targets))
    return max(0, max(gains, default=0))


def opening_features(board: chess.Board, color: chess.Color) -> int:
    home_minors = HOME_MINORS if color == chess.WHITE else tuple(map(chess.square_mirror, HOME_MINORS))
    undeveloped = sum(
        board.color_at(square) == color and board.piece_type_at(square) in (chess.KNIGHT, chess.BISHOP)
        for square in home_minors
    )
    centered_pawns = chess.popcount(board.pieces_mask(chess.PAWN, color) & CENTER)
    controlled = sum(bool(board.attackers_mask(color, square)) for square in chess.scan_forward(CENTER))
    king = board.king(color)
    castled = king in ((chess.C1, chess.G1) if color == chess.WHITE else (chess.C8, chess.G8))
    return 12 * (4 - undeveloped) + 12 * centered_pawns + 6 * controlled + 18 * castled


def balanced(board: chess.Board) -> bool:
    """Keep scores within a pawn, before and after an immediate exchange."""
    if board.is_check() or board.is_game_over():
        return False
    material = sum(
        value * (len(board.pieces(piece, chess.WHITE)) - len(board.pieces(piece, chess.BLACK)))
        for piece, value in PIECE_VALUES.items()
    )
    positional = opening_features(board, chess.WHITE) - opening_features(board, chess.BLACK)
    if abs(material) > 100 or abs(material + positional) > 100:
        return False
    gain = best_capture(board)
    if board.turn == chess.BLACK:
        gain = -gain
    return abs(material + gain) <= 100 and abs(material + positional + gain) <= 100


def development_weight(board: chess.Board, move: chess.Move) -> int:
    """Give plausible early moves weight, with zero for excluded moves."""
    if board.is_castling(move):
        return 12
    if board.is_capture(move):
        return 6 if exchange_gain(board, move) >= -10 else 0

    color = board.turn
    source = move.from_square
    target = move.to_square
    piece = board.piece_type_at(source)
    home = 0 if color == chess.WHITE else 7
    file = chess.square_file(target)
    rank = abs(chess.square_rank(target) - home)
    source_rank = abs(chess.square_rank(source) - home)

    if piece == chess.PAWN:
        if file in (3, 4) and rank <= 4:
            return 4 if rank == 2 else 8
        if file in (2, 5) and rank in (2, 3):
            return 3
        if file in (1, 6) and rank == 2:
            return 3
        if file in (0, 7) and rank == 2:
            return 1
    if piece in (chess.KNIGHT, chess.BISHOP):
        if source_rank == 0 and 0 < file < 7 and rank > 0:
            return 8 if file in (2, 3, 4, 5) else 5
        if board.attackers_mask(not color, source) and not board.attackers_mask(not color, target):
            return 4
    if piece == chess.QUEEN and source_rank == 0 and rank == 1 and file in (2, 3, 4):
        return 2
    if piece == chess.ROOK and rank == 0 and file in (2, 3, 4):
        return 2
    return 0


def extend(prefix: tuple[str, ...], depth: int, rng: random.Random) -> chess.Board | None:
    board = replay(prefix)
    for _ in range(len(prefix), depth):
        # Sort legal moves so enumeration order has no effect on reproducibility.
        moves = sorted(board.legal_moves, key=chess.Move.uci)
        weights = [development_weight(board, move) for move in moves]
        if not any(weights):
            if not moves or not board.is_check():
                return None
            # A position in check may require a move outside the development rules.
            weights = [1] * len(moves)
        board.push(rng.choices(moves, weights=weights)[0])
    return board


def generate(seed: int) -> list[tuple[str, ...]]:
    """Take one new start per four-ply prefix in round-robin order."""
    original = get_openings()
    seen = {position_key(replay(line)) for line in original}
    by_prefix: dict[tuple[str, ...], set[tuple[str, ...]]] = defaultdict(set)
    for line in original:
        for depth in range(4, min(len(line), 8) + 1):
            by_prefix[line[:4]].add(line[:depth])
    groups = [sorted(prefixes) for _, prefixes in sorted(by_prefix.items())]
    rng = random.Random(seed)
    rng.shuffle(groups)

    openings: list[tuple[str, ...]] = []
    for index in range(COUNT):
        prefixes = groups[index % len(groups)]
        for _ in range(500):
            depth = rng.randint(6, 12)
            prefix = rng.choice([line for line in prefixes if len(line) < depth])
            board = extend(prefix, depth, rng)
            if board is None:
                continue
            key = position_key(board)
            if key not in seen and balanced(board):
                seen.add(key)
                openings.append(tuple(move.uci() for move in board.move_stack))
                break
        else:
            raise RuntimeError(f"could not generate enough openings starting with {prefixes[0]}")
    return openings


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--seed", type=int, default=SEED)
    parser.add_argument("--output", type=Path, default=OUTPUT)
    args = parser.parse_args()
    openings = generate(args.seed)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text("".join(" ".join(line) + "\n" for line in openings), encoding="ascii", newline="\n")
    print(f"wrote {len(openings)} openings to {args.output}")


if __name__ == "__main__":
    main()
