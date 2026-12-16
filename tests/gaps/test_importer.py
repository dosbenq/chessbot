"""chess.com importer, against hand-written fixtures. No test touches the network."""

import json
from datetime import UTC, date, datetime
from pathlib import Path

import chess
import chess.pgn
import pytest

from chessbot.gaps import importer
from chessbot.gaps.importer import (
    USER_AGENT,
    ChessComError,
    RateLimited,
    Response,
    UserNotFound,
    import_games,
)

FIXTURES = Path(__file__).parent / "fixtures" / "chesscom"
API = "https://api.chess.com/pub/player/sample_player/games"
NOW = datetime(2026, 12, 15, tzinfo=UTC)  # December 2026 is the unfinished month


def fixture(name: str) -> bytes:
    return (FIXTURES / name).read_bytes()


class FakeFetch:
    """Serves fixtures by URL, records every request, and can queue error replies first."""

    def __init__(self, routes: dict[str, bytes], errors: dict[str, list[Response]] | None = None):
        self.routes = routes
        self.errors = {url: list(replies) for url, replies in (errors or {}).items()}
        self.calls: list[str] = []

    def __call__(self, url: str) -> Response:
        self.calls.append(url)
        if self.errors.get(url):
            return self.errors[url].pop(0)
        if url in self.routes:
            return Response(200, self.routes[url])
        return Response(404, b'{"message": "not found"}')


def standard_routes() -> dict[str, bytes]:
    return {
        f"{API}/archives": fixture("archives.json"),
        f"{API}/2026/10": fixture("2026-10.json"),
        f"{API}/2026/11": fixture("2026-11.json"),
        f"{API}/2026/12": fixture("2026-12.json"),
    }


def run(fetch, **kwargs):
    kwargs.setdefault("now", NOW)
    kwargs.setdefault("sleep", lambda s: pytest.fail(f"unexpected sleep {s}"))
    return import_games("Sample_Player", fetch=fetch, **kwargs)


def test_imports_all_months_oldest_first_and_lowercases_username():
    fetch = FakeFetch(standard_routes())
    games = run(fetch)
    assert fetch.calls == [f"{API}/archives", f"{API}/2026/12", f"{API}/2026/11", f"{API}/2026/10"]
    assert [g.url.rsplit("/", 1)[1] for g in games] == ["1001", "1002", "2001", "3001"]
    assert games.skipped == 1  # the illegal-move PGN; the chess960 game is filtered, not skipped


def test_game_fields_from_the_players_view():
    games = {g.url.rsplit("/", 1)[1]: g for g in run(FakeFetch(standard_routes()))}

    mate = games["1001"]
    assert isinstance(mate.game, chess.pgn.Game)
    assert mate.game.end().board().is_checkmate()
    assert mate.player_color == chess.WHITE
    assert (mate.player_rating, mate.opponent, mate.opponent_rating) == (1210, "opponent_one", 1195)
    assert (mate.result, mate.result_code) == ("win", "win")
    assert (mate.time_control, mate.time_class, mate.rated) == ("180+2", "blitz", True)
    assert mate.end_time == datetime(2026, 10, 3, 18, 0, tzinfo=UTC)
    assert mate.game.headers["Date"] == "2026.10.03"

    draw = games["1002"]
    assert draw.player_color == chess.BLACK
    assert (draw.player_rating, draw.opponent_rating) == (1205, 1230)
    assert (draw.result, draw.result_code) == ("draw", "repetition")

    flag = games["2001"]
    assert (flag.player_color, flag.result, flag.result_code) == (chess.BLACK, "loss", "timeout")
    assert flag.time_class == "bullet"

    daily = games["3001"]
    assert (daily.time_control, daily.time_class) == ("1/86400", "daily")


def test_variants_can_be_kept_on_request():
    games = run(FakeFetch(standard_routes()), rules=("chess", "chess960"))
    assert "https://www.chess.com/game/live/2003" in [g.url for g in games]


def test_max_games_keeps_the_most_recent_and_stops_fetching():
    fetch = FakeFetch(standard_routes())
    games = run(fetch, max_games=2)
    assert [g.url.rsplit("/", 1)[1] for g in games] == ["2001", "3001"]
    assert f"{API}/2026/10" not in fetch.calls


