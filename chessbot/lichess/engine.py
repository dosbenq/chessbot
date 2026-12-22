"""One compiled-core process per game, driven over UCI with plain pipes.

* The core is started in its own session, so a Ctrl+C in the terminal does not kill it
  behind the bridge's back, and with a minimal environment (the token is never inherited).
* It is stopped by closing its input, then ``terminate``, then ``kill``. Every live process
  is also registered for an exit hook, so none survives the bridge.
* The bridge sends ``position startpos moves ...`` and a timed ``go`` with all four clock
  values, and returns exactly the engine's ``bestmove`` text. Choosing a move is the
  engine's business alone.
* "Lichess mode" (AGENTS.md): ``clock_search`` and ``threads`` are off by default. With
  ``clock_search`` the core is told ``ClockSearch true`` and reads the clock itself; the bridge
  still sends only the real clock (wtime/btime/winc/binc), never a node budget. ``threads`` above
  one needs ``clock_search`` and sets the core's ``Threads`` option.
* Startup checks: every ``setoption`` is followed by ``isready`` and any ``info string
  error`` line is a failure, so a bad ``EvalFile`` can never silently mean "classic".
"""

from __future__ import annotations

import atexit
import importlib.util
import logging
import os
import queue
import shutil
import subprocess
import tempfile
import threading
import time
from collections.abc import Mapping, Sequence
from pathlib import Path

log = logging.getLogger("chessbot.lichess")

ROOT = Path(__file__).resolve().parents[2]
CORE_BINARY = ROOT / "core" / "chessbot-core"
SHIPPED_NETWORK = ROOT / "chessbot" / "nn" / "weights" / "eval_net.npz"
#: The core's recorded baseline options (the same set scripts/serve2.py uses).
BASELINE_OPTIONS: dict[str, object] = {
    "Selective": True, "QsSee": True, "Rfp": True, "Futility": True, "CheckExt": True,
    # Deeper selective search: log-table reductions, depth-dependent null move, a fixed 64 MB table,
    # principal variation search and losing captures ordered after quiet moves.
    "LmrLog": True, "NullDynamic": True, "Hash": 64, "Pvs": True, "SeeOrder": True,
    # Endgame scale factor: draws and hard-to-win endgames scored towards 0.
    "EndgameScale": True,
}
#: The search changes that won their timed matches (off by default; ``--search-upgrades``).
UPGRADE_OPTIONS: dict[str, object] = {"PartialRoot": True, "Aspiration": True, "Iir": True}
#: The second search (``--fast-search``), instead of all of the above. It keeps what it has learned from one move of a
#: game to the next, which AGENTS.md allows for games on a real clock only.
FAST_OPTIONS: dict[str, object] = {"FastSearch": True, "EndgameScale": True, "Hash": 256, "KeepHash": True}
#: The core's own limit for its ``Threads`` option.
MAX_THREADS = 16
START_TIMEOUT_S = 60.0
_EOF = object()

_live: set["CoreProcess"] = set()
_live_lock = threading.Lock()


class EngineError(Exception):
    """The engine failed: it exited, stalled, rejected a position or answered nothing usable."""


def _kill_all() -> None:
    with _live_lock:
        procs = list(_live)
    for proc in procs:
        proc.stop()


atexit.register(_kill_all)


def _format_option(value: object) -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    return str(value)


