"""Import a player's public games from Lichess (issue 191, stage 2).

Uses Lichess's public game export, which needs no account or token::

    GET https://lichess.org/api/games/user/{username}
        Accept: application/x-ndjson
        ?pgnInJson=true&clocks=true&max=..&since=..&until=..&perfType=..&rated=..

The answer is a stream of newline-delimited JSON, one game per line, newest
first. Each game has ``id``, ``rated``, ``variant``, ``speed``, ``perf``,
``createdAt`` and ``lastMoveAt`` (Unix milliseconds), ``status``,
``players.white``/``players.black`` (``user.name``, ``user.id``, ``rating``;
an AI opponent has ``aiLevel`` instead of ``user``), ``winner`` (absent on a
draw), ``clock`` (``initial`` and ``increment`` in seconds; correspondence
games have ``daysPerTurn`` instead) and ``pgn``.

The result has the same shape as the chess.com importer's (``ImportedGame``,
``ImportedGames`` with ``skipped`` for games that could not be read), so the
rest of the site does not care where a game came from. Two Lichess-only counts
ride along: ``variants`` (games in a variant other than standard chess, not
returned) and ``unplayed`` (aborted or never started games, not returned).

Politeness: one request at a time, a generic User-Agent naming the project,
the response is read line by line as it arrives (never loaded whole), and on
HTTP 429 the importer waits a full minute before trying again, as Lichess's
API documentation asks, up to a retry cap.

Not verified live: the machine this was written on cannot reach lichess.org.
The fixtures in ``tests/gaps/fixtures/lichess`` were written by hand from the
documented format, not recorded from the real service.
"""

from __future__ import annotations

import io
import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable, Iterable, Iterator, Mapping
from dataclasses import dataclass
from datetime import UTC, date, datetime
from typing import NamedTuple

import chess
import chess.pgn

try:  # The chess.com importer (pull request 180) owns these types once it merges.
    from chessbot.gaps.importer import ImportedGame, ImportedGames
except ImportError:  # pragma: no cover - exercised only until pull request 180 merges
    # TEMPORARY: compatible copies of chessbot.gaps.importer's types, field for
    # field. Delete this block once pull request 180 has merged.

    @dataclass(frozen=True)
    class ImportedGame:  # type: ignore[no-redef]
        """One game, seen from the imported player's side."""

        game: chess.pgn.Game
        url: str
        player_color: chess.Color
        player_rating: int | None
        opponent: str
        opponent_rating: int | None
        result: str  # "win", "draw" or "loss", for the player
        result_code: str  # the site's own code; for Lichess the game status
        time_control: str  # chess.com's form: "600", "180+2", "1/86400"
        time_class: str  # "bullet", "blitz", "rapid" or "daily"
        end_time: datetime  # UTC
        rated: bool

    class ImportedGames(list[ImportedGame]):  # type: ignore[no-redef]
        """The imported games, oldest first, plus the number that could not be read."""

        def __init__(self, games: Iterable[ImportedGame] = (), skipped: int = 0) -> None:
            super().__init__(games)
            self.skipped = skipped


API_ROOT = "https://lichess.org/api/games/user"
USER_AGENT = "chessbot-gaps/0.1 (+https://github.com/dosbenq/chessbot)"
RATE_LIMIT_WAIT_S = 60.0  # Lichess: after a 429, wait a full minute.
MAX_RETRIES = 3

# Lichess statuses for games that never really happened. Not returned, counted.
UNPLAYED_STATUSES = frozenset({"aborted", "noStart", "created", "started"})

# Lichess speed -> chess.com time class, so both sites group games the same way.
# chess.com has no "classical" (its "rapid" covers long games) and calls
# correspondence "daily".
TIME_CLASSES = {
    "ultraBullet": "bullet",
    "bullet": "bullet",
    "blitz": "blitz",
    "rapid": "rapid",
    "classical": "rapid",
    "correspondence": "daily",
}

# Lichess usernames: 2 to 30 letters, digits, "_" or "-", starting and ending
# with a letter or digit.
_USERNAME = re.compile(r"[A-Za-z0-9](?:[A-Za-z0-9_-]{0,28}[A-Za-z0-9])")


class LichessError(Exception):
    """Lichess answered in a way the importer cannot use."""


class UserNotFound(LichessError):
    """No Lichess account has this username."""


class RateLimited(LichessError):
    """Lichess kept answering HTTP 429 after every retry."""


class StreamResponse(NamedTuple):
    """What a fetcher returns: the HTTP status, the body as lines, the headers, a closer.

    ``lines`` must be lazy (read from the network as iterated) so a long game
    history is never held in memory whole. ``close`` releases the connection;
    the importer always calls it, also when it stops reading early.
    """

    status: int
    lines: Iterable[bytes]
    headers: Mapping[str, str] = {}
    close: Callable[[], None] = lambda: None


