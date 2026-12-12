"""Local HTTP server for the play interface (standard library only).

Binds to 127.0.0.1. API (all JSON):

    GET  /api/config                    presets and colour choices
    GET  /api/state[?since=N&wait=S]    game state; with ``since`` it long-polls
                                        until the version exceeds N (or S seconds)
    GET  /api/score?preset=ID           wins / draws / losses against a preset
    POST /api/new       {color, preset}
    POST /api/move      {uci, ply}
    POST /api/premove   {uci | null, ply}
    POST /api/takeback  {}
    POST /api/resign    {}

Errors are ``{"error": {"code", "message"}, "state": <current state>}`` so the
browser can always return to the true position.
"""

from __future__ import annotations

import json
import mimetypes
import sys
import threading
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from .game import PlayError, PlayService

STATIC_DIR = Path(__file__).resolve().parent / "static"
HOST = "127.0.0.1"
MAX_BODY = 8192
MAX_WAIT = 30.0

mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("image/svg+xml", ".svg")


class PlayServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, service: PlayService, port: int = 0) -> None:
        self.service = service
        super().__init__((HOST, port), PlayHandler)

    @property
    def address(self) -> str:
        return f"http://{HOST}:{self.server_address[1]}/"


class PlayHandler(BaseHTTPRequestHandler):
    server: PlayServer
    protocol_version = "HTTP/1.1"
    server_version = "chessbot-play"

    def log_message(self, format: str, *args) -> None:  # keep the console quiet
        if "--verbose" in sys.argv:
            super().log_message(format, *args)

    # -------------------------------------------------------------- plumbing

    def _send_json(self, payload: dict, status: int = 200) -> None:
        body = json.dumps(payload, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _send_error_json(self, err: PlayError) -> None:
        self._send_json(
            {"error": {"code": err.code, "message": err.message}, "state": self.server.service.state()},
            err.status,
        )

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
        url = urlsplit(self.path)
        query = parse_qs(url.query)
        service = self.server.service
        try:
            if url.path == "/api/config":
                self._send_json(service.config())
            elif url.path == "/api/state":
                since = query.get("since", [None])[0]
                if since is None:
                    self._send_json(service.state())
                else:
                    try:
                        wait = min(float(query.get("wait", ["25"])[0]), MAX_WAIT)
                        self._send_json(service.wait_for_change(int(since), max(wait, 0.0)))
                    except ValueError:
                        raise PlayError("bad_request", "since must be an integer and wait a number") from None
            elif url.path == "/api/score":
                preset = query.get("preset", [service.default_preset])[0]
                self._send_json(service.score(preset))
            elif url.path.startswith("/api/"):
                self._send_json({"error": {"code": "not_found", "message": "unknown endpoint"}}, 404)
            else:
                self._send_static(url.path)
        except PlayError as err:
            self._send_error_json(err)

    def _send_static(self, path: str) -> None:
        relative = "index.html" if path in ("", "/") else path.lstrip("/")
        target = (STATIC_DIR / relative).resolve()
        if STATIC_DIR not in target.parents or not target.is_file():
            self._send_json({"error": {"code": "not_found", "message": "not found"}}, 404)
            return
        body = target.read_bytes()
        kind = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
        self.send_response(200)
        self.send_header("Content-Type", f"{kind}; charset=utf-8" if kind.startswith("text/") or kind.endswith("javascript") else kind)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(body)

    # ------------------------------------------------------------------ POST

    def do_POST(self) -> None:
        if not self._host_ok() or not self._origin_ok():
            self._send_json({"error": {"code": "forbidden", "message": "request refused"}}, 403)
            return
        route = urlsplit(self.path).path
        service = self.server.service
        try:
            if not (self.headers.get("Content-Type") or "").startswith("application/json"):
                raise PlayError("bad_request", "Content-Type must be application/json", 415)
            data = self._read_json()
            if route == "/api/new":
                state = service.new_game(self._str(data, "color", "random"), self._str(data, "preset", None))
            elif route == "/api/move":
                state = service.move(self._str(data, "uci"), self._int(data, "ply"))
            elif route == "/api/premove":
                state = service.premove(self._str(data, "uci", None), self._int(data, "ply"))
            elif route == "/api/takeback":
                state = service.takeback()
            elif route == "/api/resign":
                state = service.resign()
            else:
                self._send_json({"error": {"code": "not_found", "message": "unknown endpoint"}}, 404)
                return
            self._send_json(state)
        except PlayError as err:
            self._send_error_json(err)

    def _read_json(self) -> dict:
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            raise PlayError("bad_request", "bad Content-Length") from None
        if length > MAX_BODY or length < 0:
            raise PlayError("bad_request", "request body too large", 413)
        raw = self.rfile.read(length) if length else b"{}"
        try:
            data = json.loads(raw or b"{}")
        except (ValueError, UnicodeDecodeError):
            raise PlayError("bad_request", "request body is not valid JSON") from None
        if not isinstance(data, dict):
            raise PlayError("bad_request", "request body must be a JSON object")
        return data

    @staticmethod
    def _str(data: dict, key: str, default="<required>"):
        value = data.get(key, default)
        if value == "<required>":
            raise PlayError("bad_request", f"missing field {key!r}")
        if value is not None and not isinstance(value, str):
            raise PlayError("bad_request", f"field {key!r} must be a string")
        return value

    @staticmethod
    def _int(data: dict, key: str):
        value = data.get(key)
        if value is None:
            return None
        if isinstance(value, bool) or not isinstance(value, int):
            raise PlayError("bad_request", f"field {key!r} must be an integer")
        return value


def serve_in_thread(service: PlayService, port: int = 0) -> tuple[PlayServer, threading.Thread]:
    """Start a server on a background thread (used by tests)."""
    server = PlayServer(service, port)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, thread


def run(service: PlayService, port: int = 8765, open_browser: bool = False) -> None:
    server = PlayServer(service, port)
    print(f"chessbot play interface: {server.address}", flush=True)
    print("Press Ctrl+C to stop.", flush=True)
    if open_browser:
        import webbrowser

        webbrowser.open(server.address)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nstopped.")
    finally:
        server.server_close()