class CoreProcess:
    """A UCI engine process. ``argv`` is the whole command (a list; never a shell string)."""

    def __init__(
        self,
        argv: Sequence[str],
        options: Mapping[str, object] | None = None,
        *,
        move_overhead_ms: int = 300,
        max_nodes: int | None = None,
        warm_up: bool = True,
    ) -> None:
        if not argv:
            raise ValueError("empty engine command")
        self.argv = [str(a) for a in argv]
        self.options = dict(options or {})
        self.move_overhead_ms = int(move_overhead_ms)
        self.max_nodes = max_nodes  # tests only: an extra node cap on every go
        self.warm_up = warm_up and "Nps" not in self.options
        self.go_log: list[str] = []
        self.pid: int | None = None
        self._proc: subprocess.Popen | None = None
        self._lines: queue.Queue = queue.Queue()
        self._reader: threading.Thread | None = None
        self._lock = threading.Lock()

    # -- lifecycle -----------------------------------------------------------------------
    def start(self) -> None:
        try:
            self._proc = subprocess.Popen(
                self.argv,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                text=True,
                bufsize=1,
                env={"PATH": os.environ.get("PATH", "/usr/bin:/bin")},  # nothing secret is inherited
                start_new_session=True,
            )
        except OSError as exc:
            raise EngineError(f"the engine could not be started ({type(exc).__name__})") from None
        self.pid = self._proc.pid
        with _live_lock:
            _live.add(self)
        self._reader = threading.Thread(target=self._read, name="engine-reader", daemon=True)
        self._reader.start()
        try:
            self._handshake()
        except BaseException:
            self.stop()
            raise

    def _read(self) -> None:
        proc = self._proc
        try:
            for line in proc.stdout:
                self._lines.put(line.rstrip("\n"))
        except (OSError, ValueError):
            pass
        self._lines.put(_EOF)

    def _send(self, line: str) -> None:
        proc = self._proc
        if proc is None or proc.poll() is not None:
            raise EngineError("the engine process has exited")
        try:
            proc.stdin.write(line + "\n")
            proc.stdin.flush()
        except (OSError, ValueError):
            raise EngineError("the engine process has exited") from None

    def _until(self, prefix: str, timeout: float, errors: list[str] | None = None) -> str:
        deadline = time.monotonic() + timeout
        while True:
            try:
                line = self._lines.get(timeout=max(0.01, deadline - time.monotonic()))
            except queue.Empty:
                raise EngineError(f"the engine did not answer '{prefix}' in time") from None
            if line is _EOF:
                self._lines.put(_EOF)
                raise EngineError("the engine process has exited")
            if line.startswith("info string error") and errors is not None:
                errors.append(line)
            if line == prefix or line.startswith(prefix + " "):
                return line

    def _handshake(self) -> None:
        self._send("uci")
        self._until("uciok", START_TIMEOUT_S)
        for name, value in self.options.items():
            self._send(f"setoption name {name} value {_format_option(value)}")
        self._send(f"setoption name MoveOverhead value {self.move_overhead_ms}")
        self._send("isready")
        errors: list[str] = []
        self._until("readyok", START_TIMEOUT_S, errors)
        if errors:
            raise EngineError("the engine refused an option: " + errors[0][:120])
        self._send("ucinewgame")
        if self.warm_up:
            # The first timed go measures the engine's speed (a fraction of a second). Do it
            # now, on a tiny clock, so the first real move is not slowed by it.
            self._send("position startpos")
            self._send("go wtime 1000 btime 1000 winc 0 binc 0")
            self._until("bestmove", START_TIMEOUT_S)
        self._send("isready")
        self._until("readyok", START_TIMEOUT_S)

    def stop(self) -> None:
        """Idempotent. Never waits for a search to end."""
        with self._lock:
            proc, self._proc = self._proc, None
        with _live_lock:
            _live.discard(self)
        if proc is None:
            return
        try:
            proc.stdin.close()
        except Exception:
            pass
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=2)
            except subprocess.TimeoutExpired:
                proc.kill()
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    log.error("an engine process did not exit after kill")
        try:
            proc.stdout.close()
        except Exception:
            pass

    # -- playing -------------------------------------------------------------------------
    def best_move(self, moves: Sequence[str], wtime: int, btime: int, winc: int, binc: int) -> str:
        """The engine's move for ``startpos`` plus ``moves`` (canonical UCI) and these clocks.

        All four clock values are always sent (a missing clock would mean a fixed large
        budget in the core). Raises ``EngineError`` if the engine exits, stalls or rejects
        the position. The returned text is the engine's own, untouched.
        """
        while True:  # drop anything left over from an earlier search
            try:
                if self._lines.get_nowait() is _EOF:
                    self._lines.put(_EOF)
                    break
            except queue.Empty:
                break
        position = "position startpos" + (" moves " + " ".join(moves) if moves else "")
        go = f"go wtime {max(0, int(wtime))} btime {max(0, int(btime))} winc {max(0, int(winc))} binc {max(0, int(binc))}"
        if self.max_nodes:
            go += f" nodes {int(self.max_nodes)}"
        self._send(position)
        self._send(go)
        self.go_log.append(go)
        side_ms = max(0, int(wtime if len(moves) % 2 == 0 else btime))
        errors: list[str] = []
        line = self._until("bestmove", side_ms / 1000.0 + 15.0, errors)
        if errors:
            raise EngineError("the engine rejected the position: " + errors[0][:120])
        parts = line.split()
        return parts[1] if len(parts) > 1 else ""


