"""Positions with proven answers, and the seeded generator that finds them.

Nothing here is written from memory.  The generator produces *candidate*
positions from fixed random seeds (random playouts from the start position,
sparse random piece placements, and a constructed en passant set-up); the
oracle then classifies every candidate, and only the oracle's verdict is
stored.  ``data/*.json`` is the generator's output; re-run it with::

    uv run python -m tests.engine_conformance.positions --regenerate

and the files must come out byte-for-byte identical (a test checks a sample
of the stored verdicts against the oracle, so the data cannot rot).

Three data sets, one per kind of claim:

``mates.json``
    Positions where the side to move has a forced mate.  For each: the
    shortest length in plies, EVERY first move that achieves it, and the
    length of every other first move that also forces a (slower) mate.
``helpmates.json``
    Positions where some legal moves allow the opponent a mate in one and
    others do not, and the side to move has no mate in one itself.
``stalemates.json``
    Positions with overwhelming material where some legal moves stalemate the
    opponent, and at least one non-stalemating move after which the opponent has no
    capture and no promotion reply (so the material edge cannot be erased
    by the reply; it does not prove anything about evaluation quality).
"""

from __future__ import annotations

import argparse
import json
import multiprocessing
import random
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path

import chess

from . import oracle

DATA_DIR = Path(__file__).resolve().parent / "data"
GENERATOR_SEED = 22
#: Positions with a larger halfmove clock are never stored: a search that
#: (correctly) knows the fifty-move rule could otherwise see a draw where the
#: oracle, which ignores it, sees a mate.
MAX_HALFMOVE_CLOCK = 20


# --------------------------------------------------------------------------- data classes


@dataclass(frozen=True)
class MatePosition:
    id: str
    fen: str
    mate_plies: int  # 1, 3 or 5
    best_moves: frozenset[str]  # every first move that forces the SHORTEST mate
    mate_moves: dict[str, int]  # every first move that forces any mate within the horizon -> its plies
    tags: tuple[str, ...]

    def board(self) -> chess.Board:
        return chess.Board(self.fen)

    @property
    def slower_mates(self) -> dict[str, int]:
        return {m: p for m, p in self.mate_moves.items() if p > self.mate_plies}


@dataclass(frozen=True)
class HelpmatePosition:
    id: str
    fen: str
    unsafe_moves: frozenset[str]  # legal moves after which the opponent has a mate in one
    safe_moves: frozenset[str]  # legal moves after which they do not

    def board(self) -> chess.Board:
        return chess.Board(self.fen)


@dataclass(frozen=True)
class StalematePosition:
    id: str
    fen: str
    stalemating_moves: frozenset[str]
    safe_wins: frozenset[str]  # non-stalemating moves after which the opponent cannot capture anything

    def board(self) -> chess.Board:
        return chess.Board(self.fen)


def key_of(fen: str) -> str:
    """Position identity: board, side, castling, en passant (not the clocks)."""
    return " ".join(fen.split()[:4])


# --------------------------------------------------------------------------- feature tags


def _checkers_after(board: chess.Board, move: chess.Move) -> tuple[int, bool]:
    """(number of checkers, True if some checker is not the piece that just moved)."""
    work = board.copy(stack=False)
    work.push(move)
    checkers = work.checkers()
    count = len(checkers)
    discovered = any(sq != move.to_square for sq in checkers)
    return count, discovered


def tags_for(board: chess.Board, moves: frozenset[chess.Move]) -> tuple[str, ...]:
    """Features present among the given first moves, computed from the position
    (never typed in by hand)."""
    tags = {"white" if board.turn == chess.WHITE else "black"}
    for move in moves:
        if move.promotion:
            tags.add("promotion")
            if move.promotion != chess.QUEEN:
                tags.add("underpromotion")
        if board.is_en_passant(move):
            tags.add("en_passant")
        if board.is_castling(move):
            tags.add("castling")
        if board.is_capture(move):
            tags.add("capture")
        count, discovered = _checkers_after(board, move)
        if count >= 2:
            tags.add("double_check")
        if count >= 1 and discovered:
            tags.add("discovered_check")
    return tuple(sorted(tags))


