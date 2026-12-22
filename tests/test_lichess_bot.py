"""Tests of the Lichess bridge against a fake Lichess server in this process (issue 5).

No test contacts lichess.org: an autouse guard fails any connection to a non-local host.
The whole-game test uses the real compiled core at a tiny node budget and is skipped if the
core is not built. Everything else uses small stand-in engines.
"""

from __future__ import annotations

import json
import os
import pickle
import queue
import random
import signal
import socket
import stat
import subprocess
import sys
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import chess
import pytest

from chessbot.lichess import engine as engine_mod
from pathlib import Path
from chessbot.lichess.bot import ACCEPT, IGNORE, Bot, Policy
from chessbot.lichess.cli import UPGRADE_FLAG, main as cli_main
from chessbot.lichess.client import (
    Client, ConfigError, HttpError, Token, check_base_url, load_token,
)
from chessbot.lichess.engine import CORE_BINARY, CoreProcess, EngineError, EngineSetup

ROOT = Path(__file__).resolve().parents[1]
SECRET = "fake-test-token-0123456789abcdef"
BOT_ID = "mybotaccount"
LOCAL = {"127.0.0.1", "::1", "localhost"}


# ---------------------------------------------------------------- guard: only localhost
@pytest.fixture(autouse=True)
def only_localhost(monkeypatch):
    real = socket.socket.connect

    def guarded(self, address):
        host = address[0] if isinstance(address, tuple) else address
        if host not in LOCAL:
            raise AssertionError(f"test tried to contact {host!r}")
        return real(self, address)

    monkeypatch.setattr(socket.socket, "connect", guarded)
    monkeypatch.setenv("LICHESS_BOT_TOKEN", SECRET)


def test_guard_refuses_a_real_host():
    with pytest.raises(AssertionError):
        socket.socket().connect(("lichess.org", 443))


# ---------------------------------------------------------------- the fake server
class FakeTime:
    """Time that jumps instead of waiting (a real pause of 1 ms keeps threads polite)."""

    def __init__(self) -> None:
        self.now = 1000.0
        self.lock = threading.Lock()

    def clock(self) -> float:
        return self.now

    def sleep(self, seconds: float) -> None:
        with self.lock:
            self.now += max(0.0, seconds)
        time.sleep(0.001)


class FakeGame:
    def __init__(self, game_id, *, bot_white=True, initial_moves="", max_plies=12, seed=1,
                 draw_offer_at=None, stream_drop_first=False, base_ms=60000):
        self.id, self.bot_white, self.max_plies, self.base_ms = game_id, bot_white, max_plies, base_ms
        self.moves: list[str] = initial_moves.split()
        self.rng = random.Random(seed)
        self.draw_offer_at = draw_offer_at
        self.q: queue.Queue = queue.Queue()
        self.status = "started"
        self.bot_moves: list[str] = []
        self.bad_moves: list[str] = []
        if stream_drop_first:
            self.q.put("DROP")

    def board(self) -> chess.Board:
        b = chess.Board()
        for m in self.moves:
            b.push(b.parse_uci(m))
        return b

    def state(self) -> dict:
        n = len(self.moves)
        st = {"type": "gameState", "moves": " ".join(self.moves), "wtime": max(0, self.base_ms - 700 * n), "btime": max(0, self.base_ms - 650 * n),
              "winc": 1000, "binc": 1000, "status": self.status}
        if self.draw_offer_at is not None and n == self.draw_offer_at:
            st["bdraw" if self.bot_white else "wdraw"] = True
        return st

    def full(self) -> dict:
        bot, opp = {"id": BOT_ID, "name": "MyBot", "title": "BOT"}, {"id": "human1", "name": "Human1"}
        return {"type": "gameFull", "id": self.id, "variant": {"key": "standard", "name": "Standard"}, "speed": "blitz",
                "rated": False, "initialFen": "startpos", "clock": {"initial": self.base_ms, "increment": 1000},
                "white": bot if self.bot_white else opp, "black": opp if self.bot_white else bot, "state": self.state()}