def test_since_skips_older_months_and_games():
    fetch = FakeFetch(standard_routes())
    games = run(fetch, since=date(2026, 11, 5))
    assert [g.url.rsplit("/", 1)[1] for g in games] == ["3001"]
    assert f"{API}/2026/10" not in fetch.calls


def test_unknown_user_raises_clear_error():
    url = "https://api.chess.com/pub/player/no_such_player/games/archives"
    fetch = FakeFetch({}, errors={url: [Response(404, fixture("not-found.json"))]})
    with pytest.raises(UserNotFound):
        import_games("no_such_player", fetch=fetch, now=NOW)
    assert fetch.calls == [url]


def test_empty_archives_give_no_games():
    games = run(FakeFetch({f"{API}/archives": fixture("archives-empty.json")}))
    assert list(games) == [] and games.skipped == 0


def test_bad_usernames_are_refused_before_any_request():
    fetch = FakeFetch({})
    for name in ["", "a/b", "../x", "name with space", "x" * 51]:
        with pytest.raises(ValueError):
            import_games(name, fetch=fetch)
    assert fetch.calls == []


def test_archive_urls_outside_the_users_archive_are_refused():
    body = json.dumps({"archives": ["https://example.org/games/2026/10"]}).encode()
    with pytest.raises(ChessComError):
        run(FakeFetch({f"{API}/archives": body}))


def test_entries_that_are_not_games_are_skipped_not_fatal():
    month = json.loads(fixture("2026-10.json"))
    month["games"] += ["junk", {"url": "x"}, {**month["games"][0], "pgn": "this is not a pgn"}]
    routes = {f"{API}/archives": json.dumps({"archives": [f"{API}/2026/10"]}).encode(),
              f"{API}/2026/10": json.dumps(month).encode()}
    games = run(FakeFetch(routes))
    assert len(games) == 2 and games.skipped == 3


def test_429_honours_retry_after_then_succeeds():
    waits: list[float] = []
    fetch = FakeFetch(standard_routes(), errors={
        f"{API}/archives": [Response(429, b"", {"Retry-After": "7"}), Response(429, b"", {})],
    })
    games = run(fetch, sleep=waits.append)
    assert waits == [7.0, 2.0]  # Retry-After, then backoff for the second attempt
    assert len(games) == 4


def test_429_backoff_is_capped_and_gives_up():
    waits: list[float] = []
    fetch = FakeFetch({}, errors={f"{API}/archives": [Response(429, b"")] * 20})
    with pytest.raises(RateLimited):
        run(fetch, sleep=waits.append)
    assert waits == [1.0, 2.0, 4.0, 8.0, 16.0]
    assert len(fetch.calls) == importer.MAX_RETRIES + 1
    assert importer._wait_seconds({}, 10) == importer.BACKOFF_MAX_S
    assert importer._wait_seconds({"retry-after": "9999"}, 0) == importer.BACKOFF_MAX_S
    assert importer._wait_seconds({"Retry-After": "soon"}, 1) == 2.0


def test_other_http_errors_raise():
    fetch = FakeFetch({f"{API}/archives": b""}, errors={f"{API}/archives": [Response(500, b"")]})
    with pytest.raises(ChessComError):
        run(fetch)


def test_finished_months_are_cached_but_the_current_month_is_not(tmp_path):
    first = FakeFetch(standard_routes())
    run(first, cache_dir=tmp_path)
    cached = sorted(p.name for p in (tmp_path / "chesscom" / "sample_player").iterdir())
    assert cached == ["2026-10.json", "2026-11.json"]

    second = FakeFetch(standard_routes())
    games = run(second, cache_dir=tmp_path)
    assert second.calls == [f"{API}/archives", f"{API}/2026/12"]
    assert len(games) == 4 and games.skipped == 1


def test_default_fetcher_sends_the_project_user_agent(monkeypatch):
    seen = []

    class FakeReply:
        status, headers = 200, {}

        def __enter__(self):
            return self

        def __exit__(self, *exc):
            return False

        def read(self):
            return b'{"archives": []}'

    def fake_urlopen(request, timeout):
        seen.append(request)
        return FakeReply()

    monkeypatch.setattr(importer.urllib.request, "urlopen", fake_urlopen)
    import_games("Sample_Player", now=NOW)
    assert len(seen) == 1
    assert seen[0].get_header("User-agent") == USER_AGENT
    assert "@" not in USER_AGENT