# --------------------------------------------------------------------------- candidate generators


_KINDS = [chess.QUEEN, chess.ROOK, chess.BISHOP, chess.KNIGHT, chess.PAWN]
_WEIGHTS = [2, 3, 2, 2, 3]


def _finish(board: chess.Board) -> chess.Board | None:
    """Normalise through FEN (drops the move stack, canonicalises en passant)
    and reject anything illegal, over, or with a high halfmove clock."""
    fen = board.fen()
    clean = chess.Board(fen)
    if not clean.is_valid() or clean.is_game_over() or clean.halfmove_clock > MAX_HALFMOVE_CLOCK:
        return None
    if clean.fen() != fen:
        return None
    return clean


def playout_position(rng: random.Random) -> chess.Board | None:
    board = chess.Board()
    for _ in range(rng.randint(8, 90)):
        moves = list(board.legal_moves)
        if not moves or board.is_game_over():
            return None
        board.push(rng.choice(moves))
    return _finish(board)


def sparse_position(rng: random.Random, heavy: bool = False) -> chess.Board | None:
    """Kings plus a few random pieces, no castling, favouring the side to move.

    With ``heavy`` the side to move gets more and stronger pieces and the
    opponent is nearly bare: the kind of position where longer mates live.
    """
    board = chess.Board(None)
    turn = rng.choice([chess.WHITE, chess.BLACK])
    extras = rng.randint(2, 4) if heavy else rng.randint(1, 5)
    squares = rng.sample(range(64), 2 + extras)
    board.set_piece_at(squares[0], chess.Piece(chess.KING, chess.WHITE))
    board.set_piece_at(squares[1], chess.Piece(chess.KING, chess.BLACK))
    for index, sq in enumerate(squares[2:]):
        if heavy:
            color = turn if index < max(1, extras - 1) else (not turn)
            kind = rng.choices(_KINDS, weights=[3, 4, 2, 2, 1] if color == turn else [0, 1, 1, 2, 3])[0]
        else:
            color = turn if rng.random() < 0.65 else (not turn)
            kind = rng.choices(_KINDS, weights=_WEIGHTS)[0]
        if kind == chess.PAWN:
            if rng.random() < 0.5:  # bias towards promotion
                rank = 6 if color == chess.WHITE else 1
                sq = chess.square(chess.square_file(sq), rank)
                if board.piece_at(sq):
                    continue
            elif chess.square_rank(sq) in (0, 7):
                continue
        board.set_piece_at(sq, chess.Piece(kind, color))
    board.turn = turn
    return _finish(board)


def en_passant_position(rng: random.Random) -> chess.Board | None:
    """A sparse position in which the opponent has just made a double pawn push
    next to one of our pawns, so an en passant capture is legal for us."""
    turn = rng.choice([chess.WHITE, chess.BLACK])
    board = chess.Board(None)
    up = 1 if turn == chess.WHITE else -1
    our_rank = 4 if turn == chess.WHITE else 3  # rank index of our pawn
    their_file = rng.randrange(8)
    our_file = their_file + rng.choice([-1, 1])
    if not 0 <= our_file < 8:
        return None
    their_pawn = chess.square(their_file, our_rank)
    board.set_piece_at(their_pawn, chess.Piece(chess.PAWN, not turn))
    board.set_piece_at(chess.square(our_file, our_rank), chess.Piece(chess.PAWN, turn))
    board.ep_square = chess.square(their_file, our_rank + up)
    taken = {their_pawn, chess.square(our_file, our_rank), board.ep_square,
             chess.square(their_file, our_rank + 2 * up)}
    free = [sq for sq in range(64) if sq not in taken]
    squares = rng.sample(free, 2 + rng.randint(0, 3))
    board.set_piece_at(squares[0], chess.Piece(chess.KING, chess.WHITE))
    board.set_piece_at(squares[1], chess.Piece(chess.KING, chess.BLACK))
    for sq in squares[2:]:
        kind = rng.choices(_KINDS, weights=[2, 3, 2, 2, 0])[0]
        board.set_piece_at(sq, chess.Piece(kind, turn if rng.random() < 0.7 else (not turn)))
    board.turn = turn
    clean = _finish(board)
    if clean is None or clean.ep_square is None:
        return None
    return clean