class FakeLichess:
    def __init__(self, time_source: FakeTime | None = None):
        self.time = time_source or FakeTime()
        self.requests: list[dict] = []
        self.lock = threading.Lock()
        self.account = {"id": BOT_ID, "username": "MyBot", "title": "BOT", "count": {"all": 0}}
        self.events: queue.Queue = queue.Queue()
        self.connect_scripts: list[list] = []
        self.event_connections = 0
        self.games: dict[str, FakeGame] = {}
        self.auto_start = True
        self.limits: dict[str, int] = {}  # path prefix -> remaining 429 answers
        self.echo_auth_on_401 = False
        self.reject_all = False
        self.move_failures: list[str] = []  # consumed by the next move POSTs: '502' or 'drop'
        self.stopping = False
        fake = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *a):  # silence
                pass

            def _record(self) -> tuple[str, dict]:
                length = int(self.headers.get("Content-Length") or 0)
                body = self.rfile.read(length).decode() if length else ""
                with fake.lock:
                    fake.requests.append({"method": self.command, "path": self.path, "body": body,
                                          "auth": self.headers.get("Authorization"), "at": fake.time.now,
                                          "agent": self.headers.get("User-Agent")})
                return self.path, dict(urllib.parse.parse_qsl(body))

            def _json(self, status, obj):
                data = json.dumps(obj).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def _limited(self, path) -> bool:
                with fake.lock:
                    for prefix, n in list(fake.limits.items()):
                        if path.startswith(prefix) and n > 0:
                            fake.limits[prefix] = n - 1
                            break
                    else:
                        return False
                self._json(429, {"error": "Too many requests"})
                return True

            def _authorised(self) -> bool:
                if self.headers.get("Authorization") == "Bearer " + SECRET and not fake.reject_all:
                    return True
                body = {"error": "No such token"}
                if fake.echo_auth_on_401:
                    body["error"] = "bad header " + str(self.headers.get("Authorization"))
                self._json(401, body)
                return False

            def do_GET(self):
                path, _ = self._record()
                if not self._authorised() or self._limited(path):
                    return
                if path == "/api/account":
                    return self._json(200, fake.account)
                if path == "/api/stream/event":
                    return self._event_stream()
                if path.startswith("/api/bot/game/stream/"):
                    return self._game_stream(path.rsplit("/", 1)[1])
                self._json(404, {"error": "not found"})

            def do_POST(self):
                path, form = self._record()
                if not self._authorised() or self._limited(path):
                    return
                parts = path.split("/")
                if path.startswith("/api/challenge/") and path.endswith("/accept"):
                    cid = parts[3]
                    if fake.auto_start and cid in fake.games:
                        fake.events.put({"type": "gameStart", "game": {"gameId": cid, "id": cid}})
                    return self._json(200, {"ok": True})
                if path.startswith("/api/bot/game/") and "/move/" in path:
                    return self._move(parts[4], urllib.parse.unquote(parts[6]))
                if path.startswith("/api/bot/game/") and path.endswith("/resign"):
                    game = fake.games.get(parts[4])
                    if game:
                        game.status = "resign"
                        game.q.put({**game.state(), "winner": "white"})
                    return self._json(200, {"ok": True})
                self._json(200, {"ok": True})

            def _move(self, gid, uci):
                with fake.lock:
                    failure = fake.move_failures.pop(0) if fake.move_failures else None
                if failure == "502":
                    return self._json(502, {"error": "bad gateway"})
                if failure == "drop":
                    self.close_connection = True
                    return  # no answer at all
                game = fake.games.get(gid)
                if game is None:
                    return self._json(404, {"error": "no game"})
                board = game.board()
                try:
                    move = board.parse_uci(uci)
                except ValueError:
                    move = None
                if game.status != "started" or board.turn != game.bot_white or move is None or move not in board.legal_moves:
                    game.bad_moves.append(uci)
                    return self._json(400, {"error": "Not your turn, or game already over"})
                game.moves.append(move.uci())
                game.bot_moves.append(uci)
                self._json(200, {"ok": True})
                board.push(move)
                if len(game.moves) >= game.max_plies or board.is_game_over():
                    game.status = "resign"
                    game.q.put({**game.state(), "winner": "white" if game.bot_white else "black"})
                    return
                game.q.put(game.state())
                reply = sorted(board.legal_moves, key=lambda m: m.uci())
                game.moves.append(game.rng.choice(reply).uci())
                if len(game.moves) >= game.max_plies:
                    game.status = "resign"
                game.q.put(game.state())

            def _event_stream(self):
                n = fake.event_connections
                fake.event_connections += 1
                self.send_response(200)
                self.send_header("Content-Type", "application/x-ndjson")
                self.end_headers()
                script = fake.connect_scripts[n] if n < len(fake.connect_scripts) else []
                try:
                    for item in script:
                        if item == "DROP":
                            return
                        self.wfile.write((json.dumps(item) + "\n").encode())
                    self.wfile.flush()
                    while not fake.stopping:
                        try:
                            item = fake.events.get(timeout=0.05)
                        except queue.Empty:
                            self.wfile.write(b"\n")
                            self.wfile.flush()
                            continue
                        if item == "DROP":
                            return
                        self.wfile.write((json.dumps(item) + "\n").encode())
                        self.wfile.flush()
                except OSError:
                    pass

            def _game_stream(self, gid):
                game = fake.games.get(gid)
                if game is None:
                    return self._json(404, {"error": "no game"})
                self.send_response(200)
                self.send_header("Content-Type", "application/x-ndjson")
                self.end_headers()
                try:
                    self.wfile.write((json.dumps(game.full()) + "\n").encode())
                    self.wfile.flush()
                    while not fake.stopping:
                        try:
                            item = game.q.get(timeout=0.05)
                        except queue.Empty:
                            self.wfile.write(b"\n")
                            self.wfile.flush()
                            continue
                        if item == "DROP":
                            return
                        self.wfile.write((json.dumps(item) + "\n").encode())
                        self.wfile.flush()
                        if item.get("status") not in ("started", "created"):
                            return
                except OSError:
                    pass

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.httpd.daemon_threads = True
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()
        self.url = f"http://127.0.0.1:{self.httpd.server_address[1]}"

    def close(self):
        self.stopping = True
        self.httpd.shutdown()
        self.httpd.server_close()

    def paths(self, method=None, contains=""):
        return [r["path"] for r in self.requests if (method is None or r["method"] == method) and contains in r["path"]]

    def add_game(self, gid, **kw) -> FakeGame:
        self.games[gid] = FakeGame(gid, **kw)
        return self.games[gid]


@pytest.fixture
def fake():
    server = FakeLichess()
    yield server
    server.close()


def make_client(fake, **kw) -> Client:
    return Client(Token(SECRET), fake.url, sleep=fake.time.sleep, clock=fake.time.clock, **kw)


