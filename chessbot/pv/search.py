"""PUCT Monte-Carlo tree search with batched leaf evaluation.  NumPy and python-chess only.

The network is reached through an *evaluator*: a callable ``(compacts, legal_indices) -> (priors,
values)`` that takes a list of compact positions (``chessbot.pv.encoding``) with, for each, the
Leela indices of its legal moves, and returns for each position the prior probability of every legal
move (same order, sums to 1) and the position's value from the side to move's point of view
(win minus loss, in [-1, 1]).  The torch evaluator lives in ``chessbot.pv.player``; ``HashEvaluator``
below is a torch-free stand-in with arbitrary (random-weight-like) outputs, used by the tests.

Rules of this search (all fixed in the constructor; none reads a clock):

* **Limit**: a fixed number of playouts.  One playout is one descent from the root that ends at a
  leaf, which is either evaluated by the network or scored exactly.  The root's own evaluation is
  not a playout, so the root has ``playouts + 1`` visits when the search ends (a search that proves
  a win stops early).
* **Selection**: PUCT, ``Q + c_puct * P * sqrt(N) / (1 + n)``, ``N`` the parent's visits (virtual
  losses included).  An unvisited child has ``Q = parent mean value - fpu_reduction`` (first-play
  urgency).  Ties go to the lowest Leela move index.  No noise and no temperature.
* **Batching**: up to ``batch_size`` descents are collected before one network call.  Each pending
  descent adds a *virtual loss* (one visit that counts as a loss for the side choosing it) along its
  path so the next descent in the batch goes elsewhere.  A descent that reaches a leaf already
  waiting in the batch ends the batch early (it is not counted).  The batches depend only on the
  search state, so the search is deterministic for a given evaluator.
* **Terminal positions** are scored exactly, never by the network, with the same rules as the arena's
  ``_natural_end`` except the ply cap: checkmate (-1 for the side to move), stalemate, insufficient
  material, fifty moves (halfmove clock 100) and threefold repetition (counted with the game's move
  stack, so a position that already occurred twice before the root is a draw): 0.
* **Proven results**: a node whose move leads to a checkmate is a proven win, a node all of whose
  moves lose is a proven loss; proven nodes are not searched further.  Every leaf is also checked for a
  mate in one for its side to move (checking moves only), which is a proven win.  So a mate in one or two is
  found whatever the network says, and the search stops as soon as the root is a proven win.  A mate
  in one at the root is looked for first, by the rules, before any playout.
* **Final move**: the most visited root move (ties: higher mean value, then lowest index), or the
  quickest proven win.  A single legal move is returned at once; a position without a legal move
  returns ``move=None`` at once.
* The tree is rebuilt for every move (no reuse), which keeps the search a pure function of the
  position, the move stack and the evaluator.
"""

from __future__ import annotations

import hashlib
import math
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field

import chess
import numpy as np

from .encoding import Compact, board_to_compact, legal_move_indices

Evaluator = Callable[[Sequence[Compact], Sequence[np.ndarray]], tuple[list[np.ndarray], list[float]]]

UNEXPANDED, PENDING, EXPANDED, TERMINAL = 0, 1, 2, 3
_DONE, _QUEUED, _COLLISION = 0, 1, 2


class Node:
    """One position in the tree.  ``w`` sums values from this node's side to move's point of view."""

    __slots__ = ("moves", "priors", "kids", "n", "w", "vl", "status", "tval", "solved", "dist")

    def __init__(self) -> None:
        self.moves: list[chess.Move] | None = None
        self.priors: list[float] | None = None
        self.kids: list[Node | None] | None = None
        self.n = 0
        self.w = 0.0
        self.vl = 0
        self.status = UNEXPANDED
        self.tval = 0.0
        self.solved = 0  # +1 the side to move here wins by force, -1 loses, 0 unknown
        self.dist = 0  # plies to the proven result


@dataclass
class SearchResult:
    move: chess.Move | None
    playouts: int = 0  # descents counted (terminal and network leaves)
    evaluations: int = 0  # positions sent to the network
    batches: int = 0
    terminal_visits: int = 0
    max_depth: int = 0
    root_value: float = 0.0  # mean value for the side to move
    solved: int = 0  # +1 proven win, -1 proven loss, 0 neither
    mate_plies: int | None = None  # plies to the mate of the move chosen, when the root is a proven win
    visits: dict[str, int] = field(default_factory=dict)  # UCI move -> visits


