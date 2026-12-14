"""Safety of the external-engine path (``UciPlayer`` and ``uci:`` specs).

Everything here runs against a tiny fake UCI engine written by the test, never
a real engine. Each test that could hang the suite runs the risky part in a
child process with a hard timeout (and kills the whole process group when it
expires), so a regression fails clearly instead of blocking the run.
"""

from __future__ import annotations

import atexit
import contextlib
import json
import os
import shlex
import signal
import subprocess
import sys
import textwrap
import time
from pathlib import Path

import chess
import chess.engine
import pytest

from chessbot.arena import match as match_module
from chessbot.arena import references
from chessbot.arena.match import (
    GameTask,
    play_game,
    play_match,
    play_round_robin,
    run_games,
)
from chessbot.arena.references import EngineStartError, GreedyPlayer, UciPlayer
from chessbot.arena.spec import build_player

ROOT = Path(__file__).resolve().parents[1]
EXE = os.path.basename(sys.executable)

posix_only = pytest.mark.skipif(not hasattr(os, "killpg"), reason="process groups need POSIX")

# The fake engine. argv: pid file, mode, marker file. It appends its own pid to
# the pid file as soon as it starts, so tests can prove no process is left over.
FAKE_ENGINE = textwrap.dedent(
    """
    import os, sys, time
    import chess

    pidfile, mode, marker = sys.argv[1], sys.argv[2], sys.argv[3]
    with open(pidfile, "a") as handle:
        handle.write(str(os.getpid()) + "\\n")
    if mode == "exit_on_start":
        sys.exit(3)
    if mode == "fail_after_first_launch":
        if os.path.exists(marker):
            sys.exit(3)
        open(marker, "w").close()

    board = chess.Board()
    for line in sys.stdin:
        parts = line.split()
        if not parts:
            continue
        cmd = parts[0]
        if cmd == "uci":
            print("id name fake", flush=True)
            print("option name Threads type spin default 1 min 1 max 8", flush=True)
            print("option name UCI_LimitStrength type check default false", flush=True)
            print("uciok", flush=True)
        elif cmd == "isready":
            if mode == "stall_isready":
                continue
            print("readyok", flush=True)
        elif cmd == "position":
            if parts[1] == "startpos":
                board = chess.Board()
                rest = parts[2:]
            else:
                board = chess.Board(" ".join(parts[2:8]))
                rest = parts[8:]
            if rest and rest[0] == "moves":
                for m in rest[1:]:
                    board.push_uci(m)
        elif cmd == "go":
            if mode == "die_on_go":
                sys.exit(1)
            if mode == "slow_go":
                time.sleep(6)
            move = sorted(board.legal_moves, key=lambda m: m.uci())[0]
            print("bestmove " + move.uci(), flush=True)
        elif cmd == "quit":
            break
    """
)


_FAKES: list["Fake"] = []


@pytest.fixture(autouse=True)
def kill_leftover_fake_engines():
    """A leaked engine owns a non-daemon thread that would keep pytest itself from
    exiting, so whatever a test leaves behind is killed here."""
    yield
    try:
        for fake in _FAKES:
            for pid in fake.pids():
                fake.kill_if_owned(pid)
    finally:
        _FAKES.clear()