def challenge(cid, *, speed="blitz", rated=False, variant="standard", title=None, tc="clock", challenger="human1", **extra):
    c = {"id": cid, "status": "created", "challenger": {"id": challenger, "name": challenger, **({"title": title} if title else {})},
         "variant": {"key": variant}, "rated": rated, "speed": speed,
         "timeControl": {"type": tc, "limit": 180, "increment": 2} if tc == "clock" else {"type": tc}}
    c.update(extra)
    return {"type": "challenge", "challenge": c}


def wait_for(predicate, timeout=20.0):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if predicate():
            return True
        time.sleep(0.01)
    return False


class Runner:
    """Runs ``bot.run`` in a thread and keeps its exception."""

    def __init__(self, bot):
        self.bot, self.error = bot, None
        self.thread = threading.Thread(target=self._go, daemon=True)
        self.thread.start()

    def _go(self):
        try:
            self.bot.run()
        except Exception as exc:  # noqa: BLE001
            self.error = exc

    def join(self, timeout=20):
        self.thread.join(timeout)
        assert not self.thread.is_alive(), "the bot did not return"
        assert self.error is None, repr(self.error)


class StubEngine:
    """Plays the first legal move in alphabetical order; records what it was asked."""

    calls: list = []

    def __init__(self):
        self.stopped = False

    def start(self):
        pass

    def best_move(self, moves, wtime, btime, winc, binc):
        StubEngine.calls.append((list(moves), wtime, btime, winc, binc))
        board = chess.Board()
        for m in moves:
            board.push_uci(m)
        return min(m.uci() for m in board.legal_moves)

    def stop(self):
        self.stopped = True


@pytest.fixture(autouse=True)
def _reset_stub():
    StubEngine.calls = []


def make_bot(fake, factory=StubEngine, policy=None):
    return Bot(make_client(fake), factory, policy, sleep=fake.time.sleep, clock=fake.time.clock)


# ---------------------------------------------------------------- challenge policy
@pytest.mark.parametrize("ch, expected", [
    (challenge("a"), ACCEPT),
    (challenge("a", speed="bullet"), ACCEPT),
    (challenge("a", speed="rapid", rated=True, title="BOT"), ACCEPT),
    (challenge("a", speed="ultraBullet"), "tooFast"),
    (challenge("a", speed="classical"), "tooSlow"),
    (challenge("a", speed="correspondence", tc="correspondence"), "timeControl"),
    (challenge("a", speed="correspondence", tc="unlimited"), "timeControl"),
    (challenge("a", variant="chess960"), "variant"),
    (challenge("a", variant="crazyhouse"), "variant"),
    (challenge("a", variant="fromPosition"), "standard"),
    (challenge("a", challenger=BOT_ID), IGNORE),
    (challenge("a", direction="out"), IGNORE),
])
def test_policy_matrix(ch, expected):
    assert Policy().decide(ch["challenge"], BOT_ID, busy=0) == expected


def test_policy_flags_and_capacity():
    c = lambda **k: challenge("a", **k)["challenge"]  # noqa: E731
    assert Policy(accept_rated=False).decide(c(rated=True), BOT_ID, 0) == "casual"
    assert Policy(accept_casual=False).decide(c(), BOT_ID, 0) == "rated"
    assert Policy(accept_bots=False).decide(c(title="BOT"), BOT_ID, 0) == "noBot"
    assert Policy(accept_humans=False).decide(c(), BOT_ID, 0) == "onlyBot"
    assert Policy(speeds=("classical",)).decide(c(speed="classical"), BOT_ID, 0) == ACCEPT
    assert Policy().decide(c(), BOT_ID, busy=1) == "later"
    assert Policy(max_games=2).decide(c(), BOT_ID, busy=1) == ACCEPT
    assert Policy().decide(c(), BOT_ID, busy=0, stopping=True) == "later"


def test_accept_decline_through_the_server(fake):
    fake.auto_start = False
    fake.connect_scripts = [[
        challenge("c1"),                                   # accepted, takes the only slot
        challenge("c2", speed="rapid", rated=True),        # busy -> later
        challenge("c3", variant="chess960"),               # variant
        challenge("c4", speed="ultraBullet"),              # tooFast
        challenge("c5", speed="correspondence", tc="unlimited"),  # timeControl
        challenge("c6", challenger=BOT_ID),                # our own: no answer at all
    ]]
    bot = make_bot(fake)
    run = Runner(bot)
    assert wait_for(lambda: len(fake.paths("POST")) >= 4)
    time.sleep(0.2)
    bot.force_stop()
    run.join()
    posts = [(r["path"], r["body"]) for r in fake.requests if r["method"] == "POST"]
    assert posts == [
        ("/api/challenge/c1/accept", ""),
        ("/api/challenge/c2/decline", "reason=later"),
        ("/api/challenge/c3/decline", "reason=variant"),
        ("/api/challenge/c4/decline", "reason=tooFast"),
        ("/api/challenge/c5/decline", "reason=timeControl"),
    ]


def test_reservation_frees_the_slot_after_a_while(fake):
    fake.auto_start = False
    fake.connect_scripts = [[challenge("c1")]]
    bot = make_bot(fake)
    run = Runner(bot)
    assert wait_for(lambda: "/api/challenge/c1/accept" in fake.paths("POST"))
    fake.time.sleep(31)  # the game never started
    fake.events.put(challenge("c2"))
    assert wait_for(lambda: "/api/challenge/c2/accept" in fake.paths("POST"))
    bot.force_stop()
    run.join()


