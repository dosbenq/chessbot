"""Make a small, made-up puzzle file in the Lichess CSV format, for the Themes tab until the real one is built.

    uv run python scripts/make_theme_sample.py --out /tmp/theme_sample.csv
    uv run python scripts/build_puzzles.py /tmp/theme_sample.csv --out site/data/puzzles \\
        --min-popularity 0 --min-plays 0 --theme-per-band 12 --sample-note "$(uv run python scripts/make_theme_sample.py --note)"

The Lichess puzzle database (https://database.lichess.org/#puzzles, CC0) cannot be downloaded where this was
written, so this script *generates* puzzles instead, with python-chess alone and no engine: it plays random
games and random endgames and keeps the positions where the side to move has a single clear tactic that it
can check by search (a mate in one, two or three, a back-rank mate, a free piece, a knight fork with check, a
promotion). Each row carries the themes it was checked for, plus the usual ``endgame`` / piece-type themes,
and an *estimated* rating (``RatingDeviation`` is 500 to say so). Popularity and plays are 0. Nothing here
comes from the Lichess database, and nothing here is used when the engine chooses a move.

The same ``--seed`` gives the same file.
"""

from __future__ import annotations

import argparse
import csv
import random
import sys
from pathlib import Path

import chess

NOTE = ("Sample data: these puzzles were generated for this repository (not taken from the Lichess database), "
        "and their ratings are estimates.")
VALUE = {chess.PAWN: 1, chess.KNIGHT: 3, chess.BISHOP: 3, chess.ROOK: 5, chess.QUEEN: 9}
FIELDS = ["PuzzleId", "FEN", "Moves", "Rating", "RatingDeviation", "Popularity", "NbPlays", "Themes", "GameUrl",
          "OpeningTags"]


def mates_in_one(board: chess.Board) -> list[chess.Move]:
    found = []
    for move in list(board.legal_moves):
        board.push(move)
        if board.is_checkmate():
            found.append(move)
        board.pop()
    return found


def mating_moves(board: chess.Board, plies: int) -> list[chess.Move]:
    """Moves of the side to move that force mate within ``plies`` of its own moves (1, 2 or 3)."""
    if plies == 1:
        return mates_in_one(board)
    found = []
    for move in list(board.legal_moves):
        board.push(move)
        replies = list(board.legal_moves)
        ok = bool(replies) and not board.is_checkmate()
        if ok:
            for reply in replies:
                board.push(reply)
                good = bool(mating_moves(board, plies - 1))
                board.pop()
                if not good:
                    ok = False
                    break
        board.pop()
        if ok:
            found.append(move)
    return found


def mate_line(board: chess.Board, first: chess.Move, plies: int) -> list[chess.Move]:
    """The line after ``first``: the longest defence (the reply that delays the mate most), then the mates."""
    line = [first]
    board = board.copy()
    board.push(first)
    for left in range(plies - 1, 0, -1):
        best = None
        for reply in sorted(board.legal_moves, key=lambda m: m.uci()):
            board.push(reply)
            depth = 1 if mates_in_one(board) else (2 if left > 1 and mating_moves(board, 2) else 9)
            board.pop()
            if best is None or depth > best[0]:
                best = (depth, reply)
        line.append(best[1])
        board.push(best[1])
        mover = mating_moves(board, left)
        line.append(sorted(mover, key=lambda m: m.uci())[0])
        board.push(line[-1])
    return line


def back_rank(board: chess.Board, move: chess.Move) -> bool:
    """A mate by a rook or queen along the back rank, the king boxed in by its own men."""
    piece = board.piece_at(move.from_square)
    board = board.copy()
    board.push(move)
    king = board.king(board.turn)
    if piece.piece_type not in (chess.ROOK, chess.QUEEN) or chess.square_rank(king) not in (0, 7):
        return False
    if chess.square_rank(move.to_square) != chess.square_rank(king):
        return False
    step = 1 if board.turn == chess.WHITE else -1
    own = 0
    for df in (-1, 0, 1):
        f = chess.square_file(king) + df
        r = chess.square_rank(king) + step
        if 0 <= f < 8 and 0 <= r < 8 and board.color_at(chess.square(f, r)) == board.turn:
            own += 1
    return own >= 2


def free_piece(board: chess.Board, last: chess.Move) -> chess.Move | None:
    """The one capture of an undefended piece worth 3 or more that the opponent has just left, if clear."""
    if board.is_check():
        return None
    good = []
    for move in board.legal_moves:
        target = board.piece_at(move.to_square)
        if target is None or VALUE.get(target.piece_type, 0) < 3 or move.to_square != last.to_square:
            continue
        board.push(move)
        safe = not board.is_attacked_by(board.turn, move.to_square)
        board.pop()
        if safe:
            good.append(move)
    return good[0] if len(good) == 1 else None


