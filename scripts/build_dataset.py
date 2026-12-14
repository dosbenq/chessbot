"""Build the training dataset from the open Lichess evaluation database.

    uv run --group train python scripts/build_dataset.py --data-dir data

Two stages (both run by default, either can be run alone):

  fetch  Download a capped, spread-out sample of ``lichess_db_eval.jsonl.zst``.
         The file is a chain of independent zstd frames (about 6 MB compressed, 32 MiB
         of text each), each preceded by a 12-byte skippable frame that holds the size
         of the frame that follows.  So it can be entered at any frame boundary: this
         script reads one contiguous window from the start of the file plus
         ``--windows`` windows of ``--window-bytes`` at stratified random offsets over
         the rest, using HTTP range requests, one connection at a time, resuming from
         what is already on disk.  Total bytes received over all runs are recorded in
         ``build_state.json`` and never exceed ``--hard-cap``.
  build  Decode every cached frame (in parallel), keep a fixed hash-selected fraction
         of the positions, filter, convert to the feature/target contract in
         ``chessbot/nn`` and write the arrays plus a report.

The same command on the same cached windows gives the same files.  Nothing here is
committed: ``--data-dir`` (default ``data/``) is git-ignored.
"""

from __future__ import annotations

import argparse
import hashlib
import http.client
import json
import multiprocessing as mp
import os
import random
import struct
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import numpy as np  # noqa: E402

import chess  # noqa: E402
from chessbot.nn import dataset as D  # noqa: E402
from chessbot.nn import features as F  # noqa: E402

URL = "https://database.lichess.org/lichess_db_eval.jsonl.zst"
USER_AGENT = "chessbot-dataset-builder/1.0 (open-source chess engine research; single connection)"

HARD_CAP_BYTES = 6_000_000_000  # total compressed bytes received, all runs, all requests
CAP_MARGIN = 20_000_000  # stop this far below the cap: a crash can lose a few seconds of accounting
DEFAULT_PREFIX_BYTES = 2_300_000_000  # window 0: the file from its start, up to this size
DEFAULT_WINDOWS = 36
DEFAULT_WINDOW_BYTES = 80_000_000

STATE_NAME = "build_state.json"
RAW_DIR = "raw"

SKIP_MAGIC = b"\x50\x2a\x4d\x18\x04\x00\x00\x00"  # skippable frame carrying a 4-byte size
ZSTD_MAGIC = b"\x28\xb5\x2f\xfd"
HEADER = 12  # skippable frame header (magic, length 4, size of next frame)
MAX_FRAME = 64 << 20  # sanity bound on a frame; real ones are about 6 MB
SCAN_LIMIT = 16 << 20  # a boundary must show up within this many bytes of a landing offset


# --------------------------------------------------------------------------- frames


def find_frame_start(buf: bytes | bytearray, begin: int = 0) -> int:
    """Offset of the first ``skippable-header + zstd magic`` signature at or after ``begin``, or -1."""
    i = buf.find(SKIP_MAGIC, begin)
    while i != -1:
        if len(buf) >= i + HEADER + 4:
            size = struct.unpack_from("<I", buf, i + 8)[0]
            if buf[i + HEADER : i + HEADER + 4] == ZSTD_MAGIC and 0 < size < MAX_FRAME:
                return i
        else:
            return -1
        i = buf.find(SKIP_MAGIC, i + 1)
    return -1


def walk_frames(path: Path) -> list[tuple[int, int]]:
    """``(offset, total_length)`` of every complete frame in a window file; a partial tail is ignored."""
    frames = []
    end = path.stat().st_size
    pos = 0
    with open(path, "rb") as f:
        while pos + HEADER <= end:
            f.seek(pos)
            magic, length, size = struct.unpack("<III", f.read(HEADER))
            if magic != 0x184D2A50 or length != 4 or pos + HEADER + size > end:
                break
            frames.append((pos, HEADER + size))
            pos += HEADER + size
    return frames


# --------------------------------------------------------------------------- state


def load_state(data_dir: Path) -> dict:
    path = data_dir / STATE_NAME
    state = json.loads(path.read_text()) if path.exists() else {"network_bytes_total": 0, "etag": None, "content_length": None}
    state.setdefault("windows", {})
    return state


