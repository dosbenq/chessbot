"""scripts/run_test.py: per-player budgets, fixed-length mode, excluded openings (issue #100)."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest

from chessbot.arena.match import GameResult
from chessbot.arena.openings_large import get_openings, select_openings
from chessbot.arena.sequential import SequentialTest
from scripts import run_test

ROOT = Path(__file__).resolve().parents[1]
IDS = {line: i for i, line in enumerate(get_openings())}

# Written by the runner before issue #100 (`engine` against itself, 100 nodes, 5 pairs, seed 31).
GOLDEN_ROW = {
    "a": "engine:nodes=100", "alpha": 0.025, "b": "engine:nodes=100", "beta": 0.025,
    "confidence_sequence_95": [-1324.4471370650024, 1324.4471370650024], "draws": 0, "elo0": 0.0,
    "elo1": 50.0, "elo_a_minus_b": 0.0, "forfeits": {"a": {}, "b": {}},
    "games_sha256": "bd61f768af455ee6ae6e69ba633d7e6e62730e1b7d9d7f748322775fefa67cf0",
    "losses": 5, "max_pairs": 5, "max_plies": 300, "nodes": 100, "pairs": 5, "population": 5120,
    "score": 0.5, "seed": 31, "verdict": "inconclusive", "wins": 5, "workers": 1,
}
GOLDEN_STDOUT = (
    "engine:nodes=100 vs engine:nodes=100 after 5 opening pairs\n"
    "W/D/L 5/0/5  Verdict inconclusive\n"
    "Relative Elo (A minus B) +0.0  95% confidence sequence [-1324.4, +1324.4]\n"
    'Forfeits {"a": {}, "b": {}}\n'
    "Game digest bd61f768af455ee6ae6e69ba633d7e6e62730e1b7d9d7f748322775fefa67cf0\n"
)


def cli(*args, log: Path | None = None, check: bool = True):
    command = [sys.executable, "scripts/run_test.py", *map(str, args)]
    if log is not None:
        command += ["--log", str(log)]
    return subprocess.run(command, cwd=ROOT, text=True, capture_output=True, timeout=300, check=check)


def rows(log: Path) -> list[dict]:
    return [json.loads(line) for line in log.read_text().splitlines()]


def fake_games(monkeypatch, scores):
    """Replace game play: pair ``k`` scores ``scores[k % len(scores)]`` for A (0, 0.5 or 1) in both games."""
    def play(task):
        pair_score = scores[task.opening_index % len(scores)]
        a_is_white = task.white == "greedy"
        if pair_score == 0.5:
            result = "1/2-1/2"
        else:
            result = "1-0" if (pair_score == 1.0) == a_is_white else "0-1"
        return GameResult(task.white, task.black, result, "checkmate", None, "",
                          task.opening_index, task.opening, task.opening)

    monkeypatch.setattr(run_test, "_run_task", play)


# ---------------------------------------------------------------- the default path is unchanged

def test_default_run_writes_the_same_row_and_output_as_before(tmp_path):
    log = tmp_path / "log.jsonl"
    done = cli("--a", "engine", "--b", "engine:nodes=100", "--nodes", 100, "--elo0", 0, "--elo1", 50,
               "--max-pairs", 5, "--seed", 31, log=log)
    assert done.stdout == GOLDEN_STDOUT
    (row,) = rows(log)
    assert len(row.pop("commit")) == 40
    assert row == GOLDEN_ROW  # same keys, same values: no new field on the default path


def test_default_screen_report_has_exactly_the_old_fields():
    report = run_test.screen("engine", "engine", nodes=64, elo0=0, elo1=20, alpha=0.05, beta=0.05,
                             max_pairs=2, seed=6, workers=1, max_plies=40)
    assert set(report) == set(GOLDEN_ROW) - {"commit", "workers"}
    assert report["nodes"] == 64 and "mode" not in report and "opening_ids" not in report
    assert "Nodes A" not in run_test.describe(report)


def test_seed_is_still_required():
    done = cli("--a", "greedy", "--b", "random", "--nodes", 10, "--elo1", 50, check=False, log=Path("unused"))
    assert done.returncode != 0 and "--seed" in done.stderr and "required" in done.stderr
    done = cli("--a", "greedy", "--b", "random", "--nodes", 10, "--fixed-pairs", 2, check=False, log=Path("unused"))
    assert done.returncode != 0 and "--seed" in done.stderr


# ---------------------------------------------------------------- per-player budgets

def test_each_player_gets_its_own_budget_and_both_are_recorded(tmp_path):
    log = tmp_path / "log.jsonl"
    done = cli("--a", "engine", "--b", "engine", "--nodes-a", 40, "--nodes-b", 80, "--elo1", 50,
               "--max-pairs", 2, "--seed", 3, log=log)
    (row,) = rows(log)
    assert (row["a"], row["b"]) == ("engine:nodes=40", "engine:nodes=80")
    assert (row["nodes_a"], row["nodes_b"], row["mode"]) == (40, 80, "sequential")
    assert "nodes" not in row  # one number would misdescribe the match
    assert "Nodes A 40, B 80" in done.stdout


def test_nodes_is_the_default_for_both_and_an_override_wins():
    one = run_test.screen("engine", "engine", nodes=50, nodes_a=30, elo0=0, elo1=20, alpha=0.05,
                          beta=0.05, max_pairs=1, seed=1, workers=1, max_plies=30)
    assert (one["a"], one["b"], one["nodes_a"], one["nodes_b"]) == ("engine:nodes=30", "engine:nodes=50", 30, 50)


def test_a_budget_is_required_for_both_players():
    with pytest.raises(ValueError, match="--nodes"):
        run_test.screen("engine", "engine", nodes_a=30, elo0=0, elo1=20, alpha=0.05, beta=0.05,
                        max_pairs=1, seed=1, workers=1, max_plies=30)
    done = cli("--a", "engine", "--b", "engine", "--nodes-a", 30, "--elo1", 20, "--seed", 1,
               check=False, log=Path("unused"))
    assert done.returncode != 0 and "--nodes-b" in done.stderr


@pytest.mark.parametrize("a, b", [("uci:x@nodes=99", "engine"), ("engine", "engine:nodes=99"),
                                  ("uci:x@depth=3", "engine"), ("engine:depth=2", "engine")])
def test_a_spec_with_a_conflicting_limit_is_refused(a, b):
    with pytest.raises(ValueError):
        run_test.screen(a, b, nodes_a=50, nodes_b=60, elo0=0, elo1=20, alpha=0.05, beta=0.05,
                        max_pairs=1, seed=1, workers=1, max_plies=30)


def test_a_spec_may_repeat_its_own_players_budget_only():
    # The budget that applies to A is nodes_a: a spec carrying exactly that is accepted.
    assert run_test.with_budget("uci:x@nodes=40", 40) == "uci:x@nodes=40"
    with pytest.raises(ValueError):
        run_test.with_budget("uci:x@nodes=40", 80)


# ---------------------------------------------------------------- fixed length

def test_fixed_mode_plays_every_pair_even_when_the_sequential_test_would_stop(monkeypatch):
    fake_games(monkeypatch, [1.0])  # A sweeps every pair
    common = dict(nodes=10, alpha=0.4, beta=0.4, seed=11, workers=1, max_plies=30)
    early = run_test.screen("greedy", "random", elo0=0, elo1=20, max_pairs=40, **common)
    assert early["pairs"] < 40 and early["verdict"] == "gain"
    fixed = run_test.screen("greedy", "random", fixed_pairs=40, **common)
    assert fixed["pairs"] == 40 and fixed["mode"] == "fixed" and fixed["verdict"] == "fixed"
    assert (fixed["wins"], fixed["draws"], fixed["losses"]) == (80, 0, 0)
    assert len(fixed["opening_ids"]) == 40


def test_fixed_mode_reports_the_arena_pair_interval(monkeypatch):
    scores = [1.0, 0.5, 0.0, 1.0, 0.5, 0.5, 0.0]
    fake_games(monkeypatch, scores)
    n = 30
    report = run_test.screen("greedy", "random", nodes=10, fixed_pairs=n, seed=4, workers=1, max_plies=30)
    # Independent expectation: SequentialTest.interval over the same pair scores, in the same order.
    order = select_openings(n, 4)
    reference = SequentialTest(run_test.FIXED_ELO0, run_test.FIXED_ELO1, run_test.NEVER, run_test.NEVER,
                               n, len(get_openings()))
    for opening in order:
        reference.update(scores[IDS[opening] % len(scores)])
    assert report["confidence_sequence_95"] == list(reference.interval())
    assert report["elo_a_minus_b"] == reference.elo_estimate
    assert report["score"] == reference.mean_score
    played = [scores[IDS[o] % len(scores)] for o in order]
    assert report["wins"] == 2 * played.count(1.0)
    assert report["draws"] == 2 * played.count(0.5)
    assert report["losses"] == 2 * played.count(0.0)
    assert report["elo0"] is report["elo1"] is report["alpha"] is None
    text = run_test.describe(report)
    assert f"after {n} opening pairs (fixed length, no early stop)" in text and "Verdict" not in text


def test_fixed_mode_refuses_sequential_options(tmp_path):
    for flag, value in (("--elo1", 20), ("--elo0", 0), ("--alpha", 0.1), ("--beta", 0.1), ("--max-pairs", 4)):
        done = cli("--a", "engine", "--b", "engine", "--nodes", 10, "--fixed-pairs", 2, flag, value,
                   "--seed", 1, check=False, log=tmp_path / "log.jsonl")
        assert done.returncode != 0 and flag in done.stderr and "--fixed-pairs" in done.stderr
    assert not (tmp_path / "log.jsonl").exists()


def test_sequential_mode_still_needs_elo1():
    done = cli("--a", "engine", "--b", "engine", "--nodes", 10, "--seed", 1, check=False, log=Path("unused"))
    assert done.returncode != 0 and "--elo1" in done.stderr


# ---------------------------------------------------------------- excluded openings

def old_row(seed: int, pairs: int, population: int = 5120) -> dict:
    """A row as written before issue #100: no opening list."""
    return {"seed": seed, "pairs": pairs, "population": population, "max_pairs": 60, "nodes": 5000}


