"""Import a player's public games from chess.com (issue 179, stage 3).

Uses chess.com's Published-Data API, which needs no account or key:

- ``https://api.chess.com/pub/player/{username}/games/archives`` lists the
  monthly archive URLs, oldest first: ``{"archives": [url, ...]}``.
- Each archive URL (``.../games/{YYYY}/{MM}``) returns ``{"games": [...]}``;
  each game has ``url``, ``pgn``, ``time_control``, ``time_class``,
  ``end_time`` (Unix seconds), ``rated``, ``rules`` and ``white``/``black``
  objects with ``username``, ``rating`` and ``result``.

Politeness: one request at a time (chess.com answers parallel requests with
HTTP 429), a generic User-Agent naming the project, waits on 429 that honour
``Retry-After`` and otherwise back off exponentially up to a cap, and finished
months are cached on disk (the current month never is, since it still grows).

Typical use::

    games = import_games("some_player", max_games=200, cache_dir=Path(".cache"))
    for g in games:
        print(g.end_time, g.player_color, g.result, g.game.headers["Opening"])
    print(games.skipped, "games could not be read")

Not verified live: the machine this was written on cannot reach
api.chess.com. The fixtures in ``tests/gaps/fixtures/chesscom`` were written
by hand from the documented format, not recorded from the real service.
Unchecked against the real API: the exact ``Retry-After`` form chess.com sends
(seconds and HTTP dates are both handled), the status code for an unknown user
(404 per the documentation; 410 is treated the same), whether real PGNs carry
headers or move text this parser rejects, and how archive URLs are cased.
"""

from __future__ import annotations

import email.utils
import io
import json
import re
import time
import urllib.error
import urllib.request
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass, field
from datetime import UTC, date, datetime
from pathlib import Path
from typing import NamedTuple

import chess
import chess.pgn

API_ROOT = "https://api.chess.com/pub/player"
USER_AGENT = "chessbot-gaps/0.1 (+https://github.com/dosbenq/chessbot)"
MAX_RETRIES = 5
BACKOFF_START_S, BACKOFF_MAX_S = 1.0, 60.0

# A player's ``result`` field on chess.com. "win" is a win; these are draws;
# every other code (checkmated, resigned, timeout, abandoned, lose, ...) is a loss.
DRAW_CODES = frozenset(
    {"agreed", "repetition", "stalemate", "insufficient", "50move", "timevsinsufficient"}
)

_USERNAME = re.compile(r"[A-Za-z0-9_-]{1,50}")
_MONTH_IN_URL = re.compile(r"/games/(\d{4})/(\d{2})$")


class ChessComError(Exception):
    """chess.com answered in a way the importer cannot use."""


class UserNotFound(ChessComError):
    """No chess.com account has this username."""


class RateLimited(ChessComError):
    """chess.com kept answering HTTP 429 after every retry."""


class Response(NamedTuple):
    """What a fetcher returns: the HTTP status, the body and the headers."""

    status: int
    body: bytes
    headers: Mapping[str, str] = {}


Fetch = Callable[[str], Response]


