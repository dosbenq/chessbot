"""scripts/run_test.py: per-player budgets, fixed-length mode, excluded openings (issue #100)."""

from __future__ import annotations

import json
import random
import subprocess
import sys
from pathlib import Path

import pytest

from chessbot.arena.elo import elo_to_score, paired_elo_difference
from chessbot.arena.match import GameResult
from chessbot.arena.openings_large import get_openings, select_openings
from chessbot.arena.sequential import SequentialTest, fixed_pair_interval
from scripts import run_test

ROOT = Path(__file__).resolve().parents[1]
IDS = {line: i for i, line in enumerate(get_openings())}
POOL = len(IDS)
# What the runner used before #149 to make SequentialTest unable to stop; kept to prove old results are reproduced.
NEVER = sys.float_info.min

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
    # Same keys and values as before, plus the one field #149 adds: A's score on each pair.
    scores = row.pop("pair_scores")
    assert len(scores) == 5 and sum(scores) / 5 == row["score"]
    assert row == GOLDEN_ROW


def test_default_screen_report_has_exactly_the_old_fields():
    report = run_test.screen("engine", "engine", nodes=64, elo0=0, elo1=20, alpha=0.05, beta=0.05,
                             max_pairs=2, seed=6, workers=1, max_plies=40)
    assert set(report) == (set(GOLDEN_ROW) - {"commit", "workers"}) | {"pair_scores"}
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


def test_fixed_mode_keeps_its_old_keys_and_values_and_adds_both_intervals(monkeypatch):
    scores = [1.0, 0.5, 0.0, 1.0, 0.5, 0.5, 0.0]
    fake_games(monkeypatch, scores)
    n = 30
    report = run_test.screen("greedy", "random", nodes=10, fixed_pairs=n, seed=4, workers=1, max_plies=30)
    # Independent expectation: the object the runner used before #149, fed the same pairs in order.
    order = select_openings(n, 4)
    played = [scores[IDS[o] % len(scores)] for o in order]
    reference = SequentialTest(0.0, 20.0, NEVER, NEVER, n, POOL)
    for score in played:
        reference.update(score)
    # The old keys mean what they meant: the anytime-valid interval, the estimate, the mean score.
    assert report["confidence_sequence_95"] == list(reference.interval())
    assert report["elo_a_minus_b"] == reference.elo_estimate
    assert report["score"] == reference.mean_score
    assert report["verdict"] == "fixed" and report["pairs"] == n
    # The new keys, each from its named function, over opening PAIRS.
    assert report["anytime_valid_interval_95"] == list(fixed_pair_interval(played, POOL))
    assert report["anytime_valid_interval_95"] == report["confidence_sequence_95"]
    fixed = paired_elo_difference(played)
    assert report["fixed_sample_pair_interval_95"] == [fixed.low, fixed.high]
    assert report["wins"] == 2 * played.count(1.0)
    assert report["draws"] == 2 * played.count(0.5)
    assert report["losses"] == 2 * played.count(0.0)
    assert report["elo0"] is report["elo1"] is report["alpha"] is None
    text = run_test.describe(report)
    assert f"after {n} opening pairs (fixed length, no early stop)" in text and "Verdict" not in text
    assert "95% fixed-sample interval over opening pairs [" in text
    assert "95% anytime-valid confidence sequence [" in text
    # The sequential path never carries the fixed-sample interval.
    seq = run_test.screen("greedy", "random", nodes=10, elo0=0, elo1=20, alpha=0.025, beta=0.025,
                          max_pairs=5, seed=4, workers=1, max_plies=30)
    assert "fixed_sample_pair_interval_95" not in seq and "anytime_valid_interval_95" not in seq
    assert "fixed-sample" not in run_test.describe(seq)


def simulated_pairs(rng: random.Random, n: int, elo: float, draw_rate: float) -> tuple[list[float], tuple[int, int, int]]:
    win = elo_to_score(elo) - draw_rate / 2
    wins = draws = losses = 0
    scores = []
    for _ in range(n):
        total = 0.0
        for _ in range(2):
            u = rng.random()
            if u < win:
                wins, total = wins + 1, total + 1.0
            elif u < win + draw_rate:
                draws, total = draws + 1, total + 0.5
            else:
                losses += 1
        scores.append(total / 2)
    return scores, (wins, draws, losses)


@pytest.mark.parametrize("true_elo", [0.0, 20.0])
@pytest.mark.parametrize("pairs", [300, 500])
def test_fixed_sample_interval_is_narrower_and_both_contain_the_estimate(true_elo, pairs):
    rng = random.Random(7 + pairs + int(true_elo))
    for _ in range(5):
        scores, (w, d, l) = simulated_pairs(rng, pairs, true_elo, draw_rate=0.5)
        both = run_test.fixed_length_intervals(scores, POOL, w, d, l)
        (flo, fhi), (alo, ahi) = both["fixed_sample_pair_interval_95"], both["anytime_valid_interval_95"]
        estimate = both["elo_a_minus_b"]
        assert flo <= estimate <= fhi and alo <= estimate <= ahi
        assert fhi - flo < ahi - alo  # the fixed-sample interval is the narrower of the two


def test_a_sweep_gives_an_open_bound_not_a_number():
    won = run_test.fixed_length_intervals([1.0] * 50, POOL, 100, 0, 0)
    lost = run_test.fixed_length_intervals([0.0] * 50, POOL, 0, 0, 100)
    for key in ("fixed_sample_pair_interval_95", "anytime_valid_interval_95"):
        low, high = won[key]
        assert low is not None and high is None
        low, high = lost[key]
        assert low is None and high is not None
    assert won["elo_a_minus_b"] is None and lost["elo_a_minus_b"] is None
    text = run_test.describe({**won, "a": "a", "b": "b", "pairs": 50, "population": POOL, "wins": 100,
                              "draws": 0, "losses": 0, "forfeits": {}, "games_sha256": "x",
                              "mode": "fixed", "nodes_a": 1, "nodes_b": 1,
                              "confidence_sequence_95": won["anytime_valid_interval_95"]})
    assert "+inf)" in text and "unbounded (sweep)" in text and "inf]" not in text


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


