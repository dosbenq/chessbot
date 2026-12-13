"""Streaming reader over directories of ``.npz`` shards (issue #107).  NumPy only.

The shards are the ones written by ``scripts/build_lc0_data.py`` (and, with the same columns, by
``scripts/run_selfplay.py``): one ``.npz`` per few thousand games, named ``s<source>-<shard>.npz``, with

    x       uint16 (n, 2, 32)  feature rows, row 0 ``us`` (side to move), row 1 ``them``
    y       int16  (n,)        the search value in centipawns, side to move's view, clipped to +-2000
    result  int8   (n,)        the game result for the side to move: 1 win, 0 draw, -1 loss
    split   uint8  (n,)        0 train, 1 val, 2 test: a function of the game, so a game is never split
    src     uint16 (n,)        index of the input file in ``sources.json``  (checked when counting)

Why a reader of its own.  A directory is far larger than is sensible to load whole, and the converter
may still be running, so:

* **Only complete sources.**  ``completed.json`` in the directory lists the input files the converter has
  finished.  A shard whose ``src`` is not on the list is skipped, whether it is a leftover of a
  half-converted file or belongs to a source that is still running.  Pass an explicit list (a
  *snapshot*, see ``snapshot_completed``) to freeze what a run may read; the names that were used are
  reported by ``ShardSet.sources_used``.
* **A shuffle across shards.**  Each epoch the chunks (shards) of a split are put in a seeded random
  order and read in *windows* of about ``window_rows`` rows; each window is shuffled as a whole.  So any
  two rows of the split can be neighbours, down to the granularity of one window, and memory is one
  window (plus the one being prepared), not the directory.
* **Exactly once.**  Every row of the requested split is yielded exactly once per epoch (the batch
  iterator carries a partial batch across windows; only the very last batch of an epoch may be short,
  and ``drop_last`` removes it).  The same ``seed`` and ``epoch`` give the same order, byte for byte.
* **By split.**  Only rows of the requested split are ever returned.

Other row sources can be mixed in through the same ``Chunk`` interface (``LichessChunks`` wraps the
prepared arrays of ``chessbot/nn/dataset.py``).  Their rows carry ``result == RESULT_UNKNOWN``.
"""

from __future__ import annotations

import json
import queue
import re
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Iterable, Iterator, NamedTuple, Sequence

import numpy as np

SPLIT_CODES = {"train": 0, "val": 1, "test": 2}
RESULT_UNKNOWN = 2  # rows from a source without game results (the Lichess evaluations)
SHARD_PATTERN = re.compile(r"^s(\d+)-(\d+)\.npz$")
COMPLETED_NAME = "completed.json"
SOURCES_NAME = "sources.json"
REQUIRED = ("x", "y", "result", "split")


class Rows(NamedTuple):
    x: np.ndarray  # (n, 2, 32) uint16
    y: np.ndarray  # (n,) int16
    result: np.ndarray  # (n,) int8; RESULT_UNKNOWN where the source has no game result


def _code(split: str | int) -> int:
    if isinstance(split, str):
        if split not in SPLIT_CODES:
            raise ValueError(f"unknown split {split!r}; expected one of {sorted(SPLIT_CODES)}")
        return SPLIT_CODES[split]
    return int(split)


def _empty() -> Rows:
    return Rows(np.zeros((0, 2, 32), np.uint16), np.zeros(0, np.int16), np.zeros(0, np.int8))


class Chunk:
    """A unit of rows that is read and counted as a whole."""

    name: str

    def count(self, split: int) -> int:  # pragma: no cover - interface
        raise NotImplementedError

    def rows(self, split: int) -> Rows:  # pragma: no cover - interface
        raise NotImplementedError