def en_passant_check_position(rng: random.Random) -> chess.Board | None:
    """En passant set-up where the capturing pawn would land giving check to a
    king that is boxed in: the likeliest place for an en passant mate."""
    turn = rng.choice([chess.WHITE, chess.BLACK])
    up = 1 if turn == chess.WHITE else -1
    our_rank = 4 if turn == chess.WHITE else 3
    their_file = rng.randrange(8)
    our_file = their_file + rng.choice([-1, 1])
    if not 0 <= our_file < 8:
        return None
    board = chess.Board(None)
    their_pawn = chess.square(their_file, our_rank)
    ours = chess.square(our_file, our_rank)
    landing = chess.square(their_file, our_rank + up)
    behind = chess.square(their_file, our_rank + 2 * up)
    board.set_piece_at(their_pawn, chess.Piece(chess.PAWN, not turn))
    board.set_piece_at(ours, chess.Piece(chess.PAWN, turn))
    board.ep_square = landing
    reach = [chess.square(f, our_rank + 2 * up) for f in (their_file - 1, their_file + 1) if 0 <= f < 8]
    king = rng.choice(reach)
    board.set_piece_at(king, chess.Piece(chess.KING, not turn))
    taken = {their_pawn, ours, landing, behind, king}
    near = [sq for sq in chess.SquareSet(chess.BB_KING_ATTACKS[king]) if sq not in taken]
    for sq in rng.sample(near, min(len(near), rng.randint(0, 4))):
        board.set_piece_at(sq, chess.Piece(rng.choice([chess.PAWN, chess.KNIGHT, chess.ROOK, chess.BISHOP]), not turn))
        taken.add(sq)
    free = [sq for sq in range(64) if sq not in taken]
    board.set_piece_at(rng.choice(free), chess.Piece(chess.KING, turn))
    for _ in range(rng.randint(0, 3)):
        sq = rng.choice([q for q in range(64) if board.piece_at(q) is None and q not in (landing, behind)])
        board.set_piece_at(sq, chess.Piece(rng.choice([chess.QUEEN, chess.ROOK, chess.BISHOP, chess.KNIGHT]), turn))
    for sq in list(chess.SquareSet(board.occupied)):
        if board.piece_at(sq).piece_type == chess.PAWN and chess.square_rank(sq) in (0, 7):
            board.remove_piece_at(sq)
    board.turn = turn
    clean = _finish(board)
    return clean if clean is not None and clean.ep_square is not None else None