def write_log(path: Path, *log_rows) -> Path:
    path.write_text("".join(json.dumps(r) + "\n" for r in log_rows))
    return path


def test_old_rows_are_rebuilt_exactly_from_seed_and_pairs(tmp_path):
    # The first `pairs` openings of the seeded order, whatever max_pairs the run had.
    for max_pairs in (7, 5120):
        assert select_openings(max_pairs, 1777)[:7] == select_openings(5120, 1777)[:7]
    used = run_test.opening_ids_from_log(write_log(tmp_path / "old.jsonl", old_row(1777, 7)), IDS)
    assert used == {IDS[o] for o in select_openings(7, 1777)} and len(used) == 7


def test_a_real_default_run_is_excluded_by_its_own_row(tmp_path):
    first = tmp_path / "first.jsonl"
    cli("--a", "engine", "--b", "engine", "--nodes", 30, "--elo1", 50, "--max-pairs", 3, "--seed", 9, log=first)
    second = tmp_path / "second.jsonl"
    cli("--a", "engine", "--b", "engine", "--nodes", 30, "--fixed-pairs", 3, "--seed", 9,
        "--exclude-log", first, log=second)
    (row,) = rows(second)
    earlier = {IDS[o] for o in select_openings(3, 9)}
    assert earlier.isdisjoint(row["opening_ids"]) and len(row["opening_ids"]) == 3
    assert row["excluded_openings"] == 3 and row["population"] == 5120 - 3
    # Fresh openings are the next ones of the same seeded order, nothing else.
    assert row["opening_ids"] == [IDS[o] for o in select_openings(6, 9)[3:]]


