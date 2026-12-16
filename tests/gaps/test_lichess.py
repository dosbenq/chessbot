"""Tests for the Lichess importer. Hand-written fixtures only: no network, no real accounts."""

from __future__ import annotations

import json
import urllib.parse
from collections.abc import Iterator
from datetime import UTC, date, datetime
from pathlib import Path

import chess
import pytest

from chessbot.gaps import lichess
from chessbot.gaps.lichess import (
    ImportedGame,
    ImportedGames,
    LichessError,
    LichessGames,
    RateLimited,
    StreamResponse,
    UserNotFound,
    import_games,
)

FIXTURES = Path(__file__).parent / "fixtures" / "lichess"
GAMES = FIXTURES / "games.ndjson"
USER = "Gap_Tester"  # Fictional, as are all names in the fixtures.


class FakeFetch:
    """Replays prepared answers and records what the importer asked for."""

    def __init__(self, *replies: tuple[int, list[bytes] | Path, dict]) -> None:
        self.replies = list(replies)
        self.calls: list[tuple[str, dict]] = []
        self.closed = 0
        self.lines_read = 0

    def _lazy(self, lines: list[bytes]) -> Iterator[bytes]:
        for line in lines:
            self.lines_read += 1
            yield line

    def __call__(self, url, headers):
        self.calls.append((url, dict(headers)))
        status, body, reply_headers = self.replies.pop(0)
        lines = body.read_bytes().splitlines(keepends=True) if isinstance(body, Path) else body
        return StreamResponse(status, self._lazy(lines), reply_headers, self._close)

    def _close(self) -> None:
        self.closed += 1


def ok(body=GAMES):
    return (200, body, {"Content-Type": "application/x-ndjson"})


def query(url: str) -> dict[str, str]:
    return dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(url).query))


def no_sleep(seconds: float) -> None:
    raise AssertionError(f"unexpected sleep({seconds})")


def test_request_uses_documented_endpoint_headers_and_parameters():
    fetch = FakeFetch(ok())
    import_games(USER, fetch=fetch, sleep=no_sleep, max_games=50,
                 since=date(2026, 10, 1), until=datetime(2026, 12, 1, 12, tzinfo=UTC),
                 perf_types=["blitz", "rapid"], rated=True)
    [(url, headers)] = fetch.calls
    assert url.startswith("https://lichess.org/api/games/user/gap_tester?")
    assert headers["Accept"] == "application/x-ndjson"
    assert headers["User-Agent"] == "chessbot-gaps/0.1 (+https://github.com/dosbenq/chessbot)"
    assert query(url) == {
        "pgnInJson": "true",
        "clocks": "true",
        "max": "50",
        "since": str(int(datetime(2026, 10, 1, tzinfo=UTC).timestamp() * 1000)),
        "until": str(int(datetime(2026, 12, 1, 12, tzinfo=UTC).timestamp() * 1000)),
        "perfType": "blitz,rapid",
        "rated": "true",
    }
    assert fetch.closed == 1


def test_optional_parameters_are_left_out_by_default():
    fetch = FakeFetch(ok())
    import_games(USER, fetch=fetch, sleep=no_sleep)
    assert query(fetch.calls[0][0]) == {"pgnInJson": "true", "clocks": "true"}


def test_games_have_the_chesscom_shape_and_come_back_oldest_first():
    games = import_games(USER, fetch=FakeFetch(ok()), sleep=no_sleep)
    assert isinstance(games, ImportedGames) and isinstance(games, LichessGames)
    assert all(isinstance(g, ImportedGame) for g in games)
    assert [g.url for g in games] == [
        "https://lichess.org/Gx11ultra",
        "https://lichess.org/Gx08corr",
        "https://lichess.org/Gx07ai",
        "https://lichess.org/Gx05draw",
        "https://lichess.org/Gx02rapid",
        "https://lichess.org/Gx01blitz",
    ]
    assert [g.end_time for g in games] == sorted(g.end_time for g in games)

    blitz = games[-1]
    assert blitz.player_color == chess.WHITE
    assert (blitz.player_rating, blitz.opponent, blitz.opponent_rating) == (1520, "Opponent_One", 1490)
    assert (blitz.result, blitz.result_code) == ("win", "mate")
    assert (blitz.time_control, blitz.time_class) == ("180+2", "blitz")
    assert blitz.end_time == datetime.fromtimestamp((1793000000000 + 9 * 86400000 + 240000) / 1000, UTC)
    assert blitz.end_time.tzinfo is UTC
    assert blitz.rated is True
    assert blitz.game.end().board().is_checkmate()
    assert blitz.game.end().clock() is not None  # clocks=true: per-move clock comments survive


