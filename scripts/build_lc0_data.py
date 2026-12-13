"""Convert Leela Chess Zero's open training files (record version 6) to dataset shards.

    uv run python scripts/build_lc0_data.py convert  FILE.tar [FILE2.tar ...] --out data/lc0_dataset
    uv run python scripts/build_lc0_data.py download --list names.txt --base-url URL --scratch data/lc0_tmp --out data/lc0_dataset
    uv run python scripts/build_lc0_data.py verify   FILE.tar --games 2000 --summary results/lc0-data/verification.json
    uv run python scripts/build_lc0_data.py report   --out data/lc0_dataset

The input is a tar of gzip members, one self-play game each (see ``chessbot/nn/lc0_format.py``).
Members are read from the tar stream and decompressed in memory; nothing is extracted to disk.
The data is published by the Leela Chess Zero project under the Open Database License (contents
under the Database Contents License); see ``chessbot/nn/weights/DATA_LICENCES.md``.

Output, per ``--out`` directory:

  ``sources.json``                    the input files, in the order they were converted
  ``s<src>-<shard>.npz``              one shard per ``--games-per-shard`` games of one input file
  ``report.json`` / ``timings.jsonl`` summary of the whole directory / speed of each run

Each shard is a standard ``.npz`` (stored, not compressed, with fixed timestamps) so the same
input and flags give byte-identical files.  Arrays, one row per kept position, all values from the
side to move's point of view:

  x            uint16 (n, 2, 32)  the dataset row of ``chessbot/nn/features.py``: row 0 ``us``, row 1 ``them``
  y            int16  (n,)        centipawn target, ``q_to_cp(root_q)``, clipped to +-2000
  root_q       float32 (n,)       search value at the root, win - loss, in [-1, 1]
  best_q       float32 (n,)       value of the best move
  root_d       float32 (n,)       draw probability at the root
  best_d       float32 (n,)       draw probability of the best move
  result       int8   (n,)        game result: 1 win, 0 draw, -1 loss for the side to move
  ply          uint16 (n,)        0-based index of the position in its game
  game         uint32 (n,)        0-based index of the game in its input file
  white_to_move uint8 (n,)
  visits       uint32 (n,)        root visit count
  split        uint8  (n,)        0 train, 1 val, 2 test: a hash of the game, so one game is never split
  src          uint16 (n,)        index into ``sources.json``
  config       uint8  (k,)        the flags that shaped the shard, as JSON (a resumed run must match)
  counts       int64  (c,)        the shard's counters, in the order of ``COUNT_NAMES``

Filters, applied in this order to every record; each record is dropped by the first that applies,
and the counts reconcile exactly: ``records_read = kept + sum of the drops``.

  malformed            the record fails a structural check (``validate_records``)
  chess960             the game did not start from the standard position (``--keep-chess960`` keeps it)
  subsample            ``--every K``: keep one position in K per game (the phase is a hash of the game)
  opening_duplicate    a position of the first ``--dedup-plies`` plies already kept earlier in the same shard
  in_check             the side to move is in check (``--keep-in-check`` keeps them)
  capture_or_promotion the best move captures or promotes (``--keep-captures`` keeps them)

A game whose gzip member is broken, or whose size is not a whole number of records, is dropped
whole and counted in ``games_malformed``; its records are not counted as read.

Resumable: a shard that exists is complete (it is written to a temporary file and renamed), so
a rerun skips the games of existing shards without decompressing them.  Dedup is per shard, so
the content of a shard never depends on whether an earlier shard was skipped.
"""

from __future__ import annotations

import argparse
import gzip
import hashlib
import io
import json
import multiprocessing as mp
import os
import re
import sys
import tarfile
import time
import urllib.parse
import urllib.request
import zipfile
from collections import deque
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import numpy as np  # noqa: E402

from chessbot.nn import dataset as D  # noqa: E402
from chessbot.nn import lc0_format as L  # noqa: E402
from chessbot.nn.features import MAX_ACTIVE, TARGET_CLIP  # noqa: E402

