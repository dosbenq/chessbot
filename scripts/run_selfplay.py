"""Run the self-play generator (``core/tools/selfplay.cpp``) and write dataset shards.

    uv run python scripts/run_selfplay.py run    --out DIR --shards 80 --nodes 5000 [--workers 3] [--seed 0]
    uv run python scripts/run_selfplay.py report --out DIR [--compare NAME=report.json ...] [--summary FILE]
    uv run python scripts/run_selfplay.py verify --out DIR [--games 2000]
    uv run python scripts/run_selfplay.py bench  --nodes 5000 --games 40 --summary FILE

``--out`` is always given by the caller (there is no default location) and the output is never
inside the repository's tracked files: shard data is large and private to the machine.

The tool plays games and writes a compact binary stream (format: header of ``selfplay.cpp``); this
driver cuts the game numbers into **shards of ``--games-per-shard`` consecutive games**, runs one tool
process per shard (at most ``--workers`` at a time), and writes each shard as a ``.npz``.  A shard's
content depends only on ``(seed, its game indices, the flags)``, never on how many processes ran or in
what order they finished, so the files are byte-identical for any ``--workers``.  The game
seed is ``splitmix(seed, game)``.

Resumable: a shard file is complete (it is written to ``<name>.tmp`` and renamed), so a rerun skips the
shards that exist and generates the rest; a shard written with different flags is refused.

Shard ``s<k>.npz``, arrays (one row per kept position unless noted, values from the side to move):

  x              uint16 (n, 2, 32)  the dataset row of ``chessbot/nn/features.py``: ``us`` then ``them``
  y              int16  (n,)        the search score clipped to +-2000 (the training target; a mate = the clip)
  score          int16  (n,)        the search score, centipawns, unclipped (mate band above 29872)
  depth          uint8  (n,)        the deepest iteration the budget finished
  nodes          uint32 (n,)        nodes searched
  move           uint16 (n,)        best move: from | to << 6 | promotion << 12
  result         int8   (n,)        game result: 1 win, 0 draw, -1 loss for the side to move
  ply            uint16 (n,)        0-based ply in the game (the start position is ply 0)
  game           uint32 (n,)        game index
  white_to_move  uint8  (n,)
  split          uint8  (n,)        0 train, 1 val, 2 test: a hash of (seed, game); one game is never split
  game_ids, game_result (0 black, 1 draw, 2 white), game_termination, game_plies, game_drops (n, 4: the
                 four filter counts in ``FILTERS`` order)   (one per game)
  game_moves     uint16 (sum of game_plies)   every game's moves in order, for replay
  config, counts       the flags and counters of the shard (JSON bytes / int64 in ``COUNT_NAMES`` order)

Counts reconcile exactly: ``positions_played = kept + dropped_random + dropped_in_check +
dropped_capture + dropped_mate`` (a position is dropped by the first filter that applies).
"""

from __future__ import annotations

import argparse
import concurrent.futures as cf
import hashlib
import json
import os
import resource
import shutil
import signal
import struct
import subprocess
import sys
import tempfile
import threading
import time
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import numpy as np  # noqa: E402

REPO_ROOT = Path(__file__).resolve().parents[1]
SOURCE = REPO_ROOT / "core" / "tools" / "selfplay.cpp"
BUILD_SCRIPT = REPO_ROOT / "core" / "tools" / "build_selfplay.sh"

MAGIC = b"SPF1"
ROW_BYTES = 140
GAME_HEADER = struct.Struct("<IBBHHHHHH")  # game, result, termination, plies, kept, 4 drops
ROW_DTYPE = np.dtype([("ply", "<u2"), ("score", "<i2"), ("nodes", "<u4"), ("depth", "u1"), ("pad", "u1"),
                      ("move", "<u2"), ("x", "<u2", (64,))])
assert ROW_DTYPE.itemsize == ROW_BYTES

TARGET_CLIP = 2000
MATE_THRESHOLD = 30_000 - 128
MAX_WORKERS = 10
TERMINATIONS = ("checkmate", "stalemate", "insufficient_material", "fifty_moves", "repetition",
                "win_adjudication", "draw_adjudication", "max_plies")
FILTERS = ("dropped_random", "dropped_in_check", "dropped_capture", "dropped_mate")
COUNT_NAMES = ("games", "positions_played", *FILTERS, "kept", "games_with_kept_rows",
               "result_black", "result_draw", "result_white", *(f"end_{t}" for t in TERMINATIONS))
