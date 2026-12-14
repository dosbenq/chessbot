"""``EnginePlayer``: the search plus an evaluation, packaged as a ``Player``.

This is the only class the Elo arena needs. It fixes the strength limit
(depth and/or node count) at construction, as the ``Player`` contract
requires, and delegates the real work to :class:`~chessbot.engine.search.Searcher`.
"""

from __future__ import annotations

from typing import Callable

import chess

from chessbot.engine.search import SearchResult, Searcher


class EnginePlayer:
    """A deterministic alpha-beta chess player.

    Parameters
    ----------
    depth:
        Search exactly this many plies (plus quiescence at the leaves).
    nodes:
        Iterative deepening until this many nodes have been visited; the best
        move of the last completed iteration is played. Depth 1 always
        completes, so with a tiny budget the engine still returns a move (and
        may visit more nodes than the budget in that first iteration).
    name:
        Label for result tables; defaults to ``engine-d3``, ``engine-n20000``
        or ``engine-d3-n20000``.
    evaluate:
        ``f(board) -> centipawns`` from the side to move's perspective. This
        is the single hook through which the search sees the position's value,
        so a learned evaluation can replace the hand-written one. For pickling
        (worker processes) it must be a module-level function or other
        picklable callable.

    selective:
        ``False`` (the default) is the plain full-width search: ``depth=N``
        examines every line N plies deep. ``True`` adds null-move pruning and
        late-move reductions, which skip or shorten lines that are probably
        bad so the engine can look deeper for the same number of nodes. Its
        ``depth`` is then only nominal, and it can overlook things the plain
        search sees. Strength is judged at node budgets (issue #49).

    After each ``choose_move`` the statistics of that search are available as
    ``last_result`` (a :class:`SearchResult`) and through ``last_nodes``,
    ``last_depth`` and ``last_score``.
    """

    def __init__(
        self,
        depth: int | None = None,
        nodes: int | None = None,
        name: str | None = None,
        evaluate: Callable[[chess.Board], int] | None = None,
        selective: bool = False,
    ):
        if depth is None and nodes is None:
            raise ValueError("EnginePlayer needs a depth, a node budget, or both")
        if depth is not None and depth < 1:
            raise ValueError("depth must be at least 1")
        if nodes is not None and nodes < 1:
            raise ValueError("nodes must be at least 1")
        self.depth = depth
        self.nodes = nodes
        if name is None:
            parts = []
            if depth is not None:
                parts.append(f"d{depth}")
            if nodes is not None:
                parts.append(f"n{nodes}")
            name = "engine-" + "-".join(parts) + ("-sel" if selective else "")
        self.name = name
        self.selective = selective
        self._searcher = Searcher(evaluate, selective=selective)
        self.last_result: SearchResult | None = None

    def new_game(self) -> None:
        """Reset per-game state. The search keeps none between moves, but the
        statistics of the previous game are dropped."""
        self.last_result = None

    def choose_move(self, board: chess.Board) -> chess.Move:
        """Return the best legal move found within the configured limits."""
        result = self._searcher.search(board, depth=self.depth, nodes=self.nodes)
        self.last_result = result
        return result.move

    # Convenience accessors for the last search (None before the first move).
    @property
    def last_nodes(self) -> int | None:
        return None if self.last_result is None else self.last_result.nodes

    @property
    def last_depth(self) -> int | None:
        return None if self.last_result is None else self.last_result.depth

    @property
    def last_score(self) -> int | None:
        return None if self.last_result is None else self.last_result.score

    def __repr__(self) -> str:
        return f"EnginePlayer(name={self.name!r})"