def save_state(data_dir: Path, state: dict) -> None:
    tmp = data_dir / (STATE_NAME + ".tmp")
    tmp.write_text(json.dumps(state, indent=2, sort_keys=True))
    os.replace(tmp, data_dir / STATE_NAME)


def reconcile(data_dir: Path, state: dict) -> None:
    """After a crash a window file can hold more bytes than the state counted; never under-count."""
    for name, win in state["windows"].items():
        path = data_dir / RAW_DIR / name
        size = path.stat().st_size if path.exists() else 0
        if size > win.get("counted", 0):
            state["network_bytes_total"] += size - win.get("counted", 0)
            win["counted"] = size


def plan_windows(content_length: int, prefix_bytes: int, windows: int, window_bytes: int, seed: int) -> list[dict]:
    """Landing offsets: window 0 starts at byte 0; the rest are one random offset per stratum of the remainder."""
    plan = [{"name": "win_000.zst", "landing": 0, "target": prefix_bytes}]
    first = prefix_bytes + SCAN_LIMIT
    last = content_length - window_bytes - 2 * MAX_FRAME  # leave room for the window to complete before EOF
    stratum = (last - first) // windows
    rng = random.Random(seed)
    for i in range(windows):
        landing = first + i * stratum + rng.randrange(stratum)
        plan.append({"name": f"win_{i + 1:03d}.zst", "landing": landing, "target": window_bytes})
    return plan


def _request(start: int, end: int, method: str = "GET") -> urllib.request.Request:
    headers = {"User-Agent": USER_AGENT}
    if method == "GET":
        headers["Range"] = f"bytes={start}-{end}"
    return urllib.request.Request(URL, headers=headers, method=method)


def _content_length(state: dict) -> int:
    if state["content_length"] is None:
        with urllib.request.urlopen(_request(0, 0, "HEAD"), timeout=60) as response:
            state["content_length"] = int(response.headers["Content-Length"])
            state["etag"] = response.headers.get("ETag")
    return state["content_length"]


def _check_upstream(state: dict, response) -> None:
    total = int(response.headers["Content-Range"].rsplit("/", 1)[1])
    etag = response.headers.get("ETag")
    if state["content_length"] not in (None, total) or state["etag"] not in (None, etag):
        raise SystemExit("the upstream file changed since the cache was started; delete raw/ and the state file")
    state["content_length"], state["etag"] = total, etag


def fetch_window(data_dir: Path, state: dict, spec: dict, hard_cap: int) -> bool:
    """Complete one window.  Returns False when the cap stops it (the window is then left partial)."""
    path = data_dir / RAW_DIR / spec["name"]
    win = state["windows"].setdefault(spec["name"], {"landing": spec["landing"], "target": spec["target"]})
    win.update(landing=spec["landing"], target=spec["target"])

    frames, have = [], 0
    if path.exists():
        for offset, length in walk_frames(path):
            if have >= spec["target"]:
                break  # whole frames until the target is reached: the window is defined by the target, not by what a run fetched
            frames.append((offset, length))
            have += length
        if path.stat().st_size > have:
            with open(path, "r+b") as f:  # drop a partial last frame left by an interrupted run
                f.truncate(have)
    win["counted"] = max(win.get("counted", 0), have)
    if have >= spec["target"]:
        win.update(done=True, bytes=have, frames=len(frames))
        return True

    # Where the window's first frame sits in the remote file (found once, then remembered).
    if "start" not in win:
        if spec["landing"] == 0:
            win["start"] = 0
        else:
            win["start"] = _find_start(data_dir, state, spec["landing"], hard_cap)
            save_state(data_dir, state)
            if win["start"] is None:
                return False
    attempt = 0
    while have < spec["target"]:
        remaining = hard_cap - CAP_MARGIN - state["network_bytes_total"]
        if remaining <= 0:
            return False
        begin = win["start"] + have
        end = min(win["start"] + spec["target"] + (8 << 20), state["content_length"] - 1)
        try:
            with urllib.request.urlopen(_request(begin, end), timeout=60) as response:
                if response.status != 206:
                    raise OSError(f"expected 206 Partial Content, got {response.status}")
                _check_upstream(state, response)
                pending = bytearray()
                last_save = time.monotonic()
                with open(path, "ab") as out:
                    while have < spec["target"]:
                        if state["network_bytes_total"] >= hard_cap - CAP_MARGIN:
                            return False
                        block = response.read(1 << 20)
                        if not block:
                            break
                        state["network_bytes_total"] += len(block)
                        pending += block
                        attempt = 0
                        while len(pending) >= HEADER:  # write whole frames only
                            size = struct.unpack_from("<I", pending, 8)[0]
                            if len(pending) < HEADER + size:
                                break
                            out.write(pending[: HEADER + size])
                            del pending[: HEADER + size]
                            have += HEADER + size
                            win["counted"] += HEADER + size
                            if have >= spec["target"]:
                                break
                        if time.monotonic() - last_save > 10:
                            out.flush()
                            save_state(data_dir, state)
                            last_save = time.monotonic()
                    # Bytes read but not written (an incomplete frame at the end) were received and are counted.
                if win["start"] + have >= state["content_length"]:
                    break  # end of the file
        except (OSError, urllib.error.URLError, TimeoutError, http.client.HTTPException) as exc:
            attempt += 1
            have = sum(length for _, length in walk_frames(path))
            with open(path, "r+b") as f:
                f.truncate(have)
            save_state(data_dir, state)
            if attempt > 8:
                raise SystemExit(f"giving up on {spec['name']}: {exc}")
            delay = min(300, 5 * 2 ** (attempt - 1))
            print(f"[fetch] {exc!r}; retry {attempt}/8 in {delay}s", file=sys.stderr, flush=True)
            time.sleep(delay)
        finally:
            save_state(data_dir, state)
    frames = walk_frames(path)
    win.update(done=True, bytes=sum(length for _, length in frames), frames=len(frames))
    return True


