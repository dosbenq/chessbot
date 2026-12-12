"""Reproducible opening positions for paired engine screening tests."""

from __future__ import annotations

import random
from functools import lru_cache
from importlib.resources import files


@lru_cache(maxsize=1)
def get_openings() -> tuple[tuple[str, ...], ...]:
    """Return the large test set as UCI move sequences in its committed order."""
    data = files("chessbot.arena").joinpath("data", "openings.txt")
    return tuple(tuple(line.split()) for line in data.read_text(encoding="ascii").splitlines())


def select_openings(count: int, seed: int = 0) -> list[tuple[str, ...]]:
    """Sample distinct openings in a reproducible order without replacement."""
    pool = get_openings()
    if count < 1:
        raise ValueError("need at least one opening")
    if count > len(pool):
        raise ValueError(f"{count} openings requested but only {len(pool)} exist")
    order = list(pool)
    random.Random(seed).shuffle(order)
    return order[:count]