def knight_fork(board: chess.Board) -> chess.Move | None:
    """A safe knight check that also attacks a rook or queen: the opponent cannot save both."""
    found = []
    for move in board.legal_moves:
        piece = board.piece_at(move.from_square)
        if piece.piece_type != chess.KNIGHT or board.piece_at(move.to_square) is not None:
            continue
        board.push(move)
        if board.is_check() and not board.is_attacked_by(board.turn, move.to_square):
            prey = [s for s in board.attacks(move.to_square)
                    if (p := board.piece_at(s)) and p.color == board.turn and p.piece_type in (chess.ROOK, chess.QUEEN)]
            if prey and all(not board.is_attacked_by(board.turn, move.to_square) for _ in [0]):
                found.append((move, prey[0]))
        board.pop()
    return found[0][0] if len(found) == 1 else None


def promotion(board: chess.Board) -> chess.Move | None:
    """The one safe promotion to a queen when nothing else in the position is as urgent."""
    if board.is_check():
        return None
    found = []
    for move in board.legal_moves:
        if move.promotion == chess.QUEEN:
            board.push(move)
            safe = not board.is_attacked_by(board.turn, move.to_square)
            board.pop()
            if safe:
                found.append(move)
    return found[0] if len(found) == 1 else None


def phase_themes(board: chess.Board) -> list[str]:
    """``endgame`` and the endgame kind, or ``middlegame`` (the rule of thumb: at most four pieces besides pawns)."""
    kinds = {p.piece_type for p in board.piece_map().values() if p.piece_type not in (chess.PAWN, chess.KING)}
    count = sum(1 for p in board.piece_map().values() if p.piece_type not in (chess.PAWN, chess.KING))
    if count > 4:
        return ["middlegame"]
    names = {frozenset(): "pawnEndgame", frozenset({chess.ROOK}): "rookEndgame",
             frozenset({chess.BISHOP}): "bishopEndgame", frozenset({chess.KNIGHT}): "knightEndgame",
             frozenset({chess.QUEEN}): "queenEndgame", frozenset({chess.QUEEN, chess.ROOK}): "queenRookEndgame"}
    return ["endgame", *([names[frozenset(kinds)]] if frozenset(kinds) in names else [])]


def random_endgame(rng: random.Random) -> chess.Board | None:
    """A legal position with a king each and a few random pieces, the opponent to move."""
    board = chess.Board(None)
    squares = rng.sample(range(64), 8)
    board.set_piece_at(squares[0], chess.Piece(chess.KING, chess.WHITE))
    board.set_piece_at(squares[1], chess.Piece(chess.KING, chess.BLACK))
    kinds = rng.choice([[chess.ROOK], [chess.QUEEN], [chess.ROOK, chess.ROOK], [chess.QUEEN, chess.PAWN],
                        [chess.ROOK, chess.PAWN, chess.PAWN], [chess.QUEEN, chess.ROOK], [chess.BISHOP, chess.ROOK],
                        [chess.PAWN, chess.PAWN]])
    for sq, kind in zip(squares[2:], kinds):
        if kind == chess.PAWN and chess.square_rank(sq) in (0, 7):
            sq = chess.square(chess.square_file(sq), rng.choice([5, 6]))
            if board.piece_at(sq):
                return None
        board.set_piece_at(sq, chess.Piece(kind, chess.WHITE))
    extra = rng.choice([[], [chess.PAWN], [chess.PAWN, chess.PAWN], [chess.ROOK], [chess.KNIGHT]])
    for sq, kind in zip(squares[len(kinds) + 2:], extra):
        if kind == chess.PAWN and chess.square_rank(sq) in (0, 7):
            continue
        board.set_piece_at(sq, chess.Piece(kind, chess.BLACK))
    board.turn = chess.BLACK
    board.castling_rights = 0
    return board if board.is_valid() and not board.is_game_over() else None


def candidates(rng: random.Random):
    """Endless (before, setup, after) positions: ``before`` and ``setup`` are the opponent's, ``after`` the solver's."""
    while True:
        if rng.random() < 0.55:
            board = chess.Board()
            for _ in range(rng.randrange(14, 90)):
                moves = list(board.legal_moves)
                if not moves or board.is_game_over():
                    break
                before = board.copy()
                move = rng.choice(moves)
                board.push(move)
                yield before, move, board.copy()
        else:
            before = random_endgame(rng)
            if before is None:
                continue
            for move in rng.sample(list(before.legal_moves), min(6, before.legal_moves.count())):
                after = before.copy()
                after.push(move)
                yield before, move, after


def rating(base: int, board: chess.Board, rng: random.Random) -> int:
    """An estimate: the theme's base, a little more for every piece on the board, a spread of up to 150."""
    return int(round((base + 22 * (len(board.piece_map()) - 3) + rng.randrange(0, 150)) / 10) * 10)


