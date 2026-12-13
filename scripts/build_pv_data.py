"""Convert one Leela Chess Zero training file (record version 6) into policy-and-value training shards.

    uv run python scripts/build_pv_data.py convert FILE.tar --out DIR [--every 1] [--workers 3]
    uv run python scripts/build_pv_data.py report --out DIR [--summary results/pv-pilot/data.json]

For training time only (see ``chessbot/nn/lc0_format.py`` for the record layout; this script reuses its
reader and does not change it).  The tar is streamed and each game decompressed in memory.  Output, in
``--out`` (which the caller chooses; nothing is written anywhere else):

  ``s<shard>.npz``   one shard per ``--games-per-shard`` games, standard stored (uncompressed) ``.npz`` files
                     with fixed timestamps, so the same input and flags give byte-identical files

Arrays of a shard, one row per kept position, everything from the side to move's point of view:

  planes   uint64 (n, 12)  twelve bitboards in the side-to-move frame (``chessbot.pv.encoding`` compact form)
  castle, ep, rule50       uint8 (n,)  castling flags, en-passant file + 1, fifty-move counter
  pol_off  int64 (n + 1,)  CSR offsets into ``pol_idx`` / ``pol_p``
  pol_idx  uint16 (m,)     the LEGAL moves of each position (``probabilities >= 0``), Leela indices, ascending
  pol_p    float16 (m,)    the search's visit distribution over them (zeros included, so the legal set is known)
  best_idx uint16 (n,)     the recorded best move (a legal move; it is the arg max of ``pol_p`` in most rows)
  root_q   float32 (n,)    search value, win - loss, in [-1, 1];  root_d  float32 (n,)  search draw probability
  result   int8 (n,)       game result: 1 win, 0 draw, -1 loss for the side to move
  visits   uint32 (n,)     root visits;  ply uint16 (n,)  position in its game;  game uint32 (n,)  game index in the file
  split    uint8 (n,)      0 train, 1 val, 2 test: a hash of the game, so a game is never in two splits
  config, counts           the flags that shaped the shard (JSON) and its counters

Filters, in order: malformed record, Chess960 game, subsample (``--every K``: one position in K per game,
the phase a hash of the game; the default 1 keeps every position, the training script chooses how many it
uses), best move not among the legal moves.  ``records_read = kept + drops`` is checked.  Nothing else is
dropped: unlike the evaluation-network converter, positions in check and positions whose best move is a
capture stay, because a policy has to choose in them.

Resumable: a shard that exists is complete (written to a temporary file and renamed); a rerun skips the
games of existing shards without decompressing them.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import multiprocessing as mp
import os
import sys
import time
import zipfile
from collections import deque
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import numpy as np  # noqa: E402

from chessbot.nn import lc0_format as L  # noqa: E402
from chessbot.pv import encoding as E  # noqa: E402

MAX_WORKERS = 3
SPLIT_PERCENT = (90, 5, 5)
FILTERS = ("malformed", "chess960", "subsample", "best_not_legal")
COUNT_NAMES = ("games_read", "games_malformed", "records_read", *FILTERS, "kept", "best_is_argmax")
DEFAULTS = {"every": 1, "games_per_shard": 1000, "limit_games": None}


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


def game_hash(src_name: str, member: str) -> int:
    return int.from_bytes(hashlib.blake2b(f"{src_name}\0{member}".encode(), digest_size=8).digest(), "little")


def split_of_hash(h: int) -> int:
    bucket = (h >> 8) % 100
    return 0 if bucket < SPLIT_PERCENT[0] else (1 if bucket < SPLIT_PERCENT[0] + SPLIT_PERCENT[1] else 2)


def convert_game(recs: np.ndarray, h: int, cfg: dict, counts: dict) -> dict | None:
    """The kept rows of one game as arrays (vectorised; no board is built), or None."""
    n = len(recs)
    counts["records_read"] += n
    ok = L.validate_records(recs)
    counts["malformed"] += int((~ok).sum())
    if not L.starts_from_standard_position(recs[0]):
        counts["chess960"] += int(ok.sum())
        return None
    ply = np.arange(n)
    sampled = ok & (ply % cfg["every"] == h % cfg["every"])
    counts["subsample"] += int((ok & ~sampled).sum())
    rows = np.nonzero(sampled)[0]
    if len(rows) == 0:
        return None
    kept = recs[rows]
    probs = kept["probabilities"]
    legal = probs >= 0
    best_legal = legal[np.arange(len(rows)), kept["best_idx"].astype(np.int64)]
    counts["best_not_legal"] += int((~best_legal).sum())
    rows, kept, probs, legal = rows[best_legal], kept[best_legal], probs[best_legal], legal[best_legal]
    if len(rows) == 0:
        return None
    counts["kept"] += len(rows)
    counts["best_is_argmax"] += int((probs.argmax(axis=1) == kept["best_idx"]).sum())
    r, c = np.nonzero(legal)  # row-major: indices ascending inside each row
    off = np.zeros(len(rows) + 1, dtype=np.int64)
    np.cumsum(legal.sum(axis=1), out=off[1:])
    out = E.records_to_compact(kept)
    out.update(
        pol_off=off,
        pol_idx=c.astype(np.uint16),
        pol_p=probs[r, c].astype(np.float16),
        best_idx=kept["best_idx"].astype(np.uint16),
        root_q=kept["root_q"].astype(np.float32),
        root_d=kept["root_d"].astype(np.float32),
        result=np.rint(kept["result_q"]).astype(np.int8),
        visits=kept["visits"].astype(np.uint32),
        ply=rows.astype(np.uint16),
        split=np.full(len(rows), split_of_hash(h), dtype=np.uint8),
    )
    return out


ARRAYS = (
    "planes", "castle", "ep", "rule50", "pol_off", "pol_idx", "pol_p", "best_idx",
    "root_q", "root_d", "result", "visits", "ply", "game", "split",
)
EMPTY = {
    "planes": ((0, 12), "<u8"), "castle": ((0,), "u1"), "ep": ((0,), "u1"), "rule50": ((0,), "u1"),
    "pol_off": ((1,), "<i8"), "pol_idx": ((0,), "<u2"), "pol_p": ((0,), "<f2"), "best_idx": ((0,), "<u2"),
    "root_q": ((0,), "<f4"), "root_d": ((0,), "<f4"), "result": ((0,), "i1"), "visits": ((0,), "<u4"),
    "ply": ((0,), "<u2"), "game": ((0,), "<u4"), "split": ((0,), "u1"),
}


def shard_path(out_dir: Path, shard: int) -> Path:
    return out_dir / f"s{shard:05d}.npz"


def config_bytes(cfg: dict) -> np.ndarray:
    return np.frombuffer(json.dumps(cfg, sort_keys=True).encode(), dtype=np.uint8)


def process_shard(task: dict) -> dict:
    """Convert the games of one shard and write the file.  Runs in a worker process (or inline)."""
    started = time.process_time()
    cfg = task["cfg"]
    counts = {name: 0 for name in COUNT_NAMES}
    parts: list[dict] = []
    for game_index, member, gz in task["games"]:
        try:
            recs = L.parse_records(L.gunzip_game(gz))
        except L.Lc0FormatError:
            counts["games_malformed"] += 1
            continue
        counts["games_read"] += 1
        part = convert_game(recs, game_hash(task["src_name"], member), cfg, counts)
        if part is not None:
            part["game"] = np.full(len(part["ply"]), game_index, dtype=np.uint32)
            parts.append(part)
    arrays: dict[str, np.ndarray] = {}
    for name in ARRAYS:
        if not parts:
            shape, dtype = EMPTY[name]
            arrays[name] = np.zeros(shape, dtype=dtype)
        elif name == "pol_off":
            sizes = np.cumsum([0] + [len(p["pol_idx"]) for p in parts[:-1]])
            arrays[name] = np.concatenate([parts[0]["pol_off"][:1]] + [p["pol_off"][1:] + s for p, s in zip(parts, sizes)])
        else:
            arrays[name] = np.concatenate([p[name] for p in parts])
    assert counts["records_read"] == counts["kept"] + sum(counts[f] for f in FILTERS), counts
    assert arrays["pol_off"][-1] == len(arrays["pol_idx"])
    arrays["config"] = config_bytes(cfg)
    arrays["counts"] = np.array([counts[name] for name in COUNT_NAMES], dtype=np.int64)
    write_npz(shard_path(Path(task["out_dir"]), task["shard"]), arrays)
    return {"shard": task["shard"], "counts": counts, "cpu_s": time.process_time() - started}


def read_shard_meta(path: Path) -> tuple[dict, dict]:
    with np.load(path) as z:
        cfg = json.loads(bytes(z["config"]).decode())
        counts = dict(zip(COUNT_NAMES, (int(v) for v in z["counts"])))
    return cfg, counts


def convert_tar(tar_path: Path, out_dir: Path, cfg: dict, workers: int = 1, log=sys.stderr) -> dict:
    out_dir.mkdir(parents=True, exist_ok=True)
    src_name = tar_path.name
    workers = max(1, min(workers, MAX_WORKERS))
    gps, limit = cfg["games_per_shard"], cfg["limit_games"]
    started = time.monotonic()
    pool = mp.get_context("spawn").Pool(workers) if workers > 1 else None
    outstanding: deque = deque()
    done = skipped = 0

    class _Now:
        def __init__(self, value):
            self.value = value

        def get(self):
            return self.value

    def collect(block: bool) -> None:
        nonlocal done
        while outstanding and (block or len(outstanding) > workers):
            outstanding.popleft().get()
            done += 1
            if done % 5 == 0:
                print(f"[convert] {done} shards written, {skipped} skipped, {time.monotonic() - started:.0f}s", file=log, flush=True)

    def submit(shard: int, games: list) -> None:
        task = {"out_dir": str(out_dir), "src_name": src_name, "shard": shard, "games": games, "cfg": cfg}
        outstanding.append(_Now(process_shard(task)) if pool is None else pool.apply_async(process_shard, (task,)))
        collect(block=False)

    try:
        with open(tar_path, "rb") as f:
            current: list = []
            game_index = -1
            shard = -1
            for member, _, reader in L.iter_tar_members(f):
                game_index += 1
                if limit is not None and game_index >= limit:
                    break
                if game_index // gps != shard:
                    if current:
                        submit(shard, current)
                        current = []
                    shard = game_index // gps
                path = shard_path(out_dir, shard)
                if path.exists():
                    old, _ = read_shard_meta(path)
                    if old != cfg:
                        raise SystemExit(f"{path.name} was written with different flags ({old}); use a new --out directory")
                    if game_index % gps == 0:
                        skipped += 1
                    continue
                current.append((game_index, member, reader.read()))
            if current:
                submit(shard, current)
        collect(block=True)
    finally:
        if pool is not None:
            pool.close()
            pool.join()
    return {"shards_written": done, "shards_skipped": skipped, "seconds": round(time.monotonic() - started, 1)}


def report(out_dir: Path) -> dict:
    totals = {name: 0 for name in COUNT_NAMES}
    split_rows = [0, 0, 0]
    split_games: list[set] = [set(), set(), set()]
    legal_total = 0
    shards = sorted(out_dir.glob("s*.npz"))
    cfgs = set()
    for path in shards:
        cfg, counts = read_shard_meta(path)
        cfgs.add(json.dumps(cfg, sort_keys=True))
        for k, v in counts.items():
            totals[k] += v
        with np.load(path) as z:
            split, game = z["split"], z["game"]
            legal_total += int(len(z["pol_idx"]))
            for s in range(3):
                split_rows[s] += int((split == s).sum())
                split_games[s].update(np.unique(game[split == s]).tolist() if len(game) else [])
    if len(cfgs) > 1:
        raise SystemExit("shards were written with different flags")
    kept = max(totals["kept"], 1)
    return {
        "shards": len(shards),
        "config": json.loads(cfgs.pop()) if cfgs else None,
        "counts": totals,
        "positions": {"train": split_rows[0], "val": split_rows[1], "test": split_rows[2]},
        "games_with_rows": {"train": len(split_games[0]), "val": len(split_games[1]), "test": len(split_games[2])},
        "mean_legal_moves": round(legal_total / kept, 2),
        "best_idx_is_argmax_of_probabilities": round(totals["best_is_argmax"] / kept, 4),
        "split_rule": f"hash of the game: {SPLIT_PERCENT[0]}% train, {SPLIT_PERCENT[1]}% val, {SPLIT_PERCENT[2]}% test",
    }


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    c = sub.add_parser("convert")
    c.add_argument("tar", type=Path)
    c.add_argument("--out", type=Path, required=True)
    c.add_argument("--every", type=int, default=DEFAULTS["every"])
    c.add_argument("--games-per-shard", type=int, default=DEFAULTS["games_per_shard"])
    c.add_argument("--limit-games", type=int, default=None)
    c.add_argument("--workers", type=int, default=3)
    r = sub.add_parser("report")
    r.add_argument("--out", type=Path, required=True)
    r.add_argument("--summary", type=Path, help="write the report here as JSON (relative names only)")
    args = ap.parse_args()
    if args.cmd == "convert":
        if args.every < 1 or args.games_per_shard < 1:
            ap.error("--every and --games-per-shard must be at least 1")
        cfg = {"every": args.every, "games_per_shard": args.games_per_shard, "limit_games": args.limit_games}
        print(json.dumps(convert_tar(args.tar, args.out, cfg, args.workers)))
    else:
        rep = report(args.out)
        text = json.dumps(rep, indent=2, sort_keys=True)
        print(text)
        if args.summary:
            args.summary.parent.mkdir(parents=True, exist_ok=True)
            args.summary.write_text(text + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