def _find_start(data_dir: Path, state: dict, landing: int, hard_cap: int) -> int | None:
    """Read from ``landing`` until the first frame signature; the bytes before it are the only waste."""
    attempt = 0
    while True:
        if state["network_bytes_total"] + SCAN_LIMIT > hard_cap - CAP_MARGIN:
            return None
        buf = bytearray()
        try:
            with urllib.request.urlopen(_request(landing, landing + SCAN_LIMIT - 1), timeout=60) as response:
                if response.status != 206:
                    raise OSError(f"expected 206 Partial Content, got {response.status}")
                _check_upstream(state, response)
                searched = 0
                while len(buf) < SCAN_LIMIT:
                    block = response.read(1 << 20)
                    if not block:
                        break
                    state["network_bytes_total"] += len(block)
                    buf += block
                    i = find_frame_start(buf, max(0, searched - HEADER - 4))
                    searched = len(buf)
                    if i != -1:
                        return landing + i
            raise SystemExit(f"no frame boundary within {SCAN_LIMIT} bytes of offset {landing}")
        except (OSError, urllib.error.URLError, TimeoutError, http.client.HTTPException) as exc:
            attempt += 1
            save_state(data_dir, state)
            if attempt > 8:
                raise SystemExit(f"giving up locating a frame at {landing}: {exc}")
            delay = min(300, 5 * 2 ** (attempt - 1))
            print(f"[fetch] {exc!r}; retry {attempt}/8 in {delay}s", file=sys.stderr, flush=True)
            time.sleep(delay)
        finally:
            save_state(data_dir, state)


def fetch_all(data_dir: Path, prefix_bytes: int, windows: int, window_bytes: int, hard_cap: int, seed: int) -> dict:
    (data_dir / RAW_DIR).mkdir(parents=True, exist_ok=True)
    state = load_state(data_dir)
    reconcile(data_dir, state)
    plan = plan_windows(_content_length(state), prefix_bytes, windows, window_bytes, seed)
    state["plan"] = {"prefix_bytes": prefix_bytes, "windows": windows, "window_bytes": window_bytes, "seed": seed}
    save_state(data_dir, state)
    complete = True
    for spec in plan:
        if not fetch_window(data_dir, state, spec, hard_cap):
            complete = False
            print(f"[fetch] cap reached before {spec['name']} completed; stopping cleanly", file=sys.stderr, flush=True)
            break
        print(
            f"[fetch] {spec['name']} done ({state['windows'][spec['name']]['bytes'] / 1e6:.1f} MB); "
            f"network total {state['network_bytes_total'] / 1e9:.3f} GB of cap {hard_cap / 1e9:.1f} GB",
            file=sys.stderr, flush=True,
        )
    state["complete"] = complete
    save_state(data_dir, state)
    return state