class Fake:
    """A fake engine on disk plus the pid file it writes."""

    def __init__(self, tmp_path: Path, mode: str = "normal", name: str = "fake_uci.py") -> None:
        _FAKES.append(self)
        self.script = tmp_path / name
        self.script.write_text(FAKE_ENGINE)
        self.pidfile = tmp_path / (name + ".pids")
        self.marker = tmp_path / (name + ".marker")
        self.mode = mode

    @property
    def command(self) -> str:
        return shlex.join([sys.executable, str(self.script), str(self.pidfile), self.mode, str(self.marker)])

    def spec(self, limits: str = "depth=1") -> str:
        return f"uci:{self.command}@{limits}"

    def is_mine(self, pid: int) -> bool:
        """True if ``pid`` is still running this fake (guards against reused pids)."""
        if not _alive(pid):
            return False
        probe = subprocess.run(["ps", "-o", "command=", "-p", str(pid)], capture_output=True, text=True)
        command = probe.stdout.strip()
        if probe.returncode or not command:
            # The process can exit between the liveness and ownership checks.
            if not _alive(pid):
                return False
            probe.check_returncode()
            raise RuntimeError(f"ps returned no command for live PID {pid}")
        return str(self.script) in command

    def kill_if_owned(self, pid: int) -> None:
        if self.is_mine(pid):
            with contextlib.suppress(ProcessLookupError, PermissionError):
                os.kill(pid, signal.SIGKILL)

    def pids(self) -> list[int]:
        if not self.pidfile.exists():
            return []
        return [int(x) for x in self.pidfile.read_text().split()]

    def survivors(self, wait: float = 10.0) -> list[int]:
        """Pids of engine processes still alive after up to ``wait`` seconds."""
        deadline = time.monotonic() + wait
        alive = self.pids()
        while True:
            alive = [pid for pid in alive if _alive(pid)]
            if not alive or time.monotonic() > deadline:
                return alive
            time.sleep(0.1)


def _alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


@pytest.mark.parametrize(
    ("liveness", "inspection", "error", "expected"),
    [
        pytest.param([ProcessLookupError], None, None, [0], id="gone"),
        pytest.param([None], "owned", None, [0, "ps", signal.SIGKILL], id="owned"),
        pytest.param([None], "reused", None, [0, "ps"], id="reused"),
        pytest.param([PermissionError], PermissionError, PermissionError, [0, "ps"], id="liveness-denied"),
        pytest.param([None], PermissionError, PermissionError, [0, "ps"], id="ps-denied"),
        pytest.param([None, None], "failed", subprocess.CalledProcessError, [0, "ps", 0], id="ps-failed"),
        pytest.param([None, None], "empty", RuntimeError, [0, "ps", 0], id="ps-empty"),
        pytest.param([None, ProcessLookupError], "failed", None, [0, "ps", 0], id="exits-during-ps"),
    ],
)
def test_fake_teardown_checks_liveness_then_ownership(tmp_path, monkeypatch, liveness, inspection, error, expected):
    fake = Fake(tmp_path)
    pid = 12345
    calls = []
    liveness_results = iter(liveness)

    def fake_kill(process, sig):
        assert process == pid
        calls.append(sig)
        if sig == 0:
            failure = next(liveness_results)
            if failure is not None:
                raise failure

    def fake_ps(args, **kwargs):
        assert args == ["ps", "-o", "command=", "-p", str(pid)]
        assert kwargs == {"capture_output": True, "text": True}
        calls.append("ps")
        if inspection is PermissionError:
            raise PermissionError("ownership inspection denied")
        code, command = {
            "owned": (0, fake.command),
            "reused": (0, "unrelated-process"),
            "failed": (1, ""),
            "empty": (0, " \n"),
        }[inspection]
        return subprocess.CompletedProcess(args, code, stdout=command)

    monkeypatch.setattr(os, "kill", fake_kill)
    monkeypatch.setattr(subprocess, "run", fake_ps)

    if error is not None:
        with pytest.raises(error):
            fake.kill_if_owned(pid)
    else:
        fake.kill_if_owned(pid)

    assert calls == expected


def run_guarded(args, timeout: float, env_extra: dict | None = None):
    """Run a child process with a hard timeout; on expiry kill its whole group and fail."""
    env = dict(os.environ, PYTHONPATH=str(ROOT), **(env_extra or {}))
    proc = subprocess.Popen(
        [sys.executable, *map(str, args)], cwd=ROOT, env=env, stdout=subprocess.PIPE,
        stderr=subprocess.PIPE, text=True, start_new_session=True,
    )
    try:
        out, err = proc.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        os.killpg(proc.pid, signal.SIGKILL)
        proc.communicate()
        pytest.fail(f"child process still running after {timeout:.0f}s (killed): the run hangs")
    return proc.returncode, out, err


def run_snippet(tmp_path: Path, code: str, timeout: float = 60):
    """Run ``code`` as a script in a guarded child process."""
    script = tmp_path / "snippet.py"
    script.write_text(textwrap.dedent(code))
    return run_guarded([script], timeout)