def core_command(binary: str | os.PathLike | None = None) -> list[str]:
    path = Path(binary) if binary else CORE_BINARY
    if not path.is_file():
        raise EngineError("the compiled core is not built here: run  sh core/build.sh")
    return [str(path)]


def export_shipped_network(folder: Path) -> Path:
    """Write the shipped network, in the core's integer format, into ``folder``."""
    spec = importlib.util.spec_from_file_location("export_net_for_core", ROOT / "scripts" / "export_net_for_core.py")
    exporter = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(exporter)
    data = exporter.encode_int(exporter.quantise_int(exporter.read_arrays(SHIPPED_NETWORK, "psq768-v1")), "psq768-v1")
    target = folder / "eval_net.int.bin"
    target.write_bytes(data)
    return target


class EngineSetup:
    """What every game's engine process is started with: the network file and the options.

    With no ``eval_file`` the shipped network is exported once, to a temporary folder that
    ``cleanup`` (also registered for exit) removes.
    """

    def __init__(
        self,
        *,
        binary: str | None = None,
        eval_file: str | None = None,
        move_overhead_ms: int = 300,
        clock_search: bool = False,
        threads: int = 1,
        search_upgrades: bool = False,
        fast_search: bool = False,
    ) -> None:
        if threads < 1 or threads > MAX_THREADS:
            raise EngineError(f"--threads must be between 1 and {MAX_THREADS}")
        if threads > 1 and not clock_search:
            raise EngineError("--threads above 1 needs --clock-search (a node budget is searched on one thread)")
        self.argv = core_command(binary)
        self.move_overhead_ms = move_overhead_ms
        self.clock_search = clock_search
        self._folder: str | None = None
        if eval_file:
            if not Path(eval_file).is_file():
                raise EngineError("the --eval-file does not exist")
            network = Path(eval_file).resolve()
        else:
            self._folder = tempfile.mkdtemp(prefix="chessbot-lichess-net-")
            atexit.register(self.cleanup)
            try:
                network = export_shipped_network(Path(self._folder))
            except Exception as exc:
                self.cleanup()
                raise EngineError(f"the shipped network could not be exported ({type(exc).__name__})") from None
        self.options: dict[str, object] = {"EvalFile": str(network), **(FAST_OPTIONS if fast_search else BASELINE_OPTIONS)}
        if search_upgrades and not fast_search:
            self.options.update(UPGRADE_OPTIONS)
        if clock_search:
            self.options["ClockSearch"] = True
        if threads > 1:
            self.options["Threads"] = threads

    def new_engine(self) -> CoreProcess:
        # With ClockSearch there is no speed to measure, so no warm-up search either.
        return CoreProcess(self.argv, self.options, move_overhead_ms=self.move_overhead_ms, warm_up=not self.clock_search)

    def cleanup(self) -> None:
        if self._folder is not None:
            shutil.rmtree(self._folder, ignore_errors=True)
            self._folder = None
