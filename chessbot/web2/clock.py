"""Chess clocks for the second play interface, and the bot's time management.

Two separate things live here, and the search never sees either of them:

* ``GameClock`` is the referee's clock: two counters of milliseconds, one of
  them running. The server is the authority on time. It reads a monotonic
  clock (injectable, so tests use a fake one) only when something happens: a
  move, a take back, the end of a game, or a check for a fallen flag.

* ``node_budget`` is the bot's time management. It turns the bot's remaining
  time and increment into a **node budget** for one move, using a speed
  (nodes per second) measured for that engine on this machine, and caps it by
  the level's own budget. The engine is then asked for a node-limited search,
  exactly as without a clock. AGENTS.md, fair-play rules: "a separate layer may
  turn remaining time into a node budget; the search itself still never reads a
  clock".

Rules of the clock (docs/web2.md, "Clocks"):

* White's first move is not timed; the clocks start when it has been made.
* After every timed move the mover's elapsed time is charged and the increment
  added; then the other side's clock runs.
* A move that arrives after its side's time ran out does not count: that side
  has lost on time (or drawn, if the other side cannot possibly checkmate).
* A pre-move costs no time: it is played the instant the reply arrives.
* Take back gives no time back: both clocks keep what they show, and the side to
  move runs from the moment of the take back.
"""

from __future__ import annotations

import threading
import time
from dataclasses import dataclass

import chess

# ------------------------------------------------------------------ time controls


