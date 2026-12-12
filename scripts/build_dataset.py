"""Build the training dataset from the open Lichess evaluation database.

    uv run --group train python scripts/build_dataset.py --data-dir data

Two stages (both run by default, either can be run alone):

  fetch  Download a capped PREFIX of ``lichess_db_eval.jsonl.zst`` with HTTP range
         requests, one connection at a time, resuming from what is already on disk.
         The file is a single zstd frame, so it cannot be entered mid-way: the only
         honest way to read it is from the start.  Total bytes received over all
         runs are recorded in ``build_state.json`` and never exceed ``--hard-cap``.
  build  Decode the cached prefix, keep a fixed hash-selected fraction of the
         positions (so the sample spans the whole prefix), filter, convert to the
         feature/target contract in ``chessbot/nn`` and write the arrays plus a report.

The same command on the same prefix gives the same files.  Nothing here is committed:
``--data-dir`` (default ``data/``) is git-ignored.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import multiprocessing as mp
import os
import sys
import threading
import time
import urllib.error
import urllib.request
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import numpy as np  # noqa: E402

import chess  # noqa: E402
from chessbot.nn import features as F  # noqa: E402

URL = "https://database.lichess.org/lichess_db_eval.jsonl.zst"
USER_AGENT = "chessbot-dataset-builder/1.0 (open-source chess engine research; single connection)"

HARD_CAP_BYTES = 6_000_000_000  # total compressed bytes received, all runs, all requests
DEFAULT_PREFIX_BYTES = 5_900_000_000  # what the build reads; leaves headroom under the cap

PREFIX_NAME = "lichess_db_eval.jsonl.zst.prefix"
STATE_NAME = "build_state.json"
OUT_DIRNAME = "dataset"

MIN_DEPTH = 20  # deepest available evaluation must have reached at least this depth
SAMPLE_FRACTION = 0.25  # share of distinct FENs kept before filtering (by hash, see select_line)
SPLIT_PERCENT = {"train": 90, "val": 5, "test": 5}
SPLITS = tuple(SPLIT_PERCENT)

HASH_SALT = b"cb32-v1"
CHUNK_BYTES = 16 << 20
SEGMENTS = 10  # the prefix is cut into this many equal slices for the stationarity table


# --------------------------------------------------------------------------- fetch


def _load_state(path: Path) -> dict:
    if path.exists():
        return json.loads(path.read_text())
    return {"network_bytes_total": 0, "etag": None, "content_length": None}


def _save_state(path: Path, state: dict) -> None:
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(state, indent=2, sort_keys=True))
    os.replace(tmp, path)


def fetch_prefix(data_dir: Path, prefix_bytes: int, hard_cap: int, retries: int = 8) -> Path:
    """Make sure ``data_dir/raw/PREFIX_NAME`` holds the first ``prefix_bytes`` of the file."""
    if prefix_bytes > hard_cap:
        raise SystemExit(f"--prefix-bytes {prefix_bytes} exceeds the hard cap {hard_cap}")
    raw_dir = data_dir / "raw"
    raw_dir.mkdir(parents=True, exist_ok=True)
    path = raw_dir / PREFIX_NAME
    state_path = data_dir / STATE_NAME
    state = _load_state(state_path)
    have = path.stat().st_size if path.exists() else 0
    # The state can lag behind the file after a crash; never under-count.
    state["network_bytes_total"] = max(state["network_bytes_total"], have)

    attempt = 0
    last_save = time.monotonic()
    while have < prefix_bytes:
        budget = hard_cap - state["network_bytes_total"]
        if budget <= 0:
            raise SystemExit(f"hard cap of {hard_cap} bytes reached; prefix on disk is {have} bytes")
        end = min(prefix_bytes, have + budget) - 1  # inclusive
        request = urllib.request.Request(
            URL, headers={"User-Agent": USER_AGENT, "Range": f"bytes={have}-{end}"}
        )
        try:
            with urllib.request.urlopen(request, timeout=60) as response:
                if response.status != 206:
                    raise OSError(f"expected 206 Partial Content, got {response.status}")
                etag = response.headers.get("ETag")
                total = int(response.headers["Content-Range"].rsplit("/", 1)[1])
                if state["etag"] not in (None, etag) or state["content_length"] not in (None, total):
                    raise SystemExit("the upstream file changed since the prefix was started; delete raw/ and the state file")
                state["etag"], state["content_length"] = etag, total
                with open(path, "ab") as out:
                    while True:
                        block = response.read(1 << 20)
                        if not block:
                            break
                        out.write(block)
                        have += len(block)
                        state["network_bytes_total"] += len(block)
                        attempt = 0
                        if time.monotonic() - last_save > 20:
                            out.flush()
                            _save_state(state_path, state)
                            last_save = time.monotonic()
                            print(
                                f"[fetch] {have / 1e9:.3f} GB of {prefix_bytes / 1e9:.3f} GB "
                                f"(network total {state['network_bytes_total'] / 1e9:.3f} GB, cap {hard_cap / 1e9:.1f} GB)",
                                file=sys.stderr, flush=True,
                            )
        except (OSError, urllib.error.URLError, TimeoutError) as exc:
            attempt += 1
            have = path.stat().st_size if path.exists() else 0
            _save_state(state_path, state)
            if attempt > retries:
                raise SystemExit(f"giving up after {retries} retries: {exc}")
            delay = min(300, 5 * 2 ** (attempt - 1))
            print(f"[fetch] {exc!r}; retry {attempt}/{retries} in {delay}s from byte {have}", file=sys.stderr, flush=True)
            time.sleep(delay)
        finally:
            have = path.stat().st_size if path.exists() else 0
            _save_state(state_path, state)
    print(f"[fetch] done: prefix {have} bytes, network total {state['network_bytes_total']} bytes", file=sys.stderr)
    return path


# --------------------------------------------------------------------------- main


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--data-dir", default="data", help="git-ignored directory for downloads and arrays (default: data)")
    parser.add_argument("--stage", choices=("all", "fetch", "build"), default="all")
    parser.add_argument("--prefix-bytes", type=int, default=DEFAULT_PREFIX_BYTES, help="compressed bytes of the file to read, from the start")
    parser.add_argument("--hard-cap", type=int, default=HARD_CAP_BYTES, help="never receive more than this many compressed bytes in total, over all runs")
    args = parser.parse_args()
    data_dir = Path(args.data_dir)
    data_dir.mkdir(parents=True, exist_ok=True)
    if args.stage in ("all", "fetch"):
        fetch_prefix(data_dir, args.prefix_bytes, args.hard_cap)
    if args.stage in ("all", "build"):
        raise SystemExit("build stage not implemented yet")
    return 0


if __name__ == "__main__":
    sys.exit(main())