def test_results_are_from_the_players_view():
    by_id = {g.url.rsplit("/", 1)[1]: g for g in import_games(USER, fetch=FakeFetch(ok()), sleep=no_sleep)}
    assert (by_id["Gx02rapid"].player_color, by_id["Gx02rapid"].result) == (chess.BLACK, "loss")
    assert by_id["Gx05draw"].result == "draw"
    assert (by_id["Gx07ai"].result, by_id["Gx07ai"].result_code) == ("loss", "outoftime")
    assert (by_id["Gx08corr"].player_color, by_id["Gx08corr"].result) == (chess.BLACK, "draw")
    assert by_id["Gx08corr"].game.end().board().is_stalemate()
    assert by_id["Gx11ultra"].result == "win"


def test_time_controls_and_classes_follow_the_chesscom_form():
    by_id = {g.url.rsplit("/", 1)[1]: g for g in import_games(USER, fetch=FakeFetch(ok()), sleep=no_sleep)}
    assert (by_id["Gx02rapid"].time_control, by_id["Gx02rapid"].time_class) == ("600", "rapid")
    assert (by_id["Gx05draw"].time_control, by_id["Gx05draw"].time_class) == ("1800", "rapid")
    assert (by_id["Gx07ai"].time_control, by_id["Gx07ai"].time_class) == ("60", "bullet")
    assert (by_id["Gx08corr"].time_control, by_id["Gx08corr"].time_class) == ("1/259200", "daily")
    assert (by_id["Gx11ultra"].time_control, by_id["Gx11ultra"].time_class) == ("15", "bullet")


def test_ai_opponent_has_a_name_and_no_rating():
    by_id = {g.url.rsplit("/", 1)[1]: g for g in import_games(USER, fetch=FakeFetch(ok()), sleep=no_sleep)}
    assert (by_id["Gx07ai"].opponent, by_id["Gx07ai"].opponent_rating) == ("Lichess AI level 3", None)
    assert by_id["Gx07ai"].rated is False


def test_variants_unplayed_and_unreadable_games_are_skipped_and_counted():
    games = import_games(USER, fetch=FakeFetch(ok()), sleep=no_sleep)
    assert games.variants == 1  # Gx04c960
    assert games.unplayed == 2  # Gx03abort (aborted), Gx09nostart (noStart)
    assert games.skipped == 2  # Gx06trunc (cut-off JSON), Gx10badpgn (illegal move)
    returned = {g.url for g in games}
    for gid in ("Gx03abort", "Gx04c960", "Gx09nostart", "Gx10badpgn"):
        assert f"https://lichess.org/{gid}" not in returned


def test_username_is_matched_without_regard_to_case():
    lower = import_games("gap_tester", fetch=FakeFetch(ok()), sleep=no_sleep)
    upper = import_games("GAP_TESTER", fetch=FakeFetch(ok()), sleep=no_sleep)
    assert [g.url for g in lower] == [g.url for g in upper]
    assert len(lower) == 6


def test_unknown_user_raises_user_not_found():
    fetch = FakeFetch((404, FIXTURES / "not-found.json", {}))
    with pytest.raises(UserNotFound):
        import_games("no-such-player", fetch=fetch, sleep=no_sleep)
    assert fetch.closed == 1


def test_other_http_errors_raise():
    with pytest.raises(LichessError, match="HTTP 500"):
        import_games(USER, fetch=FakeFetch((500, [b"oops"], {})), sleep=no_sleep)


