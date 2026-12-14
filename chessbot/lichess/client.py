"""A small client for the Lichess Bot API, standard library only.

Design rules (issue 5):

* The token lives in one ``Token`` object. Its ``repr`` and ``str`` are fixed text, it is
  only ever written into the ``Authorization`` header, and every message this module
  builds goes through ``Client.redact`` first. It is never put on a command line, in the
  environment of a child process, in a log line or in an exception.
* HTTPS with certificate verification. ``http`` is accepted only for ``localhost`` and
  ``127.0.0.1`` (so tests can point at a local fake). No redirects are followed (a
  redirect would carry the header elsewhere) and no proxy variables are read:
  ``http.client`` does neither.
* On HTTP 429 every request, from any thread, waits a full minute (one shared gate).
* Only a network layer: it never decides anything about chess.
"""

from __future__ import annotations

import http.client
import json
import logging
import os
import re
import ssl
import stat
import threading
import time
import urllib.parse
from collections.abc import Callable, Iterator
from pathlib import Path

log = logging.getLogger("chessbot.lichess")

DEFAULT_BASE_URL = "https://lichess.org"
DEFAULT_TOKEN_FILE = "~/.config/chessbot/lichess-token"
TOKEN_ENV = "LICHESS_BOT_TOKEN"
USER_AGENT = "chessbot-lichess-bridge (https://github.com/dosbenq/chessbot)"
RATE_LIMIT_WAIT_S = 60.0
LOCAL_HOSTS = ("localhost", "127.0.0.1")
_TOKEN_CHARS = re.compile(r"[A-Za-z0-9_\-.~+/=]{8,512}")


class LichessError(Exception):
    """Base class. Messages never contain the token."""


class ConfigError(LichessError):
    """Bad configuration (token missing or malformed, unsafe base address)."""


class HttpError(LichessError):
    def __init__(self, status: int, message: str) -> None:
        super().__init__(f"HTTP {status}: {message}")
        self.status = status
        self.message = message


class StreamDropped(LichessError):
    """A stream ended, timed out or broke; the caller reconnects."""


class Token:
    """Holds the secret. The only way to read it is ``header_value``."""

    __slots__ = ("_value",)

    def __init__(self, value: str) -> None:
        value = value.strip()
        if not _TOKEN_CHARS.fullmatch(value):
            # Deliberately says nothing about the content.
            raise ConfigError("the token is missing or has characters a Lichess token does not have")
        self._value = value

    def header_value(self) -> str:
        return "Bearer " + self._value

    def redact(self, text: str) -> str:
        return text.replace(self._value, "<token>") if self._value in text else text

    def __repr__(self) -> str:
        return "Token(<redacted>)"

    __str__ = __repr__

    def __reduce__(self):  # never pickled or copied with its content
        raise TypeError("a Token cannot be pickled")


def token_file_warning(path: Path) -> str | None:
    """A warning text if the file lets other users read it, else None."""
    try:
        mode = path.stat().st_mode
    except OSError:
        return None
    if mode & (stat.S_IRWXG | stat.S_IRWXO):
        return (f"the token file {path.name} can be read by other users; run: chmod 600 <the file>")
    return None


def load_token(token_file: str | None = None, environ: dict | None = None) -> Token:
    """The token from ``LICHESS_BOT_TOKEN`` or from the token file (never from an argument)."""
    env = os.environ if environ is None else environ
    raw = env.get(TOKEN_ENV)
    if raw is not None and raw.strip():
        return Token(raw)
    path = Path(token_file or DEFAULT_TOKEN_FILE).expanduser()
    if not path.is_file():
        raise ConfigError(f"no token: set {TOKEN_ENV} or create the token file {path.name} (see docs/lichess.md)")
    warning = token_file_warning(path)
    if warning:
        log.warning(warning)
    try:
        return Token(path.read_text(encoding="utf-8"))
    except OSError as exc:
        raise ConfigError(f"the token file could not be read ({type(exc).__name__})") from None


