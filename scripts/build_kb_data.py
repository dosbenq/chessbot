"""Build the large, unsampled training set for the king-bucketed network (#72), streaming, in a new directory.

Why a new script.  ``scripts/build_dataset.py`` keeps every row of the build in memory, in about three live
copies (about 7.5 GB of rows each at the 59 million positions already on disk, 25 GB at the whole file),
stores both views (the second is a function of the first) and cannot fetch more than a capped sample.  This
script imports its parsing and filtering (``process_frame``, ``position_key``, ``split_of``) unchanged, so the
labels, filters, positions and the 90/5/5 split are the same functions; it only changes how rows are stored.

    plan    read-only: HEAD request and the byte ranges of the file that are not on disk yet (sizes first)
    fetch   download those ranges (resumable) into ``<--raw-dir>`` as ``gap_<offset>.zst``; never touches other files
    build   decode every frame of every ``--source`` directory in parallel, one shard per frame (resumable),
            then deduplicate in file order, split by the position hash and write shuffled training arrays

    uv run --group train python scripts/build_kb_data.py plan   --state <build_state.json>
    uv run --group train python scripts/build_kb_data.py fetch  --state <build_state.json> --raw-dir <data-dir>/kb_raw
    uv run --group train python scripts/build_kb_data.py build  --source <data-dir>/raw --source <data-dir>/kb_raw \
        --out <data-dir>/kb_dataset --workers 6

Output (``--out``): ``train_x.npy`` (N, 32) uint16 (the ``us`` row; the other view is derived), ``train_y.npy``
int16, ``train_depth.npy`` uint8, ``train_white_to_move.npy`` uint8 and the same for ``val`` and ``test``;
``report.json`` (relative names only).  Train rows are written in a seeded random order.

A different source of labelled positions (for instance a Leela Chess Zero training dump) needs only a function
that turns one record into ``(us_row, target_cp, white_to_move, depth, position_key)``; everything after the
per-frame shards (deduplication, hash split, shuffling, the arrays) is source independent.
"""

from __future__ import annotations

import argparse
import json
import multiprocessing as mp
import os
import sys
import time
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import numpy as np  # noqa: E402

import build_dataset as BD  # noqa: E402  (imported, not modified)

SPLITS = BD.SPLITS


# ----------------------------------------------------------------------------------------- plan / fetch


def covered_ranges(state: dict) -> list[tuple[int, int, str]]:
    """``(start, end, name)`` of the remote byte ranges the cached windows hold (whole frames each)."""
    out = []
    for name, win in state["windows"].items():
        if win.get("done") and ("start" in win or win.get("landing") == 0):
            s0 = win.get("start", 0)
            out.append((s0, s0 + win["bytes"], name))
    return sorted(out)


def gaps(state: dict) -> list[tuple[int, int]]:
    """Byte ranges of the file between cached windows.  Both ends are frame boundaries, so each is whole frames."""
    total, cursor, out = state["content_length"], 0, []
    for start, end, _ in covered_ranges(state):
        if start > cursor:
            out.append((cursor, start))
        cursor = max(cursor, end)
    if cursor < total:
        out.append((cursor, total))
    return out


def remote_info() -> tuple[int, str | None]:
    with urllib.request.urlopen(BD._request(0, 0, "HEAD"), timeout=60) as r:
        return int(r.headers["Content-Length"]), r.headers.get("ETag")


def cmd_plan(args) -> int:
    state = json.loads(Path(args.state).read_text())
    length, etag = remote_info()
    same = length == state["content_length"] and etag == state["etag"]
    todo = gaps(state)
    on_disk = sum(e - s for s, e, _ in covered_ranges(state))
    print(json.dumps({
        "remote_content_length": length, "state_content_length": state["content_length"],
        "etag_matches_state": etag == state["etag"], "length_matches_state": length == state["content_length"],
        "cached_windows": len(covered_ranges(state)), "cached_bytes": on_disk,
        "gaps": len(todo), "bytes_to_download": sum(e - s for s, e in todo),
        "largest_gap_bytes": max((e - s for s, e in todo), default=0),
    }, indent=1))
    return 0 if same else 2