def test_run_refuses_a_non_bot_account_and_never_upgrades(fake):
    fake.account = {"id": BOT_ID, "username": "MyBot", "count": {"all": 0}}
    bot = make_bot(fake)
    with pytest.raises(Exception, match="not a bot account"):
        bot.run()
    assert fake.paths("POST") == []


# ---------------------------------------------------------------- playing games
def test_scripted_game_every_move_legal_sent_once_clocks_passed(fake):
    game = fake.add_game("g1", max_plies=10)
    fake.connect_scripts = [[challenge("g1")]]
    bot = make_bot(fake)
    run = Runner(bot)
    assert wait_for(lambda: game.status != "started")
    bot.request_stop()
    run.join()
    assert game.bad_moves == []
    assert len(game.bot_moves) == 5
    posted = [p for p in fake.paths("POST", "/move/")]
    assert posted == [f"/api/bot/game/g1/move/{m}" for m in game.bot_moves]  # each sent exactly once
    # the engine got the whole move list and all four clock values of the state it answered
    first, second = StubEngine.calls[0], StubEngine.calls[1]
    assert first == ([], 60000, 60000, 1000, 1000)
    assert second[0] == game.moves[:2] and second[1:] == (60000 - 700 * 2, 60000 - 650 * 2, 1000, 1000)
    assert fake.paths(contains="chat") == [] and fake.paths(contains="draw/yes") == []


def test_bot_as_black_reads_castling_written_king_to_rook(fake):
    # Lichess writes castling as king-to-rook; the engine must be given the usual e1g1.
    game = fake.add_game("g2", bot_white=False, max_plies=12, initial_moves="e2e4 e7e5 g1f3 b8c6 f1c4 g8f6 e1h1")
    fake.connect_scripts = [[challenge("g2")]]
    bot = make_bot(fake)
    run = Runner(bot)
    assert wait_for(lambda: game.status != "started")
    bot.request_stop()
    run.join()
    assert StubEngine.calls[0][0][-1] == "e1g1"
    assert game.bad_moves == [] and game.bot_moves


def test_draw_offer_is_declined_never_accepted_or_made(fake):
    game = fake.add_game("g3", max_plies=8, draw_offer_at=4)
    fake.connect_scripts = [[challenge("g3")]]
    bot = make_bot(fake)
    run = Runner(bot)
    assert wait_for(lambda: game.status != "started")
    bot.request_stop()
    run.join()
    assert fake.paths("POST", "/draw/") == ["/api/bot/game/g3/draw/no"]


def test_dropped_event_stream_and_game_stream_reconnect_without_repeating_a_move(fake):
    game = fake.add_game("g4", max_plies=10, stream_drop_first=True)
    fake.connect_scripts = [[challenge("g4"), "DROP"], []]
    bot = make_bot(fake)
    run = Runner(bot)
    assert wait_for(lambda: game.status != "started")
    bot.request_stop()
    run.join()
    assert fake.event_connections >= 2
    assert len(fake.paths(contains="/api/bot/game/stream/g4")) >= 2
    assert game.bad_moves == []
    assert len(fake.paths("POST", "/move/")) == len(game.bot_moves) == 5


def test_event_stream_replay_of_a_running_game_starts_no_second_thread(fake):
    game = fake.add_game("g5", max_plies=6)
    fake.connect_scripts = [[{"type": "gameStart", "game": {"gameId": "g5"}}, {"type": "gameStart", "game": {"gameId": "g5"}}]]
    bot = make_bot(fake)
    run = Runner(bot)
    assert wait_for(lambda: game.status != "started")
    bot.request_stop()
    run.join()
    assert len(fake.paths(contains="/api/bot/game/stream/g5")) == 1


def test_429_on_the_event_stream_waits_a_full_minute(fake):
    fake.limits["/api/stream/event"] = 1
    fake.connect_scripts = [[]]
    bot = make_bot(fake)
    run = Runner(bot)
    assert wait_for(lambda: len(fake.paths(contains="/api/stream/event")) >= 2)
    bot.force_stop()
    run.join()
    times = [r["at"] for r in fake.requests if r["path"] == "/api/stream/event"]
    assert times[1] - times[0] >= 60


def test_429_gate_is_shared_by_every_request(fake):
    fake.limits["/api/account"] = 1
    client = make_client(fake)
    assert client.account()["id"] == BOT_ID
    first, second = [r["at"] for r in fake.requests if r["path"] == "/api/account"]
    assert second - first >= 60
    # a 429 on one thread; a request on another thread, same client, also waits a full minute
    fake.limits["/api/account"] = 1
    box = []
    with pytest.raises(HttpError):
        client.request("GET", "/api/account", attempts=1)  # thread A: the 429 itself, not retried
    other = threading.Thread(target=lambda: box.append(client.account()))
    other.start()
    other.join(10)
    assert box and box[0]["id"] == BOT_ID
    times = [r["at"] for r in fake.requests if r["path"] == "/api/account"]
    assert times[3] - times[2] >= 60  # thread B's request came a full minute after thread A's 429