class NpzShard(Chunk):
    def __init__(self, path: Path, expected_src: int | None = None) -> None:
        self.path = Path(path)
        self.name = self.path.name
        self.expected_src = expected_src
        self._counts: dict[int, int] | None = None

    def _check(self, data) -> None:
        missing = [k for k in REQUIRED if k not in data.files]
        if missing:
            raise ValueError(f"{self.name}: missing arrays {missing}")
        if self.expected_src is not None and "src" in data.files:
            src = np.unique(data["src"])
            if src.size and (src.size != 1 or int(src[0]) != self.expected_src):
                raise ValueError(f"{self.name}: src column {src.tolist()} does not match the file name")

    def count(self, split: int) -> int:
        if self._counts is None:
            with np.load(self.path, allow_pickle=False) as data:
                self._check(data)
                values, counts = np.unique(data["split"], return_counts=True)
            self._counts = {int(v): int(c) for v, c in zip(values, counts)}
        return self._counts.get(split, 0)

    def rows(self, split: int) -> Rows:
        if self.count(split) == 0:
            return _empty()
        with np.load(self.path, allow_pickle=False) as data:
            mask = data["split"] == split
            x, y, result = data["x"], data["y"], data["result"]
            if not mask.all():
                x, y, result = x[mask], y[mask], result[mask]
        return Rows(np.ascontiguousarray(x, np.uint16), np.ascontiguousarray(y, np.int16),
                    np.ascontiguousarray(result, np.int8))


class LichessChunks:
    """The prepared Lichess arrays (``<data-dir>/dataset``) cut into chunks of consecutive rows."""

    def __init__(self, data_dir: str | Path, chunk_rows: int = 1 << 16, splits: Sequence[str] = ("train", "val")) -> None:
        from chessbot.nn.dataset import load_split  # lazy: the reader itself does not need it

        self.chunks: list[Chunk] = []
        for name in splits:
            arrays = load_split(data_dir, name, mmap=True)
            for start in range(0, len(arrays), chunk_rows):
                self.chunks.append(_ArrayChunk(f"lichess-{name}-{start}", arrays, _code(name), start, min(len(arrays), start + chunk_rows)))


class _ArrayChunk(Chunk):
    def __init__(self, name: str, arrays, code: int, start: int, stop: int) -> None:
        self.name, self.arrays, self.code, self.start, self.stop = name, arrays, code, start, stop

    def count(self, split: int) -> int:
        return self.stop - self.start if split == self.code else 0

    def rows(self, split: int) -> Rows:
        if split != self.code:
            return _empty()
        a = self.arrays
        return Rows(np.array(a.x[self.start : self.stop], dtype=np.uint16), np.array(a.y[self.start : self.stop], dtype=np.int16),
                    np.full(self.stop - self.start, RESULT_UNKNOWN, np.int8))


def snapshot_completed(directory: str | Path) -> list[str]:
    """The names listed in ``completed.json`` right now, sorted (take this once and keep it)."""
    names = json.loads((Path(directory) / COMPLETED_NAME).read_text())
    return sorted(str(n) for n in names)


class ShardSet:
    """The complete shards of one directory: which files, from which sources, how many rows per split."""

    def __init__(self, directory: str | Path, completed: Iterable[str] | str | Path | None = None, max_shards: int | None = None) -> None:
        self.directory = Path(directory)
        if completed is None:
            completed = snapshot_completed(self.directory)  # default: what the converter says now
        elif isinstance(completed, (str, Path)):
            completed = json.loads(Path(completed).read_text())
        self.completed = sorted(set(completed))
        sources = json.loads((self.directory / SOURCES_NAME).read_text())["sources"]
        ids = {s["name"]: int(s["id"]) for s in sources}
        unknown = [n for n in self.completed if n not in ids]
        if unknown:
            raise ValueError(f"completed sources not in {SOURCES_NAME}: {unknown[:3]}")
        self.complete_ids = {ids[n] for n in self.completed}
        self.names = {i: n for n, i in ids.items()}
        self.skipped: list[str] = []  # shard files of sources that are not complete
        chunks: list[NpzShard] = []
        for path in sorted(self.directory.iterdir()):
            m = SHARD_PATTERN.match(path.name)
            if not m:
                continue
            src = int(m.group(1))
            if src in self.complete_ids:
                chunks.append(NpzShard(path, src))
            else:
                self.skipped.append(path.name)
        if max_shards is not None:
            chunks = chunks[:max_shards]
        self.chunks: list[Chunk] = chunks

    @property
    def sources_used(self) -> list[str]:
        used = {c.expected_src for c in self.chunks if isinstance(c, NpzShard)}
        return sorted(self.names[i] for i in used)