def test_new_rows_list_their_openings_and_two_logs_are_combined(tmp_path):
    fresh = write_log(tmp_path / "a.jsonl", {"opening_ids": [5, 6, 7]})
    old = write_log(tmp_path / "b.jsonl", old_row(2, 2))
    report = run_test.screen("engine", "engine", nodes=20, fixed_pairs=2, seed=2, workers=1, max_plies=20,
                             exclude=run_test.opening_ids_from_log(fresh, IDS)
                             | run_test.opening_ids_from_log(old, IDS))
    skipped = {5, 6, 7} | {IDS[o] for o in select_openings(2, 2)}
    assert skipped.isdisjoint(report["opening_ids"]) and report["excluded_openings"] == 5
    expected = [IDS[o] for o in select_openings(5120, 2) if IDS[o] not in skipped][:2]
    assert report["opening_ids"] == expected


def test_sequential_mode_can_exclude_too_and_samples_the_remaining_pool(monkeypatch):
    fake_games(monkeypatch, [0.5])
    report = run_test.screen("greedy", "random", nodes=10, elo0=0, elo1=20, alpha=0.025, beta=0.025,
                             max_pairs=5, seed=8, workers=1, max_plies=30, exclude={0, 1, 2})
    assert report["population"] == 5117 and report["pairs"] == 5 and report["mode"] == "sequential"


