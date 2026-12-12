"""Reference opponents: fixed yardsticks the engine is measured against.

They are never changed to make a number look better (see AGENTS.md). Each one
is deterministic given its constructor arguments, so a match against them is
reproducible.
"""

from __future__ import annotations

import atexit
import random
import shlex
from collections.abc import Mapping, Sequence

import chess
import chess.engine


class RandomPlayer:
    """Uniformly random legal move.

    Reproducibility: the generator is reseeded in ``new_game`` from the pair
    ``(seed, game key)``. The arena passes a key built from the game's own
    identity (see ``for_game``) rather than "how many games this process has
    played", because the latter would depend on how games were spread across
    worker processes. Used on its own (no arena), the key is just a counter, so
    game 1, 2, 3... are still repeatable from the seed.
    """

    def __init__(self, seed: int = 0, name: str | None = None) -> None:
        self.seed = seed
        self.name = name or "random"
        self._pending_key: str | None = None
        self._counter = 0
        self._rng = random.Random(f"{seed}:init")

    def for_game(self, key: str) -> None:
        """Make the next ``new_game`` seed from ``key`` (called by the arena)."""
        self._pending_key = key

    def new_game(self) -> None:
        if self._pending_key is not None:
            key, self._pending_key = self._pending_key, None
        else:
            key = f"#{self._counter}"
        self._counter += 1
        # A str seed is hashed with SHA-512 by random.Random, so it does not
        # depend on PYTHONHASHSEED and is identical on every machine.
        self._rng = random.Random(f"{self.seed}:{key}")

    def choose_move(self, board: chess.Board) -> chess.Move:
        # Sort so the choice depends only on the seed, not on the library's
        # internal move-generation order.
        moves = sorted(board.legal_moves, key=lambda m: m.uci())
        return self._rng.choice(moves)


_PIECE_VALUES = {
    chess.PAWN: 1,
    chess.KNIGHT: 3,
    chess.BISHOP: 3,
    chess.ROOK: 5,
    chess.QUEEN: 9,
    chess.KING: 0,  # both sides always have one
}


def material_balance(board: chess.Board, color: chess.Color) -> int:
    """Material of ``color`` minus material of the opponent (pawn = 1)."""
    total = 0
    for piece_type, value in _PIECE_VALUES.items():
        total += value * len(board.pieces(piece_type, color))
        total -= value * len(board.pieces(piece_type, not color))
    return total


class GreedyPlayer:
    """One-ply lookahead: mate if possible, else the best material balance.

    Ties are broken by the lowest UCI string, so the choice never depends on
    move-generation order or randomness.
    """

    def __init__(self, name: str | None = None) -> None:
        self.name = name or "greedy"

    def new_game(self) -> None:
        pass

    def choose_move(self, board: chess.Board) -> chess.Move:
        me = board.turn
        best_move: chess.Move | None = None
        best_key: tuple[int, int] | None = None
        for move in sorted(board.legal_moves, key=lambda m: m.uci()):
            board.push(move)
            key = (1 if board.is_checkmate() else 0, material_balance(board, me))
            board.pop()
            if best_key is None or key > best_key:  # strict: first (lowest uci) wins ties
                best_key, best_move = key, move
        assert best_move is not None, "choose_move called on a position with no legal moves"
        return best_move


class UciPlayer:
    """Any external UCI engine, driven through ``chess.engine``.

    The limit is depth and/or nodes only (never time), so results do not depend
    on the speed of the machine. The engine process starts lazily on the first
    move and is kept between games (starting one per game would be slow);
    ``new_game`` makes the library send ``ucinewgame`` so hash tables clear.

    Note: an external engine may use several threads or its own randomness; set
    ``Threads=1`` through ``options`` if exact reproducibility matters.
    """

    #: Tells the arena it may keep this object alive across games in a worker.
    reuse_between_games = True

    def __init__(
        self,
        command: str | Sequence[str],
        options: Mapping[str, object] | None = None,
        limit: chess.engine.Limit | None = None,
        name: str | None = None,
    ) -> None:
        self.argv = shlex.split(command) if isinstance(command, str) else list(command)
        if not self.argv:
            raise ValueError("empty UCI command")
        if limit is None:
            raise ValueError("UciPlayer needs a limit: depth and/or nodes")
        if limit.depth is None and limit.nodes is None:
            raise ValueError("UciPlayer limit must set depth or nodes")
        if any(
            v is not None
            for v in (limit.time, limit.white_clock, limit.black_clock, limit.white_inc, limit.black_inc, limit.mate, limit.remaining_moves)
        ):
            raise ValueError("wall-clock limits are not allowed: use depth or nodes only")
        self.limit = limit
        self.options = dict(options or {})
        self.name = name or "uci:" + self.argv[0].replace("\\", "/").rsplit("/", 1)[-1]
        self._engine: chess.engine.SimpleEngine | None = None
        self._game_token = object()

    def _ensure_started(self) -> chess.engine.SimpleEngine:
        if self._engine is None:
            engine = chess.engine.SimpleEngine.popen_uci(self.argv)
            try:
                if self.options:
                    engine.configure(self.options)
            except Exception:
                engine.quit()
                raise
            self._engine = engine
            atexit.register(self.close)
        return self._engine

    def new_game(self) -> None:
        self._game_token = object()  # a new token makes chess.engine send ucinewgame

    def choose_move(self, board: chess.Board) -> chess.Move:
        engine = self._ensure_started()
        try:
            result = engine.play(board, self.limit, game=self._game_token)
        except Exception:
            self.close()  # a crashed engine must not poison the next game
            raise
        if result.move is None:
            raise RuntimeError("engine returned no move")
        return result.move

    def close(self) -> None:
        engine, self._engine = self._engine, None
        if engine is not None:
            try:
                engine.quit()
            except Exception:
                engine.close()
