"""Loading the shards of ``scripts/build_pv_data.py`` for training.  NumPy only."""

from __future__ import annotations

from pathlib import Path

import numpy as np

from .encoding import NUM_MOVES

SPLITS = {"train": 0, "val": 1, "test": 2}
_KEEP = ("planes", "castle", "ep", "rule50", "pol_idx", "pol_p", "best_idx", "root_q", "root_d", "result", "visits", "ply", "game")


class Dataset:
    """One split of the shards held in memory.  Rows are in file order (games in the order of the tar)."""

    def __init__(self, parts: dict[str, np.ndarray], offsets: np.ndarray) -> None:
        self.a = parts
        self.off = offsets
        self.n = len(parts["best_idx"])

    def __len__(self) -> int:
        return self.n

    def games(self) -> int:
        return len(np.unique(self.a["game"]))

    def batch(self, rows: np.ndarray, blend: float = 0.5) -> dict[str, np.ndarray]:
        """Arrays for the given rows.

        ``policy`` is the dense visit distribution (B, 1858, sums to 1 over the legal moves), ``legal`` the
        legal-move mask, ``value`` the target (win, draw, loss) distribution: ``blend`` times the search's
        (from ``root_q`` and ``root_d``) plus ``1 - blend`` times the game result.
        """
        a = self.a
        rows = np.asarray(rows, dtype=np.int64)
        b = len(rows)
        starts, ends = self.off[rows], self.off[rows + 1]
        lens = ends - starts
        total = int(lens.sum())
        within = np.arange(total) - np.repeat(np.cumsum(lens) - lens, lens)
        flat = np.repeat(starts, lens) + within
        row_ids = np.repeat(np.arange(b), lens)
        cols = a["pol_idx"][flat].astype(np.int64)
        policy = np.zeros((b, NUM_MOVES), dtype=np.float32)
        policy[row_ids, cols] = a["pol_p"][flat]
        policy /= np.maximum(policy.sum(axis=1, keepdims=True), 1e-9)
        legal = np.zeros((b, NUM_MOVES), dtype=bool)
        legal[row_ids, cols] = True
        q, d = a["root_q"][rows].astype(np.float32), a["root_d"][rows].astype(np.float32)
        win = np.clip((1 - d + q) / 2, 0, 1)
        loss = np.clip((1 - d - q) / 2, 0, 1)
        search = np.stack([win, d, loss], axis=1)
        search /= np.maximum(search.sum(axis=1, keepdims=True), 1e-9)
        result = a["result"][rows].astype(np.int64)
        outcome = np.zeros((b, 3), dtype=np.float32)
        outcome[np.arange(b), 1 - result] = 1.0  # +1 -> column 0 (win), 0 -> 1 (draw), -1 -> 2 (loss)
        return {
            "planes": a["planes"][rows],
            "castle": a["castle"][rows],
            "ep": a["ep"][rows],
            "rule50": a["rule50"][rows],
            "policy": policy,
            "legal": legal,
            "value": blend * search + (1 - blend) * outcome,
            "best_idx": a["best_idx"][rows].astype(np.int64),
            "search_q": q,
            "result": result.astype(np.float32),
        }


def load_split(directory: str | Path, split: str, max_positions: int | None = None) -> Dataset:
    """Load ``split`` ("train", "val" or "test") from every shard in ``directory``.

    ``max_positions`` keeps the first rows in file order (whole shards are read until enough rows exist,
    then the arrays are cut), so a smaller training set is a prefix of a larger one.
    """
    want = SPLITS[split]
    chunks: dict[str, list[np.ndarray]] = {k: [] for k in _KEEP}
    sizes: list[np.ndarray] = []
    rows = 0
    for path in sorted(Path(directory).glob("s*.npz")):
        with np.load(path) as z:
            sel = z["split"] == want
            if not sel.any():
                continue
            off = z["pol_off"]
            lens = np.diff(off)
            for k in _KEEP:
                if k in ("pol_idx", "pol_p"):
                    keep_elems = np.repeat(sel, lens)
                    chunks[k].append(z[k][keep_elems])
                else:
                    chunks[k].append(z[k][sel])
            sizes.append(lens[sel])
            rows += int(sel.sum())
        if max_positions is not None and rows >= max_positions:
            break
    if not rows:
        raise ValueError(f"no {split} rows in {directory}")
    parts = {k: np.concatenate(v) for k, v in chunks.items()}
    lens = np.concatenate(sizes)
    if max_positions is not None and rows > max_positions:
        keep = int(lens[:max_positions].sum())
        parts = {k: (v[:keep] if k in ("pol_idx", "pol_p") else v[:max_positions]) for k, v in parts.items()}
        lens = lens[:max_positions]
    offsets = np.zeros(len(lens) + 1, dtype=np.int64)
    np.cumsum(lens, out=offsets[1:])
    return Dataset(parts, offsets)