# --------------------------------------------------------------------------- parsing one position

MIN_DEPTH = 20  # the deepest available evaluation must have reached at least this depth
SAMPLE_FRACTION = 0.30  # share of the lines kept before filtering, chosen by a hash of the FEN
SPLIT_PERCENT = {"train": 90, "val": 5, "test": 5}
SPLITS = D.SPLITS
HASH_SALT = b"cb32-v1"
LINE_PREFIX = b'{"fen":"'

# Filters, in the order they are applied for the sequential count.
FILTERS = ("malformed", "illegal_position", "in_check", "shallow", "no_best_move", "capture_or_promotion")
PIECE_VALUE = {chess.PAWN: 1, chess.KNIGHT: 3, chess.BISHOP: 3, chess.ROOK: 5, chess.QUEEN: 9}
MATERIAL_BUCKETS = ("<=-5", "-4..-2", "-1..1", "2..4", ">=5")  # White minus Black, in pawns


def line_hash(fen: bytes) -> int:
    return int.from_bytes(hashlib.blake2b(fen, digest_size=8, salt=HASH_SALT).digest()[:4], "little")


def position_key(x: np.ndarray) -> int:
    """64-bit identity of what the network sees (both padded views); also decides the split."""
    return int.from_bytes(hashlib.blake2b(x.tobytes(), digest_size=8, salt=HASH_SALT).digest(), "little")


def split_of(key: int) -> str:
    bucket = key % 100
    if bucket < SPLIT_PERCENT["train"]:
        return "train"
    return "val" if bucket < SPLIT_PERCENT["train"] + SPLIT_PERCENT["val"] else "test"


def material_bucket(diff: int) -> str:
    if diff <= -5:
        return MATERIAL_BUCKETS[0]
    if diff <= -2:
        return MATERIAL_BUCKETS[1]
    if diff <= 1:
        return MATERIAL_BUCKETS[2]
    return MATERIAL_BUCKETS[3] if diff <= 4 else MATERIAL_BUCKETS[4]


def material_diff(board: chess.Board) -> int:
    return sum(
        value * (chess.popcount(board.pieces_mask(pt, chess.WHITE)) - chess.popcount(board.pieces_mask(pt, chess.BLACK)))
        for pt, value in PIECE_VALUE.items()
    )


def deepest(evals: list[dict]) -> dict:
    """The deepest evaluation (ties: more nodes), as the database page recommends."""
    return max(evals, key=lambda e: (e["depth"], e.get("knodes", 0)))


def shallowest(evals: list[dict]) -> dict:
    """The shallowest stored evaluation (ties: fewer nodes)."""
    return min(evals, key=lambda e: (e["depth"], e.get("knodes", 0)))


def select_eval(evals: list[dict], eval_choice: str = "deepest") -> dict:
    """Pick an evaluation from a Lichess record's ``evals`` list."""
    if eval_choice == "deepest":
        return deepest(evals)
    if eval_choice == "shallowest":
        return shallowest(evals)
    raise ValueError(f"unknown eval_choice {eval_choice!r}; expected 'deepest' or 'shallowest'")


def mate_outcome(board: chess.Board, line: str) -> str | None:
    """Play a mate principal variation out; return the colour that got mated, or None if it does not end in mate."""
    board = board.copy(stack=False)
    try:
        for token in line.split():
            board.push(board.parse_uci(token))
    except ValueError:
        return None
    return ("white" if board.turn == chess.WHITE else "black") if board.is_checkmate() else None