def urllib_fetch(url: str, *, timeout: float = 30.0) -> Response:
    """Fetch ``url`` with the standard library. HTTP errors become a status, not an exception."""
    request = urllib.request.Request(
        url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"}
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as reply:
            return Response(reply.status, reply.read(), dict(reply.headers))
    except urllib.error.HTTPError as err:
        return Response(err.code, err.read() or b"", dict(err.headers or {}))


@dataclass(frozen=True)
class ImportedGame:
    """One game, seen from the imported player's side."""

    game: chess.pgn.Game
    url: str
    player_color: chess.Color
    player_rating: int | None
    opponent: str
    opponent_rating: int | None
    result: str  # "win", "draw" or "loss", for the player
    result_code: str  # chess.com's own code for the player, e.g. "checkmated"
    time_control: str  # chess.com's form: "600", "180+2", "1/86400"
    time_class: str  # "bullet", "blitz", "rapid" or "daily"
    end_time: datetime  # UTC
    rated: bool


class ImportedGames(list[ImportedGame]):
    """The imported games, oldest first, plus the number of games that could not be read."""

    def __init__(self, games: Iterable[ImportedGame] = (), skipped: int = 0) -> None:
        super().__init__(games)
        self.skipped = skipped


@dataclass
class _Client:
    fetch: Fetch
    sleep: Callable[[float], None]
    max_retries: int = MAX_RETRIES
    requests: int = field(default=0, init=False)

    def get_json(self, url: str) -> dict:
        """GET ``url`` and decode JSON, waiting and retrying on HTTP 429."""
        for attempt in range(self.max_retries + 1):
            self.requests += 1
            reply = self.fetch(url)
            if reply.status == 200:
                try:
                    data = json.loads(reply.body)
                except ValueError as err:
                    raise ChessComError(f"{url}: body is not JSON") from err
                if not isinstance(data, dict):
                    raise ChessComError(f"{url}: expected a JSON object")
                return data
            if reply.status in (404, 410):
                raise UserNotFound(url)
            if reply.status != 429:
                raise ChessComError(f"{url}: HTTP {reply.status}")
            if attempt == self.max_retries:
                break
            self.sleep(_wait_seconds(reply.headers, attempt))
        raise RateLimited(f"{url}: still HTTP 429 after {self.max_retries} retries")


def _wait_seconds(headers: Mapping[str, str], attempt: int) -> float:
    """How long to wait after a 429: Retry-After if usable, else capped exponential backoff."""
    backoff = min(BACKOFF_START_S * 2**attempt, BACKOFF_MAX_S)
    value = next((v for k, v in headers.items() if k.lower() == "retry-after"), None)
    if value is None:
        return backoff
    value = value.strip()
    if value.isdigit():
        return min(float(value), BACKOFF_MAX_S)
    try:
        when = email.utils.parsedate_to_datetime(value)
    except (TypeError, ValueError):
        return backoff
    if when.tzinfo is None:
        when = when.replace(tzinfo=UTC)
    return min(max((when - datetime.now(UTC)).total_seconds(), 0.0), BACKOFF_MAX_S)


def import_games(
    username: str,
    *,
    since: date | datetime | None = None,
    max_games: int | None = None,
    fetch: Fetch | None = None,
    cache_dir: Path | str | None = None,
    rules: Iterable[str] = ("chess",),
    sleep: Callable[[float], None] = time.sleep,
    now: datetime | None = None,
) -> ImportedGames:
    """Import ``username``'s public chess.com games.

    ``since`` keeps games that ended on or after it (a ``date`` means midnight
    UTC). ``max_games`` keeps the most recent ones; months older than needed
    are not fetched. ``rules`` lists the variants kept (standard chess only by
    default). ``fetch``, ``sleep`` and ``now`` exist so tests run without the
    network or a clock. Games are returned oldest first.

    Raises ``UserNotFound`` for an unknown user, ``RateLimited`` when chess.com
    keeps refusing, ``ChessComError`` for other unusable answers. A game whose
    PGN cannot be read is skipped and counted in the result's ``skipped``.
    """
    if not _USERNAME.fullmatch(username):
        raise ValueError(f"not a chess.com username: {username!r}")
    if max_games is not None and max_games < 0:
        raise ValueError("max_games must be zero or more")
    user = username.lower()
    client = _Client(fetch or urllib_fetch, sleep)
    now = now or datetime.now(UTC)
    since_dt = _as_utc(since)
    keep_rules = frozenset(rules)
    cache = Path(cache_dir) / "chesscom" / user if cache_dir is not None else None

    archives = client.get_json(f"{API_ROOT}/{user}/games/archives").get("archives")
    if not isinstance(archives, list):
        raise ChessComError("archives list missing from the reply")

    games: list[ImportedGame] = []
    skipped = 0
    for year, month, url in sorted(_months(archives, user), reverse=True):
        if max_games is not None and len(games) >= max_games:
            break
        if since_dt is not None and (year, month) < (since_dt.year, since_dt.month):
            break
        finished = (year, month) < (now.year, now.month)
        for raw in sorted(_month_games(client, url, cache, year, month, finished),
                          key=_end_time_key, reverse=True):
            if not isinstance(raw, dict):
                skipped += 1
                continue
            if raw.get("rules", "chess") not in keep_rules:
                continue
            game = _parse(raw, user)
            if game is None:
                skipped += 1
                continue
            if since_dt is not None and game.end_time < since_dt:
                continue
            games.append(game)
            if max_games is not None and len(games) >= max_games:
                break
    games.sort(key=lambda g: g.end_time)
    return ImportedGames(games, skipped)


def _as_utc(when: date | datetime | None) -> datetime | None:
    if when is None:
        return None
    if not isinstance(when, datetime):
        return datetime(when.year, when.month, when.day, tzinfo=UTC)
    return when if when.tzinfo else when.replace(tzinfo=UTC)


def _months(archives: list, user: str) -> Iterable[tuple[int, int, str]]:
    """Archive URLs as (year, month, url). URLs not under this user's archive are refused."""
    prefix = f"{API_ROOT}/{user}/games/"
    for url in archives:
        if not isinstance(url, str) or not url.lower().startswith(prefix):
            raise ChessComError(f"unexpected archive URL: {url!r}")
        match = _MONTH_IN_URL.search(url)
        if match is None:
            raise ChessComError(f"unexpected archive URL: {url!r}")
        yield int(match[1]), int(match[2]), url


def _month_games(client: _Client, url: str, cache: Path | None,
                 year: int, month: int, finished: bool) -> list:
    path = cache / f"{year:04d}-{month:02d}.json" if cache is not None else None
    if path is not None and finished and path.exists():
        return json.loads(path.read_text(encoding="utf-8"))["games"]
    data = client.get_json(url)
    games = data.get("games")
    if not isinstance(games, list):
        raise ChessComError(f"{url}: games list missing from the reply")
    if path is not None and finished:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps({"games": games}), encoding="utf-8")
        tmp.replace(path)
    return games