def background(iterable: Iterable, depth: int = 4) -> Iterator:
    """Run ``iterable`` in a thread, a few items ahead, so reading overlaps with whatever consumes it."""
    out: queue.Queue = queue.Queue(maxsize=depth)
    done = object()

    def produce() -> None:
        try:
            for item in iterable:
                out.put(item)
            out.put(done)
        except BaseException as exc:  # noqa: BLE001 - hand any failure to the consumer
            out.put(exc)

    threading.Thread(target=produce, daemon=True).start()
    while True:
        item = out.get()
        if item is done:
            return
        if isinstance(item, BaseException):
            raise item
        yield item


class ShardReader:
    """Seeded, shuffled passes over one split of a list of chunks."""

    def __init__(self, chunks: Sequence[Chunk], split: str | int, seed: int = 0, window_rows: int = 2_000_000) -> None:
        self.chunks = [c for c in chunks]
        self.split = _code(split)
        self.seed = seed
        self.window_rows = window_rows
        self.counts = [c.count(self.split) for c in self.chunks]
        self.rows_total = int(sum(self.counts))

    def __len__(self) -> int:
        return self.rows_total

    def windows(self, epoch: int = 0) -> Iterator[Rows]:
        """The split in shuffled windows: every row once.  Same ``(seed, epoch)``, same windows."""
        rng = np.random.default_rng([self.seed, epoch])
        order = [i for i in rng.permutation(len(self.chunks)) if self.counts[i] > 0]
        group: list[int] = []
        size = 0
        for i in order + [None]:
            if i is not None:
                group.append(i)
                size += self.counts[i]
            if group and (i is None or size >= self.window_rows):
                parts = [self.chunks[j].rows(self.split) for j in group]
                x = np.concatenate([p.x for p in parts])
                y = np.concatenate([p.y for p in parts])
                r = np.concatenate([p.result for p in parts])
                perm = rng.permutation(len(y))
                yield Rows(x[perm], y[perm], r[perm])
                group, size = [], 0

    def batches(self, epoch: int, batch_size: int, drop_last: bool = False, prefetch: int = 0) -> Iterator[Rows]:
        """Batches of ``batch_size`` rows in the shuffled order, a partial one carried across windows."""
        it = self._batches(epoch, batch_size, drop_last)
        return background(it, prefetch) if prefetch else it

    def _batches(self, epoch: int, batch_size: int, drop_last: bool) -> Iterator[Rows]:
        carry: Rows | None = None
        for window in self.windows(epoch):
            if carry is not None and len(carry.y):
                window = Rows(*(np.concatenate([a, b]) for a, b in zip(carry, window)))
            n = (len(window.y) // batch_size) * batch_size
            for s in range(0, n, batch_size):
                yield Rows(window.x[s : s + batch_size], window.y[s : s + batch_size], window.result[s : s + batch_size])
            carry = Rows(window.x[n:], window.y[n:], window.result[n:])
        if carry is not None and len(carry.y) and not drop_last:
            yield carry

    def all_rows(self, epoch: int = 0) -> Rows:
        """The whole split in memory (for the small validation splits), in the shuffled order of ``epoch``."""
        parts = list(self.windows(epoch))
        if not parts:
            return _empty()
        return Rows(*(np.concatenate([p[i] for p in parts]) for i in range(3)))


def open_reader(sets: Sequence[ShardSet | LichessChunks], split: str, seed: int, window_rows: int = 2_000_000) -> ShardReader:
    chunks: list[Chunk] = []
    for s in sets:
        chunks.extend(s.chunks)
    return ShardReader(chunks, split, seed, window_rows)