def test_reconnect_back_off_grows_while_streams_keep_dropping(fake):
    fake.connect_scripts = [["DROP"], ["DROP"], ["DROP"], ["DROP"], []]
    bot = make_bot(fake)
    run = Runner(bot)
    assert wait_for(lambda: len(fake.paths(contains="/api/stream/event")) >= 5)
    bot.force_stop()
    run.join()
    times = [r["at"] for r in fake.requests if r["path"] == "/api/stream/event"]
    gaps = [b - a for a, b in zip(times, times[1:])]
    assert gaps[0] < gaps[1] < gaps[2], gaps


@pytest.mark.parametrize("failures", [["502"], ["drop"], ["502", "drop", "502"]])
def test_a_failed_move_post_is_retried_not_searched_again(fake, failures):
    game = fake.add_game("r1", max_plies=4)
    fake.move_failures = list(failures)
    fake.connect_scripts = [[challenge("r1")]]
    bot = make_bot(fake)
    run = Runner(bot)
    assert wait_for(lambda: game.status != "started")
    bot.request_stop()
    run.join()
    assert game.bad_moves == [] and len(game.bot_moves) == 2
    assert len(StubEngine.calls) == 2  # one search per move, however many sends it took
    assert len(fake.paths("POST", "/move/")) == 2 + len(failures)


# ---------------------------------------------------------------- engine failures (stand-in engines)
FAKE_ENGINE = '''
import os, sys, time
mode, report = sys.argv[1], sys.argv[2]
open(report, "w").write(repr((sorted(os.environ), sys.argv)))
for line in sys.stdin:
    t = line.split()
    if not t:
        continue
    if t[0] == "uci":
        print("uciok", flush=True)
    elif t[0] == "setoption" and mode == "baderror":
        print("info string error no such option", flush=True)
    elif t[0] == "isready":
        print("readyok", flush=True)
    elif t[0] == "go":
        if mode == "crash":
            sys.exit(3)
        if mode == "illegal":
            print("bestmove e2e5", flush=True)
        elif mode == "null":
            print("bestmove 0000", flush=True)
        elif mode == "empty":
            print("bestmove", flush=True)
        elif mode == "hang":
            time.sleep(600)
'''


@pytest.fixture
def fake_engine(tmp_path):
    script = tmp_path / "fake_engine.py"
    script.write_text(FAKE_ENGINE)
    made: list[CoreProcess] = []

    def factory_for(mode):
        report = tmp_path / f"report-{mode}.txt"

        def factory():
            proc = CoreProcess([sys.executable, str(script), mode, str(report)], {"Foo": True}, warm_up=False)
            made.append(proc)
            return proc

        return factory, report

    yield factory_for
    for proc in made:
        proc.stop()


@pytest.mark.parametrize("mode", ["crash", "illegal", "null", "empty"])
def test_engine_failure_resigns_and_sends_no_move(fake, fake_engine, mode):
    game = fake.add_game("e1", max_plies=10)
    fake.connect_scripts = [[challenge("e1")]]
    factory, _ = fake_engine(mode)
    bot = make_bot(fake, factory)
    run = Runner(bot)
    assert wait_for(lambda: game.status != "started")
    bot.request_stop()
    run.join()
    assert game.status == "resign" and game.bot_moves == []
    assert fake.paths("POST", "/move/") == []  # never a substituted move
    assert fake.paths("POST", "/resign") == ["/api/bot/game/e1/resign"]
    assert not engine_mod._live


def test_engine_that_rejects_an_option_stops_the_game_before_it_starts(fake, fake_engine):
    game = fake.add_game("e2")
    fake.connect_scripts = [[challenge("e2")]]
    factory, _ = fake_engine("baderror")
    bot = make_bot(fake, factory)
    run = Runner(bot)
    assert wait_for(lambda: game.status != "started")
    bot.request_stop()
    run.join()
    assert fake.paths("POST", "/resign") and not fake.paths("POST", "/move/")


def test_second_interrupt_resigns_a_thinking_game_and_leaves_no_process(fake, fake_engine):
    game = fake.add_game("e3")
    fake.connect_scripts = [[challenge("e3")]]
    factory, _ = fake_engine("hang")
    bot = make_bot(fake, factory)
    run = Runner(bot)
    assert wait_for(lambda: engine_mod._live and engine_mod._live and list(engine_mod._live)[0].go_log)
    proc = list(engine_mod._live)[0]
    pid = proc.pid
    bot.request_stop()           # first interrupt: the game goes on
    time.sleep(0.2)
    assert run.thread.is_alive() and game.status == "started"
    bot.force_stop()             # second: resign and leave
    run.join()
    assert fake.paths("POST", "/resign") == ["/api/bot/game/e3/resign"]
    assert wait_for(lambda: not _alive(pid))
    assert not engine_mod._live


def test_first_interrupt_lets_the_game_finish_then_returns(fake):
    game = fake.add_game("e4", max_plies=8)
    fake.connect_scripts = [[challenge("e4")]]
    bot = make_bot(fake)
    run = Runner(bot)
    assert wait_for(lambda: fake.paths("POST", "/accept"))
    bot.request_stop()
    fake.events.put(challenge("late"))  # while stopping: declined, not accepted
    run.join()
    assert game.status != "started"
    assert "/api/challenge/late/accept" not in fake.paths("POST")


def _alive(pid):
    try:
        os.kill(pid, 0)
    except OSError:
        return False
    return True


def test_engine_gets_no_token_in_environment_or_arguments(fake_engine, tmp_path):
    factory, report = fake_engine("good")
    proc = factory()
    proc.start()
    proc.stop()
    env_names, argv = eval(report.read_text())  # a repr of two lists written by the stand-in
    assert "LICHESS_BOT_TOKEN" not in env_names
    assert SECRET not in " ".join(argv)


