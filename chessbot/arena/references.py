"""Reference opponents: fixed yardsticks the engine is measured against.

They are never changed to make a number look better (see AGENTS.md). Each one
is deterministic given its constructor arguments, so a match against them is
reproducible.
"""

from __future__ import annotations

import atexit
import random
import shlex
import weakref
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


#: Seconds an external engine gets to start, accept its options and answer
#: ``isready``, and to answer ``quit``. It is the only timeout in the arena. It
#: can only *abort the run* (start-up failure is a ``EngineStartError``); it
#: never decides a game, because ``chess.engine`` applies no timeout to a search
#: that is limited by depth or nodes. Slow engines (large network files) may
#: need more: pass ``startup_timeout`` to ``UciPlayer``.
ENGINE_SETUP_TIMEOUT = 60.0


class EngineStartError(ValueError):
    """An external engine could not be started or failed its handshake.

    This is a set-up problem, never a game result: the arena stops the run
    instead of scoring forfeits. (It is a ``ValueError`` so the command-line
    scripts report it as a normal error message.) Takes one argument so it
    survives being sent back from a worker process.
    """


def _base_name(text: str) -> str:
    return text.replace("\\", "/").rstrip("/").rsplit("/", 1)[-1]


def as_uci_bool(value: object) -> bool | None:
    """``True``/``False`` for a real bool or the text ``true``/``false`` (any case,
    surrounding spaces ignored); ``None`` for anything else (``0``, ``no``, ...)."""
    if isinstance(value, bool):
        return value
    if isinstance(value, str) and value.strip().lower() in ("true", "false"):
        return value.strip().lower() == "true"
    return None


def uci_player_name(argv: Sequence[str], limit: chess.engine.Limit, options: Mapping[str, object]) -> str:
    """Default name of an external engine: executable base name, limits, options.

    Never contains a directory: results are published, and a path would reveal
    where the engine lives on the machine that ran the match. Option values that
    look like paths (``EvalFile=/home/me/net.nnue``) are cut to their last part.

    The name exists before the engine starts, when option types are unknown, so a
    value that is unambiguously a boolean (a real bool, or ``true``/``false`` in
    any case) is written in one form, ``true``/``false``: ``=False`` and
    ``=false`` name the same player. Other spellings (``0``, ``no``) are left as
    given; a ``check`` option with such a value is refused at start-up.
    """
    parts = ["uci:" + _base_name(argv[0])]
    if limit.depth is not None:
        parts.append(f"depth={limit.depth}")
    if limit.nodes is not None:
        parts.append(f"nodes={limit.nodes}")
    for key, value in options.items():
        flag = as_uci_bool(value)
        text = str(value) if flag is None else ("true" if flag else "false")
        if "/" in text or "\\" in text:
            text = _base_name(text)
        parts.append(f"{key}={text}")
    return "@".join(parts)


def _shut_down(engine: chess.engine.SimpleEngine) -> None:
    """Stop an engine process whatever state it is in; never raises.

    Asks politely first (``quit``, bounded by the engine's set-up timeout), then
    closes the transport, which kills the process if it is still there.
    """
    try:
        engine.quit()
    except Exception:
        pass
    finally:
        try:
            engine.close()
        except Exception:
            pass


# Engines that are running right now. A live engine has a non-daemon thread, and
# the interpreter joins such threads *before* ``atexit`` callbacks run, so this
# is only a last resort: every code path in the arena closes its engines itself.
# One registration for the whole process, not one per player.
_LIVE: weakref.WeakSet[UciPlayer] = weakref.WeakSet()


def _close_live_players() -> None:
    for player in list(_LIVE):
        player.close()


atexit.register(_close_live_players)