USER_AGENT = "chessbot-lc0-converter/1.0 (open-source chess engine research; single connection)"
NAME_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,200}\.tar$")
MAX_WORKERS = 3

FILTERS = ("malformed", "chess960", "subsample", "opening_duplicate", "in_check", "capture_or_promotion")
COUNT_NAMES = ("games_read", "games_malformed", "records_read", *FILTERS, "kept", "games_with_kept_rows")
SPLITS = ("train", "val", "test")
SPLIT_PERCENT = (90, 5, 5)
ARRAY_NAMES = ("x", "y", "root_q", "best_q", "root_d", "best_d", "result", "ply", "game", "white_to_move", "visits", "split", "src")

DEFAULTS = {
    "every": 4,
    "dedup_plies": 16,
    "keep_in_check": False,
    "keep_captures": False,
    "keep_chess960": False,
    "games_per_shard": 2000,
    "limit_games": None,
}


# --------------------------------------------------------------------------- shard files


def write_npz(path: Path, arrays: dict[str, np.ndarray]) -> None:
    """Write a standard ``.npz`` that is byte-identical for identical arrays (stored, fixed timestamps)."""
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


def shard_path(out_dir: Path, src_id: int, shard: int) -> Path:
    return out_dir / f"s{src_id:04d}-{shard:05d}.npz"


def config_bytes(cfg: dict) -> np.ndarray:
    return np.frombuffer(json.dumps(cfg, sort_keys=True).encode(), dtype=np.uint8)


def read_shard_meta(path: Path) -> tuple[dict, dict]:
    """``(config, counts)`` of an existing shard."""
    with np.load(path) as z:
        cfg = json.loads(bytes(z["config"]).decode())
        counts = dict(zip(COUNT_NAMES, (int(v) for v in z["counts"])))
    return cfg, counts


# --------------------------------------------------------------------------- converting games


def game_hash(src_name: str, member: str) -> int:
    return int.from_bytes(hashlib.blake2b(f"{src_name}\0{member}".encode(), digest_size=8).digest(), "little")


def split_of_hash(h: int) -> int:
    bucket = (h >> 8) % 100
    return 0 if bucket < SPLIT_PERCENT[0] else (1 if bucket < SPLIT_PERCENT[0] + SPLIT_PERCENT[1] else 2)


def convert_game(recs: np.ndarray, h: int, cfg: dict, seen: set, counts: dict) -> dict | None:
    """Filter and convert one game's records; returns the arrays of the kept rows (or None)."""
    n = len(recs)
    counts["records_read"] += n
    ply = np.arange(n)
    ok = L.validate_records(recs)
    counts["malformed"] += int((~ok).sum())
    alive = ok.copy()

    if not cfg["keep_chess960"] and not L.starts_from_standard_position(recs[0]):
        counts["chess960"] += int(alive.sum())
        return None
    every = cfg["every"]
    offset = h % every
    sampled = alive & (ply % every == offset)
    counts["subsample"] += int((alive & ~sampled).sum())
    alive = sampled

    rows = np.nonzero(alive)[0]
    if len(rows) == 0:
        return None
    x_all = L.encode_features(recs["planes"][rows])
    keep = np.ones(len(rows), dtype=bool)
    # Opening duplicates: the same network input in the first plies, already kept earlier in this shard.
    for j in range(len(rows)):
        if ply[rows[j]] < cfg["dedup_plies"]:
            key = x_all[j].tobytes()
            if key in seen:
                keep[j] = False
            else:
                seen.add(key)
    counts["opening_duplicate"] += int((~keep).sum())
    rows, x_all = rows[keep], x_all[keep]

    if not cfg["keep_in_check"] and len(rows):
        checked = np.array([L.in_check(recs["planes"][r]) for r in rows])
        counts["in_check"] += int(checked.sum())
        rows, x_all = rows[~checked], x_all[~checked]
    if not cfg["keep_captures"] and len(rows):
        cap = L.best_move_is_capture_or_promotion(recs[rows])
        counts["capture_or_promotion"] += int(cap.sum())
        rows, x_all = rows[~cap], x_all[~cap]
    if len(rows) == 0:
        return None
    kept = recs[rows]
    counts["kept"] += len(rows)
    counts["games_with_kept_rows"] += 1
    return {
        "x": x_all,
        "y": L.q_to_cp(kept["root_q"]),
        "root_q": kept["root_q"].astype(np.float32),
        "best_q": kept["best_q"].astype(np.float32),
        "root_d": kept["root_d"].astype(np.float32),
        "best_d": kept["best_d"].astype(np.float32),
        "result": np.rint(kept["result_q"]).astype(np.int8),
        "ply": rows.astype(np.uint16),
        "white_to_move": (kept["side_to_move"] == 0).astype(np.uint8),
        "visits": kept["visits"].astype(np.uint32),
        "split": np.full(len(rows), split_of_hash(h), dtype=np.uint8),
    }