class Search:
    def __init__(
        self,
        evaluator: Evaluator,
        playouts: int = 800,
        batch_size: int = 16,
        c_puct: float = 1.5,
        fpu_reduction: float = 0.25,
    ) -> None:
        if playouts < 1 or batch_size < 1:
            raise ValueError("playouts and batch_size must be at least 1")
        self.evaluator = evaluator
        self.playouts = playouts
        self.batch_size = batch_size
        self.c_puct = c_puct
        self.fpu_reduction = fpu_reduction

    # ------------------------------------------------------------------ public

    def search(self, board: chess.Board) -> SearchResult:
        """Search ``board`` (its move stack is used for repetitions; it is not modified)."""
        board = board.copy()
        moves, idx = legal_move_indices(board)
        if not moves:
            return SearchResult(None, root_value=-1.0 if board.is_check() else 0.0, solved=-1 if board.is_check() else 0)
        if len(moves) == 1:
            return SearchResult(moves[0], visits={moves[0].uci(): 0})

        for move in moves:  # an immediate mate is found by the rules, whatever the network says
            board.push(move)
            mate = board.is_checkmate()
            board.pop()
            if mate:
                return SearchResult(move, visits={m.uci(): int(m == move) for m in moves}, root_value=1.0, solved=1, mate_plies=1)

        self._stats = SearchResult(None)
        root = Node()
        priors, values = self.evaluator([board_to_compact(board)], [idx])
        self._stats.evaluations += 1
        self._stats.batches += 1
        self._expand(root, moves, priors[0])
        root.n, root.w = 1, float(values[0])

        done = 0
        while done < self.playouts and not root.solved:
            batch: list[tuple] = []
            collided = False
            while done + len(batch) < self.playouts and len(batch) < self.batch_size and not root.solved:
                kind = self._descend(board, root, batch)
                if kind == _DONE:
                    done += 1
                    self._stats.terminal_visits += 1
                elif kind == _COLLISION:
                    collided = True
                    break
            if batch:
                out_priors, out_values = self.evaluator([b[2] for b in batch], [b[3] for b in batch])
                self._stats.evaluations += len(batch)
                self._stats.batches += 1
                for (node, path, _, _, node_moves), pri, val in zip(batch, out_priors, out_values):
                    self._expand(node, node_moves, pri)
                    self._backup(path, float(val))
                done += len(batch)
            elif collided:
                raise RuntimeError("search made no progress")  # cannot happen: a collision needs a queued leaf

        return self._result(root, done)

    # ------------------------------------------------------------------ internals

    def _expand(self, node: Node, moves: list[chess.Move], priors: np.ndarray) -> None:
        node.moves = moves
        node.priors = [float(p) for p in priors]
        node.kids = [None] * len(moves)
        node.status = EXPANDED

    def _select(self, node: Node) -> int:
        parent_visits = node.n + node.vl
        scale = self.c_puct * math.sqrt(parent_visits if parent_visits > 1 else 1)
        fpu = node.w / node.n - self.fpu_reduction
        best, best_i = -math.inf, 0
        priors = node.priors
        for i, kid in enumerate(node.kids):
            if kid is None or kid.n + kid.vl == 0:
                q, nv = fpu, 0
            else:
                nv = kid.n + kid.vl
                q = -(kid.w + kid.vl) / nv  # each virtual visit counts as a loss for the chooser
            score = q + scale * priors[i] / (1 + nv)
            if score > best:  # strict: the lowest index wins a tie
                best, best_i = score, i
        return best_i

    def _classify(self, board: chess.Board, node: Node) -> bool:
        """Score ``node`` exactly if the game is over there.  Returns True when it is terminal."""
        moves, idx = legal_move_indices(board)
        if not moves:
            node.status = TERMINAL
            if board.is_check():
                node.tval, node.solved, node.dist = -1.0, -1, 0
            else:
                node.tval = 0.0
            return True
        if board.is_insufficient_material() or board.halfmove_clock >= 100 or board.is_repetition(3):
            node.status, node.tval = TERMINAL, 0.0
            return True
        for move in moves:  # a mate in one for the side to move is a proven win: no network needed
            if board.gives_check(move):
                board.push(move)
                mate = board.is_checkmate()
                board.pop()
                if mate:
                    node.status, node.tval, node.solved, node.dist = TERMINAL, 1.0, 1, 1
                    return True
        node.moves, self._leaf_idx = moves, idx
        return False

    def _descend(self, board: chess.Board, root: Node, batch: list) -> int:
        path = [root]
        node = root
        node.vl += 1
        pushed = 0
        try:
            while True:
                if node.solved or node.status == TERMINAL:
                    self._backup(path, float(node.solved) if node.solved else node.tval)
                    self._stats.max_depth = max(self._stats.max_depth, len(path) - 1)
                    return _DONE
                if node.status == PENDING:
                    for p in path:
                        p.vl -= 1
                    return _COLLISION
                if node.status == UNEXPANDED:
                    if self._classify(board, node):
                        continue  # now terminal: handled at the top of the loop
                    node.status = PENDING
                    batch.append((node, path, board_to_compact(board), self._leaf_idx, node.moves))
                    self._stats.max_depth = max(self._stats.max_depth, len(path) - 1)
                    return _QUEUED
                i = self._select(node)
                board.push(node.moves[i])
                pushed += 1
                kid = node.kids[i]
                if kid is None:
                    kid = node.kids[i] = Node()
                kid.vl += 1
                path.append(kid)
                node = kid
        finally:
            for _ in range(pushed):
                board.pop()

    def _backup(self, path: list[Node], value: float) -> None:
        """Add ``value`` (from the point of view of ``path[-1]``'s side to move) up the path; remove the virtual loss."""
        v = value
        for node in reversed(path):
            node.n += 1
            node.w += v
            node.vl -= 1
            v = -v
        for k in range(len(path) - 1, 0, -1):
            child, parent = path[k], path[k - 1]
            if child.solved == -1:
                if parent.solved != 1:
                    parent.solved, parent.dist = 1, child.dist + 1
            elif child.solved == 1 and parent.solved == 0 and all(
                kid is not None and kid.solved == 1 for kid in parent.kids
            ):
                parent.solved, parent.dist = -1, 1 + max(kid.dist for kid in parent.kids)
            else:
                break

    def _result(self, root: Node, done: int) -> SearchResult:
        r = self._stats
        r.playouts = done
        r.root_value = root.w / root.n
        r.solved = root.solved
        r.visits = {m.uci(): (k.n if k is not None else 0) for m, k in zip(root.moves, root.kids)}
        best_i = None
        if root.solved == 1:
            wins = [(k.dist, i) for i, k in enumerate(root.kids) if k is not None and k.solved == -1]
            best_i = min(wins)[1]
            r.mate_plies = min(wins)[0] + 1
        else:
            best_key = None
            for i, k in enumerate(root.kids):
                if k is None or k.n == 0:
                    continue
                key = (k.n, -k.w / k.n, -i)
                if best_key is None or key > best_key:
                    best_key, best_i = key, i
        r.move = root.moves[best_i]
        return r


class HashEvaluator:
    """A torch-free evaluator with arbitrary outputs: a fixed pseudo-random function of the position.

    The tests use it as "a network with random weights": its priors and values carry no chess
    knowledge, so anything the search finds with it (a forced mate) it found by search alone.
    """

    def __init__(self, seed: int = 0, value_scale: float = 0.5) -> None:
        self.seed = seed
        self.value_scale = value_scale
        self.calls = 0

    def __call__(self, compacts, legal_indices):
        self.calls += 1
        priors, values = [], []
        for compact, idx in zip(compacts, legal_indices):
            digest = hashlib.blake2b(repr((self.seed, compact[:3])).encode(), digest_size=8).digest()
            rng = np.random.default_rng(int.from_bytes(digest, "little"))
            logits = rng.normal(size=len(idx))
            p = np.exp(logits - logits.max())
            priors.append(p / p.sum())
            values.append(float(np.clip(rng.normal() * self.value_scale, -1, 1)))
        return priors, values