MATCH_SCRIPT = textwrap.dedent(
    """
    import functools, sys
    import chess.engine
    from chessbot.arena.match import play_match
    from chessbot.arena.references import UciPlayer

    if __name__ == "__main__":
        kind, command, workers = sys.argv[1], sys.argv[2], int(sys.argv[3])
        if kind == "spec":
            player = "uci:" + command + "@depth=1"
        else:  # a picklable factory
            player = functools.partial(UciPlayer, command, None, chess.engine.Limit(depth=1), "factory-engine")
        match = play_match(player, "greedy", games=8, workers=workers, max_plies=30)
        print(len(match.games))
    """
)


def _run_match_child(tmp_path, fake: Fake, kind: str, workers: int, timeout: float = 90):
    script = tmp_path / "child_match.py"
    script.write_text(MATCH_SCRIPT)
    return run_guarded([script, kind, fake.command, workers], timeout)


# --------------------------------------------------------------------------
# B1: a run with an external engine exits at any worker count
# --------------------------------------------------------------------------


@posix_only
@pytest.mark.parametrize("workers", [1, 2, 4])
@pytest.mark.parametrize("kind", ["spec", "factory"])
def test_run_with_an_external_engine_exits_and_leaves_no_process(tmp_path, workers, kind):
    fake = Fake(tmp_path)
    code, out, err = _run_match_child(tmp_path, fake, kind, workers)
    assert code == 0, err[-800:]
    assert out.split()[-1] == "8"  # every game was played
    assert fake.pids(), "the fake engine was never started"
    assert fake.survivors() == [], "engine processes were left behind"


@posix_only
def test_cli_match_with_an_engine_exits_at_two_workers(tmp_path):
    fake = Fake(tmp_path)
    out_dir = tmp_path / "out"
    code, out, err = run_guarded(
        ["scripts/run_match.py", "--a", fake.spec(), "--b", "greedy", "--games", "6", "--workers", "2",
         "--max-plies", "30", "--out", out_dir],
        timeout=90,
    )
    assert code == 0, err[-800:]
    assert (out_dir / "games.pgn").stat().st_size > 0
    assert fake.survivors() == []


@posix_only
def test_cli_ladder_with_an_engine_exits_and_publishes_no_path(tmp_path):
    fake = Fake(tmp_path)
    out_dir = tmp_path / "ladder"
    code, out, err = run_guarded(
        ["scripts/run_ladder.py", "--players", "greedy", fake.spec(), "random", "--games-per-pair", "4",
         "--workers", "2", "--max-plies", "30", "--out", out_dir],
        timeout=120,
    )
    assert code == 0, err[-800:]
    assert fake.survivors() == []
    for name in ("games.pgn", "summary.json", "summary.md"):
        text = (out_dir / name).read_text()
        assert str(tmp_path) not in text, name
        assert os.path.dirname(sys.executable) not in text, name
        assert f"uci:{EXE}@depth=1" in text, name


# --------------------------------------------------------------------------
# S4: an engine that cannot start stops the run; it is never rated
# --------------------------------------------------------------------------


def test_missing_command_stops_the_run_before_any_game(monkeypatch):
    def no_games(*args, **kwargs):
        raise AssertionError("games were started")

    monkeypatch.setattr(match_module, "run_games", no_games)
    with pytest.raises(EngineStartError, match="cannot start"):
        play_match("uci:/nonexistent/dir/engine@depth=1", "greedy", games=4)
    with pytest.raises(EngineStartError):
        play_round_robin(["greedy", "uci:/nonexistent/dir/engine@depth=1", "random"], games_per_pair=4)


def test_unquoted_path_with_a_space_is_a_start_error_not_a_rating(tmp_path):
    folder = tmp_path / "my engines"
    folder.mkdir()
    script = folder / "engine.py"
    script.write_text(FAKE_ENGINE)
    # Not quoted, so the command is split at the space inside the directory name.
    spec = f"uci:{sys.executable} {script} {tmp_path / 'p'} normal -@depth=1"
    with pytest.raises(EngineStartError):
        play_match(spec, "greedy", games=4)