SPLITS = ("train", "val", "test")
SPLIT_PERCENT = (90, 5, 5)
CP_EDGES = [-2001, -1000, -500, -300, -200, -100, -50, 0, 1, 51, 101, 201, 301, 501, 1001, 2000, 2001]

DEFAULTS = {
    "seed": 0, "games_per_shard": 250, "nodes": 5000, "selective": 1, "random_plies": 8, "max_plies": 1000,
    "win_cp": 0, "win_count": 0, "draw_cp": 0, "draw_count": 0, "draw_min_ply": 0,
    "keep_random": False, "keep_in_check": False, "keep_captures": False, "keep_mate": False,
}


# --------------------------------------------------------------------------- building and running the tool


def compiler() -> str | None:
    name = os.environ.get("CXX") or "c++"
    return shutil.which(name)


def build_tool(output: Path, flags: str | None = None) -> Path:
    """Compile the generator (``core/tools/build_selfplay.sh``); ``flags`` replaces the default optimisation flags."""
    output.parent.mkdir(parents=True, exist_ok=True)
    env = dict(os.environ)
    if flags is not None:
        env["SELFPLAY_FLAGS"] = flags
    done = subprocess.run(["sh", str(BUILD_SCRIPT), str(output)], capture_output=True, text=True, env=env, timeout=600)
    if done.returncode != 0:
        raise SystemExit(f"building the generator failed:\n{done.stdout}{done.stderr}")
    return output


def tool_args(cfg: dict, first_game: int, games: int, eval_file: str | None) -> list[str]:
    args = ["--seed", str(cfg["seed"]), "--first-game", str(first_game), "--games", str(games), "--nodes", str(cfg["nodes"]),
            "--selective", str(cfg["selective"]), "--random-plies", str(cfg["random_plies"]),
            "--max-plies", str(cfg["max_plies"]), "--win-cp", str(cfg["win_cp"]), "--win-count", str(cfg["win_count"]),
            "--draw-cp", str(cfg["draw_cp"]), "--draw-count", str(cfg["draw_count"]),
            "--draw-min-ply", str(cfg["draw_min_ply"])]
    for flag in ("keep_random", "keep_in_check", "keep_captures", "keep_mate"):
        if cfg[flag]:
            args.append("--" + flag.replace("_", "-"))
    if eval_file:
        args += ["--eval-file", eval_file]
    return args


_live: set = set()
_live_lock = threading.Lock()