@pytest.mark.parametrize("content, message", [
    ("", "no run records"),
    ("\n\n", "no run records"),
    ("not json\n", "not JSON"),
    ("[1, 2]\n", "not a run record"),
    ('{"a": "x", "nodes": 5}\n', "cannot be reconstructed"),
    ('{"seed": 1, "pairs": 2}\n', "cannot be reconstructed"),
    ('{"seed": "1", "pairs": 2, "population": 5120}\n', "cannot be reconstructed"),
    ('{"seed": 1, "pairs": 2, "population": 4000}\n', "pool of 4000"),
    ('{"seed": 1, "pairs": 9999, "population": 5120}\n', "impossible pair count"),
    ('{"opening_ids": []}\n', "malformed opening_ids"),
    ('{"opening_ids": [1, 99999]}\n', "malformed opening_ids"),
    ('{"opening_ids": [1.5]}\n', "malformed opening_ids"),
    ('{"opening_ids": "1,2"}\n', "malformed opening_ids"),
])
def test_an_unusable_log_is_refused_with_a_clear_message(tmp_path, content, message):
    path = tmp_path / "log.jsonl"
    path.write_text(content)
    with pytest.raises(ValueError, match=message):
        run_test.opening_ids_from_log(path, IDS)
    out = tmp_path / "out.jsonl"
    done = cli("--a", "engine", "--b", "engine", "--nodes", 10, "--fixed-pairs", 1, "--seed", 1,
               "--exclude-log", path, log=out, check=False)
    assert done.returncode != 0 and message in done.stderr and not out.exists()


def test_a_missing_or_unreadable_log_is_refused(tmp_path):
    with pytest.raises(ValueError, match="cannot read --exclude-log"):
        run_test.opening_ids_from_log(tmp_path / "absent.jsonl", IDS)
    binary = tmp_path / "binary.jsonl"
    binary.write_bytes(b"\xff\xfe\x00")
    with pytest.raises(ValueError, match="cannot read --exclude-log"):
        run_test.opening_ids_from_log(binary, IDS)


def test_too_few_openings_left_is_refused():
    everything = set(range(len(IDS)))
    with pytest.raises(ValueError, match="openings are left"):
        run_test.screen("engine", "engine", nodes=10, fixed_pairs=2, seed=1, workers=1, max_plies=20,
                        exclude=everything - {0})


def test_the_committed_experiment_log_is_usable_for_exclusion():
    log = ROOT / "chessbot" / "arena" / "data" / "experiments.jsonl"
    used = run_test.opening_ids_from_log(log, IDS)
    assert used and max(used) < len(IDS)


def test_fixed_length_beyond_what_the_interval_code_can_report_is_refused_before_any_game(monkeypatch):
    played = []
    fake_games(monkeypatch, [1.0])
    inner = run_test._run_task
    monkeypatch.setattr(run_test, "_run_task", lambda task: played.append(task) or inner(task))
    limit = run_test.fixed_pairs_limit(5000, 5120)
    assert 900 < limit < 1100  # a sweep of about a thousand pairs reaches the internal stop
    with pytest.raises(ValueError, match=f"use at most {limit}"):
        run_test.screen("greedy", "random", nodes=10, fixed_pairs=limit + 1, seed=2, workers=1, max_plies=30)
    assert not played
    # The limit itself runs to the end, even for a sweep, and so does any shorter length.
    report = run_test.screen("greedy", "random", nodes=10, fixed_pairs=limit, seed=2, workers=1, max_plies=30)
    assert report["pairs"] == limit and report["verdict"] == "fixed"


def test_the_limit_is_the_pair_where_a_sweep_stops_the_arena_test():
    for score in (1.0, 0.0):
        test = SequentialTest(0.0, 20.0, run_test.NEVER, run_test.NEVER, 5000, 5120)
        stopped = next(k for k in range(1, 5001) if test.update(score) != "continue")
        assert stopped >= run_test.fixed_pairs_limit(5000, 5120)
    assert run_test.fixed_pairs_limit(200, 5120) == 200