def generate(seed: int, per_theme: int, max_candidates: int):
    rng = random.Random(seed)
    counts: dict[str, int] = {}
    rows = []
    seen = set()
    n = 0

    def add(kind, before, setup, after, line, themes, base):
        if counts.get(kind, 0) >= per_theme or before.fen() in seen:
            return
        seen.add(before.fen())
        counts[kind] = counts.get(kind, 0) + 1
        moves = [setup.uci(), *(m.uci() for m in line)]
        length = "oneMove" if len(moves) == 2 else "short" if len(moves) <= 4 else "long"
        rows.append({
            "PuzzleId": f"g{len(rows):04d}", "FEN": before.fen(), "Moves": " ".join(moves),
            "Rating": rating(base, after, rng), "RatingDeviation": 500, "Popularity": 0, "NbPlays": 0,
            "Themes": " ".join([*themes, *phase_themes(after), "advantage" if kind != "mateIn1" else "crushing", length]),
            "GameUrl": "", "OpeningTags": ""})

    for before, setup, after in candidates(rng):
        n += 1
        if n > max_candidates or all(counts.get(k, 0) >= per_theme for k in
                                     ("mateIn1", "mateIn2", "mateIn3", "backRankMate", "hangingPiece", "fork", "promotion")):
            break
        if after.is_game_over() or len(after.piece_map()) > 14 and rng.random() < 0.7:
            continue
        mates = mates_in_one(after)
        if len(mates) == 1:
            if back_rank(after, mates[0]):
                add("backRankMate", before, setup, after, mate_line(after, mates[0], 1), ["mate", "mateIn1", "backRankMate"], 800)
            else:
                add("mateIn1", before, setup, after, mate_line(after, mates[0], 1), ["mate", "mateIn1"], 700)
            continue
        if mates:
            continue
        if len(after.piece_map()) <= 7 and counts.get("mateIn2", 0) < per_theme:
            two = mating_moves(after, 2)
            if len(two) == 1:
                add("mateIn2", before, setup, after, mate_line(after, two[0], 2), ["mate", "mateIn2"], 1000)
                continue
            if not two and len(after.piece_map()) <= 5 and counts.get("mateIn3", 0) < per_theme:
                three = mating_moves(after, 3)
                if len(three) == 1:
                    add("mateIn3", before, setup, after, mate_line(after, three[0], 3), ["mate", "mateIn3"], 1400)
                    continue
        grab = free_piece(after, setup)
        if grab:
            reply = [grab]
            add("hangingPiece", before, setup, after, reply, ["hangingPiece"], 750)
            continue
        fork = knight_fork(after)
        if fork:
            add_fork(add, before, setup, after, fork)
            continue
        promo = promotion(after)
        if promo:
            add("promotion", before, setup, after, [promo], ["promotion", "advancedPawn"], 800)
    return rows


def add_fork(add, before, setup, after, fork):
    """The fork's line: the knight move, the opponent's first legal reply, and the capture of the rook or queen."""
    board = after.copy()
    board.push(fork)
    reply = sorted(board.legal_moves, key=lambda m: m.uci())[0]
    board.push(reply)
    prey = [m for m in board.legal_moves if m.from_square == fork.to_square and board.piece_at(m.to_square)
            and board.piece_at(m.to_square).piece_type in (chess.ROOK, chess.QUEEN)]
    if prey:
        add("fork", before, setup, after, [fork, reply, prey[0]], ["fork"], 1100)


def composed(path: Path) -> list[dict]:
    """The hand-composed puzzles of the page's sample file (forks, skewers, mates, ...) as rows of the same format."""
    import json

    out = []
    for puzzles in json.loads(path.read_text(encoding="utf-8"))["lichess"].values():
        for p in puzzles:
            out.append({"PuzzleId": p["id"], "FEN": p["fen"], "Moves": " ".join(p["moves"]), "Rating": p["rating"],
                        "RatingDeviation": 500, "Popularity": 0, "NbPlays": 0, "Themes": " ".join(p["themes"]),
                        "GameUrl": "", "OpeningTags": ""})
    return out


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--out", type=Path, help="the CSV to write")
    ap.add_argument("--seed", type=int, default=323)
    ap.add_argument("--per-theme", type=int, default=60, help="stop collecting a kind of puzzle at this many")
    ap.add_argument("--max-candidates", type=int, default=400_000)
    ap.add_argument("--include", type=Path, help="also add the composed puzzles of site/data/puzzles-sample.json")
    ap.add_argument("--note", action="store_true", help="print the sample note and exit")
    args = ap.parse_args(argv)
    if args.note:
        print(NOTE)
        return 0
    if not args.out:
        ap.error("--out is required")
    rows = generate(args.seed, args.per_theme, args.max_candidates)
    if args.include:
        rows += composed(args.include)
    with args.out.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, FIELDS)
        writer.writeheader()
        writer.writerows(rows)
    kinds: dict[str, int] = {}
    for row in rows:
        kinds[row["Themes"].split()[1] if row["Themes"].split()[0] == "mate" else row["Themes"].split()[0]] = \
            kinds.get(row["Themes"].split()[1] if row["Themes"].split()[0] == "mate" else row["Themes"].split()[0], 0) + 1
    print(f"{len(rows)} puzzles: {kinds}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