Fetch = Callable[[str, Mapping[str, str]], StreamResponse]


def urllib_fetch(url: str, headers: Mapping[str, str], *, timeout: float = 60.0) -> StreamResponse:
    """Open ``url`` with the standard library and stream its lines. HTTP errors become a status."""
    request = urllib.request.Request(url, headers=dict(headers))
    try:
        reply = urllib.request.urlopen(request, timeout=timeout)
    except urllib.error.HTTPError as err:
        body = err.read() or b""
        err.close()
        return StreamResponse(err.code, body.splitlines(), dict(err.headers or {}))
    return StreamResponse(reply.status, reply, dict(reply.headers), reply.close)


class LichessGames(ImportedGames):
    """Imported Lichess games, oldest first.

    ``skipped`` counts games that could not be read, as for chess.com.
    ``variants`` counts games in another variant than standard chess and
    ``unplayed`` counts aborted or never-started games; neither is returned.
    """

    def __init__(self, games: Iterable[ImportedGame] = (), skipped: int = 0,
                 variants: int = 0, unplayed: int = 0) -> None:
        super().__init__(games, skipped)
        self.variants = variants
        self.unplayed = unplayed


def import_games(
    username: str,
    *,
    since: date | datetime | None = None,
    until: date | datetime | None = None,
    max_games: int | None = None,
    perf_types: Iterable[str] | None = None,
    rated: bool | None = None,
    fetch: Fetch | None = None,
    sleep: Callable[[float], None] = time.sleep,
    max_retries: int = MAX_RETRIES,
) -> LichessGames:
    """Import ``username``'s public Lichess games.

    ``since`` and ``until`` bound the game's start time, as Lichess does (a
    ``date`` means midnight UTC). ``max_games`` is passed to Lichess as
    ``max``: it counts every game Lichess sends, variants and aborted games
    included, so fewer standard games may come back. ``perf_types`` (for
    example ``["blitz", "rapid"]``) and ``rated`` are passed through as
    ``perfType`` and ``rated``. ``fetch`` and ``sleep`` exist so tests run
    without the network or a clock. Games are returned oldest first.

    Raises ``UserNotFound`` for an unknown user, ``RateLimited`` when Lichess
    keeps answering 429, ``LichessError`` for other unusable answers. A game
    that cannot be read is skipped and counted in the result's ``skipped``.
    """
    if not isinstance(username, str) or not _USERNAME.fullmatch(username):
        raise ValueError(f"not a Lichess username: {username!r}")
    if max_games is not None and max_games < 0:
        raise ValueError("max_games must be zero or more")
    if max_retries < 0:
        raise ValueError("max_retries must be zero or more")
    user = username.lower()
    if max_games == 0:
        return LichessGames()
    url = games_url(user, since=since, until=until, max_games=max_games,
                    perf_types=perf_types, rated=rated)
    headers = {"Accept": "application/x-ndjson", "User-Agent": USER_AGENT}
    fetch = fetch or urllib_fetch

    for attempt in range(max_retries + 1):
        reply = fetch(url, headers)
        if reply.status == 200:
            try:
                return _read_stream(reply.lines, user, max_games)
            finally:
                reply.close()
        reply.close()
        if reply.status == 404:
            raise UserNotFound(username)
        if reply.status != 429:
            raise LichessError(f"{url}: HTTP {reply.status}")
        if attempt < max_retries:
            sleep(_wait_seconds(reply.headers))
    raise RateLimited(f"{url}: still HTTP 429 after {max_retries} retries")


def games_url(
    user: str,
    *,
    since: date | datetime | None = None,
    until: date | datetime | None = None,
    max_games: int | None = None,
    perf_types: Iterable[str] | None = None,
    rated: bool | None = None,
) -> str:
    """The export URL for ``user`` with the importer's query parameters."""
    params: dict[str, str] = {"pgnInJson": "true", "clocks": "true"}
    if max_games is not None:
        params["max"] = str(max_games)
    if since is not None:
        params["since"] = str(_millis(since))
    if until is not None:
        params["until"] = str(_millis(until))
    if perf_types is not None:
        kinds = [p for p in perf_types]
        if not kinds or not all(isinstance(p, str) and p.isalnum() for p in kinds):
            raise ValueError(f"bad perf_types: {kinds!r}")
        params["perfType"] = ",".join(kinds)
    if rated is not None:
        params["rated"] = "true" if rated else "false"
    return f"{API_ROOT}/{urllib.parse.quote(user)}?{urllib.parse.urlencode(params)}"