# ---------------------------------------------------------------- the real core
needs_core = pytest.mark.skipif(not CORE_BINARY.is_file(), reason="compiled core not built (sh core/build.sh)")


@needs_core
def test_whole_game_with_the_real_core(fake):
    game = fake.add_game("w1", max_plies=14, seed=7)
    fake.connect_scripts = [[challenge("w1", speed="blitz")]]
    created: list[CoreProcess] = []

    def factory():
        proc = CoreProcess([str(CORE_BINARY)], {"Nps": 1_000_000, **engine_mod.BASELINE_OPTIONS},
                           move_overhead_ms=300, max_nodes=300)
        created.append(proc)
        return proc

    bot = make_bot(fake, factory)
    run = Runner(bot)
    assert wait_for(lambda: game.status != "started", timeout=60)
    bot.request_stop()
    run.join(60)
    assert game.bad_moves == [] and len(game.bot_moves) == 7
    assert fake.paths("POST", "/move/") == [f"/api/bot/game/w1/move/{m}" for m in game.bot_moves]
    (proc,) = created
    assert proc.go_log[0] == "go wtime 60000 btime 60000 winc 1000 binc 1000 nodes 300"
    assert proc.go_log[1] == f"go wtime {60000 - 700 * 2} btime {60000 - 650 * 2} winc 1000 binc 1000 nodes 300"
    assert proc.pid and not _alive(proc.pid) and not engine_mod._live


@needs_core
def test_core_exits_when_its_input_closes():
    proc = CoreProcess([str(CORE_BINARY)], {"Nps": 1_000_000}, warm_up=False)
    proc.start()
    inner = proc._proc
    inner.stdin.close()
    assert inner.wait(timeout=5) == 0
    proc.stop()


@needs_core
def test_bad_eval_file_fails_loudly_and_a_path_with_a_space_works(tmp_path):
    bad = CoreProcess([str(CORE_BINARY)], {"EvalFile": str(tmp_path / "missing.bin"), "Nps": 1_000_000}, warm_up=False)
    with pytest.raises(EngineError, match="refused an option"):
        bad.start()
    assert not engine_mod._live
    setup = EngineSetup()
    try:
        folder = tmp_path / "with a space"
        folder.mkdir()
        net = folder / "net.bin"
        net.write_bytes(open(setup.options["EvalFile"], "rb").read())
        folder_exported = os.path.dirname(setup.options["EvalFile"])
        good = CoreProcess([str(CORE_BINARY)], {**setup.options, "EvalFile": str(net), "Nps": 1_000_000}, warm_up=False)
        good.start()
        assert good.best_move([], 5000, 5000, 0, 0)
        good.stop()
    finally:
        setup.cleanup()
    assert not os.path.exists(folder_exported)  # the temporary network folder is removed


@needs_core
def test_warm_up_measures_speed_before_the_first_move():
    proc = CoreProcess([str(CORE_BINARY)], {}, move_overhead_ms=300, max_nodes=200)
    proc.start()
    try:
        assert proc.best_move([], 3000, 3000, 0, 0)
    finally:
        proc.stop()


# ---------------------------------------------------------------- Lichess mode (ClockSearch, Threads)
@needs_core
def test_setup_options_are_off_unless_asked_for():
    plain = EngineSetup()
    try:
        assert "ClockSearch" not in plain.options and "Threads" not in plain.options
        assert plain.new_engine().warm_up  # the speed measurement of the node budget
    finally:
        plain.cleanup()
    on = EngineSetup(clock_search=True, threads=3)
    try:
        assert on.options["ClockSearch"] is True and on.options["Threads"] == 3
        assert not on.new_engine().warm_up  # nothing to measure when the core reads the clock
    finally:
        on.cleanup()
    one = EngineSetup(clock_search=True)
    try:
        assert one.options["ClockSearch"] is True and "Threads" not in one.options
    finally:
        one.cleanup()


@needs_core
def test_search_upgrades_are_off_unless_asked_for_and_the_core_takes_them():
    names = set(engine_mod.UPGRADE_OPTIONS)
    plain = EngineSetup(clock_search=True)
    try:
        assert not names & set(plain.options)
    finally:
        plain.cleanup()
    on = EngineSetup(clock_search=True, threads=2, search_upgrades=True)
    proc = on.new_engine()
    try:
        assert all(on.options[name] is True for name in names)
        proc.start()  # the handshake fails on any option the core refuses
        assert proc.best_move([], 2000, 2000, 100, 100) in {m.uci() for m in chess.Board().legal_moves}
        uci = subprocess.run([str(CORE_BINARY)], input="uci\nquit\n", capture_output=True, text=True, timeout=30).stdout
        assert all(f"option name {name} type check" in uci for name in names)
    finally:
        proc.stop()
        on.cleanup()


@needs_core
def test_fast_search_is_off_unless_asked_for_and_replaces_the_first_search():
    plain = EngineSetup(clock_search=True)
    try:
        assert "FastSearch" not in plain.options
    finally:
        plain.cleanup()
    on = EngineSetup(clock_search=True, threads=2, fast_search=True, search_upgrades=True)
    proc = on.new_engine()
    try:
        assert on.options["FastSearch"] is True and on.options["KeepHash"] is True
        assert not {"Selective", "PartialRoot"} & set(on.options)
        proc.start()  # the handshake fails on any option the core refuses
        moves: list[str] = []
        board = chess.Board()
        for _ in range(4):
            moves.append(proc.best_move(moves, 2000, 2000, 100, 100))
            board.push_uci(moves[-1])  # refuses an illegal move
    finally:
        proc.stop()
        on.cleanup()