def _end_time_key(raw: object) -> int:
    value = raw.get("end_time") if isinstance(raw, dict) else None
    return value if isinstance(value, int) else 0


def _parse(raw: object, user: str) -> ImportedGame | None:
    """Turn one archive entry into an ImportedGame, or None if it cannot be read."""
    try:
        white, black = raw["white"], raw["black"]
        if white["username"].lower() == user:
            color, me, them = chess.WHITE, white, black
        elif black["username"].lower() == user:
            color, me, them = chess.BLACK, black, white
        else:
            return None
        game = chess.pgn.read_game(io.StringIO(raw["pgn"]))
        if (game is None or game.errors
                or game.headers.get("White", "").lower() != white["username"].lower()
                or game.headers.get("Black", "").lower() != black["username"].lower()):
            return None
        code = me["result"]
        result = "win" if code == "win" else "draw" if code in DRAW_CODES else "loss"
        return ImportedGame(
            game=game,
            url=raw.get("url", ""),
            player_color=color,
            player_rating=_int_or_none(me.get("rating")),
            opponent=them["username"],
            opponent_rating=_int_or_none(them.get("rating")),
            result=result,
            result_code=code,
            time_control=str(raw.get("time_control", "")),
            time_class=str(raw.get("time_class", "")),
            end_time=datetime.fromtimestamp(int(raw["end_time"]), UTC),
            rated=bool(raw.get("rated", False)),
        )
    except (KeyError, TypeError, ValueError, AttributeError):
        return None


def _int_or_none(value: object) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) else None