def evaluate_line(
    line: bytes,
    evidence: dict,
    min_depth: int = MIN_DEPTH,
    eval_choice: str = "deepest",
    quiet_only: bool = True,
):
    """Parse and filter one database line.

    Returns ``(failed, record, info)``.  ``failed`` lists every filter the position fails, in
    ``FILTERS`` order (empty when kept).  ``record`` is ``(x, y, white_to_move, depth, n_pieces,
    is_mate)`` when kept.  ``info`` is None for malformed or illegal lines, else the number of
    pieces, the side to move and (for centipawn scores) the data for the material check.
    ``evidence`` accumulates the sign-convention evidence over all legal positions.
    """
    try:
        d = json.loads(line)
        fen = d["fen"]
        best = select_eval(d["evals"], eval_choice)
        depth = int(best["depth"])
        pv0 = best["pvs"][0]
        cp, mate = pv0.get("cp"), pv0.get("mate")
        if (cp is None) == (mate is None):
            raise ValueError("score")
    except (ValueError, KeyError, IndexError, TypeError):
        return ["malformed"], None, None
    try:
        board = chess.Board(fen + " 0 1", chess960=True)  # the data writes castling as king-takes-rook
    except ValueError:
        return ["illegal_position"], None, None
    if not board.is_valid():
        return ["illegal_position"], None, None

    white = board.turn == chess.WHITE
    who = "white_to_move" if white else "black_to_move"
    pvs = best["pvs"]
    n_pieces = chess.popcount(board.occupied)

    # Sign-convention evidence: (1) best-first ordering of the principal variations,
    # (2) the side that actually gets mated along a mate principal variation.
    cps = [p["cp"] for p in pvs if "cp" in p]
    if len(cps) >= 3 and len(cps) == len(pvs):
        if all(a <= b for a, b in zip(cps, cps[1:])) and cps[0] < cps[-1]:
            evidence["pv_order"][f"{who}:ascending"] += 1
        elif all(a >= b for a, b in zip(cps, cps[1:])) and cps[0] > cps[-1]:
            evidence["pv_order"][f"{who}:descending"] += 1
    if mate is not None and 0 < abs(mate) <= 6:
        mated = mate_outcome(board, pv0.get("line", ""))
        if mated is not None:
            evidence["mate"][f"{who}:mate{'+' if mate > 0 else '-'}:{mated}_mated"] += 1

    failed = []
    if quiet_only and board.is_check():
        failed.append("in_check")
    if depth < min_depth:
        failed.append("shallow")
    move = None
    try:
        move = board.parse_uci(pv0["line"].split()[0])
    except (ValueError, KeyError, IndexError):
        failed.append("no_best_move")
    if quiet_only and move is not None and (board.is_capture(move) or move.promotion is not None):
        failed.append("capture_or_promotion")
    bucket = None
    if not failed and cp is not None:
        bucket = (who, material_bucket(material_diff(board)), cp)
    info = {"n_pieces": n_pieces, "white": white, "bucket": bucket}
    if failed:
        return failed, None, info
    record = (F.encode(board), F.score_to_target(cp, mate, white), white, min(depth, 255), n_pieces, mate is not None)
    return [], record, info


def new_counters() -> dict:
    return {
        "lines": 0,
        "selected": 0,
        "sequential": {name: 0 for name in FILTERS},
        "independent": {name: 0 for name in FILTERS},
        "kept": 0,
        "selected_legal_pieces": [0] * 33,  # histogram of piece counts before the other filters
        "selected_legal_stm": [0, 0],  # black, white
        "evidence": {"pv_order": {}, "mate": {}, "material": {}},
    }