def check_base_url(url: str) -> tuple[str, str, int]:
    """(scheme, host, port) of ``url``; refuses plain http unless the host is local."""
    parts = urllib.parse.urlsplit(url)
    host = parts.hostname or ""
    if parts.scheme not in ("http", "https") or not host or parts.username or parts.password or parts.path.strip("/"):
        raise ConfigError("the base address must look like https://host (no user, no path)")
    if parts.scheme == "http" and host not in LOCAL_HOSTS:
        raise ConfigError("a plain http base address is only allowed for localhost or 127.0.0.1")
    return parts.scheme, host, parts.port or (443 if parts.scheme == "https" else 80)


class Stream:
    """An open newline-delimited JSON response. ``close`` may be called from another thread."""

    def __init__(self, conn: http.client.HTTPConnection, response: http.client.HTTPResponse, sock) -> None:
        # ``sock`` is taken before the response is read: http.client forgets it on a response
        # that is read until the connection closes, and shutdown() on it is what wakes a
        # reader blocked in another thread.
        self._conn, self._response, self._sock = conn, response, sock
        self.closed = False

    def close(self) -> None:
        self.closed = True
        if self._sock is not None:
            try:
                self._sock.shutdown(2)
            except OSError:
                pass
        try:
            self._conn.close()
        except Exception:
            pass

    def __iter__(self) -> Iterator[dict]:
        try:
            while True:
                try:
                    line = self._response.readline()
                except (OSError, http.client.HTTPException, ValueError) as exc:
                    if self.closed:
                        return
                    raise StreamDropped(f"stream broke ({type(exc).__name__})") from None
                if not line:
                    if self.closed:
                        return
                    raise StreamDropped("stream ended")
                line = line.strip()
                if not line:
                    continue  # keep-alive
                try:
                    event = json.loads(line)
                except ValueError:
                    log.warning("ignored a stream line that is not JSON")
                    continue
                if isinstance(event, dict):
                    yield event
        finally:
            self.close()