@dataclass(frozen=True)
class TimeControl:
    """``base_ms`` for each side, plus ``inc_ms`` after every timed move."""

    base_ms: int
    inc_ms: int = 0

    @property
    def id(self) -> str:
        return f"{self.base_ms // 1000}+{self.inc_ms // 1000}"

    @property
    def label(self) -> str:
        minutes, seconds = divmod(self.base_ms // 1000, 60)
        base = f"{minutes} min" if not seconds else (f"{minutes}:{seconds:02d}" if minutes else f"{seconds} s")
        if not self.inc_ms:
            return base
        inc = self.inc_ms / 1000
        return f"{base} + {inc:g} s"

    def public(self) -> dict:
        return {"id": self.id, "base_ms": self.base_ms, "inc_ms": self.inc_ms, "label": self.label}


#: The choices offered when starting a game (no clock is offered as well).
PRESET_CONTROLS = [
    TimeControl(60_000), TimeControl(180_000), TimeControl(180_000, 2_000), TimeControl(300_000),
    TimeControl(600_000), TimeControl(600_000, 5_000), TimeControl(900_000, 10_000),
]
MIN_BASE_MS = 15_000  # custom time controls: at least 15 seconds,
MAX_BASE_MS = 180 * 60_000  # at most three hours,
MAX_INC_MS = 60_000  # and an increment of at most a minute.


def parse_time_control(value) -> TimeControl | None:
    """``None`` (no clock) or ``{"base_ms": int, "inc_ms": int}``; raises ValueError otherwise."""
    if value is None:
        return None
    if not isinstance(value, dict):
        raise ValueError("time must be null or an object with base_ms and inc_ms")
    base, inc = value.get("base_ms"), value.get("inc_ms", 0)
    for name, number in (("base_ms", base), ("inc_ms", inc)):
        if isinstance(number, bool) or not isinstance(number, int):
            raise ValueError(f"time.{name} must be an integer number of milliseconds")
    if not MIN_BASE_MS <= base <= MAX_BASE_MS:
        raise ValueError(f"the time for each side must be between {MIN_BASE_MS // 1000} seconds and "
                         f"{MAX_BASE_MS // 60_000} minutes")
    if not 0 <= inc <= MAX_INC_MS:
        raise ValueError(f"the increment must be between 0 and {MAX_INC_MS // 1000} seconds")
    return TimeControl(base, inc)


# ------------------------------------------------------------------ the referee's clock


class GameClock:
    """Two clocks, at most one running. Times are monotonic seconds from ``now``."""

    def __init__(self, control: TimeControl) -> None:
        self.control = control
        self.left_ms = {chess.WHITE: float(control.base_ms), chess.BLACK: float(control.base_ms)}
        self.running: chess.Color | None = None
        self.since = 0.0  # when the running clock last started (monotonic seconds)

    def left(self, color: chess.Color, now: float) -> float:
        """Milliseconds ``color`` has at ``now`` (negative once its flag has fallen)."""
        left = self.left_ms[color]
        if self.running == color:
            left -= (now - self.since) * 1000.0
        return left

    def start(self, color: chess.Color, now: float) -> None:
        self.running = color
        self.since = now

    def stop(self, now: float) -> None:
        """Stop the running clock, charging it the time since it started."""
        if self.running is not None:
            self.left_ms[self.running] = self.left(self.running, now)
        self.running = None

    def flagged(self, now: float) -> chess.Color | None:
        """The side whose time has run out, if any (only the running side's can)."""
        if self.running is not None and self.left(self.running, now) <= 0:
            return self.running
        return None

    def moved(self, mover: chess.Color, now: float) -> bool:
        """Charge ``mover``'s move made at ``now`` and add the increment. False if it came too late.

        If ``mover``'s clock was not running (white's untimed first move), nothing is charged.
        """
        if self.running == mover:
            left = self.left(mover, now)
            if left <= 0:
                return False
            self.left_ms[mover] = left + self.control.inc_ms
        self.running = None
        return True

    def ms_until_flag(self, now: float) -> float | None:
        if self.running is None:
            return None
        return max(0.0, self.left(self.running, now))

    def public(self, now: float, wall_ms: float) -> dict:
        """The clock as the page needs it: each side's time at the moment ``wall_ms`` (epoch ms).

        The page counts the running side down from there, so a cached copy sent
        again later (a reconnect) still gives the right time.
        """
        return {
            "base_ms": self.control.base_ms,
            "inc_ms": self.control.inc_ms,
            "label": self.control.label,
            "white_ms": round(max(0.0, self.left(chess.WHITE, now))),
            "black_ms": round(max(0.0, self.left(chess.BLACK, now))),
            "running": None if self.running is None else ("white" if self.running == chess.WHITE else "black"),
            "as_of": wall_ms,
        }


# ------------------------------------------------------------------ the bot's time management

#: Never plan to use the last RESERVE_MS of the clock: it covers the engine's
#: start-up of a move, the server's own work and a slower moment of a loaded machine.
RESERVE_MS = 700.0
#: Spread the time left over this many further moves (no move counting: a game
#: can always last longer than expected).
MOVES_TO_GO = 30
#: Use this share of the increment on each move.
INC_SHARE = 0.75
#: Never plan more than this share of the usable time for one move.
MAX_SHARE = 0.25
#: Plan with this share of the measured speed (the machine may slow down).
SPEED_SHARE = 0.6
#: The smallest budget asked for: the engine still returns a sound move at once.
MIN_NODES = 64


def move_time_ms(left_ms: float, inc_ms: float) -> float:
    """Milliseconds the bot may spend on this move, everything included."""
    usable = left_ms - RESERVE_MS
    if usable <= 0:
        return 0.0
    planned = usable / MOVES_TO_GO + INC_SHARE * inc_ms
    return max(0.0, min(planned, usable * MAX_SHARE))


def node_budget(left_ms: float, inc_ms: float, speed: "EngineSpeed", cap: int) -> int:
    """The node budget for one move: the time it may spend, less the engine's fixed
    cost of a move, times the measured nodes per second (derated), capped by ``cap``
    (the level's own budget) and never below MIN_NODES."""
    search_ms = move_time_ms(left_ms, inc_ms) - speed.overhead_ms
    nodes = int(search_ms / 1000.0 * speed.nps * SPEED_SHARE)
    return max(MIN_NODES, min(cap, nodes))


class EngineSpeed:
    """How fast one engine searches on this machine: nodes per second and the fixed
    cost of one move (starting the search, sending the answer), in milliseconds.

    Measured once at start-up (``calibrate`` in the launcher) and then after every
    move the bot plays. The estimate the budget uses is the slower of the start-up
    figure and the recent moves, so a machine that slows down is followed at once and
    one that speeds up is trusted only slowly. It is a measurement taken around the
    search, never a clock inside it.
    """

    def __init__(self, nps: float, overhead_ms: float = 5.0) -> None:
        if nps <= 0:
            raise ValueError("nps must be positive")
        self.measured_nps = float(nps)
        self.recent_nps = float(nps)
        self.overhead_ms = float(overhead_ms)
        self._lock = threading.Lock()

    @property
    def nps(self) -> float:
        with self._lock:
            return min(self.measured_nps, self.recent_nps)

    def observe(self, nodes: int, ms: float) -> None:
        """A move searched ``nodes`` in ``ms`` milliseconds, everything included."""
        search_ms = ms - self.overhead_ms
        if nodes < 5_000 or search_ms <= 1:
            return  # too short to say anything about speed
        rate = nodes / (search_ms / 1000.0)
        with self._lock:
            # A slower move counts at once, a faster one only by a fifth.
            self.recent_nps = rate if rate < self.recent_nps else self.recent_nps + 0.2 * (rate - self.recent_nps)

    def public(self) -> dict:
        return {"nps": round(self.nps), "overhead_ms": round(self.overhead_ms, 1)}


def measure(search, positions: list[chess.Board], nodes: int, clock=time.monotonic) -> EngineSpeed:
    """Calibrate an engine: ``search(board, nodes) -> nodes searched`` is timed on each
    position at ``nodes`` and at a single node (the fixed cost). Returns the speed."""
    overheads, rates = [], []
    for board in positions:
        started = clock()
        search(board, 1)
        overheads.append((clock() - started) * 1000.0)
    overhead = sorted(overheads)[len(overheads) // 2]
    for board in positions:
        started = clock()
        done = search(board, nodes)
        ms = (clock() - started) * 1000.0 - overhead
        if ms > 0:
            rates.append(done / (ms / 1000.0))
    nps = sorted(rates)[len(rates) // 2] if rates else 100_000.0
    return EngineSpeed(nps, overhead)