@posix_only
def test_cli_missing_engine_exits_with_an_error_and_writes_nothing(tmp_path):
    out_dir = tmp_path / "out"
    code, out, err = run_guarded(
        ["scripts/run_match.py", "--a", "uci:/nonexistent/dir/engine@depth=1", "--b", "greedy", "--games", "4",
         "--out", out_dir],
        timeout=60,
    )
    assert code != 0
    assert "cannot start" in err
    assert not out_dir.exists()
    assert "+0" not in out and "forfeit" not in out


@posix_only
@pytest.mark.parametrize("mode", ["exit_on_start", "stall_isready"])
def test_failed_handshake_stops_the_run_and_closes_the_engine(tmp_path, mode):
    fake = Fake(tmp_path, mode)
    code, out, err = run_snippet(
        tmp_path,
        f"""
        import chessbot.arena.references as references
        references.ENGINE_SETUP_TIMEOUT = 2.0  # keep the stall short
        from chessbot.arena import match
        from chessbot.arena.match import play_match

        def no_games(*args, **kwargs):
            raise AssertionError("games were started")

        match.run_games = no_games
        try:
            play_match({fake.spec()!r}, "greedy", games=4)
        except references.EngineStartError as exc:
            print("START_ERROR", exc)
        """,
    )
    assert code == 0 and "START_ERROR" in out, (out, err[-800:])
    assert fake.pids()
    assert fake.survivors() == []


def test_a_crash_while_playing_is_still_a_forfeit_not_a_run_error(tmp_path):
    fake = Fake(tmp_path, "die_on_go")
    match = play_match(fake.spec(), "greedy", games=4, max_plies=30)
    assert len(match.games) == 4
    assert {g.termination for g in match.games} == {"exception"}
    assert all(g.offender == match.a for g in match.games)
    assert fake.survivors() == []


@posix_only
def test_failure_to_start_inside_a_worker_aborts_the_run(tmp_path):
    # The first launch (the parent's check) works; every later launch exits at once.
    fake = Fake(tmp_path, "fail_after_first_launch")
    out_dir = tmp_path / "out"
    code, out, err = run_guarded(
        ["scripts/run_match.py", "--a", fake.spec(), "--b", "greedy", "--games", "8", "--workers", "2",
         "--max-plies", "30", "--out", out_dir],
        timeout=90,
    )
    assert code != 0
    assert "cannot start" in err
    assert not (out_dir / "games.pgn").exists() and not (out_dir / "summary.json").exists()
    assert "forfeit" not in out
    assert len(fake.pids()) >= 2  # parent check, then at least one worker attempt
    assert fake.survivors() == []


@posix_only
def test_no_wall_clock_decides_a_game(tmp_path):
    # The engine takes longer to answer a move (6 s) than the set-up timeout
    # (4 s). That must not cost it the game: the timeout covers start-up only.
    fake = Fake(tmp_path, "slow_go")
    code, out, err = run_snippet(
        tmp_path,
        f"""
        import chess.engine
        from chessbot.arena.match import play_game
        from chessbot.arena.references import GreedyPlayer, UciPlayer

        player = UciPlayer({fake.command!r}, limit=chess.engine.Limit(depth=1), name="slow", startup_timeout=4.0)
        try:
            result = play_game(player, GreedyPlayer(), (), max_plies=1)
        finally:
            player.close()
        print("RESULT", result.termination, result.offender, len(result.moves))
        """,
        timeout=90,
    )
    assert code == 0 and "RESULT ply_cap None 1" in out, (out, err[-800:])
    assert fake.survivors() == []


@posix_only
def test_startup_timeout_can_only_abort(tmp_path):
    fake = Fake(tmp_path, "stall_isready")
    code, out, err = run_snippet(
        tmp_path,
        f"""
        import chess.engine
        from chessbot.arena.match import play_game
        from chessbot.arena.references import EngineStartError, GreedyPlayer, UciPlayer

        player = UciPlayer({fake.command!r}, limit=chess.engine.Limit(depth=1), name="stalled", startup_timeout=2.0)
        try:
            play_game(player, GreedyPlayer(), (), max_plies=4)
        except EngineStartError as exc:
            print("START_ERROR", exc)
        else:
            print("RESULT recorded")
        """,
    )
    assert code == 0 and "START_ERROR" in out and "RESULT" not in out, (out, err[-800:])
    assert fake.survivors() == []