def process_frame(task: tuple) -> dict:
    """Decode one zstd frame and turn its selected lines into arrays.  Runs in a worker process."""
    import collections

    import zstandard

    if len(task) == 5:
        path, offset, length, fraction, min_depth = task
        eval_choice, quiet_only = "deepest", True
    else:
        path, offset, length, fraction, min_depth, eval_choice, quiet_only = task
    with open(path, "rb") as f:
        f.seek(offset + HEADER)
        data = f.read(length - HEADER)
    text = zstandard.ZstdDecompressor().decompressobj().decompress(data)
    lines = text.split(b"\n")
    counters = new_counters()
    evidence = {"pv_order": collections.Counter(), "mate": collections.Counter()}
    material = collections.defaultdict(lambda: [0, 0, 0, 0])  # n, cp>0, cp<0, sum cp
    threshold = int(fraction * 2**32)
    xs, ys, whites, depths, pieces, mates, keys = [], [], [], [], [], [], []
    for line in lines:
        # Frames are cut at arbitrary bytes: only whole lines count (the first and last are usually partial).
        if not (line.startswith(LINE_PREFIX) and line.endswith(b"}")):
            continue
        counters["lines"] += 1
        if line_hash(line[len(LINE_PREFIX) : line.index(b'"', len(LINE_PREFIX))]) >= threshold:
            continue
        counters["selected"] += 1
        failed, record, info = evaluate_line(line, evidence, min_depth, eval_choice=eval_choice, quiet_only=quiet_only)
        for name in failed:
            counters["independent"][name] += 1
        if failed:
            counters["sequential"][failed[0]] += 1
        if info is not None:
            counters["selected_legal_pieces"][info["n_pieces"]] += 1
            counters["selected_legal_stm"][int(info["white"])] += 1
        if record is None:
            continue
        x, y, white, depth, n_pieces, is_mate = record
        counters["kept"] += 1
        xs.append(x)
        ys.append(y)
        whites.append(white)
        depths.append(depth)
        pieces.append(n_pieces)
        mates.append(is_mate)
        keys.append(position_key(x))
        if info["bucket"] is not None:
            who, name, cp = info["bucket"]
            cell = material[f"{who}:{name}"]
            cell[0] += 1
            cell[1] += cp > 0
            cell[2] += cp < 0
            cell[3] += cp
    counters["evidence"]["pv_order"] = dict(evidence["pv_order"])
    counters["evidence"]["mate"] = dict(evidence["mate"])
    counters["evidence"]["material"] = dict(material)
    n = len(ys)
    return {
        "counters": counters,
        "x": np.stack(xs) if n else np.zeros((0, 2, F.MAX_ACTIVE), np.uint16),
        "y": np.array(ys, np.int16),
        "white": np.array(whites, np.uint8),
        "depth": np.array(depths, np.uint8),
        "pieces": np.array(pieces, np.uint8),
        "mate": np.array(mates, np.uint8),
        "key": np.array(keys, np.uint64),
    }


# --------------------------------------------------------------------------- build


def list_frames(data_dir: Path, state: dict) -> list[tuple[str, int, int, int]]:
    """``(file, offset, length, window_index)`` for every cached frame, in file order."""
    tasks = []
    for name in sorted(state["windows"]):
        path = data_dir / RAW_DIR / name
        if not path.exists():
            continue
        index = int(name[4:7])
        spec_target = state["windows"][name]["target"]
        total = 0
        for offset, length in walk_frames(path):
            if total >= spec_target:
                break
            tasks.append((str(path), offset, length, index))
            total += length
    return tasks


def merge_counts(into: dict, other: dict) -> None:
    for key, value in other.items():
        if isinstance(value, dict):
            into.setdefault(key, {})
            merge_counts(into[key], value)
        elif isinstance(value, list):
            into.setdefault(key, [0] * len(value))
            into[key] = [a + b for a, b in zip(into[key], value)]
        else:
            into[key] = into.get(key, 0) + value


def save_array(path: Path, array: np.ndarray) -> None:
    tmp = path.with_name(path.name + ".tmp")
    with open(tmp, "wb") as f:
        np.save(f, array)
    os.replace(tmp, path)


def histogram(values: np.ndarray, edges: list[int]) -> dict:
    counts, _ = np.histogram(values, bins=edges)
    return {f"[{edges[i]},{edges[i + 1]})": int(c) for i, c in enumerate(counts)}


