"""Reader for the prepared training arrays written by ``scripts/build_dataset.py``.

NumPy only.  PyTorch is imported lazily, and only inside ``torch_batches``.

Layout, per split (``train``, ``val``, ``test``) under ``<data-dir>/dataset/``:

    <split>_x.npy              uint16 (N, 2, 32)  row 0 = ``us`` (side to move), row 1 = ``them``,
                                                  each padded to 32 with ``PAD`` (768)
    <split>_y.npy              int16  (N,)        target: centipawns from the side to move's point
                                                  of view, clipped to +-TARGET_CLIP (mates = the clip)
    <split>_white_to_move.npy  uint8  (N,)        1 when White is to move (analysis only; the
                                                  features already encode the side to move)
    <split>_depth.npy          uint8  (N,)        depth of the source evaluation (capped at 255)
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Iterator, NamedTuple

import numpy as np

from chessbot.nn.features import MAX_ACTIVE, NUM_FEATURES, PAD, TARGET_CLIP

SPLITS = ("train", "val", "test")
DATASET_DIRNAME = "dataset"
ARRAY_NAMES = ("x", "y", "white_to_move", "depth")


def array_path(
    data_dir: str | Path, split: str, name: str, dataset_dirname: str = DATASET_DIRNAME
) -> Path:
    return Path(data_dir) / dataset_dirname / f"{split}_{name}.npy"


@dataclass(frozen=True)
class Split:
    name: str
    x: np.ndarray  # (N, 2, MAX_ACTIVE) uint16
    y: np.ndarray  # (N,) int16
    white_to_move: np.ndarray  # (N,) uint8
    depth: np.ndarray  # (N,) uint8

    def __len__(self) -> int:
        return len(self.y)


class Batch(NamedTuple):
    us: np.ndarray  # (B, MAX_ACTIVE) uint16, padded with PAD
    them: np.ndarray  # (B, MAX_ACTIVE) uint16, padded with PAD
    y: np.ndarray  # (B,) int16 centipawns, side to move's point of view


def load_split(
    data_dir: str | Path, split: str, mmap: bool = False, dataset_dirname: str = DATASET_DIRNAME
) -> Split:
    """Load one split.  ``mmap=True`` maps the arrays instead of reading them into memory."""
    if split not in SPLITS:
        raise ValueError(f"unknown split {split!r}; expected one of {SPLITS}")
    arrays = {}
    for name in ARRAY_NAMES:
        path = array_path(data_dir, split, name, dataset_dirname=dataset_dirname)
        if not path.exists():
            raise FileNotFoundError(f"{path} not found; build it with scripts/build_dataset.py")
        arrays[name] = np.load(path, mmap_mode="r" if mmap else None)
    x, y = arrays["x"], arrays["y"]
    if x.dtype != np.uint16 or x.shape != (len(y), 2, MAX_ACTIVE) or y.dtype != np.int16:
        raise ValueError(f"{split}: unexpected array shapes or dtypes (x {x.dtype}{x.shape}, y {y.dtype}{y.shape})")
    for name in ("white_to_move", "depth"):
        if len(arrays[name]) != len(y):
            raise ValueError(f"{split}: {name} has {len(arrays[name])} rows, y has {len(y)}")
    return Split(split, x, y, arrays["white_to_move"], arrays["depth"])


def validate(split: Split) -> None:
    """Check the contract on a whole split (slow on millions of rows; used by tests and by hand)."""
    for start in range(0, len(split), 1 << 18):  # chunked: a split can have millions of rows
        x = np.asarray(split.x[start : start + (1 << 18)])
        if x.max() > PAD:
            raise ValueError("feature index above PAD")
        active = x < NUM_FEATURES
        counts = active.sum(axis=2, keepdims=True)
        if not np.all(counts >= 2):
            raise ValueError("a view with fewer than two pieces")
        # Padding must be at the end of each view: the real entries are a prefix.
        if not np.all(active == (np.arange(MAX_ACTIVE) < counts)):
            raise ValueError("padding is not at the end of a view")
    y = np.asarray(split.y)
    if y.size and np.abs(y.astype(np.int32)).max() > TARGET_CLIP:
        raise ValueError("target outside the clip range")


def iter_batches(
    split: Split,
    batch_size: int,
    *,
    shuffle: bool = False,
    seed: int = 0,
    epoch: int = 0,
    drop_last: bool = False,
) -> Iterator[Batch]:
    """Yield ``Batch`` tuples of NumPy arrays.  The order is a pure function of ``(seed, epoch)``."""
    if batch_size < 1:
        raise ValueError("batch_size must be at least 1")
    n = len(split)
    order = np.random.default_rng([seed, epoch]).permutation(n) if shuffle else np.arange(n)
    for start in range(0, n, batch_size):
        index = order[start : start + batch_size]
        if drop_last and len(index) < batch_size:
            return
        index = np.sort(index)  # sorted reads are kind to memory maps; the batch is a set anyway
        rows = split.x[index]
        yield Batch(np.ascontiguousarray(rows[:, 0]), np.ascontiguousarray(rows[:, 1]), np.asarray(split.y[index]))


def torch_batches(split: Split, batch_size: int, **kwargs):
    """Like ``iter_batches`` but yields ``(us, them, y)`` tensors: int64, int64, float32.

    Imports PyTorch here, not at module import, so the rest of this module works without it.
    """
    import torch

    for batch in iter_batches(split, batch_size, **kwargs):
        yield (
            torch.from_numpy(batch.us.astype(np.int64)),
            torch.from_numpy(batch.them.astype(np.int64)),
            torch.from_numpy(batch.y.astype(np.float32)),
        )