# --------------------------------------------------------------------------
# S5: names never contain a directory path
# --------------------------------------------------------------------------


@pytest.mark.parametrize(
    "spec, expected",
    [
        ("uci:/opt/engines/stockfish@depth=8", "uci:stockfish@depth=8"),
        ("uci:'/opt/my engines/sf'@nodes=5000@Threads=1", "uci:sf@nodes=5000@Threads=1"),
        ("uci:'C:\\engines\\sf.exe'@depth=3@UCI_Elo=1500", "uci:sf.exe@depth=3@UCI_Elo=1500"),
        ("uci:/opt/e/sf --flag /home/me/x.log@depth=2", "uci:sf@depth=2"),
        ("uci:sf@depth=2@EvalFile=/home/me/nets/big.nnue", "uci:sf@depth=2@EvalFile=big.nnue"),
        ("uci:sf@depth=2@SyzygyPath=C:\\tb\\syzygy", "uci:sf@depth=2@SyzygyPath=syzygy"),
    ],
)
def test_default_name_has_base_name_limits_and_options_only(spec, expected):
    player = build_player(spec)
    assert player.name == expected
    assert "/" not in player.name and "\\" not in player.name


def test_other_player_names_are_unchanged():
    assert build_player("random").name == "random"
    assert build_player("random:seed=3").name == "random:seed=3"
    assert build_player("greedy").name == "greedy"


def test_directory_path_does_not_reach_pgn_or_summaries(tmp_path):
    from chessbot.arena.match import game_to_pgn, match_markdown, match_summary

    fake = Fake(tmp_path)
    match = play_match(fake.spec(), "greedy", games=4, max_plies=20)
    summary = match_summary(match)
    text = "\n".join(str(game_to_pgn(g)) for g in match.games) + json.dumps(summary) + match_markdown(summary)
    assert str(tmp_path) not in text
    assert f"uci:{EXE}@depth=1" in text


def test_two_different_engines_with_the_same_name_refuse_to_start(tmp_path):
    one = Fake(tmp_path, name="one.py")
    two = Fake(tmp_path, name="two.py")
    # Same executable base name and limits: the names collide, so the run refuses
    # before any engine is started.
    with pytest.raises(ValueError, match="distinct|unique"):
        play_match(one.spec(), two.spec(), games=4)
    with pytest.raises(ValueError, match="distinct|unique"):
        play_round_robin([one.spec(), two.spec()], games_per_pair=4)
    assert one.pids() == [] and two.pids() == []


def test_same_engine_with_different_limits_gets_distinct_names(tmp_path):
    fake = Fake(tmp_path)
    match = play_match(fake.spec("depth=1"), fake.spec("depth=2"), games=4, max_plies=20)
    assert match.a != match.b
    assert fake.survivors() == []


# --------------------------------------------------------------------------
# Players made by factories, and the parent process, leave nothing alive
# --------------------------------------------------------------------------


def test_factory_built_players_are_closed_after_their_game(tmp_path):
    fake = Fake(tmp_path)
    made: list[UciPlayer] = []

    def factory() -> UciPlayer:
        player = UciPlayer(fake.command, limit=chess.engine.Limit(depth=1), name="factory-engine")
        made.append(player)
        return player

    match = play_match(factory, "greedy", games=4, max_plies=20)
    assert len(match.games) == 4
    assert made and all(p._engine is None for p in made)
    assert fake.pids()
    assert fake.survivors() == []


def test_name_lookup_in_the_parent_leaves_no_engine_behind(tmp_path):
    fake = Fake(tmp_path)
    made: list[UciPlayer] = []

    def factory() -> UciPlayer:
        made.append(UciPlayer(fake.command, limit=chess.engine.Limit(depth=1), name="e"))
        return made[-1]

    assert match_module._name_of(factory) == "e"
    assert match_module._name_of(fake.spec()) == f"uci:{EXE}@depth=1"
    assert all(p._engine is None for p in made)
    assert fake.survivors() == []
    assert not match_module.__dict__.get("_REUSABLE")