class UciPlayer:
    """Any external UCI engine, driven through ``chess.engine``.

    The limit is depth and/or nodes only (never a clock), so results do not
    depend on the speed of the machine. The engine process starts lazily on the
    first move and stays up between games of the same object (``new_game`` makes
    the library send ``ucinewgame`` so hash tables clear). **The owner must call
    ``close()``**: a live engine keeps its process alive. The arena does this for
    every player it builds.

    Starting is separate from playing. ``start_engine()`` launches the process, sets the
    options and waits for ``readyok``; any failure there raises
    ``EngineStartError`` (the arena stops the run). A crash or illegal move while
    playing is different: it surfaces from ``choose_move`` as an ordinary
    exception, which the arena scores as a forfeit of that game.

    Note: an external engine may use several threads or its own randomness; set
    ``Threads=1`` through ``options`` if exact reproducibility matters.
    """

    def __init__(
        self,
        command: str | Sequence[str],
        options: Mapping[str, object] | None = None,
        limit: chess.engine.Limit | None = None,
        name: str | None = None,
        *,
        startup_timeout: float | None = None,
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
        for key in ("depth", "nodes"):
            value = getattr(limit, key)
            # python-chess would silently turn 0 into 1; fail loudly instead.
            if value is not None and (isinstance(value, bool) or not isinstance(value, int) or value < 1):
                raise ValueError(f"limit {key} must be an integer of at least 1, got {value!r}")
        self.limit = limit
        self.options = dict(options or {})
        self.startup_timeout = startup_timeout
        self.name = name or uci_player_name(self.argv, limit, self.options)
        self._engine: chess.engine.SimpleEngine | None = None
        self._finalizer: weakref.finalize | None = None
        self._game_token = object()

    def __getstate__(self) -> dict[str, object]:
        """Configuration only: a live engine process cannot be serialized or shared.

        The copy starts its own process on first use; this object keeps its own.
        """
        state = self.__dict__.copy()
        state.pop("_engine", None)
        state.pop("_game_token", None)
        state.pop("_finalizer", None)
        return state

    def __setstate__(self, state: dict[str, object]) -> None:
        self.__dict__.update(state)
        self._engine = None
        self._finalizer = None
        self._game_token = object()

    def _setup_timeout(self) -> float:
        return ENGINE_SETUP_TIMEOUT if self.startup_timeout is None else self.startup_timeout

    def _typed_options(self, engine: chess.engine.SimpleEngine) -> dict[str, object]:
        """The options to send, checked against the types the engine reported.

        python-chess turns any string except ``"false"`` into a true ``check``
        value (``"False"``, ``"0"``, ``"no"`` would switch the option on), so a
        ``check`` option accepts only a real bool or ``true``/``false`` and is
        passed on as a real bool. Other types are left to python-chess, which
        already rejects unknown options and bad or out-of-range ``spin`` values;
        here they only may not be given a bool or a non-canonical ``True``/``FALSE``.
        """
        known = getattr(engine, "options", None) or {}  # test doubles may not report any
        typed: dict[str, object] = {}
        for key, value in self.options.items():
            declared = known.get(key)
            if declared is not None and declared.type == "check":
                flag = as_uci_bool(value)
                if flag is None:
                    raise ValueError(f"option {key!r} is a check option and needs true or false, got {value!r}")
                value = flag
            elif declared is not None:
                # The name writes boolean-looking values as true/false, so such a
                # value must already be exactly that, or the name would not match
                # what the engine receives (and a real bool would reach a spin as 1).
                if isinstance(value, bool):
                    raise ValueError(f"option {key!r} is a {declared.type} option and cannot take a boolean, got {value!r}")
                if isinstance(value, str) and as_uci_bool(value) is not None and value not in ("true", "false"):
                    raise ValueError(
                        f"option {key!r} is a {declared.type} option; write true or false exactly (lower case, no spaces), got {value!r}"
                    )
            typed[key] = value
        return typed

    def _ensure_started(self) -> chess.engine.SimpleEngine:
        """Launch the engine if it is not running; raises whatever went wrong."""
        if self._engine is None:
            engine = chess.engine.SimpleEngine.popen_uci(self.argv, timeout=self._setup_timeout())
            try:
                if self.options:
                    engine.configure(self._typed_options(engine))
                engine.ping()  # setoption has no reply; isready/readyok proves the engine took it
            except BaseException:
                _shut_down(engine)  # never masks the error that got us here
                raise
            self._engine = engine
            # A player dropped without close() (transient players in a test
            # harness) must not leave a live engine: its non-daemon thread would
            # keep the interpreter from exiting. The callback holds the engine,
            # never the player, so it does not keep the player alive.
            self._finalizer = weakref.finalize(self, _shut_down, engine)
            _LIVE.add(self)
        return self._engine

    def start_engine(self) -> chess.engine.SimpleEngine:
        """Start the engine and complete the handshake, or raise ``EngineStartError``."""
        try:
            return self._ensure_started()
        except Exception as exc:
            detail = str(exc)
            if isinstance(exc, TimeoutError):
                detail = f"no answer within the {self._setup_timeout():g} s set-up timeout" + (f" ({detail})" if detail else "")
            raise EngineStartError(
                f"cannot start external engine {self.name!r}: {type(exc).__name__}" + (f": {detail}" if detail else "")
            ) from exc

    def check_ready(self) -> None:
        """Start the engine, complete the handshake, shut it down again.

        Used by the arena to refuse a broken engine before any game is played.
        """
        self.start_engine()
        self.close()

    def new_game(self) -> None:
        self._game_token = object()  # a new token makes chess.engine send ucinewgame

    def choose_move(self, board: chess.Board) -> chess.Move:
        engine = self.start_engine()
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
        finalizer, self._finalizer = self._finalizer, None
        if finalizer is not None:
            finalizer.detach()
        _LIVE.discard(self)
        if engine is not None:
            _shut_down(engine)
