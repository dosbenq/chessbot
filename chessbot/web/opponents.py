"""Opponents for the play interface: built-in movers and player-spec resolution.

The built-in opponents exist so the interface is fully usable before the engine
and the arena are merged. Real specs (``engine:depth=3``, ``greedy``, ...) are
resolved through ``chessbot.arena.build_player``, imported lazily. A spec that
cannot be resolved is an error; nothing is ever substituted silently.
"""

from __future__ import annotations

import random
import threading
import time
from dataclasses import dataclass, field

import chess

from chessbot.player import Player

PIECE_VALUES = {
    chess.PAWN: 100,
    chess.KNIGHT: 320,
    chess.BISHOP: 330,
    chess.ROOK: 500,
    chess.QUEEN: 900,
    chess.KING: 0,
}


class PresetError(ValueError):
    """A player spec could not be turned into a working opponent."""


def _material(board: chess.Board, color: chess.Color) -> int:
    total = 0
    for piece_type, value in PIECE_VALUES.items():
        total += value * len(board.pieces(piece_type, color))
        total -= value * len(board.pieces(piece_type, not color))
    return total


class _SeededPlayer:
    name: str

    def __init__(self, seed: int | None, name: str) -> None:
        self.name = name
        self._seed = seed
        self._rng = random.Random(seed)

    def new_game(self) -> None:
        self._rng = random.Random(self._seed)


class BuiltinRandom(_SeededPlayer):
    """Plays a uniformly random legal move."""

    def __init__(self, seed: int | None = None, name: str = "builtin:random") -> None:
        super().__init__(seed, name)

    def choose_move(self, board: chess.Board) -> chess.Move:
        return self._rng.choice(list(board.legal_moves))


class BuiltinGreedy(_SeededPlayer):
    """Takes the most valuable capture it can see; otherwise moves at random."""

    def __init__(self, seed: int | None = None, name: str = "builtin:greedy") -> None:
        super().__init__(seed, name)

    def choose_move(self, board: chess.Board) -> chess.Move:
        best_score = None
        best: list[chess.Move] = []
        for move in board.legal_moves:
            gain = 0
            if board.is_capture(move):
                victim = board.piece_at(move.to_square)
                gain = PIECE_VALUES[victim.piece_type] if victim else PIECE_VALUES[chess.PAWN]
            if move.promotion:
                gain += PIECE_VALUES[move.promotion] - PIECE_VALUES[chess.PAWN]
            if best_score is None or gain > best_score:
                best_score, best = gain, [move]
            elif gain == best_score:
                best.append(move)
        return self._rng.choice(best)


class BuiltinLookahead(_SeededPlayer):
    """Two-ply material search: takes mate in one, avoids hanging pieces."""

    def __init__(self, seed: int | None = None, name: str = "builtin:lookahead") -> None:
        super().__init__(seed, name)

    def choose_move(self, board: chess.Board) -> chess.Move:
        me = board.turn
        board = board.copy()
        best_score = None
        best: list[chess.Move] = []
        for move in list(board.legal_moves):
            board.push(move)
            if board.is_checkmate():
                score = 100_000
            elif board.is_game_over(claim_draw=True):
                score = 0
            else:
                worst = None  # the opponent picks the reply that is best for them
                for reply in list(board.legal_moves):
                    board.push(reply)
                    value = -100_000 if board.is_checkmate() else _material(board, me)
                    board.pop()
                    if worst is None or value < worst:
                        worst = value
                score = worst if worst is not None else 0
            board.pop()
            if best_score is None or score > best_score:
                best_score, best = score, [move]
            elif score == best_score:
                best.append(move)
        return self._rng.choice(best)


class Delayed:
    """Wraps a player so it takes at least ``seconds`` to answer (for a realistic feel and for testing premoves)."""

    def __init__(self, inner: Player, seconds: float) -> None:
        self.inner = inner
        self.seconds = seconds
        self.name = inner.name

    def new_game(self) -> None:
        self.inner.new_game()

    def choose_move(self, board: chess.Board) -> chess.Move:
        started = time.monotonic()
        move = self.inner.choose_move(board)
        remaining = self.seconds - (time.monotonic() - started)
        if remaining > 0:
            time.sleep(remaining)
        return move


BUILTINS = {
    "random": (BuiltinRandom, "Builtin: random mover"),
    "greedy": (BuiltinGreedy, "Builtin: captures when it can"),
    "lookahead": (BuiltinLookahead, "Builtin: two-ply lookahead"),
}


@dataclass
class Preset:
    """One selectable opponent. ``lock`` serialises calls into the player."""

    id: str
    label: str
    spec: str
    player: Player
    lock: threading.Lock = field(default_factory=threading.Lock)

    def public(self) -> dict:
        return {"id": self.id, "label": self.label, "spec": self.spec}


def _resolve_arena_spec(spec: str) -> Player:
    try:
        from chessbot.arena import build_player  # lazy: the arena may not be merged yet
    except ImportError as exc:
        raise PresetError(
            f"cannot resolve player spec {spec!r}: chessbot.arena is not available ({exc}). "
            "Use --player builtin until the arena and engine are merged."
        ) from exc
    try:
        player = build_player(spec)
    except Exception as exc:  # SpecError, or anything an engine constructor raises
        raise PresetError(f"cannot build player {spec!r}: {exc}") from exc
    if not callable(getattr(player, "choose_move", None)):
        raise PresetError(f"player spec {spec!r} did not produce a Player")
    return player


def resolve_presets(specs: list[str], think_delay: float | None = None) -> list[Preset]:
    """Turn ``--player`` values into presets. Raises ``PresetError`` on any failure.

    ``think_delay`` makes every opponent take at least that many seconds per move.
    By default the built-in opponents wait half a second, so the page behaves like
    it does with a real engine; arena players are not delayed.
    """
    presets: list[Preset] = []
    seen: set[str] = set()

    def add(preset: Preset) -> None:
        if preset.id not in seen:
            seen.add(preset.id)
            presets.append(preset)

    if not specs:
        raise PresetError("no opponent given; use --player builtin or --player <spec>")
    for spec in (s.strip() for s in specs):
        if spec == "builtin":
            for key, (cls, label) in BUILTINS.items():
                add(Preset(f"builtin:{key}", label, f"builtin:{key}", _delayed(cls(), think_delay, 0.5)))
        elif spec.startswith("builtin:"):
            key = spec.split(":", 1)[1]
            if key not in BUILTINS:
                raise PresetError(f"unknown builtin opponent {spec!r}; choose from {', '.join(BUILTINS)}")
            cls, label = BUILTINS[key]
            add(Preset(spec, label, spec, _delayed(cls(), think_delay, 0.5)))
        else:
            add(Preset(spec, spec, spec, _delayed(_resolve_arena_spec(spec), think_delay, 0.0)))
    return presets


def _delayed(player: Player, requested: float | None, default: float) -> Player:
    seconds = default if requested is None else requested
    return Delayed(player, seconds) if seconds > 0 else player