def test_serial_run_closes_every_engine(tmp_path):
    fake = Fake(tmp_path)
    tasks = [GameTask(fake.spec(), "greedy", i, (), 12) for i in range(3)]
    assert len(run_games(tasks, workers=1)) == 3
    assert fake.survivors() == []


# --------------------------------------------------------------------------
# #15: configure() failures, atexit registration, limit validation
# --------------------------------------------------------------------------


class StubEngine:
    def __init__(self, configure_exc=None, quit_exc=None, close_exc=None):
        self.calls: list[str] = []
        self.configure_exc, self.quit_exc, self.close_exc = configure_exc, quit_exc, close_exc

    def configure(self, options):
        self.calls.append("configure")
        if self.configure_exc:
            raise self.configure_exc

    def ping(self):
        self.calls.append("ping")

    def quit(self):
        self.calls.append("quit")
        if self.quit_exc:
            raise self.quit_exc

    def close(self):
        self.calls.append("close")
        if self.close_exc:
            raise self.close_exc


@pytest.mark.parametrize("quit_exc, close_exc", [(None, None), (TimeoutError("stalled"), None),
                                                  (chess.engine.EngineTerminatedError("dead"), RuntimeError("worse"))])
def test_configure_failure_closes_the_engine_and_keeps_the_original_error(monkeypatch, quit_exc, close_exc):
    stub = StubEngine(configure_exc=chess.engine.EngineError("bad option"), quit_exc=quit_exc, close_exc=close_exc)
    monkeypatch.setattr(chess.engine.SimpleEngine, "popen_uci", classmethod(lambda cls, *a, **k: stub))
    player = UciPlayer("engine", {"Bogus": 1}, chess.engine.Limit(depth=1))
    with pytest.raises(chess.engine.EngineError, match="bad option"):
        player._ensure_started()
    assert "close" in stub.calls
    assert player._engine is None
    with pytest.raises(EngineStartError, match="bad option"):
        player.choose_move(chess.Board())


def test_unknown_option_against_a_real_process_fails_cleanly(tmp_path):
    fake = Fake(tmp_path)
    player = UciPlayer(fake.command, {"NoSuchOption": 1}, chess.engine.Limit(depth=1))
    with pytest.raises(EngineStartError, match="NoSuchOption"):
        player.check_ready()
    assert fake.survivors() == []


def test_atexit_is_not_registered_again_on_every_restart(tmp_path, monkeypatch):
    registered: list = []
    real_register = atexit.register
    monkeypatch.setattr(references.atexit, "register", lambda f, *a, **k: registered.append(f) or real_register(f, *a, **k))
    fake = Fake(tmp_path, "die_on_go")
    player = UciPlayer(fake.command, limit=chess.engine.Limit(depth=1), name="crashy")
    for _ in range(3):  # start, crash, restart on the next call
        with pytest.raises(Exception):
            player.choose_move(chess.Board())
    player.close()
    mine = [f for f in registered if getattr(f, "__self__", None) is player]
    assert len(mine) <= 1
    assert len(registered) <= 1
    assert fake.survivors() == []


@pytest.mark.parametrize("limit", [
    chess.engine.Limit(depth=0), chess.engine.Limit(depth=-1), chess.engine.Limit(nodes=0),
    chess.engine.Limit(nodes=-5), chess.engine.Limit(depth=3, nodes=0), chess.engine.Limit(depth=0, nodes=100),
])
def test_non_positive_limits_are_rejected(limit):
    with pytest.raises(ValueError, match="at least 1"):
        UciPlayer("engine", limit=limit)


def test_positive_limits_are_still_accepted():
    assert UciPlayer("engine", limit=chess.engine.Limit(depth=1)).limit.depth == 1
    assert UciPlayer("engine", limit=chess.engine.Limit(nodes=1)).limit.nodes == 1