def test_429_waits_a_full_minute_then_retries():
    slept: list[float] = []
    fetch = FakeFetch((429, [], {}), (429, [], {"Retry-After": "5"}), ok())
    games = import_games(USER, fetch=fetch, sleep=slept.append)
    assert slept == [60.0, 60.0]  # A short Retry-After never shortens the minute.
    assert len(fetch.calls) == 3 and len(games) == 6
    assert fetch.closed == 3


def test_429_honours_a_longer_retry_after():
    slept: list[float] = []
    import_games(USER, fetch=FakeFetch((429, [], {"retry-after": "90"}), ok()), sleep=slept.append)
    assert slept == [90.0]


def test_429_gives_up_after_the_retry_cap():
    slept: list[float] = []
    fetch = FakeFetch(*[(429, [], {})] * 3)
    with pytest.raises(RateLimited):
        import_games(USER, fetch=fetch, sleep=slept.append, max_retries=2)
    assert len(fetch.calls) == 3
    assert slept == [60.0, 60.0]


def test_one_request_at_a_time_and_only_one_when_it_succeeds():
    fetch = FakeFetch(ok())
    import_games(USER, fetch=fetch, sleep=no_sleep)
    assert len(fetch.calls) == 1


def test_response_is_streamed_and_reading_stops_at_max_games():
    lines = GAMES.read_bytes().splitlines(keepends=True)
    fetch = FakeFetch(ok(lines))
    games = import_games(USER, fetch=fetch, sleep=no_sleep, max_games=2)
    assert [g.url.rsplit("/", 1)[1] for g in games] == ["Gx02rapid", "Gx01blitz"]
    assert fetch.lines_read == 2  # The rest of the stream was never pulled.
    assert fetch.closed == 1


def test_stream_is_consumed_lazily_not_loaded_whole():
    def endless() -> Iterator[bytes]:
        game = GAMES.read_bytes().splitlines()[0]
        while True:
            yield game + b"\n"

    games = import_games(USER, fetch=lambda url, headers: StreamResponse(200, endless()),
                         sleep=no_sleep, max_games=3)
    assert len(games) == 3


def test_max_games_zero_makes_no_request():
    games = import_games(USER, fetch=FakeFetch(), sleep=no_sleep, max_games=0)
    assert list(games) == [] and games.skipped == 0


def test_empty_history_gives_no_games():
    games = import_games(USER, fetch=FakeFetch(ok([])), sleep=no_sleep)
    assert list(games) == [] and (games.skipped, games.variants, games.unplayed) == (0, 0, 0)


@pytest.mark.parametrize("bad", ["", "a", "-leading", "trailing_", "has space", "a/b", "x" * 31, "é"])
def test_bad_usernames_are_refused_before_any_request(bad):
    with pytest.raises(ValueError):
        import_games(bad, fetch=FakeFetch(), sleep=no_sleep)


def test_bad_arguments_are_refused():
    with pytest.raises(ValueError):
        import_games(USER, fetch=FakeFetch(), sleep=no_sleep, max_games=-1)
    with pytest.raises(ValueError):
        import_games(USER, fetch=FakeFetch(), sleep=no_sleep, perf_types=["blitz&x=1"])


def test_game_without_the_user_is_skipped():
    other = json.loads(GAMES.read_bytes().splitlines()[0])
    other["players"]["white"]["user"] = {"name": "Someone_Else", "id": "someone_else"}
    games = import_games(USER, fetch=FakeFetch(ok([json.dumps(other).encode()])), sleep=no_sleep)
    assert list(games) == [] and games.skipped == 1


def test_unknown_finish_without_winner_is_skipped():
    raw = json.loads(GAMES.read_bytes().splitlines()[4])  # Gx05draw
    raw["status"] = "unknownFinish"
    games = import_games(USER, fetch=FakeFetch(ok([json.dumps(raw).encode()])), sleep=no_sleep)
    assert list(games) == [] and games.skipped == 1


def test_module_exposes_the_documented_rate_limit():
    assert lichess.RATE_LIMIT_WAIT_S == 60.0