def _millis(when: date | datetime) -> int:
    if not isinstance(when, datetime):
        when = datetime(when.year, when.month, when.day, tzinfo=UTC)
    elif when.tzinfo is None:
        when = when.replace(tzinfo=UTC)
    return int(when.timestamp() * 1000)


def _wait_seconds(headers: Mapping[str, str]) -> float:
    """At least a full minute; longer if Lichess says so in Retry-After (in seconds)."""
    value = next((v for k, v in headers.items() if k.lower() == "retry-after"), None)
    if value is not None and value.strip().isdigit():
        return max(RATE_LIMIT_WAIT_S, float(value.strip()))
    return RATE_LIMIT_WAIT_S


def _lines(raw_lines: Iterable[bytes]) -> Iterator[bytes]:
    """Non-blank lines, stripped. Lichess may send blank keep-alive lines."""
    for line in raw_lines:
        line = line.strip()
        if line:
            yield line


def _read_stream(raw_lines: Iterable[bytes], user: str, max_games: int | None) -> LichessGames:
    games: list[ImportedGame] = []
    skipped = variants = unplayed = 0
    for line in _lines(raw_lines):
        try:
            raw = json.loads(line)
        except ValueError:
            skipped += 1
            continue
        if not isinstance(raw, dict):
            skipped += 1
            continue
        if raw.get("variant", "standard") != "standard":
            variants += 1
            continue
        if raw.get("status") in UNPLAYED_STATUSES:
            unplayed += 1
            continue
        game = _parse(raw, user)
        if game is None:
            skipped += 1
            continue
        games.append(game)
        if max_games is not None and len(games) >= max_games:
            break  # Lichess honours ``max``; this only guards against a longer stream.
    games.sort(key=lambda g: g.end_time)
    return LichessGames(games, skipped, variants, unplayed)


def _player_name(side: Mapping) -> str:
    user = side.get("user")
    if isinstance(user, dict) and isinstance(user.get("name"), str):
        return user["name"]
    if isinstance(side.get("aiLevel"), int):
        return f"Lichess AI level {side['aiLevel']}"
    return "Anonymous"


def _is_user(side: Mapping, user: str) -> bool:
    info = side.get("user")
    if not isinstance(info, dict):
        return False
    ident = info.get("id") or info.get("name")
    return isinstance(ident, str) and ident.lower() == user


def _time_control(raw: Mapping) -> str:
    """chess.com's form: "600" with no increment, "180+2", "1/259200" for correspondence."""
    clock = raw.get("clock")
    if isinstance(clock, dict):
        initial, increment = int(clock["initial"]), int(clock.get("increment", 0))
        return f"{initial}+{increment}" if increment else str(initial)
    days = raw.get("daysPerTurn")
    if isinstance(days, int) and not isinstance(days, bool):
        return f"1/{days * 86400}"
    return "-"


def _parse(raw: Mapping, user: str) -> ImportedGame | None:
    """Turn one exported game into an ImportedGame, or None if it cannot be read."""
    try:
        white, black = raw["players"]["white"], raw["players"]["black"]
        if _is_user(white, user):
            color, me, them = chess.WHITE, white, black
        elif _is_user(black, user):
            color, me, them = chess.BLACK, black, white
        else:
            return None
        game = chess.pgn.read_game(io.StringIO(raw["pgn"]))
        if (game is None or game.errors
                or game.headers.get("White", "").lower() != _player_name(white).lower()
                or game.headers.get("Black", "").lower() != _player_name(black).lower()):
            return None
        status = raw["status"]
        winner = raw.get("winner")
        if winner is None:
            if status == "unknownFinish":
                return None  # No winner and no known ending: nothing to score.
            result = "draw"
        elif winner in ("white", "black"):
            mine = "white" if color == chess.WHITE else "black"
            result = "win" if winner == mine else "loss"
        else:
            return None
        speed = raw.get("speed", "")
        end_ms = raw.get("lastMoveAt", raw.get("createdAt"))
        if not isinstance(end_ms, int) or isinstance(end_ms, bool):
            return None
        return ImportedGame(
            game=game,
            url=f"https://lichess.org/{raw['id']}",
            player_color=color,
            player_rating=_int_or_none(me.get("rating")),
            opponent=_player_name(them),
            opponent_rating=_int_or_none(them.get("rating")),
            result=result,
            result_code=str(status),
            time_control=_time_control(raw),
            time_class=TIME_CLASSES.get(speed, str(speed)),
            end_time=datetime.fromtimestamp(end_ms / 1000, UTC),
            rated=bool(raw.get("rated", False)),
        )
    except (KeyError, TypeError, ValueError, AttributeError):
        return None


def _int_or_none(value: object) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) else None