LONG = [1.0, 0.0, 0.5]  # a whole-pool stub: all wins, all losses, all draws


@pytest.mark.parametrize("pairs", [1021, 1500, POOL])
@pytest.mark.parametrize("score", LONG)
def test_one_sided_and_drawn_matches_run_beyond_1020_pairs_up_to_the_full_census(monkeypatch, pairs, score):
    fake_games(monkeypatch, [score])
    report = run_test.screen("greedy", "random", nodes=10, fixed_pairs=pairs, seed=2, workers=1, max_plies=30)
    assert report["pairs"] == pairs and report["verdict"] == "fixed" and len(report["opening_ids"]) == pairs
    assert report["wins"] == (2 * pairs if score == 1.0 else 0)
    assert report["losses"] == (2 * pairs if score == 0.0 else 0)
    fixed_low, fixed_high = report["fixed_sample_pair_interval_95"]
    if score == 0.5:
        assert report["elo_a_minus_b"] == 0.0 and fixed_low < 0.0 < fixed_high
    elif score == 1.0:
        assert report["elo_a_minus_b"] is None and fixed_low is not None and fixed_high is None
    else:
        assert report["elo_a_minus_b"] is None and fixed_low is None and fixed_high is not None
    text = run_test.describe(json.loads(json.dumps(report)))
    assert f"after {pairs} opening pairs" in text
    if pairs == POOL and score != 0.5:
        assert "census sweep (+inf)" in text if score == 1.0 else "census sweep (-inf)" in text
    json.dumps(report, allow_nan=False)  # no inf or nan reaches the log


def test_the_whole_pool_is_the_limit_and_more_is_refused_before_any_game(monkeypatch):
    played = []
    fake_games(monkeypatch, [1.0])
    inner = run_test._run_task
    monkeypatch.setattr(run_test, "_run_task", lambda task: played.append(task) or inner(task))
    with pytest.raises(ValueError, match="5120"):
        run_test.screen("greedy", "random", nodes=10, fixed_pairs=POOL + 1, seed=2, workers=1, max_plies=30)
    # After exclusions the effective pool is smaller, and the limit moves with it.
    with pytest.raises(ValueError, match="openings are left"):
        run_test.screen("greedy", "random", nodes=10, fixed_pairs=POOL - 2, seed=2, workers=1, max_plies=30,
                        exclude={0, 1, 2})
    assert not played
    report = run_test.screen("greedy", "random", nodes=10, fixed_pairs=POOL - 3, seed=2, workers=1,
                             max_plies=30, exclude={0, 1, 2})
    assert report["pairs"] == report["population"] == POOL - 3
    done = cli("--a", "engine", "--b", "engine", "--nodes", 10, "--fixed-pairs", POOL + 1, "--seed", 1,
               check=False, log=Path("unused"))
    assert done.returncode != 0 and "5120" in done.stderr


def test_the_runner_no_longer_has_a_sweep_cap():
    assert not hasattr(run_test, "fixed_pairs_limit") and not hasattr(run_test, "NEVER")


# ---------------------------------------------------------------- per-pair scores in the record

def test_the_record_holds_pair_scores_aligned_with_openings_and_the_interval_is_recomputable(tmp_path, monkeypatch):
    scores = [1.0, 0.5, 0.0, 1.0, 0.5, 0.5, 0.0]
    fake_games(monkeypatch, scores)
    log = tmp_path / "log.jsonl"
    report = run_test.screen("greedy", "random", nodes=10, fixed_pairs=40, seed=5, workers=1, max_plies=30)
    run_test.append_record(report, log, 1, "0" * 40)
    seq = run_test.screen("greedy", "random", nodes=10, elo0=0, elo1=20, alpha=0.4, beta=0.4,
                          max_pairs=40, seed=5, workers=1, max_plies=30, nodes_a=10)
    run_test.append_record(seq, log, 1, "0" * 40)
    fixed_row, seq_row = rows(log)
    for row in (fixed_row, seq_row):
        assert len(row["pair_scores"]) == row["pairs"] == len(row["opening_ids"])
        assert row["pair_scores"] == [scores[i % len(scores)] for i in row["opening_ids"]]
    # Recomputed from the written record, the fixed-sample interval is the one that was printed.
    again = paired_elo_difference(fixed_row["pair_scores"], fixed_row["wins"], fixed_row["draws"], fixed_row["losses"])
    assert [again.low, again.high] == fixed_row["fixed_sample_pair_interval_95"]
    low, high = fixed_row["fixed_sample_pair_interval_95"]
    assert f"95% fixed-sample interval over opening pairs [{low:+.1f}, {high:+.1f}]" in run_test.describe(fixed_row)
    assert list(fixed_pair_interval(fixed_row["pair_scores"], fixed_row["population"])) == fixed_row["anytime_valid_interval_95"]


def test_logs_with_and_without_pair_scores_both_serve_as_exclusion_logs(tmp_path):
    old = write_log(tmp_path / "old.jsonl", old_row(3, 4))
    new = write_log(tmp_path / "new.jsonl", {"opening_ids": [9, 8], "pair_scores": [0.5, 1.0]})
    assert run_test.opening_ids_from_log(old, IDS) == {IDS[o] for o in select_openings(4, 3)}
    assert run_test.opening_ids_from_log(new, IDS) == {8, 9}