def process_shard(task: dict) -> dict:
    """Convert the games of one shard and write the shard file.  Runs in a worker process (or inline)."""
    started = time.process_time()
    cfg = task["cfg"]
    counts = {name: 0 for name in COUNT_NAMES}
    seen: set = set()
    parts: list[dict] = []
    games: list[np.ndarray] = []
    for game_index, member, gz in task["games"]:
        try:
            recs = L.parse_records(L.gunzip_game(gz))
        except L.Lc0FormatError:
            counts["games_malformed"] += 1
            continue
        counts["games_read"] += 1
        part = convert_game(recs, game_hash(task["src_name"], member), cfg, seen, counts)
        if part is not None:
            parts.append(part)
            games.append(np.full(len(part["y"]), game_index, dtype=np.uint32))
    total = sum(len(p["y"]) for p in parts)
    arrays: dict[str, np.ndarray] = {}
    if parts:
        for name in ARRAY_NAMES:
            if name in ("game", "src"):
                continue
            arrays[name] = np.concatenate([p[name] for p in parts])
        arrays["game"] = np.concatenate(games)
    else:
        arrays = {
            "x": np.zeros((0, 2, MAX_ACTIVE), np.uint16), "y": np.zeros(0, np.int16),
            "root_q": np.zeros(0, np.float32), "best_q": np.zeros(0, np.float32),
            "root_d": np.zeros(0, np.float32), "best_d": np.zeros(0, np.float32),
            "result": np.zeros(0, np.int8), "ply": np.zeros(0, np.uint16), "game": np.zeros(0, np.uint32),
            "white_to_move": np.zeros(0, np.uint8), "visits": np.zeros(0, np.uint32), "split": np.zeros(0, np.uint8),
        }
    arrays["src"] = np.full(total, task["src_id"], dtype=np.uint16)
    assert counts["records_read"] == counts["kept"] + sum(counts[f] for f in FILTERS), counts
    out = {name: arrays[name] for name in ARRAY_NAMES}
    out["config"] = config_bytes(cfg)
    out["counts"] = np.array([counts[name] for name in COUNT_NAMES], dtype=np.int64)
    write_npz(shard_path(Path(task["out_dir"]), task["src_id"], task["shard"]), out)
    return {"shard": task["shard"], "counts": counts, "cpu_s": time.process_time() - started}


# --------------------------------------------------------------------------- driving a file


def register_source(out_dir: Path, name: str, size: int, origin: str | None) -> int:
    path = out_dir / "sources.json"
    data = json.loads(path.read_text()) if path.exists() else {"sources": []}
    for entry in data["sources"]:
        if entry["name"] == name:
            return entry["id"]
    entry = {"id": len(data["sources"]), "name": name, "bytes": size}
    if origin:
        entry["origin"] = origin
    data["sources"].append(entry)
    tmp = path.with_name("sources.json.tmp")
    tmp.write_text(json.dumps(data, indent=2, sort_keys=True) + "\n")
    os.replace(tmp, path)
    return entry["id"]