def cmd_fetch(args) -> int:
    state = json.loads(Path(args.state).read_text())
    length, etag = remote_info()
    if length != state["content_length"] or etag != state["etag"]:
        raise SystemExit("the remote file changed since the cache was started: the gap offsets no longer line up; not fetching")
    todo = gaps(state)
    need = sum(e - s for s, e in todo)
    if need > args.max_bytes:
        raise SystemExit(f"{need} bytes to fetch exceeds --max-bytes {args.max_bytes}")
    raw = Path(args.raw_dir)
    raw.mkdir(parents=True, exist_ok=True)
    received = 0
    for start, end in todo:
        path = raw / f"gap_{start:012d}.zst"
        have = path.stat().st_size if path.exists() else 0
        tries = 0
        while start + have < end:
            req = BD._request(start + have, end - 1)
            try:
                with urllib.request.urlopen(req, timeout=60) as r:
                    if r.headers.get("ETag") != etag:
                        raise SystemExit("ETag changed during the download")
                    with open(path, "ab") as f:
                        while chunk := r.read(1 << 20):
                            f.write(chunk)
                            have += len(chunk)
                            received += len(chunk)
                tries = 0
            except (OSError, urllib.error.URLError) as exc:  # includes timeouts and dropped connections: resume
                tries += 1
                if tries > 8:
                    raise SystemExit(f"giving up on {path.name}: {exc}")
                have = path.stat().st_size if path.exists() else 0
                time.sleep(min(60, 2**tries))
        print(f"[fetch] {path.name} complete ({have / 1e6:.0f} MB)", file=sys.stderr, flush=True)
    print(f"[fetch] done, {received / 1e9:.2f} GB received this run", file=sys.stderr)
    return 0


# ----------------------------------------------------------------------------------------- build


def frame_tasks(sources: list[Path]) -> list[tuple[str, int, int]]:
    tasks = []
    for source in sources:
        for path in sorted(source.glob("*.zst")):
            for offset, length in BD.walk_frames(path):
                tasks.append((str(path), offset, length))
    return tasks


CONFIG_NAME = "config.json"
SHARD_FORMAT = 1


def shard_config(args) -> dict:
    """Every setting that changes what a shard contains (``--seed``, ``--workers`` and ``--limit-frames`` do not)."""
    return {
        "format": SHARD_FORMAT,
        "sample_fraction": args.sample_fraction,
        "min_depth": args.min_depth,
        "hash_salt": BD.HASH_SALT.decode(),
        "max_active": 32,
        "target_clip": BD.F.TARGET_CLIP,
    }


def check_shard_config(shards_dir: Path, config: dict, assume_flags_match: bool = False) -> None:
    """Refuse to reuse shards built with other settings.

    * ``config.json`` present and equal: reuse.  Present and different: stop, naming the differences.
    * Absent, and no shard files yet: write it.
    * Absent, and shards exist (built before this record existed, "legacy"): stop, unless
      ``--assume-flags-match`` says the operator knows they were built with these settings; the config is then
      written with ``"assumed": true`` so the report can say it was not verified.
    """
    path = shards_dir / CONFIG_NAME
    if path.exists():
        found = json.loads(path.read_text())
        assumed = found.pop("assumed", False)
        if found != config:
            diff = {k: (found.get(k), config.get(k)) for k in sorted(set(found) | set(config)) if found.get(k) != config.get(k)}
            raise SystemExit(
                f"the shards in {shards_dir.name}/ were built with other settings (recorded, requested): {diff}. "
                "Use a new --out directory, or delete the shards, instead of reusing them."
            )
        return
    if any(f for f in shards_dir.glob("*.npz") if not f.name.endswith(".tmp.npz")):
        if not assume_flags_match:
            raise SystemExit(
                f"{shards_dir.name}/ holds shards without a {CONFIG_NAME} (built before the settings were recorded), so their "
                "--min-depth and --sample-fraction cannot be verified. If you know they match the settings now requested, "
                "rerun with --assume-flags-match; otherwise use a new --out directory."
            )
        path.write_text(json.dumps({**config, "assumed": True}, indent=2, sort_keys=True) + "\n")
        return
    path.write_text(json.dumps(config, indent=2, sort_keys=True) + "\n")


