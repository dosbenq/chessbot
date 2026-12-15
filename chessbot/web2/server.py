"""Local HTTP server for the second play interface (standard library only).

Binds to 127.0.0.1. API (JSON unless stated):

    GET  /api/config                         opponents, colours, pre-move geometry
    POST /api/games          {color, preset, replaces, analysis, time}   start a game;
                                             time is null (no clock) or {base_ms, inc_ms}
    GET  /api/games/<id>                     the game's state
    GET  /api/games/<id>/events              server-sent events: the state now,
                                             then again on every change
    POST /api/games/<id>/move     {uci, ply}
    POST /api/games/<id>/premove  {uci | null, ply, qlen, clear: all | last}
    POST /api/games/<id>/takeback {}
    POST /api/games/<id>/resign   {}
    POST /api/games/<id>/analysis {on, ply | null}   evaluation bar on or off,
                                             and the earlier position on screen
    POST /api/games/<id>/review   {}         the engine reviews a finished game

Errors are ``{"error": {"code", "message"}, "state": <state or null>}`` so the
page can always return to the true position.

Static files come from ``static/``. The piece drawings of the first interface
are served read-only under ``/pieces/classic/`` as one more piece set.
"""

from __future__ import annotations

import json
import mimetypes
import re
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

from .clock import parse_time_control
from .service import GameError, GameService

STATIC_DIR = Path(__file__).resolve().parent / "static"
CLASSIC_PIECES_DIR = Path(__file__).resolve().parent.parent / "web" / "static" / "pieces"
CLASSIC_PIECES = frozenset(f"{c}{p}.svg" for c in "wb" for p in "KQRBNP")
HOST = "127.0.0.1"
MAX_BODY = 8192
HEARTBEAT = 15.0  # seconds between keep-alive comments on an idle event stream
STREAM_LIFETIME = 600.0  # an event stream is closed after this long; the page reconnects at once
GAME_PATH = re.compile(r"^/api/games/([A-Za-z0-9-]{1,64})(?:/(events|move|premove|takeback|resign|analysis|review))?$")

mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("image/svg+xml", ".svg")
mimetypes.add_type("text/css", ".css")


def classic_pieces_available() -> bool:
    return all((CLASSIC_PIECES_DIR / name).is_file() for name in CLASSIC_PIECES)


class Web2Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, service: GameService, port: int = 0) -> None:
        self.service = service
        self.stopping = threading.Event()
        super().__init__((HOST, port), Web2Handler)

    @property
    def address(self) -> str:
        return f"http://{HOST}:{self.server_address[1]}/"

    def shutdown(self) -> None:
        self.stopping.set()
        super().shutdown()