def build_dataset(
    data_dir: Path,
    fraction: float,
    min_depth: int,
    workers: int,
    limit_frames: int | None = None,
    eval_choice: str = "deepest",
    quiet_only: bool = True,
    dataset_dirname: str = D.DATASET_DIRNAME,
) -> dict:
    state = load_state(data_dir)
    frames = list_frames(data_dir, state)
    if limit_frames:
        frames = frames[:limit_frames]
    if not frames:
        raise SystemExit(f"no cached frames under {data_dir / RAW_DIR}; run --stage fetch first")
    tasks = [
        (path, offset, length, fraction, min_depth, eval_choice, quiet_only)
        for path, offset, length, _ in frames
    ]
    started = time.monotonic()
    results = []
    if workers <= 1:
        results = [process_frame(t) for t in tasks]
    else:
        with mp.get_context("spawn").Pool(workers) as pool:
            for i, result in enumerate(pool.imap(process_frame, tasks), 1):
                results.append(result)
                if i % 50 == 0 or i == len(tasks):
                    print(f"[build] {i}/{len(tasks)} frames, {time.monotonic() - started:.0f}s", file=sys.stderr, flush=True)

    totals = new_counters()
    window_of = np.concatenate([np.full(len(r["y"]), frames[i][3], np.int16) for i, r in enumerate(results)])
    for r in results:
        merge_counts(totals, r["counters"])
    x = np.concatenate([r["x"] for r in results])
    arrays = {k: np.concatenate([r[k] for r in results]) for k in ("y", "white", "depth", "pieces", "mate", "key")}

    # Duplicates: identical network input (colour-mirrored positions, or FENs differing only in castling rights / en
    # passant). The first occurrence in file order survives, so the result does not depend on the worker count.
    _, first = np.unique(arrays["key"], return_index=True)
    keep = np.zeros(len(arrays["key"]), bool)
    keep[first] = True
    duplicates = int((~keep).sum())
    x, window_of = x[keep], window_of[keep]
    arrays = {k: v[keep] for k, v in arrays.items()}
    total_kept = len(arrays["y"])

    # Split by a hash of the position (its network input), so no input appears in two splits.
    split_ids = np.array([split_of(int(k)) for k in arrays["key"]])
    out_dir = data_dir / dataset_dirname
    out_dir.mkdir(parents=True, exist_ok=True)
    split_sizes = {}
    for split in SPLITS:
        mask = split_ids == split
        split_sizes[split] = int(mask.sum())
        save_array(D.array_path(data_dir, split, "x", dataset_dirname=dataset_dirname), x[mask])
        save_array(D.array_path(data_dir, split, "y", dataset_dirname=dataset_dirname), arrays["y"][mask])
        save_array(D.array_path(data_dir, split, "white_to_move", dataset_dirname=dataset_dirname), arrays["white"][mask])
        save_array(D.array_path(data_dir, split, "depth", dataset_dirname=dataset_dirname), arrays["depth"][mask])

    y, white, pieces, depth = arrays["y"], arrays["white"], arrays["pieces"], arrays["depth"]
    white_pov = np.where(white == 1, y, -y).astype(np.int32)

    def mean(a):
        return round(float(np.mean(a)), 4) if len(a) else None

    per_window = {}
    for w in sorted(set(window_of.tolist())):
        m = window_of == w
        per_window[f"win_{w:03d}"] = {
            "kept": int(m.sum()),
            "mean_pieces": mean(pieces[m]),
            "white_to_move_share": mean(white[m]),
            "mean_abs_target": mean(np.abs(y[m])),
            "mean_depth": mean(depth[m]),
            "mate_share": mean(arrays["mate"][m]),
        }

    def corr(a, b):
        return round(float(np.corrcoef(a, b)[0, 1]), 4) if len(a) > 2 else None

    ordering = {}
    for w in sorted(set(window_of.tolist())):
        m = window_of == w
        p, a = pieces[m].astype(float), np.abs(y[m]).astype(float)
        ordering[f"win_{w:03d}"] = {
            "lag1_corr_pieces": corr(p[:-1], p[1:]),
            "lag1_corr_abs_target": corr(a[:-1], a[1:]),
            "index_vs_pieces": corr(np.arange(len(p)), p),
        }

    report = {
        "config": {
            "min_depth": min_depth,
            "eval_choice": eval_choice,
            "quiet_only": quiet_only,
            "dataset_dirname": dataset_dirname,
            "sample_fraction": fraction,
            "split_percent": SPLIT_PERCENT,
            "target_clip": F.TARGET_CLIP,
            "features": {"num_features": F.NUM_FEATURES, "pad": F.PAD, "max_active": F.MAX_ACTIVE},
            "windows": {k: {kk: vv for kk, vv in v.items() if kk != "counted"} for k, v in sorted(state["windows"].items())},
            "network_bytes_total": state["network_bytes_total"],
            "compressed_bytes_decoded": int(sum(f[2] for f in frames)),
            "frames_decoded": len(frames),
        },
        "lines_read": totals["lines"],
        "selected_by_hash": totals["selected"],
        "filters_sequential_dropped": totals["sequential"],
        "filters_independent_failed": totals["independent"],
        "duplicates_dropped": duplicates,
        "kept": total_kept,
        "kept_before_dedup": totals["kept"],
        "split_sizes": split_sizes,
        "distributions": {
            "piece_count": {str(i): int(c) for i, c in enumerate(np.bincount(pieces, minlength=33)) if c},
            "side_to_move": {"white": int((white == 1).sum()), "black": int((white == 0).sum())},
            "target_side_to_move_cp": histogram(y, [-2001, -1000, -500, -300, -200, -100, -50, 0, 1, 51, 101, 201, 301, 501, 1001, 2000, 2001]),
            "target_white_pov_cp": histogram(white_pov, [-2001, -1000, -500, -300, -200, -100, -50, 0, 1, 51, 101, 201, 301, 501, 1001, 2000, 2001]),
            "depth": histogram(depth, [0, 20, 25, 30, 40, 50, 70, 100, 256]),
            "mate_share": mean(arrays["mate"]),
            "clipped_share": mean(np.abs(y) == F.TARGET_CLIP),
            "before_filters_piece_count": {str(i): c for i, c in enumerate(totals["selected_legal_pieces"]) if c},
            "before_filters_side_to_move": {"black": totals["selected_legal_stm"][0], "white": totals["selected_legal_stm"][1]},
        },
        "sign_evidence": totals["evidence"],
        "stationarity_per_window": per_window,
        "ordering_per_window": ordering,
    }
    (out_dir / "report.json").write_text(json.dumps(report, indent=2, sort_keys=True) + "\n")
    print(f"[build] done in {time.monotonic() - started:.0f}s: kept {total_kept}, splits {split_sizes}", file=sys.stderr)
    return report