def run_tool(binary: Path, args: list[str]) -> tuple[bytes, str]:
    """Run one generator process to completion; returns ``(stdout, stderr)``."""
    proc = subprocess.Popen([str(binary), *args], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    with _live_lock:
        _live.add(proc)
    try:
        out, err = proc.communicate()
    finally:
        with _live_lock:
            _live.discard(proc)
    if proc.returncode != 0:
        raise RuntimeError(f"generator exited with {proc.returncode}: {err.decode(errors='replace')[-500:]}")
    return out, err.decode(errors="replace")


def kill_children() -> None:
    with _live_lock:
        for proc in list(_live):
            proc.kill()


# --------------------------------------------------------------------------- parsing the stream


def parse_stream(data: bytes) -> list[dict]:
    """The games of one tool run: header fields, the move list and the kept rows (a structured array)."""
    if data[:4] != MAGIC or struct.unpack_from("<I", data, 4)[0] != ROW_BYTES:
        raise ValueError("not a self-play stream (bad magic or row size)")
    pos, games = 8, []
    while pos < len(data):
        game, result, term, plies, kept, d_rand, d_check, d_cap, d_mate = GAME_HEADER.unpack_from(data, pos)
        pos += GAME_HEADER.size
        moves = np.frombuffer(data, dtype="<u2", count=plies, offset=pos)
        pos += 2 * plies
        rows = np.frombuffer(data, dtype=ROW_DTYPE, count=kept, offset=pos)
        pos += ROW_BYTES * kept
        games.append({"game": game, "result": result, "termination": term, "plies": plies, "moves": moves, "rows": rows,
                      "drops": (d_rand, d_check, d_cap, d_mate)})
        if plies != kept + d_rand + d_check + d_cap + d_mate:
            raise ValueError(f"game {game}: plies {plies} != kept + drops")
    if pos != len(data):
        raise ValueError("trailing bytes in the stream")
    return games


def split_of(seed: int, game: int) -> int:
    h = int.from_bytes(hashlib.blake2b(f"{seed}\0{game}".encode(), digest_size=8).digest(), "little")
    bucket = (h >> 8) % 100
    return 0 if bucket < SPLIT_PERCENT[0] else (1 if bucket < SPLIT_PERCENT[0] + SPLIT_PERCENT[1] else 2)


def shard_arrays(games: list[dict], seed: int) -> tuple[dict, dict]:
    """Arrays and counters of one shard from its parsed games."""
    counts = {name: 0 for name in COUNT_NAMES}
    rows = [g["rows"] for g in games]
    kept = np.concatenate(rows) if rows else np.zeros(0, ROW_DTYPE)
    per_game = np.array([len(r) for r in rows], dtype=np.int64)
    game_ids = np.array([g["game"] for g in games], dtype=np.uint32)
    game_result = np.array([g["result"] for g in games], dtype=np.uint8)
    ply = kept["ply"].astype(np.uint16)
    white = (ply % 2 == 0).astype(np.uint8)
    white_pov = np.repeat(game_result.astype(np.int8) - 1, per_game)
    result = np.where(white == 1, white_pov, -white_pov).astype(np.int8)
    score = kept["score"].astype(np.int16)
    arrays = {
        "x": np.ascontiguousarray(kept["x"]).reshape(-1, 2, 32),
        "y": np.clip(score, -TARGET_CLIP, TARGET_CLIP).astype(np.int16),
        "score": score,
        "depth": kept["depth"].astype(np.uint8),
        "nodes": kept["nodes"].astype(np.uint32),
        "move": kept["move"].astype(np.uint16),
        "result": result,
        "ply": ply,
        "game": np.repeat(game_ids, per_game),
        "white_to_move": white,
        "split": np.repeat(np.array([split_of(seed, int(g)) for g in game_ids], dtype=np.uint8), per_game),
        "game_ids": game_ids,
        "game_result": game_result,
        "game_termination": np.array([g["termination"] for g in games], dtype=np.uint8),
        "game_plies": np.array([g["plies"] for g in games], dtype=np.uint16),
        "game_drops": np.array([g["drops"] for g in games], dtype=np.uint16).reshape(-1, 4),
        "game_moves": np.concatenate([g["moves"] for g in games]).astype(np.uint16) if games else np.zeros(0, np.uint16),
    }
    counts["games"] = len(games)
    for g in games:
        counts["positions_played"] += g["plies"]
        counts["kept"] += len(g["rows"])
        counts["games_with_kept_rows"] += len(g["rows"]) > 0
        for name, n in zip(FILTERS, g["drops"]):
            counts[name] += n
        counts[("result_black", "result_draw", "result_white")[g["result"]]] += 1
        counts[f"end_{TERMINATIONS[g['termination']]}"] += 1
    assert counts["positions_played"] == counts["kept"] + sum(counts[f] for f in FILTERS), counts
    return arrays, counts


# --------------------------------------------------------------------------- shard files


def write_npz(path: Path, arrays: dict[str, np.ndarray]) -> None:
    """A standard ``.npz`` that is byte-identical for identical arrays (stored, fixed timestamps)."""
    tmp = path.with_name(path.name + ".tmp")
    with zipfile.ZipFile(tmp, "w", compression=zipfile.ZIP_STORED) as z:
        for name, array in arrays.items():
            info = zipfile.ZipInfo(name + ".npy", date_time=(1980, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_STORED
            info.create_system = 3
            info.external_attr = 0o600 << 16
            with z.open(info, "w", force_zip64=True) as f:
                np.lib.format.write_array(f, np.ascontiguousarray(array), allow_pickle=False)
    os.replace(tmp, path)


def shard_path(out_dir: Path, shard: int) -> Path:
    return out_dir / f"s{shard:05d}.npz"


def read_shard_meta(path: Path) -> tuple[dict, dict]:
    with np.load(path) as z:
        cfg = json.loads(bytes(z["config"]).decode())
        counts = dict(zip(COUNT_NAMES, (int(v) for v in z["counts"])))
    return cfg, counts


def eval_digest(eval_file: str | None) -> str | None:
    """The network is identified by its content, never by where it lives."""
    if not eval_file:
        return None
    return hashlib.sha256(Path(eval_file).read_bytes()).hexdigest()


def make_config(args) -> dict:
    cfg = {k: getattr(args, k) for k in DEFAULTS}
    cfg["selective"] = int(bool(cfg["selective"]))
    cfg["eval_sha256"] = eval_digest(getattr(args, "eval_file", None))
    return cfg


def process_shard(binary: Path, out_dir: Path, shard: int, cfg: dict, eval_file: str | None) -> dict:
    gps = cfg["games_per_shard"]
    started = time.monotonic()
    out, _ = run_tool(binary, tool_args(cfg, shard * gps, gps, eval_file))
    games = parse_stream(out)
    expected = list(range(shard * gps, (shard + 1) * gps))
    if [g["game"] for g in games] != expected:
        raise RuntimeError(f"shard {shard}: the generator returned the wrong games")
    arrays, counts = shard_arrays(games, cfg["seed"])
    arrays["config"] = np.frombuffer(json.dumps(cfg, sort_keys=True).encode(), dtype=np.uint8)
    arrays["counts"] = np.array([counts[name] for name in COUNT_NAMES], dtype=np.int64)
    write_npz(shard_path(out_dir, shard), arrays)
    return {"shard": shard, "counts": counts, "wall_s": time.monotonic() - started}


def run(args) -> int:
    out_dir = Path(args.out)
    cfg = make_config(args)
    if cfg["games_per_shard"] < 1 or args.shards < 1:
        raise SystemExit("--games-per-shard and --shards must be at least 1")
    out_dir.mkdir(parents=True, exist_ok=True)
    binary = Path(args.tool) if args.tool else build_tool(out_dir / "selfplay-tool")
    workers = max(1, min(args.workers, MAX_WORKERS))
    todo = []
    for shard in range(args.shards):
        path = shard_path(out_dir, shard)
        if path.exists():
            old, _ = read_shard_meta(path)
            if old != cfg:
                raise SystemExit(f"{path.name} was written with different flags ({old}); use a new --out directory")
        else:
            todo.append(shard)
    for stale in out_dir.glob("s*.npz.tmp"):
        stale.unlink()  # an interrupted write: never a complete shard
    print(f"[selfplay] {args.shards} shards of {cfg['games_per_shard']} games, {len(todo)} to do, {workers} workers",
          file=sys.stderr, flush=True)

    def stop(*_):
        raise KeyboardInterrupt

    signal.signal(signal.SIGTERM, stop)
    started, cpu0 = time.monotonic(), resource.getrusage(resource.RUSAGE_CHILDREN)
    load0 = os.getloadavg()[0]
    results = []
    pool = cf.ThreadPoolExecutor(max_workers=workers)
    try:
        futures = [pool.submit(process_shard, binary, out_dir, s, cfg, args.eval_file) for s in todo]
        for future in cf.as_completed(futures):
            results.append(future.result())
            if len(results) % 5 == 0 or len(results) == len(todo):
                kept = sum(r["counts"]["kept"] for r in results)
                print(f"[selfplay] {len(results)}/{len(todo)} shards, {kept} kept rows, {time.monotonic() - started:.0f}s",
                      file=sys.stderr, flush=True)
    except BaseException:
        pool.shutdown(wait=False, cancel_futures=True)
        kill_children()
        raise
    pool.shutdown()
    cpu1 = resource.getrusage(resource.RUSAGE_CHILDREN)
    timing = {
        "workers": workers, "nodes": cfg["nodes"], "wall_s": round(time.monotonic() - started, 2),
        "tool_cpu_s": round(cpu1.ru_utime + cpu1.ru_stime - cpu0.ru_utime - cpu0.ru_stime, 2),
        "load_average_1min_at_start": round(load0, 2), "load_average_1min_at_end": round(os.getloadavg()[0], 2),
        "positions_played": sum(r["counts"]["positions_played"] for r in results),
        "kept": sum(r["counts"]["kept"] for r in results), "shards_written": len(results),
        "shards_skipped": args.shards - len(todo),
    }
    with open(out_dir / "timings.jsonl", "a") as f:
        f.write(json.dumps(timing, sort_keys=True) + "\n")
    print(json.dumps(timing, sort_keys=True), file=sys.stderr, flush=True)
    report = summarize(out_dir, parse_compare(args.compare))
    (out_dir / "report.json").write_text(json.dumps(report, indent=2, sort_keys=True) + "\n")
    if args.done_file:
        Path(args.done_file).write_text(json.dumps({"kept": report["kept"], "reconciles": report["reconciles"]}) + "\n")
    return 0


# --------------------------------------------------------------------------- report


def histogram(values: np.ndarray, edges: list[int]) -> dict:
    counts, _ = np.histogram(values, bins=edges)
    return {f"[{edges[i]},{edges[i + 1]})": int(c) for i, c in enumerate(counts)}


def quantiles(values: np.ndarray, qs=(0.01, 0.05, 0.25, 0.5, 0.75, 0.95, 0.99)) -> dict:
    return {str(q): float(np.quantile(values, q)) for q in qs}


def parse_compare(items: list[str] | None) -> dict[str, Path]:
    out = {}
    for item in items or []:
        name, _, path = item.partition("=")
        if not path:
            raise SystemExit(f"--compare expects NAME=report.json, got {item!r}")
        out[name] = Path(path)
    return out


def summarize(out_dir: Path, compare: dict[str, Path] | None = None) -> dict:
    shards = sorted(out_dir.glob("s*.npz"))
    if not shards:
        raise SystemExit(f"no shards under {out_dir}")
    totals = {name: 0 for name in COUNT_NAMES}
    configs, size = set(), 0
    keys = ("y", "score", "depth", "nodes", "result", "ply", "white_to_move", "split", "game")
    parts = {k: [] for k in keys}
    pieces, plies_per_game = [], []
    for path in shards:
        size += path.stat().st_size
        cfg, counts = read_shard_meta(path)
        configs.add(json.dumps(cfg, sort_keys=True))
        for name in COUNT_NAMES:
            totals[name] += counts[name]
        with np.load(path) as z:
            for k in keys:
                parts[k].append(z[k])
            pieces.append((z["x"][:, 0, :] < 768).sum(axis=1).astype(np.uint8) + (z["x"][:, 1, :] < 768).sum(axis=1).astype(np.uint8))
            plies_per_game.append(z["game_plies"])
    arr = {k: np.concatenate(v) for k, v in parts.items()}
    y, pieces, game_len = arr["y"], np.concatenate(pieces), np.concatenate(plies_per_game)
    assert len(y) == totals["kept"], (len(y), totals["kept"])
    drops = sum(totals[f] for f in FILTERS)
    games = totals["games"]
    dist = {
        "target_side_to_move_cp": histogram(y, CP_EDGES),
        "clipped_share": round(float((np.abs(y) == TARGET_CLIP).mean()), 4),
        "mean_abs_target": round(float(np.abs(y).mean()), 2),
        "target_quantiles": quantiles(y),
        "side_to_move": {"white": int(arr["white_to_move"].sum()), "black": int((arr["white_to_move"] == 0).sum())},
        "piece_count": {str(i): int(c) for i, c in enumerate(np.bincount(pieces, minlength=33)) if c},
        "result_side_to_move": {str(v): int((arr["result"] == v).sum()) for v in (-1, 0, 1)},
        "ply_quantiles": quantiles(arr["ply"], (0.05, 0.25, 0.5, 0.75, 0.95)),
        "depth_quantiles": quantiles(arr["depth"], (0.05, 0.5, 0.95)),
        "nodes_quantiles": quantiles(arr["nodes"], (0.05, 0.5, 0.95)),
        "corr_target_result": round(float(np.corrcoef(y, arr["result"])[0, 1]), 4),
    }
    report = {
        "config": [json.loads(c) for c in sorted(configs)],
        "shards": len(shards),
        "games": games,
        "positions_played": totals["positions_played"],
        "dropped_by_filter": {f: totals[f] for f in FILTERS},
        "kept": totals["kept"],
        "reconciles": totals["positions_played"] == totals["kept"] + drops
        and games == totals["result_black"] + totals["result_draw"] + totals["result_white"]
        and games == sum(totals[f"end_{t}"] for t in TERMINATIONS),
        "games_with_kept_rows": totals["games_with_kept_rows"],
        "kept_per_game": round(totals["kept"] / max(1, games), 2),
        "bytes_on_disk": size,
        "bytes_per_kept_row": round(size / max(1, totals["kept"]), 2),
        "split_rows": {s: int((arr["split"] == i).sum()) for i, s in enumerate(SPLITS)},
        "games_by_result": {"white_wins": totals["result_white"], "draws": totals["result_draw"], "black_wins": totals["result_black"]},
        "games_by_termination": {t: totals[f"end_{t}"] for t in TERMINATIONS},
        "game_length_plies": {"mean": round(float(game_len.mean()), 1), "quantiles": quantiles(game_len, (0.05, 0.25, 0.5, 0.75, 0.95, 0.99)),
                              "max": int(game_len.max())},
        "distributions": dist,
    }
    timings = out_dir / "timings.jsonl"
    if timings.exists():
        rows = [json.loads(line) for line in timings.read_text().splitlines() if line.strip()]
        cpu = sum(r["tool_cpu_s"] for r in rows)
        report["speed"] = {
            "runs": len(rows), "tool_cpu_s": round(cpu, 1), "wall_s": round(sum(r["wall_s"] for r in rows), 1),
            "kept_per_cpu_hour": round(sum(r["kept"] for r in rows) * 3600 / cpu) if cpu else None,
            "positions_searched_per_cpu_hour": round(sum(r["positions_played"] for r in rows) * 3600 / cpu) if cpu else None,
        }
    for name, path in (compare or {}).items():
        try:
            other = json.loads(path.read_text())["distributions"]
        except (OSError, KeyError, ValueError):
            continue
        entry = {k: other[k] for k in ("target_side_to_move_cp", "clipped_share", "mean_abs_target", "target_quantiles", "piece_count")
                 if k in other}
        for k in ("result_side_to_move", "ply_quantiles"):
            if k in other:
                entry[k] = other[k]
        report.setdefault("compare", {})[name] = entry
    return report


def run_report(args) -> int:
    report = summarize(Path(args.out), parse_compare(args.compare))
    text = json.dumps(report, indent=2, sort_keys=True) + "\n"
    (Path(args.out) / "report.json").write_text(text)
    if args.summary:
        Path(args.summary).parent.mkdir(parents=True, exist_ok=True)
        Path(args.summary).write_text(text)
    print(text)
    return 0


# --------------------------------------------------------------------------- verification (python-chess replay)


class Replay:
    """The independent check: every game replayed in python-chess, every row recomputed."""

    def __init__(self):
        self.games = self.moves = self.rows = 0
        self.failures: list[str] = []

    def fail(self, text: str) -> None:
        if len(self.failures) < 20:
            self.failures.append(text)


def game_end(board):
    """What ends the game in python-chess terms: ``(name, winner)`` or None.  The claimable draws are only the
    ones that already stand (fifty moves reached, third occurrence), not ``can_claim`` (which also looks ahead)."""
    outcome = board.outcome()
    if outcome is not None:
        return outcome.termination.name, outcome.winner
    if board.halfmove_clock >= 100:
        return "FIFTY_MOVES", None
    if board.is_repetition(3):
        return "THREEFOLD_REPETITION", None
    return None


def replay_game(rep: Replay, game: int, result: int, term: int, moves: np.ndarray, rows: np.ndarray, drops: tuple, cfg: dict) -> None:
    """Replay one game in python-chess and check every claim the generator made about it."""
    import chess

    from chessbot.nn import features

    board = chess.Board()
    in_check_positions = 0
    kept_at = {int(r["ply"]): r for r in rows}
    random_plies = cfg["random_plies"]
    rep.games += 1
    for ply, code in enumerate(int(m) for m in moves):
        # The game must not already be over (the generator stopped at the first game-over position).
        if game_end(board) is not None:
            rep.fail(f"game {game}: still playing at ply {ply} after the game was over")
            return
        move = chess.Move(code & 63, (code >> 6) & 63, ((code >> 12) & 7) or None)
        if move not in board.legal_moves:
            rep.fail(f"game {game}: illegal move {move.uci()} at ply {ply}")
            return
        searched = ply >= random_plies or cfg["keep_random"]
        if searched and board.is_check():
            in_check_positions += 1
        row = kept_at.get(ply)
        if row is not None:
            rep.rows += 1
            if not np.array_equal(row["x"].reshape(2, 32), features.encode(board)):
                rep.fail(f"game {game}: row at ply {ply} differs from features.encode")
            best = chess.Move(int(row["move"]) & 63, (int(row["move"]) >> 6) & 63, ((int(row["move"]) >> 12) & 7) or None)
            if best not in board.legal_moves:
                rep.fail(f"game {game}: stored best move {best.uci()} is illegal at ply {ply}")
            if not searched:
                rep.fail(f"game {game}: a row at ply {ply} that was not searched")
            if not cfg["keep_in_check"] and board.is_check():
                rep.fail(f"game {game}: kept a position in check at ply {ply}")
            if not cfg["keep_captures"] and (board.is_capture(best) or best.promotion):
                rep.fail(f"game {game}: kept a capture or promotion best move at ply {ply}")
            if not cfg["keep_mate"] and abs(int(row["score"])) > MATE_THRESHOLD:
                rep.fail(f"game {game}: kept a mate score at ply {ply}")
        board.push(move)
        rep.moves += 1
    # The end of the game.
    natural = {0: "checkmate", 1: "stalemate", 2: "insufficient_material", 3: "fifty_moves", 4: "repetition"}
    outcome = game_end(board)
    if term in natural:
        if outcome is None:
            rep.fail(f"game {game}: ended by {natural[term]} but python-chess says the game goes on")
        else:
            expected = 1 if outcome[1] is None else (2 if outcome[1] else 0)
            if result != expected:
                rep.fail(f"game {game}: result {result} but python-chess says {expected}")
            kind = outcome[0]
            ok = {0: "CHECKMATE", 1: "STALEMATE", 2: "INSUFFICIENT_MATERIAL", 3: "FIFTY_MOVES", 4: "THREEFOLD_REPETITION"}[term]
            if kind != ok and not (term == 4 and kind == "FIVEFOLD_REPETITION") and not (term == 3 and kind == "SEVENTYFIVE_MOVES"):
                rep.fail(f"game {game}: ended by {natural[term]} but python-chess says {kind}")
    elif outcome is not None:
        rep.fail(f"game {game}: adjudicated or cut off, yet python-chess says it is over ({outcome[0]})")
    # The generator's own counts against an independent recount.
    d_rand, d_check = int(drops[0]), int(drops[1])
    if d_rand != (0 if cfg["keep_random"] else min(len(moves), random_plies)):
        rep.fail(f"game {game}: dropped_random {d_rand} is wrong")
    if d_check != (0 if cfg["keep_in_check"] else in_check_positions):
        rep.fail(f"game {game}: dropped_in_check {d_check}, recount {in_check_positions}")


def verify_games(games: list[dict], cfg: dict) -> Replay:
    rep = Replay()
    for g in games:
        replay_game(rep, g["game"], g["result"], g["termination"], g["moves"], g["rows"], g["drops"], cfg)
    return rep


def run_verify(args) -> int:
    """Replay games stored in the shards of ``--out`` (no engine needed)."""
    out_dir = Path(args.out)
    rep = Replay()
    for path in sorted(out_dir.glob("s*.npz")):
        if rep.games >= args.games:
            break
        cfg, _ = read_shard_meta(path)
        with np.load(path) as z:
            ids, plies, kept_game = z["game_ids"], z["game_plies"], z["game"]
            moves, offs = z["game_moves"], np.concatenate([[0], np.cumsum(z["game_plies"], dtype=np.int64)])
            x, ply, score, move = z["x"], z["ply"], z["score"], z["move"]
            for i, game in enumerate(ids):
                if rep.games >= args.games:
                    break
                sel = np.nonzero(kept_game == game)[0]
                rows = np.zeros(len(sel), ROW_DTYPE)
                rows["ply"], rows["score"], rows["move"] = ply[sel], score[sel], move[sel]
                rows["x"] = x[sel].reshape(-1, 64)
                replay_game(rep, int(game), int(z["game_result"][i]), int(z["game_termination"][i]),
                            moves[offs[i]:offs[i + 1]], rows, z["game_drops"][i], cfg)
    print(json.dumps({"games_replayed": rep.games, "moves": rep.moves, "rows_checked": rep.rows,
                      "failures": rep.failures}, indent=2))
    return 1 if rep.failures else 0


# --------------------------------------------------------------------------- throughput


def run_bench(args) -> int:
    """Speed of the generator at one node budget with 1 and then ``--procs`` simultaneous processes."""
    binary = Path(args.tool) if args.tool else build_tool(Path(tempfile.mkdtemp(prefix="selfplay_bench_")) / "selfplay")
    cfg = {**DEFAULTS, "nodes": args.nodes, "seed": args.seed, "random_plies": args.random_plies, "win_cp": args.win_cp,
           "win_count": args.win_count, "draw_cp": args.draw_cp, "draw_count": args.draw_count, "draw_min_ply": args.draw_min_ply}
    table = []
    for procs in (1, args.procs):
        load0 = os.getloadavg()[0]
        cpu0 = resource.getrusage(resource.RUSAGE_CHILDREN)
        started = time.monotonic()
        with cf.ThreadPoolExecutor(procs) as pool:
            outs = list(pool.map(lambda i: run_tool(binary, tool_args(cfg, i * args.games, args.games, None)),
                                 range(procs)))
        wall = time.monotonic() - started
        cpu1 = resource.getrusage(resource.RUSAGE_CHILDREN)
        cpu = cpu1.ru_utime + cpu1.ru_stime - cpu0.ru_utime - cpu0.ru_stime
        games = [g for out, _ in outs for g in parse_stream(out)]
        played = sum(g["plies"] - min(g["plies"], cfg["random_plies"]) for g in games)  # searched positions
        kept = sum(len(g["rows"]) for g in games)
        table.append({
            "nodes": args.nodes, "processes": procs, "games_each": args.games, "wall_s": round(wall, 2), "cpu_s": round(cpu, 2),
            "load_average_1min_before": round(load0, 2), "load_average_1min_after": round(os.getloadavg()[0], 2),
            "logical_cpus": os.cpu_count(),
            "searched_positions": played, "kept_positions": kept,
            "kept_per_hour_per_process_wall": round(kept * 3600 / wall / procs),
            "kept_per_cpu_hour": round(kept * 3600 / cpu) if cpu else None,
            "nodes_per_second_cpu": round(played * args.nodes / cpu) if cpu else None,
        })
    text = json.dumps(table, indent=2) + "\n"
    if args.summary:
        Path(args.summary).parent.mkdir(parents=True, exist_ok=True)
        Path(args.summary).write_text(text)
    print(text)
    return 0


# --------------------------------------------------------------------------- main


def add_game_flags(p: argparse.ArgumentParser) -> None:
    p.add_argument("--seed", type=int, default=DEFAULTS["seed"], help="run seed; game g plays with splitmix(seed, g)")
    p.add_argument("--nodes", type=int, default=DEFAULTS["nodes"], help="node budget per move (5,000 to 20,000 is the usual range)")
    p.add_argument("--selective", type=int, choices=(0, 1), default=DEFAULTS["selective"])
    p.add_argument("--random-plies", type=int, default=DEFAULTS["random_plies"], help="random opening plies")
    p.add_argument("--max-plies", type=int, default=DEFAULTS["max_plies"])
    p.add_argument("--win-cp", type=int, default=0, help="adjudicate a win after --win-count searched positions at or above this")
    p.add_argument("--win-count", type=int, default=0, help="0 = off")
    p.add_argument("--draw-cp", type=int, default=0, help="adjudicate a draw after --draw-count positions with |score| at or below this")
    p.add_argument("--draw-count", type=int, default=0, help="0 = off")
    p.add_argument("--draw-min-ply", type=int, default=0)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)

    p = sub.add_parser("run", help="generate shards (resumable)")
    p.add_argument("--out", required=True, help="output directory (created; give a new one for a new configuration)")
    p.add_argument("--shards", type=int, required=True, help="number of shards; the run makes --shards x --games-per-shard games")
    p.add_argument("--games-per-shard", type=int, default=DEFAULTS["games_per_shard"])
    p.add_argument("--workers", type=int, default=1, help=f"generator processes at once (at most {MAX_WORKERS}); the output does not depend on it")
    p.add_argument("--tool", help="a built generator (default: build one inside --out)")
    p.add_argument("--eval-file", help="an exported network (scripts/export_net_for_core.py); default the classic evaluation")
    p.add_argument("--keep-random", action="store_true")
    p.add_argument("--keep-in-check", action="store_true")
    p.add_argument("--keep-captures", action="store_true")
    p.add_argument("--keep-mate", action="store_true")
    p.add_argument("--compare", nargs="*", metavar="NAME=report.json", help="reports of other datasets to put next to ours")
    p.add_argument("--done-file", help="written when the run has finished and the report is written")
    add_game_flags(p)

    p = sub.add_parser("report", help="summarize a finished output directory")
    p.add_argument("--out", required=True)
    p.add_argument("--compare", nargs="*", metavar="NAME=report.json")
    p.add_argument("--summary", help="also write the report here")

    p = sub.add_parser("verify", help="replay the stored games in python-chess")
    p.add_argument("--out", required=True)
    p.add_argument("--games", type=int, default=2000)

    p = sub.add_parser("bench", help="generator speed at one node budget, with 1 and N processes")
    p.add_argument("--tool")
    p.add_argument("--games", type=int, default=40, help="games per process")
    p.add_argument("--procs", type=int, default=3)
    p.add_argument("--summary")
    add_game_flags(p)

    args = parser.parse_args(argv)
    if args.command == "run":
        return run(args)
    if args.command == "report":
        return run_report(args)
    if args.command == "verify":
        return run_verify(args)
    return run_bench(args)


if __name__ == "__main__":
    sys.exit(main())