class Client:
    def __init__(
        self,
        token: Token,
        base_url: str = DEFAULT_BASE_URL,
        *,
        sleep: Callable[[float], None] = time.sleep,
        clock: Callable[[], float] = time.monotonic,
        timeout: float = 30.0,
        stream_timeout: float = 90.0,
    ) -> None:
        self._token = token
        self.scheme, self.host, self.port = check_base_url(base_url)
        self._sleep, self._clock = sleep, clock
        self.timeout, self.stream_timeout = timeout, stream_timeout
        self._gate_lock = threading.Lock()
        self._not_before = 0.0
        self._local = threading.local()
        self._ssl = ssl.create_default_context() if self.scheme == "https" else None

    def __repr__(self) -> str:
        return f"Client({self.scheme}://{self.host}:{self.port})"

    def redact(self, text: str) -> str:
        return self._token.redact(text)

    # -- connections ---------------------------------------------------------------------
    def _connect(self, timeout: float) -> http.client.HTTPConnection:
        if self.scheme == "https":
            return http.client.HTTPSConnection(self.host, self.port, timeout=timeout, context=self._ssl)
        return http.client.HTTPConnection(self.host, self.port, timeout=timeout)

    def _headers(self, extra: dict | None = None) -> dict:
        headers = {"Authorization": self._token.header_value(), "User-Agent": USER_AGENT, "Accept": "application/json"}
        headers.update(extra or {})
        return headers

    # -- the 429 gate --------------------------------------------------------------------
    def _wait_gate(self) -> None:
        while True:
            with self._gate_lock:
                remaining = self._not_before - self._clock()
            if remaining <= 0:
                return
            self._sleep(remaining)

    def _hit_rate_limit(self) -> None:
        with self._gate_lock:
            self._not_before = max(self._not_before, self._clock() + RATE_LIMIT_WAIT_S)
        log.warning("Lichess answered 429 (rate limit): no request for %d seconds", RATE_LIMIT_WAIT_S)

    # -- requests ------------------------------------------------------------------------
    def request(self, method: str, path: str, form: dict | None = None, *, attempts: int = 3) -> dict:
        """One request on this thread's reused connection; returns the JSON body (or {})."""
        body = urllib.parse.urlencode(form).encode() if form else (b"" if method == "POST" else None)
        extra = {"Content-Type": "application/x-www-form-urlencoded"} if method == "POST" else None
        last: Exception | None = None
        for _ in range(max(1, attempts)):
            self._wait_gate()
            conn = getattr(self._local, "conn", None)
            if conn is None:
                conn = self._local.conn = self._connect(self.timeout)
            try:
                conn.request(method, path, body=body, headers=self._headers(extra))
                resp = conn.getresponse()
                raw = resp.read()
            except (OSError, http.client.HTTPException) as exc:
                try:
                    conn.close()
                except Exception:
                    pass
                self._local.conn = None
                last = StreamDropped(f"{method} {path.split('?')[0]} failed ({type(exc).__name__})")
                continue
            if resp.getheader("Connection", "").lower() == "close":
                conn.close()
                self._local.conn = None
            status = resp.status
            if status == 429:
                self._hit_rate_limit()
                last = HttpError(429, "rate limited")
                continue
            text = self.redact(raw.decode("utf-8", "replace"))
            if 300 <= status < 400:
                raise HttpError(status, "redirect refused")
            if status >= 400:
                raise HttpError(status, text[:200])
            if not text.strip():
                return {}
            try:
                data = json.loads(text)
            except ValueError:
                return {}
            return data if isinstance(data, dict) else {}
        assert last is not None
        raise last

    def stream(self, path: str) -> Stream:
        """Open a streaming GET. Raises HttpError / StreamDropped if it cannot be opened."""
        self._wait_gate()
        conn = self._connect(self.stream_timeout)
        try:
            conn.request("GET", path, headers=self._headers({"Accept": "application/x-ndjson"}))
            sock = conn.sock
            resp = conn.getresponse()
        except (OSError, http.client.HTTPException) as exc:
            conn.close()
            raise StreamDropped(f"could not open {path.split('?')[0]} ({type(exc).__name__})") from None
        if resp.status == 429:
            self._hit_rate_limit()
            conn.close()
            raise HttpError(429, "rate limited")
        if resp.status != 200:
            text = self.redact(resp.read(300).decode("utf-8", "replace"))
            conn.close()
            raise HttpError(resp.status, text[:200])
        return Stream(conn, resp, sock)

    # -- the endpoints --------------------------------------------------------------------
    def account(self) -> dict:
        return self.request("GET", "/api/account")

    def upgrade_to_bot(self) -> dict:
        return self.request("POST", "/api/bot/account/upgrade", attempts=1)

    def event_stream(self) -> Stream:
        return self.stream("/api/stream/event")

    def game_stream(self, game_id: str) -> Stream:
        return self.stream(f"/api/bot/game/stream/{_seg(game_id)}")

    def accept(self, challenge_id: str) -> dict:
        return self.request("POST", f"/api/challenge/{_seg(challenge_id)}/accept")

    def decline(self, challenge_id: str, reason: str = "generic") -> dict:
        return self.request("POST", f"/api/challenge/{_seg(challenge_id)}/decline", {"reason": reason})

    def move(self, game_id: str, uci: str) -> dict:
        return self.request("POST", f"/api/bot/game/{_seg(game_id)}/move/{_seg(uci)}")

    def resign(self, game_id: str) -> dict:
        return self.request("POST", f"/api/bot/game/{_seg(game_id)}/resign")

    def abort(self, game_id: str) -> dict:
        return self.request("POST", f"/api/bot/game/{_seg(game_id)}/abort")

    def decline_draw(self, game_id: str) -> dict:
        return self.request("POST", f"/api/bot/game/{_seg(game_id)}/draw/no")

    def challenge(self, username: str, *, rated: bool, limit_s: int, increment_s: int) -> dict:
        form = {
            "rated": "true" if rated else "false",
            "clock.limit": str(limit_s),
            "clock.increment": str(increment_s),
            "variant": "standard",
        }
        return self.request("POST", f"/api/challenge/{_seg(username)}", form, attempts=1)


def _seg(part: str) -> str:
    """One URL path segment: nothing from the network can add a slash or a query."""
    return urllib.parse.quote(str(part), safe="")