@needs_core
@pytest.mark.parametrize("kwargs", [{"threads": 2}, {"threads": 0, "clock_search": True},
                                    {"threads": 17, "clock_search": True}])
def test_setup_refuses_threads_without_clock_search_or_out_of_range(kwargs):
    with pytest.raises(EngineError, match="--threads"):
        EngineSetup(**kwargs)


@pytest.mark.parametrize("args", [["--threads", "4"], ["--threads", "0", "--clock-search"],
                                  ["--threads", "99", "--clock-search"]])
def test_cli_refuses_a_bad_threads_flag_before_doing_anything(fake, args, capsys):
    assert run_cli(fake, "run", *args) == 2
    assert "--threads" in capsys.readouterr().err
    assert fake.paths("POST", "/accept") == []


@needs_core
@pytest.mark.parametrize("threads", [1, 3])
def test_clock_search_game_sends_the_real_clock_and_no_node_budget(threads):
    setup = EngineSetup(clock_search=True, threads=threads, move_overhead_ms=100)
    proc = setup.new_engine()
    try:
        proc.start()
        started = time.monotonic()
        move = proc.best_move([], 3000, 3000, 100, 100)
        assert time.monotonic() - started < 3.0
        assert move in {m.uci() for m in chess.Board().legal_moves}
        assert proc.go_log == ["go wtime 3000 btime 3000 winc 100 binc 100"]  # no nodes, no warm-up
    finally:
        proc.stop()
        setup.cleanup()


# ---------------------------------------------------------------- secrets
def test_token_is_never_shown():
    token = Token(SECRET)
    for text in (repr(token), str(token), f"{token}", repr([token])):
        assert SECRET not in text
    with pytest.raises(TypeError):
        pickle.dumps(token)
    with pytest.raises(ConfigError) as exc:
        Token("fake_abc\nInjected: header")
    assert "fake_abc" not in str(exc.value)


def test_token_sources_and_file_permissions(tmp_path, monkeypatch, caplog):
    monkeypatch.delenv("LICHESS_BOT_TOKEN")
    with pytest.raises(ConfigError) as exc:
        load_token(str(tmp_path / "nothing"))
    assert SECRET not in str(exc.value) and str(tmp_path) not in str(exc.value)
    path = tmp_path / "tok"
    path.write_text(SECRET + "\n")
    path.chmod(0o644)
    with caplog.at_level("DEBUG"):
        load_token(str(path))
    assert "can be read by other users" in caplog.text and SECRET not in caplog.text
    caplog.clear()
    path.chmod(0o600)
    with caplog.at_level("DEBUG"):
        load_token(str(path))
    assert "other users" not in caplog.text
    monkeypatch.setenv("LICHESS_BOT_TOKEN", "fake-env-token-0123456789")
    assert load_token(str(path))._value == "fake-env-token-0123456789"


def test_token_appears_in_no_log_line_error_or_output(fake, caplog, capsys):
    ok = make_client(fake)
    with caplog.at_level("DEBUG"):
        game = fake.add_game("s1", max_plies=6)
        fake.connect_scripts = [[challenge("s1")]]
        bot = make_bot(fake)
        run = Runner(bot)
        assert wait_for(lambda: game.status != "started")
        bot.request_stop()
        run.join()
        assert cli_main(["check", "--base-url", fake.url]) == 0
    out = capsys.readouterr()
    assert SECRET not in caplog.text and SECRET not in out.out and SECRET not in out.err
    assert SECRET not in repr(ok) and SECRET not in repr(bot.client)
    assert all(r["auth"] == "Bearer " + SECRET for r in fake.requests)  # it is sent, and only in the header
    assert all(r["agent"] for r in fake.requests)  # Lichess asks for a User-Agent


def test_a_server_that_echoes_the_header_back_leaks_nothing(fake, caplog, capsys):
    fake.reject_all, fake.echo_auth_on_401 = True, True
    with pytest.raises(HttpError) as exc:
        make_client(fake).account()
    assert SECRET not in str(exc.value) and "<token>" in str(exc.value)
    with caplog.at_level("DEBUG"):
        with pytest.raises(HttpError):
            make_client(fake).stream("/api/stream/event")
        bot = make_bot(fake)
        with pytest.raises(HttpError) as exc2:
            bot.client.account()
    assert SECRET not in str(exc2.value)
    out = capsys.readouterr()
    assert SECRET not in caplog.text + out.out + out.err


# ---------------------------------------------------------------- base address
@pytest.mark.parametrize("url, ok", [
    ("https://lichess.org", True),
    ("http://localhost:8080", True),
    ("http://127.0.0.1:1", True),
    ("http://lichess.org", False),
    ("http://example.com:8080", False),
    ("ftp://localhost", False),
    ("https://user:pw@lichess.org", False),
    ("https://lichess.org/path", False),
    ("", False),
])
def test_base_url_rule(url, ok):
    if ok:
        check_base_url(url)
    else:
        with pytest.raises(ConfigError):
            check_base_url(url)