class Web2Handler(BaseHTTPRequestHandler):
    server: Web2Server
    protocol_version = "HTTP/1.1"
    server_version = "chessbot-play2"
    # http.server writes the headers and the body separately; with Nagle's
    # algorithm on, the second small write can wait for a delayed ACK (tens of
    # milliseconds). Every answer here is small and wanted at once.
    disable_nagle_algorithm = True

    def log_message(self, format: str, *args) -> None:  # keep the console quiet
        if "--verbose" in sys.argv:
            super().log_message(format, *args)

    # -------------------------------------------------------------- plumbing

    def _send_bytes(self, body: bytes, status: int = 200, kind: str = "application/json; charset=utf-8",
                    cache: str = "no-store", extra: dict | None = None) -> None:
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache)
        self.send_header("X-Content-Type-Options", "nosniff")
        for key, value in (extra or {}).items():
            self.send_header(key, value)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _send_json(self, payload: dict, status: int = 200) -> None:
        self._send_bytes(json.dumps(payload, separators=(",", ":")).encode("utf-8"), status)

    def _send_error(self, err: GameError, game_id: str | None = None) -> None:
        state = None
        if game_id is not None:
            try:
                state = self.server.service.state(game_id)
            except GameError:
                state = None
        self._send_json({"error": {"code": err.code, "message": err.message}, "state": state}, err.status)

    def _host_ok(self) -> bool:
        """Refuse requests whose Host is not this server (guards against DNS rebinding)."""
        port = self.server.server_address[1]
        return self.headers.get("Host", "") in (f"127.0.0.1:{port}", f"localhost:{port}")

    def _origin_ok(self) -> bool:
        origin = self.headers.get("Origin")
        if origin is None:
            return True
        port = self.server.server_address[1]
        return origin in (f"http://127.0.0.1:{port}", f"http://localhost:{port}")

    # ------------------------------------------------------------------- GET

    def do_GET(self) -> None:
        if not self._host_ok():
            self._send_json({"error": {"code": "bad_host", "message": "unexpected Host header"}}, 403)
            return
        path = urlsplit(self.path).path
        service = self.server.service
        if path == "/api/config":
            config = service.config()
            config["classic_pieces"] = classic_pieces_available()
            self._send_json(config)
            return
        match = GAME_PATH.match(path)
        if match:
            game_id, action = match.groups()
            if action == "events":
                self._stream(game_id)
                return
            if action is None:
                try:
                    _, body = service.state_json(game_id)
                    self._send_bytes(body)
                except GameError as err:
                    self._send_error(err)
                return
        if path.startswith("/api/"):
            self._send_json({"error": {"code": "not_found", "message": "unknown endpoint"}}, 404)
            return
        self._send_static(path)

    do_HEAD = do_GET

    def _send_static(self, path: str) -> None:
        if path.startswith("/pieces/classic/"):
            name = path.rsplit("/", 1)[1]
            if name not in CLASSIC_PIECES:  # a fixed list of names: nothing else is reachable
                self._send_json({"error": {"code": "not_found", "message": "not found"}}, 404)
                return
            target = CLASSIC_PIECES_DIR / name
        else:
            relative = "index.html" if path in ("", "/") else path.lstrip("/")
            target = (STATIC_DIR / relative).resolve()
            if STATIC_DIR not in target.parents:
                self._send_json({"error": {"code": "not_found", "message": "not found"}}, 404)
                return
        if not target.is_file():
            self._send_json({"error": {"code": "not_found", "message": "not found"}}, 404)
            return
        stat = target.stat()
        etag = f'"{stat.st_mtime_ns:x}-{stat.st_size:x}"'
        if self.headers.get("If-None-Match") == etag:
            self.send_response(304)
            self.send_header("ETag", etag)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        kind = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
        if kind.startswith("text/") or kind.endswith("javascript"):
            kind += "; charset=utf-8"
        self._send_bytes(target.read_bytes(), 200, kind, cache="no-cache", extra={"ETag": etag})

    def _stream(self, game_id: str) -> None:
        """Server-sent events: the current state at once, then every new version as it happens."""
        service = self.server.service
        try:
            version, body = service.state_json(game_id)
        except GameError as err:
            self._send_error(err)
            return
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "close")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.close_connection = True
        service.watch(game_id, +1)
        started = time.monotonic()
        try:
            self.wfile.write(b"retry: 500\n\n" + self._event(version, body))
            while not self.server.stopping.is_set() and time.monotonic() - started < STREAM_LIFETIME:
                result = service.wait(game_id, version, HEARTBEAT)
                if result is None:
                    self.wfile.write(b"event: gone\ndata: {}\n\n")
                    break
                if result[0] > version:
                    version, body = result
                    self.wfile.write(self._event(version, body))
                else:
                    self.wfile.write(b": ping\n\n")
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
            pass  # the page went away; it reconnects if it is still open
        finally:
            service.watch(game_id, -1)

    @staticmethod
    def _event(version: int, body: bytes) -> bytes:
        return b"id: %d\nevent: state\ndata: " % version + body + b"\n\n"

    # ------------------------------------------------------------------ POST

    def do_POST(self) -> None:
        if not self._host_ok() or not self._origin_ok():
            self._send_json({"error": {"code": "forbidden", "message": "request refused"}}, 403)
            return
        path = urlsplit(self.path).path
        service = self.server.service
        game_id = None
        try:
            if not (self.headers.get("Content-Type") or "").startswith("application/json"):
                raise GameError("bad_request", "Content-Type must be application/json", 415)
            data = self._read_json()
            if path == "/api/games":
                try:
                    control = parse_time_control(data.get("time"))
                except ValueError as exc:
                    raise GameError("bad_request", str(exc)) from None
                state = service.new_game(self._str(data, "color", "random"), self._str(data, "preset", None),
                                         self._str(data, "replaces", None), self._bool(data, "analysis"),
                                         time_control=control, reply_delay_ms=self._int(data, "reply_delay_ms"))
                self._send_json(state)
                return
            match = GAME_PATH.match(path)
            if not match or match.group(2) in (None, "events"):
                self._send_json({"error": {"code": "not_found", "message": "unknown endpoint"}}, 404)
                return
            game_id, action = match.groups()
            if action == "move":
                state = service.move(game_id, self._str(data, "uci"), self._int(data, "ply"),
                                     self._int(data, "reply_delay_ms"))
            elif action == "premove":
                state = service.premove(game_id, self._str(data, "uci", None), self._int(data, "ply"),
                                        self._int(data, "qlen"), self._str(data, "clear", "all"),
                                        self._int(data, "reply_delay_ms"))
            elif action == "review":
                state = service.start_review(game_id)
            elif action == "analysis":
                state = service.set_analysis(game_id, self._bool(data, "on"), self._int(data, "ply"))
            elif action == "takeback":
                state = service.takeback(game_id)
            else:
                state = service.resign(game_id)
            self._send_json(state)
        except GameError as err:
            self._send_error(err, game_id)

    def _read_json(self) -> dict:
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            raise GameError("bad_request", "bad Content-Length") from None
        if length > MAX_BODY or length < 0:
            raise GameError("bad_request", "request body too large", 413)
        raw = self.rfile.read(length) if length else b"{}"
        try:
            data = json.loads(raw or b"{}")
        except (ValueError, UnicodeDecodeError):
            raise GameError("bad_request", "request body is not valid JSON") from None
        if not isinstance(data, dict):
            raise GameError("bad_request", "request body must be a JSON object")
        return data

    @staticmethod
    def _str(data: dict, key: str, default="<required>"):
        value = data.get(key, default)
        if value == "<required>":
            raise GameError("bad_request", f"missing field {key!r}")
        if value is not None and not isinstance(value, str):
            raise GameError("bad_request", f"field {key!r} must be a string")
        return value

    @staticmethod
    def _bool(data: dict, key: str) -> bool:
        value = data.get(key, False)
        if not isinstance(value, bool):
            raise GameError("bad_request", f"field {key!r} must be true or false")
        return value

    @staticmethod
    def _int(data: dict, key: str):
        value = data.get(key)
        if value is None:
            return None
        if isinstance(value, bool) or not isinstance(value, int):
            raise GameError("bad_request", f"field {key!r} must be an integer")
        return value


def serve_in_thread(service: GameService, port: int = 0) -> tuple[Web2Server, threading.Thread]:
    """Start a server on a background thread (used by tests)."""
    server = Web2Server(service, port)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, thread


def run(service: GameService, port: int = 8766, open_browser: bool = False) -> None:
    server = Web2Server(service, port)
    print(f"chessbot play interface 2: {server.address}", flush=True)
    print("Press Ctrl+C to stop.", flush=True)
    if open_browser:
        import webbrowser

        webbrowser.open(server.address)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nstopped.")
    finally:
        server.stopping.set()
        server.server_close()
        service.close()  # stops the analysis worker and its engine process