def shard_task(task: tuple) -> dict:
    """Decode one frame and write its shard (``us`` rows only).  Skipped when the shard exists."""
    path, offset, length, shard_path, fraction, min_depth = task
    if Path(shard_path).exists():
        return {"skipped": True}
    r = BD.process_frame((path, offset, length, fraction, min_depth))
    tmp = shard_path + ".tmp.npz"
    np.savez(tmp, x=np.ascontiguousarray(r["x"][:, 0]), y=r["y"], white=r["white"], depth=r["depth"], key=r["key"])
    os.replace(tmp, shard_path)
    return {"skipped": False, "counters": r["counters"]}


def split_ids(keys: np.ndarray) -> np.ndarray:
    """Vectorised ``build_dataset.split_of``: 0 train, 1 val, 2 test."""
    bucket = keys % np.uint64(100)
    return np.where(bucket < BD.SPLIT_PERCENT["train"], 0,
                    np.where(bucket < BD.SPLIT_PERCENT["train"] + BD.SPLIT_PERCENT["val"], 1, 2)).astype(np.int8)


def cmd_build(args) -> int:
    out = Path(args.out)
    shards_dir = out / "shards"
    shards_dir.mkdir(parents=True, exist_ok=True)
    check_shard_config(shards_dir, shard_config(args), getattr(args, "assume_flags_match", False))
    sources = [Path(s) for s in args.source]
    frames = frame_tasks(sources)
    if args.limit_frames:
        frames = frames[: args.limit_frames]
    shard_names = [shards_dir / f"{Path(p).stem}_{o:012d}.npz" for p, o, _ in frames]  # stable when sources are added
    tasks = [(p, o, n, str(sp), args.sample_fraction, args.min_depth) for (p, o, n), sp in zip(frames, shard_names)]
    t0 = time.monotonic()
    totals = BD.new_counters()
    done = 0
    with mp.get_context("spawn").Pool(args.workers) as pool:
        for res in pool.imap(shard_task, tasks, chunksize=1):
            done += 1
            if not res["skipped"]:
                BD.merge_counts(totals, res["counters"])
            if done % 25 == 0 or done == len(tasks):
                print(f"[build] shards {done}/{len(tasks)}, {time.monotonic() - t0:.0f}s", file=sys.stderr, flush=True)

    # Pass 2: global deduplication in file order (first occurrence survives), then the hash split.
    shard_paths = shard_names
    keys_list, sizes = [], []
    for p in shard_paths:
        with np.load(p) as z:
            keys_list.append(z["key"])
            sizes.append(len(z["key"]))
    keys = np.concatenate(keys_list)
    del keys_list
    _, first = np.unique(keys, return_index=True)
    keep = np.zeros(len(keys), bool)
    keep[first] = True
    del first
    sid = split_ids(keys)
    sid[~keep] = -1
    counts = {name: int((sid == i).sum()) for i, name in enumerate(SPLITS)}
    print(f"[build] rows {len(keys)}, duplicates {int((~keep).sum())}, splits {counts}", file=sys.stderr, flush=True)

    # Writing.  Val and test keep file order and are appended sequentially.  Train rows are shuffled in two
    # sequential passes (a random bucket file per row, then a seeded permutation inside each bucket), which gives
    # a uniformly random order without random writes into a memory map (those thrash the page cache).
    fields = {"x": (np.uint16, (32,)), "y": (np.int16, ()), "white_to_move": (np.uint8, ()), "depth": (np.uint8, ())}
    maps = {
        name: {f: np.lib.format.open_memmap(out / f"{name}_{f}.npy", "w+", dt, (counts[name],) + sh) for f, (dt, sh) in fields.items()}
        for name in SPLITS
    }
    n_buckets = max(1, counts["train"] // 3_000_000 + 1)
    tmp = out / "tmp_train"
    tmp.mkdir(exist_ok=True)
    handles = {(k, f): open(tmp / f"{f}_{k}.bin", "wb") for k in range(n_buckets) for f in fields}
    bucket_counts = np.zeros(n_buckets, np.int64)
    rng = np.random.default_rng(args.seed)
    cursor = {"val": 0, "test": 0}
    pos = 0
    for p, size in zip(shard_paths, sizes):
        with np.load(p) as z:
            data = {"x": z["x"], "y": z["y"], "white_to_move": z["white"], "depth": z["depth"]}
        s = sid[pos : pos + size]
        pos += size
        for i, name in ((1, "val"), (2, "test")):
            m = s == i
            c = int(m.sum())
            if c:
                for f, arr in data.items():
                    maps[name][f][cursor[name] : cursor[name] + c] = arr[m]
                cursor[name] += c
        m = s == 0
        if m.any():
            which = rng.integers(0, n_buckets, int(m.sum()))
            for k in range(n_buckets):
                sel = which == k
                if sel.any():
                    bucket_counts[k] += int(sel.sum())
                    for f, arr in data.items():
                        handles[(k, f)].write(np.ascontiguousarray(arr[m][sel]).tobytes())
    for h in handles.values():
        h.close()
    offset = 0
    for k in range(n_buckets):
        n = int(bucket_counts[k])
        perm = np.random.default_rng([args.seed, k]).permutation(n)
        for f, (dt, sh) in fields.items():
            arr = np.fromfile(tmp / f"{f}_{k}.bin", dtype=dt).reshape((n,) + sh)
            maps["train"][f][offset : offset + n] = arr[perm]
            (tmp / f"{f}_{k}.bin").unlink()
        offset += n
        print(f"[build] shuffled train bucket {k + 1}/{n_buckets}", file=sys.stderr, flush=True)
    tmp.rmdir()
    assert offset == counts["train"] and cursor == {"val": counts["val"], "test": counts["test"]}
    for name in SPLITS:
        for arr in maps[name].values():
            arr.flush()

    report = {
        "shard_config": json.loads((shards_dir / CONFIG_NAME).read_text()),
        "sources": [s.name for s in sources], "frames": len(tasks), "sample_fraction": args.sample_fraction,
        "min_depth": args.min_depth, "seed_for_train_order": args.seed,
        "lines_read": totals["lines"], "selected_by_hash": totals["selected"], "kept_before_dedup": totals["kept"],
        "filters_sequential_dropped": totals["sequential"], "duplicates_dropped": int((~keep).sum()),
        "split_sizes": counts, "layout": "x: (N, 32) uint16, the side-to-move view in the 768 layout, padded with 768",
        "note": "shard counters only cover shards built in this run (a resumed run reports a partial filter count)",
        "build_seconds": round(time.monotonic() - t0),
    }
    (out / "report.json").write_text(json.dumps(report, indent=2, sort_keys=True) + "\n")
    print(f"[build] done in {time.monotonic() - t0:.0f}s", file=sys.stderr)
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("plan")
    p.add_argument("--state", required=True)
    p.set_defaults(fn=cmd_plan)
    p = sub.add_parser("fetch")
    p.add_argument("--state", required=True)
    p.add_argument("--raw-dir", required=True)
    p.add_argument("--max-bytes", type=int, default=18_000_000_000)
    p.set_defaults(fn=cmd_fetch)
    p = sub.add_parser("build")
    p.add_argument("--source", action="append", required=True, help="directory of .zst windows (repeatable)")
    p.add_argument("--out", required=True)
    p.add_argument("--workers", type=int, default=6)
    p.add_argument("--sample-fraction", type=float, default=1.0)
    p.add_argument("--min-depth", type=int, default=BD.MIN_DEPTH)
    p.add_argument("--seed", type=int, default=0)
    p.add_argument("--limit-frames", type=int)
    p.add_argument("--assume-flags-match", action="store_true",
                   help="reuse legacy shards that have no config.json (built before the settings were recorded) without verification")
    p.set_defaults(fn=cmd_build)
    args = parser.parse_args()
    return args.fn(args)


if __name__ == "__main__":
    sys.exit(main())