def discovered_position(rng: random.Random) -> chess.Board | None:
    """A slider lined up with the enemy king through one of our own pieces
    (a discovered-check set-up), with a few enemy pieces around their king.
    Whether any move mates is up to the oracle; this only makes it likelier."""
    turn = rng.choice([chess.WHITE, chess.BLACK])
    board = chess.Board(None)
    king = rng.randrange(64)
    directions = [(1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (1, -1), (-1, 1), (-1, -1)]
    df, dr = rng.choice(directions)
    line = []
    f, r = chess.square_file(king), chess.square_rank(king)
    while 0 <= f + df * (len(line) + 1) < 8 and 0 <= r + dr * (len(line) + 1) < 8:
        line.append(chess.square(f + df * (len(line) + 1), r + dr * (len(line) + 1)))
    if len(line) < 3:
        return None
    slider_at = rng.choice(line[2:])
    front_at = rng.choice(line[: line.index(slider_at)])
    straight = df == 0 or dr == 0
    slider = rng.choice([chess.ROOK, chess.QUEEN] if straight else [chess.BISHOP, chess.QUEEN])
    board.set_piece_at(king, chess.Piece(chess.KING, not turn))
    board.set_piece_at(slider_at, chess.Piece(slider, turn))
    board.set_piece_at(front_at, chess.Piece(rng.choice([chess.KNIGHT, chess.ROOK, chess.BISHOP, chess.PAWN, chess.QUEEN]), turn))
    free = [sq for sq in range(64) if board.piece_at(sq) is None]
    board.set_piece_at(rng.choice(free), chess.Piece(chess.KING, turn))
    near = [sq for sq in chess.SquareSet(chess.BB_KING_ATTACKS[king]) if board.piece_at(sq) is None]
    for sq in rng.sample(near, min(len(near), rng.randint(0, 4))):
        board.set_piece_at(sq, chess.Piece(rng.choice([chess.PAWN, chess.KNIGHT, chess.ROOK, chess.BISHOP]), not turn))
    for sq in list(chess.SquareSet(board.occupied)):
        piece = board.piece_at(sq)
        if piece.piece_type == chess.PAWN and chess.square_rank(sq) in (0, 7):
            board.remove_piece_at(sq)
    board.turn = turn
    return _finish(board)


def stalemate_candidate(rng: random.Random) -> chess.Board | None:
    """Overwhelming material against a lone king (or king and one pawn)."""
    board = chess.Board(None)
    turn = rng.choice([chess.WHITE, chess.BLACK])
    kit = rng.choice([[chess.QUEEN], [chess.QUEEN], [chess.ROOK, chess.ROOK], [chess.QUEEN, chess.ROOK],
                      [chess.QUEEN, chess.BISHOP], [chess.QUEEN, chess.QUEEN]])
    pawn = rng.random() < 0.25
    squares = rng.sample(range(64), 2 + len(kit) + (1 if pawn else 0))
    board.set_piece_at(squares[0], chess.Piece(chess.KING, turn))
    board.set_piece_at(squares[1], chess.Piece(chess.KING, not turn))
    for sq, kind in zip(squares[2:], kit):
        board.set_piece_at(sq, chess.Piece(kind, turn))
    if pawn:
        sq = squares[-1]
        if chess.square_rank(sq) in (0, 7):
            return None
        board.set_piece_at(sq, chess.Piece(chess.PAWN, not turn))
    board.turn = turn
    return _finish(board)


# --------------------------------------------------------------------------- classification


def classify_mate(board: chess.Board, max_plies: int) -> dict | None:
    found = oracle.shortest_mate(board, max_plies)
    if found is None:
        return None
    plies, best = found
    horizon = plies + 2 if plies <= 3 else plies  # slower mates only where affordable
    lengths = oracle.mate_lengths(board, horizon)
    return {
        "fen": board.fen(),
        "mate_plies": plies,
        "best_moves": sorted(m.uci() for m in best),
        "mate_moves": {m.uci(): p for m, p in sorted(lengths.items(), key=lambda kv: kv[0].uci())},
        "tags": list(tags_for(board, best)),
    }


def classify_helpmate(board: chess.Board) -> dict | None:
    moves = list(board.legal_moves)
    if len(moves) < 2 or any(oracle.gives_checkmate(board, m) for m in moves):
        return None
    unsafe = sorted(m.uci() for m in moves if oracle.allows_mate_in_one(board, m))
    safe = sorted(m.uci() for m in moves if not oracle.allows_mate_in_one(board, m))
    if not unsafe or not safe:
        return None
    return {"fen": board.fen(), "unsafe_moves": unsafe, "safe_moves": safe}


def classify_stalemate(board: chess.Board) -> dict | None:
    stalemating, safe_wins = [], []
    for move in board.legal_moves:
        work = board.copy(stack=False)
        work.push(move)
        if work.is_stalemate():
            stalemating.append(move.uci())
        elif not work.is_game_over() and not any(work.is_capture(r) or r.promotion for r in work.legal_moves):
            # a reply that captures OR promotes would erase the material edge,
            # so only moves after which the opponent can do neither count
            safe_wins.append(move.uci())
    if not stalemating or not safe_wins:
        return None
    return {"fen": board.fen(), "stalemating_moves": sorted(stalemating), "safe_wins": sorted(safe_wins)}


# --------------------------------------------------------------------------- scanning


CHUNK = 250


def _scan_chunk(chunk: int) -> dict[str, list[dict]]:
    """Examine ``CHUNK`` candidates drawn from the chunk's own seeded stream."""
    rng = random.Random(f"{GENERATOR_SEED}:scan:{chunk}")
    out: dict[str, list[dict]] = {"mates": [], "helpmates": [], "stalemates": []}
    for _ in range(CHUNK):
        roll = rng.random()
        if roll < 0.30:
            board, cap, source = playout_position(rng), 3, "playout"
        elif roll < 0.55:
            board, cap, source = sparse_position(rng), 5, "sparse"
        elif roll < 0.85:
            board, cap, source = sparse_position(rng, heavy=True), 5, "heavy"
        else:
            board, cap, source = en_passant_position(rng), 5, "en_passant"
        if board is None:
            continue
        mate = classify_mate(board, cap)
        if mate:
            mate["source"] = source
            out["mates"].append(mate)
    return out


STALE_CHUNK = 250


def _scan_stalemates(chunk: int) -> list[dict]:
    rng = random.Random(f"{GENERATOR_SEED}:stale:{chunk}")
    found = []
    for _ in range(STALE_CHUNK):
        board = stalemate_candidate(rng)
        if board is not None:
            record = classify_stalemate(board)
            if record:
                found.append(record)
    return found


HELP_CHUNK = 500


def _scan_helpmates(chunk: int) -> list[dict]:
    """Candidates for the 'no helpmates' set, from playouts and sparse placements.

    Each record also says whether the position is *tempting*: the move that
    wins the most material in one ply (ties: lowest UCI) is one of the moves
    that allow mate in one.  Such positions catch a player that is greedy
    about material and blind to the reply, which a random sample of positions
    would catch only by luck.  (Which moves are unsafe is still the oracle's
    verdict; "tempting" only decides which positions are kept.)"""
    from .players import material_after

    rng = random.Random(f"{GENERATOR_SEED}:help:{chunk}")
    found = []
    for _ in range(HELP_CHUNK):
        board = playout_position(rng) if rng.random() < 0.5 else sparse_position(rng)
        if board is None:
            continue
        record = classify_helpmate(board)
        if record is None:
            continue
        greedy = min(board.legal_moves, key=lambda m: (-material_after(board, m), m.uci()))
        record["tempting"] = greedy.uci() in record["unsafe_moves"]
        found.append(record)
    return found


TARGETED_CHUNK = 400


def _scan_targeted(chunk: int) -> list[dict]:
    """Extra candidates aimed at features the plain scan finds too rarely
    (en passant, discovered and double check).  Same rule as everywhere: the
    oracle decides; a candidate that is not a mate is simply discarded."""
    rng = random.Random(f"{GENERATOR_SEED}:targeted:{chunk}")
    found: list[dict] = []
    for _ in range(TARGETED_CHUNK):
        for make, cap in ((en_passant_check_position, 1), (en_passant_check_position, 1), (en_passant_check_position, 3),
                          (discovered_position, 1), (discovered_position, 3),
                          (lambda r: sparse_position(r, heavy=True), 1)):
            board = make(rng)
            if board is None:
                continue
            mate = classify_mate(board, cap)
            if mate:
                found.append(mate)
    return found


#: how many of each to keep, and the minimum number of positions carrying each
#: feature (taken first, so rare features are not crowded out by common ones)
QUOTAS = {
    1: (190, {"promotion": 14, "en_passant": 6, "discovered_check": 14, "double_check": 6, "castling": 0,
              "white": 70, "black": 70}),
    3: (80, {"promotion": 6, "en_passant": 3, "discovered_check": 6, "double_check": 3, "white": 28, "black": 28}),
    5: (14, {"white": 4, "black": 4}),
}


def _select(records: list[dict], total: int, minimums: dict[str, int], seen: set[str]) -> list[dict]:
    chosen: list[dict] = []
    counts: dict[str, int] = {}

    def take(rec: dict) -> None:
        chosen.append(rec)
        seen.add(key_of(rec["fen"]))
        for tag in rec["tags"]:
            counts[tag] = counts.get(tag, 0) + 1

    pool = [r for r in records if key_of(r["fen"]) not in seen]
    for tag, need in sorted(minimums.items()):
        for rec in pool:
            if counts.get(tag, 0) >= need:
                break
            if tag in rec["tags"] and rec not in chosen and key_of(rec["fen"]) not in seen:
                take(rec)
    for rec in pool:
        if len(chosen) >= total:
            break
        if rec not in chosen and key_of(rec["fen"]) not in seen:
            take(rec)
    return chosen


def generate(chunks: int = 120, workers: int = 4, targeted_chunks: int = 40, help_chunks: int = 30, stale_chunks: int = 30,
             only: str | None = None) -> dict[str, dict]:
    """Run the scans and select the final data sets (``only`` restricts the work
    to one data set).  Deterministic: chunks are merged in index order, whatever
    order they finish in."""
    want = {only} if only else {"mates", "helpmates", "stalemates"}
    merged: dict[str, list[dict]] = {"mates": [], "helpmates": [], "stalemates": []}
    with multiprocessing.get_context("spawn").Pool(workers) as pool:
        if "mates" in want:
            results = pool.map(_scan_chunk, range(chunks))
            merged["mates"] = [r for res in results for r in res["mates"]]
        if "stalemates" in want:
            merged["stalemates"] = [r for chunk in pool.map(_scan_stalemates, range(stale_chunks)) for r in chunk]
        if "mates" in want:
            merged["mates"] += [r for chunk in pool.map(_scan_targeted, range(targeted_chunks)) for r in chunk]
        if "helpmates" in want:
            merged["helpmates"] = [r for chunk in pool.map(_scan_helpmates, range(help_chunks)) for r in chunk]

    selected: dict[str, list[dict]] = {}
    if "mates" in want:
        seen: set[str] = set()
        selected["mates"] = []
        for plies in (1, 3, 5):
            total, minimums = QUOTAS[plies]
            pool_ = [r for r in merged["mates"] if r["mate_plies"] == plies]
            selected["mates"] += _select(pool_, total, minimums, seen)
    if "helpmates" in want:
        selected["helpmates"] = _select_helpmates(merged["helpmates"])
    if "stalemates" in want:
        selected["stalemates"] = _select_plain(merged["stalemates"], 100, set())

    meta = {
        "generator": "tests/engine_conformance/positions.py",
        "seed": GENERATOR_SEED,
        "chunks": chunks,
        "chunk_size": CHUNK,
        "targeted_chunks": targeted_chunks,
        "targeted_chunk_size": TARGETED_CHUNK,
        "stalemate_chunks": stale_chunks,
        "stalemate_chunk_size": STALE_CHUNK,
        "helpmate_chunks": help_chunks,
        "helpmate_chunk_size": HELP_CHUNK,
        "note": "FEN and verdicts come from oracle.py only; regenerate with --regenerate",
    }
    out = {}
    prefix = {"mates": "mate", "helpmates": "help", "stalemates": "stale"}
    for name, rows in selected.items():
        records = []
        counters: dict[str, int] = {}
        for row in rows:
            tag = f"{prefix[name]}{row.get('mate_plies', '')}"
            counters[tag] = counters.get(tag, 0) + 1
            row = {"id": f"{tag}-{counters[tag]:03d}", **row}
            row.pop("source", None)
            row.pop("tempting", None)
            records.append(row)
        out[name] = {"meta": meta, "positions": records}
    return out


def _select_helpmates(records: list[dict], total: int = 140) -> list[dict]:
    """Half 'tempting' positions, half the rest, interleaved so that an evenly
    spread sample of the final list contains both kinds."""
    tempting = _select_plain([r for r in records if r["tempting"]], total // 2, set())
    keys = {key_of(r["fen"]) for r in tempting}
    others = _select_plain([r for r in records if not r["tempting"] and key_of(r["fen"]) not in keys], total - len(tempting), set())
    merged = []
    for a, b in zip(tempting, others):
        merged += [a, b]
    longer = tempting if len(tempting) > len(others) else others
    merged += longer[min(len(tempting), len(others)):]
    return merged


def _select_plain(records: list[dict], total: int, seen: set[str]) -> list[dict]:
    chosen = []
    keys: set[str] = set()
    for rec in records:
        k = key_of(rec["fen"])
        if k in keys:
            continue
        keys.add(k)
        chosen.append(rec)
        if len(chosen) >= total:
            break
    return chosen


def write_data(data: dict[str, dict]) -> None:
    DATA_DIR.mkdir(exist_ok=True)
    for name, payload in data.items():
        text = json.dumps(payload, indent=1, sort_keys=True) + "\n"
        (DATA_DIR / f"{name}.json").write_text(text)


# --------------------------------------------------------------------------- loading


def _read(name: str) -> dict:
    return json.loads((DATA_DIR / f"{name}.json").read_text())


@lru_cache(maxsize=None)
def mate_positions() -> tuple[MatePosition, ...]:
    return tuple(
        MatePosition(
            id=r["id"], fen=r["fen"], mate_plies=r["mate_plies"], best_moves=frozenset(r["best_moves"]),
            mate_moves=dict(r["mate_moves"]), tags=tuple(r["tags"]),
        )
        for r in _read("mates")["positions"]
    )


@lru_cache(maxsize=None)
def helpmate_positions() -> tuple[HelpmatePosition, ...]:
    return tuple(
        HelpmatePosition(r["id"], r["fen"], frozenset(r["unsafe_moves"]), frozenset(r["safe_moves"]))
        for r in _read("helpmates")["positions"]
    )


@lru_cache(maxsize=None)
def stalemate_positions() -> tuple[StalematePosition, ...]:
    return tuple(
        StalematePosition(r["id"], r["fen"], frozenset(r["stalemating_moves"]), frozenset(r["safe_wins"]))
        for r in _read("stalemates")["positions"]
    )


def mates_with_plies(plies: int) -> tuple[MatePosition, ...]:
    return tuple(p for p in mate_positions() if p.mate_plies == plies)


def sample(items, count: int):
    """A deterministic, evenly spread subset (every k-th item)."""
    items = list(items)
    if count <= 0:
        return []
    if count >= len(items):
        return items
    step = len(items) / count
    return [items[int(i * step)] for i in range(count)]


# --------------------------------------------------------------------------- CLI


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--regenerate", action="store_true", help="rescan and rewrite data/*.json")
    parser.add_argument("--chunks", type=int, default=120)
    parser.add_argument("--targeted-chunks", type=int, default=40)
    parser.add_argument("--help-chunks", type=int, default=30)
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--only", choices=["mates", "helpmates", "stalemates"],
                        help="rewrite just one data file (the others are left untouched)")
    args = parser.parse_args()
    if not args.regenerate:
        parser.error("nothing to do; pass --regenerate")
    data = generate(args.chunks, args.workers, args.targeted_chunks, args.help_chunks, only=args.only)
    write_data(data)
    for name, payload in data.items():
        print(name, len(payload["positions"]))


if __name__ == "__main__":
    main()