# ---------------------------------------------------------------- commands
def run_cli(fake, *args):
    return cli_main([*args, "--base-url", fake.url], sleep=fake.time.sleep, clock=fake.time.clock)


def test_check_changes_nothing(fake, capsys):
    assert run_cli(fake, "check") == 0
    assert "bot account" in capsys.readouterr().out
    fake.account = {"id": BOT_ID, "username": "MyBot", "count": {"all": 0}}
    assert run_cli(fake, "check") == 1
    assert fake.paths("POST") == []


def test_upgrade_guard(fake, capsys):
    fake.account = {"id": BOT_ID, "username": "MyBot", "count": {"all": 0}}
    # no flag: says what it would do, does nothing
    assert run_cli(fake, "upgrade") == 2
    text = capsys.readouterr().out
    assert "MyBot" in text and "CANNOT BE UNDONE" in text and UPGRADE_FLAG in text
    assert fake.paths("POST") == []
    # wrong name
    assert run_cli(fake, "upgrade", UPGRADE_FLAG, "SomeoneElse") == 2
    assert fake.paths("POST") == []
    # the account has played games
    fake.account["count"]["all"] = 3
    assert run_cli(fake, "upgrade", UPGRADE_FLAG, "MyBot") == 1
    # an answer that does not look right
    fake.account = {"id": BOT_ID, "username": "MyBot"}
    assert run_cli(fake, "upgrade", UPGRADE_FLAG, "MyBot") == 1
    # already a bot
    fake.account = {"id": BOT_ID, "username": "MyBot", "title": "BOT", "count": {"all": 0}}
    assert run_cli(fake, "upgrade", UPGRADE_FLAG, "MyBot") == 0
    assert fake.paths("POST") == []
    # everything in order: exactly one request
    fake.account = {"id": BOT_ID, "username": "MyBot", "count": {"all": 0}}
    assert run_cli(fake, "upgrade", UPGRADE_FLAG, "MyBot") == 0
    assert fake.paths("POST") == ["/api/bot/account/upgrade"]


def test_challenge_command_sends_one_stated_challenge(fake, capsys):
    assert run_cli(fake, "challenge", "SomeBot", "--time", "180", "--increment", "2") == 0
    (req,) = [r for r in fake.requests if r["method"] == "POST"]
    assert req["path"] == "/api/challenge/SomeBot"
    assert urllib.parse.parse_qs(req["body"]) == {"rated": ["false"], "clock.limit": ["180"], "clock.increment": ["2"], "variant": ["standard"]}
    with pytest.raises(SystemExit):  # the time control has no default
        run_cli(fake, "challenge", "SomeBot")


def test_the_bot_loop_never_challenges_chats_or_offers_draws(fake):
    game = fake.add_game("n1", max_plies=8)
    fake.connect_scripts = [[challenge("n1"), challenge("n2", speed="bullet")]]
    bot = make_bot(fake)
    run = Runner(bot)
    assert wait_for(lambda: game.status != "started")
    bot.request_stop()
    run.join()
    for path in fake.paths("POST"):
        assert path.startswith(("/api/challenge/n", "/api/bot/game/n1/move/")), path
    assert not [p for p in fake.paths("POST") if "chat" in p or "draw/yes" in p]


# ---------------------------------------------------------------- the real script, in a real process
def _children(pid):
    out = subprocess.run(["pgrep", "-P", str(pid)], capture_output=True, text=True).stdout.split()
    return [int(p) for p in out]


def _start_script(fake, tmp_path):
    token_file = tmp_path / "token"
    token_file.write_text(SECRET + "\n")
    token_file.chmod(0o600)
    tmpdir = tmp_path / "tmp"
    tmpdir.mkdir()
    env = {"PATH": os.environ.get("PATH", ""), "TMPDIR": str(tmpdir), "PYTHONPATH": str(ROOT)}
    proc = subprocess.Popen(
        [sys.executable, str(ROOT / "scripts" / "run_lichess_bot.py"), "run", "--base-url", fake.url,
         "--token-file", str(token_file)],
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, env=env, start_new_session=True)
    return proc, tmpdir


@needs_core
@pytest.mark.parametrize("presses", [1, 2])
def test_run_script_handles_interrupts_and_leaves_no_process(fake, tmp_path, presses):
    game = fake.add_game("p1", max_plies=200, base_ms=8000, seed=3)
    fake.connect_scripts = [[challenge("p1")]]
    proc, tmpdir = _start_script(fake, tmp_path)
    try:
        assert wait_for(lambda: len(fake.paths("POST", "/move/")) >= 1, timeout=90), "no move was played"
        engines = [p for p in _children(proc.pid)]
        assert engines, "no engine process was started"
        os.killpg(proc.pid, signal.SIGINT)
        if presses == 1:
            time.sleep(1.0)
            assert proc.poll() is None  # the game goes on after the first press
            assert not fake.paths("POST", "/resign")
            game.max_plies = len(game.moves) + 4  # let the game end soon
        else:
            time.sleep(0.3)
            os.killpg(proc.pid, signal.SIGINT)
        out, _ = proc.communicate(timeout=60)
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.communicate()
    assert proc.returncode == 0, out
    assert SECRET not in out
    assert (len(fake.paths("POST", "/resign")) == 1) == (presses == 2)
    assert wait_for(lambda: not any(_alive(p) for p in engines), timeout=10)
    assert list(tmpdir.glob("chessbot-lichess-net-*")) == []  # the exported network folder is gone
    assert game.bad_moves == []