# --------------------------------------------------------------------------- main


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--data-dir", default="data", help="git-ignored directory for downloads and arrays (default: data)")
    parser.add_argument("--stage", choices=("all", "fetch", "build"), default="all")
    parser.add_argument("--prefix-bytes", type=int, default=DEFAULT_PREFIX_BYTES, help="window 0: read the file from its start up to about this many compressed bytes")
    parser.add_argument("--windows", type=int, default=DEFAULT_WINDOWS, help="further windows at stratified random offsets over the rest of the file")
    parser.add_argument("--window-bytes", type=int, default=DEFAULT_WINDOW_BYTES, help="compressed size of each further window")
    parser.add_argument("--hard-cap", type=int, default=HARD_CAP_BYTES, help="never receive more than this many compressed bytes in total, over all runs")
    parser.add_argument("--seed", type=int, default=0, help="chooses the window offsets")
    parser.add_argument("--sample-fraction", type=float, default=SAMPLE_FRACTION, help="share of lines kept before filtering (hash of the FEN)")
    parser.add_argument("--min-depth", type=int, default=MIN_DEPTH, help="minimum depth of the selected evaluation")
    parser.add_argument("--eval-choice", choices=("deepest", "shallowest"), default="deepest", help="which eval entry to select when a position has multiple")
    parser.add_argument("--include-non-quiet", action="store_true", help="keep positions in check or whose best move is a capture/promotion")
    parser.add_argument("--dataset-dirname", default=D.DATASET_DIRNAME, help="subdirectory under --data-dir to write arrays to (default: dataset)")
    parser.add_argument("--workers", type=int, default=max(1, (os.cpu_count() or 2) - 2), help="processes for the build stage; the output does not depend on it")
    parser.add_argument("--limit-frames", type=int, help="only decode this many frames (smoke tests)")
    args = parser.parse_args()
    data_dir = Path(args.data_dir)
    data_dir.mkdir(parents=True, exist_ok=True)
    if args.stage in ("all", "fetch"):
        fetch_all(data_dir, args.prefix_bytes, args.windows, args.window_bytes, args.hard_cap, args.seed)
    if args.stage in ("all", "build"):
        build_dataset(
            data_dir,
            args.sample_fraction,
            args.min_depth,
            args.workers,
            args.limit_frames,
            eval_choice=args.eval_choice,
            quiet_only=not args.include_non_quiet,
            dataset_dirname=args.dataset_dirname,
        )
    return 0


if __name__ == "__main__":
    sys.exit(main())