def check_existing(path: Path, cfg: dict) -> None:
    old, _ = read_shard_meta(path)
    if old != cfg:
        raise SystemExit(f"{path.name} was written with different flags ({old}); use a new --out directory or delete it")


def convert_tar(
    tar_path: Path, out_dir: Path, cfg: dict, workers: int = 1, origin: str | None = None, log=sys.stderr
) -> dict:
    """Convert one tar file into shards under ``out_dir``; returns the run's timing record."""
    out_dir.mkdir(parents=True, exist_ok=True)
    src_name = tar_path.name
    src_id = register_source(out_dir, src_name, tar_path.stat().st_size, origin)
    workers = max(1, min(workers, MAX_WORKERS))
    started = time.monotonic()
    gps, limit = cfg["games_per_shard"], cfg["limit_games"]
    outstanding: deque = deque()
    results: list[dict] = []
    skipped = 0
    pool = mp.get_context("spawn").Pool(workers) if workers > 1 else None

    def collect(block: bool) -> None:
        while outstanding and (block or len(outstanding) > workers):
            results.append(outstanding.popleft().get())
            if len(results) % 5 == 0:
                print(f"[convert] {src_name}: {len(results)} shards, {time.monotonic() - started:.0f}s", file=log, flush=True)

    def submit(shard: int, games: list) -> None:
        task = {"out_dir": str(out_dir), "src_id": src_id, "src_name": src_name, "shard": shard, "games": games, "cfg": cfg}
        if pool is None:
            class _Done:
                def __init__(self, value):
                    self.value = value

                def get(self):
                    return self.value
            outstanding.append(_Done(process_shard(task)))
        else:
            outstanding.append(pool.apply_async(process_shard, (task,)))
        collect(block=False)

    try:
        with open(tar_path, "rb") as f:
            current: list = []
            game_index = -1
            shard = 0
            for member, _, reader in L.iter_tar_members(f):
                game_index += 1
                if limit is not None and game_index >= limit:
                    break
                shard = game_index // gps
                path = shard_path(out_dir, src_id, shard)
                if path.exists():
                    check_existing(path, cfg)
                    if game_index % gps == 0:
                        skipped += 1
                    continue  # complete shard: skip the member without reading it
                current.append((game_index, member, reader.read()))
                if len(current) == gps:
                    submit(shard, current)
                    current = []
            if current:
                submit(current[0][0] // gps, current)
        collect(block=True)
    finally:
        if pool is not None:
            pool.close()
            pool.join()
    timing = {
        "source": src_name,
        "workers": workers,
        "wall_s": round(time.monotonic() - started, 2),
        "worker_cpu_s": round(sum(r["cpu_s"] for r in results), 2),
        "records_read": sum(r["counts"]["records_read"] for r in results),
        "kept": sum(r["counts"]["kept"] for r in results),
        "shards_written": len(results),
        "shards_skipped": skipped,
    }
    with open(out_dir / "timings.jsonl", "a") as f:
        f.write(json.dumps(timing, sort_keys=True) + "\n")
    return timing


# --------------------------------------------------------------------------- report


def histogram(values: np.ndarray, edges: list[int]) -> dict:
    counts, _ = np.histogram(values, bins=edges)
    return {f"[{edges[i]},{edges[i + 1]})": int(c) for i, c in enumerate(counts)}


CP_EDGES = [-2001, -1000, -500, -300, -200, -100, -50, 0, 1, 51, 101, 201, 301, 501, 1001, 2000, 2001]  # as scripts/build_dataset.py


def summarize(out_dir: Path, compare: Path | None = None) -> dict:
    """Totals over every shard in ``out_dir`` and the distributions of the kept rows."""
    shards = sorted(out_dir.glob("s*-*.npz"))
    if not shards:
        raise SystemExit(f"no shards under {out_dir}")
    totals = {name: 0 for name in COUNT_NAMES}
    ys, parts = [], {name: [] for name in ("root_q", "best_q", "root_d", "result", "ply", "white_to_move", "split", "visits")}
    pieces = []
    configs = set()
    bytes_on_disk = 0
    for path in shards:
        bytes_on_disk += path.stat().st_size
        cfg, counts = read_shard_meta(path)
        configs.add(json.dumps(cfg, sort_keys=True))
        for name in COUNT_NAMES:
            totals[name] += counts[name]
        with np.load(path) as z:
            ys.append(z["y"])
            for name in parts:
                parts[name].append(z[name])
            pieces.append((z["x"][:, 0, :] < 768).sum(axis=1).astype(np.uint8))
    y = np.concatenate(ys)
    arr = {k: np.concatenate(v) for k, v in parts.items()}
    pieces = np.concatenate(pieces)
    assert len(y) == totals["kept"], (len(y), totals["kept"])
    dropped = sum(totals[f] for f in FILTERS)
    report = {
        "config": [json.loads(c) for c in sorted(configs)],
        "shards": len(shards),
        "games_read": totals["games_read"],
        "games_malformed": totals["games_malformed"],
        "records_read": totals["records_read"],
        "dropped_by_filter": {f: totals[f] for f in FILTERS},
        "kept": totals["kept"],
        "reconciles": totals["records_read"] == totals["kept"] + dropped,
        "games_with_kept_rows": totals["games_with_kept_rows"],
        "bytes_on_disk": bytes_on_disk,
        "bytes_per_kept_row": round(bytes_on_disk / max(1, totals["kept"]), 2),
        "split_rows": {s: int((arr["split"] == i).sum()) for i, s in enumerate(SPLITS)},
        "distributions": {
            "target_side_to_move_cp": histogram(y, CP_EDGES),
            "clipped_share": round(float((np.abs(y) == TARGET_CLIP).mean()), 4),
            "mean_abs_target": round(float(np.abs(y).mean()), 2),
            "target_quantiles": {str(q): float(np.quantile(y, q)) for q in (0.01, 0.05, 0.25, 0.5, 0.75, 0.95, 0.99)},
            "side_to_move": {"white": int(arr["white_to_move"].sum()), "black": int((arr["white_to_move"] == 0).sum())},
            "piece_count": {str(i): int(c) for i, c in enumerate(np.bincount(pieces, minlength=33)) if c},
            "result_side_to_move": {str(v): int((arr["result"] == v).sum()) for v in (-1, 0, 1)},
            "mean_root_draw_probability": round(float(arr["root_d"].mean()), 4),
            "mean_abs_root_q": round(float(np.abs(arr["root_q"]).mean()), 4),
            "mean_abs_root_q_minus_best_q": round(float(np.abs(arr["root_q"] - arr["best_q"]).mean()), 4),
            "ply_quantiles": {str(q): float(np.quantile(arr["ply"], q)) for q in (0.05, 0.25, 0.5, 0.75, 0.95)},
            "visits_quantiles": {str(q): float(np.quantile(arr["visits"], q)) for q in (0.05, 0.5, 0.95)},
            "corr_root_q_result": round(float(np.corrcoef(arr["root_q"], arr["result"])[0, 1]), 4),
        },
    }
    timings = out_dir / "timings.jsonl"
    if timings.exists():
        rows = [json.loads(line) for line in timings.read_text().splitlines() if line.strip()]
        cpu = sum(r["worker_cpu_s"] for r in rows)
        rec = sum(r["records_read"] for r in rows)
        report["speed"] = {
            "runs": len(rows),
            "records_read_in_timed_runs": rec,
            "worker_cpu_s": round(cpu, 1),
            "records_per_second_per_worker": round(rec / cpu, 1) if cpu else None,
            "wall_s": round(sum(r["wall_s"] for r in rows), 1),
        }
    if compare is not None:
        try:
            lichess = D.load_split(compare, "train", mmap=True).y
        except (FileNotFoundError, ValueError):
            lichess = None
        if lichess is not None:
            ly = np.asarray(lichess)
            report["compare_lichess_train"] = {
                "rows": int(len(ly)),
                "target_side_to_move_cp": histogram(ly, CP_EDGES),
                "clipped_share": round(float((np.abs(ly) == TARGET_CLIP).mean()), 4),
                "mean_abs_target": round(float(np.abs(ly).mean()), 2),
                "target_quantiles": {str(q): float(np.quantile(ly, q)) for q in (0.01, 0.05, 0.25, 0.5, 0.75, 0.95, 0.99)},
            }
    return report


# --------------------------------------------------------------------------- downloading


def read_list(path: Path) -> list[str]:
    names = []
    for line in path.read_text().splitlines():
        line = line.split("#", 1)[0].strip()
        if not line:
            continue
        if not NAME_PATTERN.match(line):
            raise SystemExit(f"refusing list entry {line!r}: expected a plain file name ending in .tar")
        names.append(line)
    return names


def source_url(base_url: str, name: str) -> str:
    parsed = urllib.parse.urlparse(base_url)
    if parsed.scheme not in ("https", "http", "file"):
        raise SystemExit(f"unsupported URL scheme {parsed.scheme!r}")
    return base_url.rstrip("/") + "/" + urllib.parse.quote(name)


def fetch(url: str, dest: Path) -> int:
    """Download ``url`` to ``dest`` (through ``dest.part``); returns the byte count.  One connection, no resume."""
    part = dest.with_name(dest.name + ".part")
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    received = 0
    with urllib.request.urlopen(request, timeout=60) as response, open(part, "wb") as out:
        expected = response.headers.get("Content-Length")
        while True:
            block = response.read(1 << 20)
            if not block:
                break
            out.write(block)
            received += len(block)
    if expected is not None and int(expected) != received:
        part.unlink()
        raise SystemExit(f"{url}: received {received} bytes, expected {expected}")
    os.replace(part, dest)
    return received


def completed_sources(out_dir: Path) -> set[str]:
    path = out_dir / "completed.json"
    return set(json.loads(path.read_text())) if path.exists() else set()


def mark_completed(out_dir: Path, name: str) -> None:
    done = completed_sources(out_dir) | {name}
    tmp = out_dir / "completed.json.tmp"
    tmp.write_text(json.dumps(sorted(done), indent=2) + "\n")
    os.replace(tmp, out_dir / "completed.json")


def run_download(args, cfg: dict) -> int:
    names = read_list(Path(args.list))
    if args.max_files is not None:
        names = names[: args.max_files]
    out_dir, scratch = Path(args.out), Path(args.scratch)
    done = completed_sources(out_dir) if out_dir.exists() else set()
    plan = [(name, source_url(args.base_url, name)) for name in names if name not in done]
    for name, url in plan:
        print(f"{'would fetch' if args.dry_run else 'fetch'} {url} -> {scratch.name}/{name}, convert, delete")
    for name in names:
        if name in done:
            print(f"skip {name}: already converted")
    if args.dry_run:
        return 0
    scratch.mkdir(parents=True, exist_ok=True)
    for name, url in plan:
        dest = scratch / name
        size = fetch(url, dest)
        try:
            timing = convert_tar(dest, out_dir, cfg, args.workers, origin=url)
            mark_completed(out_dir, name)
        finally:
            dest.unlink(missing_ok=True)
        print(f"[download] {name}: {size} bytes, {timing['records_read']} records, {timing['kept']} rows, {timing['wall_s']}s", file=sys.stderr)
    return 0


# --------------------------------------------------------------------------- verification


def _verify_chunk(games: list[tuple[int, bytes]]) -> dict:
    total = L.GameCheck()
    for index, gz in games:
        check = L.verify_game(L.parse_records(L.gunzip_game(gz)))
        check.failures = [f"game {index}, {f}" for f in check.failures]
        total.add(check)
    return total.__dict__


def run_verify(args) -> int:
    """Run ``verify_game`` on a sample of games of a file; write the totals."""
    chosen: list[tuple[int, bytes]] = []
    with open(args.tar, "rb") as f:
        index = -1
        for _, _, reader in L.iter_tar_members(f):
            index += 1
            if index % args.stride == 0:
                chosen.append((index, reader.read()))
                if len(chosen) >= args.games:
                    break
    chunks = [chosen[i : i + 20] for i in range(0, len(chosen), 20)]
    started = time.monotonic()
    workers = max(1, min(args.workers, MAX_WORKERS))
    if workers == 1:
        results = [_verify_chunk(c) for c in chunks]
    else:
        with mp.get_context("spawn").Pool(workers) as pool:
            results = pool.map(_verify_chunk, chunks)
    total = L.GameCheck()
    for r in results:
        other = L.GameCheck(**r)
        total.add(other)
    summary = {
        "source": Path(args.tar).name,
        "games_checked": len(chosen),
        "stride": args.stride,
        "seconds": round(time.monotonic() - started, 1),
        **{k: v for k, v in total.__dict__.items() if k != "failures"},
        "first_failures": total.failures,
    }
    summary["games_standard_start"] = summary.pop("starts_at_standard_position")
    summary["games_chess960"] = summary.pop("chess960_game")
    text = json.dumps(summary, indent=2, sort_keys=True) + "\n"
    if args.summary:
        Path(args.summary).parent.mkdir(parents=True, exist_ok=True)
        Path(args.summary).write_text(text)
    print(text)
    return 0


# --------------------------------------------------------------------------- test fixture


def run_fixture(args) -> int:
    """Cut a few real games (optionally only their first plies) out of a file into a small tar for the tests.

    ``--pick INDEX[:PLIES]`` selects the INDEX-th game (0-based), keeping its first PLIES records.  The
    output is deterministic (fixed timestamps) and has the same shape as an official file.
    """
    picks = []
    for item in args.pick:
        index, _, plies = item.partition(":")
        picks.append((int(index), int(plies) if plies else None))
    wanted = {i: k for k, (i, _) in enumerate(picks)}
    found: dict[int, bytes] = {}
    with open(args.tar, "rb") as f:
        for index, (_, _, reader) in enumerate(L.iter_tar_members(f)):
            if index in wanted:
                found[index] = L.gunzip_game(reader.read())
            if len(found) == len(wanted):
                break
    if len(found) != len(wanted):
        raise SystemExit("some picked games are beyond the end of the file")
    Path(args.out).parent.mkdir(parents=True, exist_ok=True)
    with tarfile.open(args.out, "w", format=tarfile.USTAR_FORMAT) as tf:
        for k, (index, plies) in enumerate(picks):
            data = found[index]
            if plies is not None:
                data = data[: plies * L.RECORD_SIZE]
            gz = gzip.compress(data, 9, mtime=0)
            info = tarfile.TarInfo(f"lc0-fixture/game-{k:02d}.gz")
            info.size, info.mtime, info.mode = len(gz), 0, 0o644
            tf.addfile(info, io.BytesIO(gz))
    print(f"wrote {args.out}: {Path(args.out).stat().st_size} bytes, {len(picks)} games")
    return 0


# --------------------------------------------------------------------------- main


def add_filter_flags(p: argparse.ArgumentParser) -> None:
    p.add_argument("--every", type=int, default=DEFAULTS["every"], help="keep one position in K per game (phase: hash of the game); 1 keeps all")
    p.add_argument("--dedup-plies", type=int, default=DEFAULTS["dedup_plies"], help="drop a position of the first N plies already kept earlier in the shard; 0 disables")
    p.add_argument("--keep-in-check", action="store_true", help="do not drop positions where the side to move is in check")
    p.add_argument("--keep-captures", action="store_true", help="do not drop positions whose best move is a capture or promotion")
    p.add_argument("--keep-chess960", action="store_true", help="do not drop games that did not start from the standard position")
    p.add_argument("--games-per-shard", type=int, default=DEFAULTS["games_per_shard"])
    p.add_argument("--limit-games", type=int, help="stop after this many games of each file (smoke tests)")
    p.add_argument("--workers", type=int, default=1, help=f"worker processes (at most {MAX_WORKERS}); the output does not depend on it")


def config_from_args(args) -> dict:
    if args.every < 1 or args.dedup_plies < 0 or args.games_per_shard < 1:
        raise SystemExit("--every and --games-per-shard must be at least 1, --dedup-plies at least 0")
    return {
        "every": args.every,
        "dedup_plies": args.dedup_plies,
        "keep_in_check": bool(args.keep_in_check),
        "keep_captures": bool(args.keep_captures),
        "keep_chess960": bool(args.keep_chess960),
        "games_per_shard": args.games_per_shard,
        "limit_games": args.limit_games,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)

    p = sub.add_parser("convert", help="convert local tar files")
    p.add_argument("tars", nargs="+")
    p.add_argument("--out", default="data/lc0_dataset")
    add_filter_flags(p)

    p = sub.add_parser("download", help="fetch listed files one at a time into a scratch directory, convert, delete")
    p.add_argument("--list", required=True, help="text file with one tar file name per line")
    p.add_argument("--base-url", required=True, help="URL of the directory holding the listed files")
    p.add_argument("--scratch", default="data/lc0_tmp")
    p.add_argument("--out", default="data/lc0_dataset")
    p.add_argument("--max-files", type=int)
    p.add_argument("--dry-run", action="store_true", help="print what would be fetched and exit; no network, no files")
    add_filter_flags(p)

    p = sub.add_parser("verify", help="prove the decoding on a sample of games")
    p.add_argument("tar")
    p.add_argument("--games", type=int, default=2000)
    p.add_argument("--stride", type=int, default=1, help="check every STRIDE-th game of the file")
    p.add_argument("--workers", type=int, default=1)
    p.add_argument("--summary", help="write the totals here as JSON")

    p = sub.add_parser("fixture", help="cut a few real games into a small tar (for the tests)")
    p.add_argument("tar")
    p.add_argument("--out", required=True)
    p.add_argument("--pick", nargs="+", required=True, help="INDEX[:PLIES] ...")

    p = sub.add_parser("report", help="summarize a finished output directory")
    p.add_argument("--out", default="data/lc0_dataset")
    p.add_argument("--compare", help="a directory holding the Lichess dataset (dataset/train_y.npy) to compare targets with")
    p.add_argument("--summary", help="write the report here as JSON")

    args = parser.parse_args(argv)
    if args.command == "convert":
        cfg = config_from_args(args)
        out = Path(args.out)
        for tar in args.tars:
            timing = convert_tar(Path(tar), out, cfg, args.workers)
            print(json.dumps(timing, sort_keys=True))
        report = summarize(out)
        (out / "report.json").write_text(json.dumps(report, indent=2, sort_keys=True) + "\n")
        print(json.dumps({k: report[k] for k in ("records_read", "dropped_by_filter", "kept", "reconciles", "bytes_per_kept_row")}, indent=2))
        return 0
    if args.command == "download":
        return run_download(args, config_from_args(args))
    if args.command == "verify":
        return run_verify(args)
    if args.command == "fixture":
        return run_fixture(args)
    if args.command == "report":
        report = summarize(Path(args.out), Path(args.compare) if args.compare else None)
        text = json.dumps(report, indent=2, sort_keys=True) + "\n"
        (Path(args.out) / "report.json").write_text(text)
        if args.summary:
            Path(args.summary).parent.mkdir(parents=True, exist_ok=True)
            Path(args.summary).write_text(text)
        print(text)
        return 0
    return 2


if __name__ == "__main__":
    sys.exit(main())
