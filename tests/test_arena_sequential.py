"""Finite-population stopping and interval checks for the arena.

Run pytest -s tests/test_arena_sequential.py -k simulation to print the
fixed-seed experiment results and average stopping times.
"""

from __future__ import annotations

from itertools import product, repeat
from math import comb, log10
import random
from statistics import mean

import pytest

from chessbot.arena.sequential import SequentialTest, fixed_pair_interval


@pytest.mark.parametrize("bad_score", [-0.01, 1.01, float("inf"), float("nan")])
def test_invalid_scores_do_not_consume_an_opening(bad_score):
    test = SequentialTest(0, 20, 0.05, 0.05, 1, 100)
    with pytest.raises(ValueError, match="pair_score"):
        test.update(bad_score)
    assert test.pairs == 0
    assert test.mean_score is None
    assert test.elo_estimate is None
    assert test.interval() == (None, None)


@pytest.mark.parametrize(
    "parameters",
    [
        (0, 0, 0.05, 0.05, 1, 100),
        (20, 0, 0.05, 0.05, 1, 100),
        (float("-inf"), 20, 0.05, 0.05, 1, 100),
        (0, 20, 0.0, 0.05, 1, 100),
        (0, 20, 0.05, 1.0, 1, 100),
        (0, 20, 0.05, 0.05, 101, 100),
        (0, 20, 0.05, 0.05, 0, 100),
        (0, 20, 0.05, 0.05, 1.5, 100),
    ],
)
def test_invalid_settings(parameters):
    with pytest.raises(ValueError):
        SequentialTest(*parameters)


def test_inconclusive_budget_stops_even_with_no_threshold_crossing():
    test = SequentialTest(0, 20, 0.05, 0.05, 3, 100)
    assert test.update(0.5) == "continue"
    assert test.update(0.5) == "continue"
    assert test.update(0.5) == "inconclusive"
    assert test.elo_estimate == 0.0
    with pytest.raises(RuntimeError, match="already stopped"):
        test.update(0.5)


def test_exact_census_rejects_an_impossible_hypothesis_and_interval_collapses():
    test = SequentialTest(0, 20, 0.00001, 0.00001, 4, 4)
    for score in (0.25, 0.5, 0.5):
        assert test.update(score) == "continue"
    assert test.update(0.75) == "no gain"
    assert test.interval() == (0.0, 0.0)


@pytest.mark.parametrize("score, verdict", [(0.0, "no gain"), (1.0, "gain")])
def test_exact_census_sweep(score, verdict):
    test = SequentialTest(0, 20, 0.05, 0.05, 1, 1)
    assert test.update(score) == verdict
    assert test.mean_score == score
    assert test.elo_estimate is None
    assert test.interval() == (None, None)


def test_four_pair_sweep_does_not_exclude_even_odds():
    test = SequentialTest(0, 20, 0.05, 0.05, 4, 5000)
    for _ in range(4):
        test.update(1.0)
    assert test.verdict == "inconclusive"
    assert test.elo_estimate is None
    low, high = test.interval()
    assert low < 0
    assert high is None


def test_interval_reflects_pair_variance_and_mirrors_when_players_swap():
    draws = SequentialTest(-10, 10, 0.00001, 0.00001, 100, 5000)
    sweeps = SequentialTest(-10, 10, 0.00001, 0.00001, 100, 5000)
    a = SequentialTest(-10, 10, 0.00001, 0.00001, 100, 5000)
    b = SequentialTest(-10, 10, 0.00001, 0.00001, 100, 5000)
    for i in range(100):
        draws.update(0.5)
        sweeps.update(i % 2)
        score = (0.5, 0.5, 0.5, 0.75)[i % 4]
        a.update(score)
        b.update(1.0 - score)
    draw_low, draw_high = draws.interval()
    sweep_low, sweep_high = sweeps.interval()
    assert draw_low < 0 < draw_high
    assert draw_high - draw_low < (sweep_high - sweep_low) / 3
    low, high = a.interval()
    assert b.interval() == pytest.approx((-high, -low), abs=1e-10)


@pytest.mark.parametrize("elo0, elo1", [(0, 20), (-40, 15), (-10, 10)])
@pytest.mark.parametrize("seed", [6, 19, 42])
def test_fixed_pair_interval_matches_every_prefix_before_stopping(elo0, elo1, seed):
    rng = random.Random(seed)
    test = SequentialTest(elo0, elo1, 0.05, 0.05, 50, 75)
    scores = []
    for _ in range(50):
        for confidence in (0.8, 0.95):
            assert fixed_pair_interval(iter(scores), 75, confidence, elo0=elo0, elo1=elo1) == (
                test.interval(confidence)
            )
        score = rng.choice((0.0, 0.25, 0.5, 0.75, 1.0))
        scores.append(score)
        if test.update(score) != "continue":
            break
    assert fixed_pair_interval(scores, 75, elo0=elo0, elo1=elo1) == test.interval()


def test_fixed_pair_interval_default_matches_existing_fixed_runner_settings():
    scores = (0.0, 0.75, 0.5, 1.0, 0.0, 0.5, 0.75) * 10
    test = SequentialTest(0, 20, 1e-100, 1e-100, len(scores), 100)
    for score in scores:
        test.update(score)
    assert fixed_pair_interval(scores, 100) == test.interval()


@pytest.mark.parametrize("score", [0.0, 0.5, 1.0])
def test_fixed_pair_interval_consumes_long_uniform_samples(score):
    lower, upper = fixed_pair_interval(repeat(score, 5000), 5120)
    if score == 0.0:
        assert lower is None and upper < 0
    elif score == 1.0:
        assert lower > 0 and upper is None
    else:
        assert lower < 0 < upper


@pytest.mark.parametrize(
    "scores, expected",
    [
        ((0.25, 0.5, 0.5, 0.75), (0.0, 0.0)),
        ((0.0, 0.0), (None, None)),
        ((1.0, 1.0), (None, None)),
    ],
)
def test_fixed_pair_interval_census(scores, expected):
    assert fixed_pair_interval(scores, len(scores)) == expected


@pytest.mark.parametrize("bad_score", [-0.01, 1.01, float("inf"), float("nan")])
def test_fixed_pair_interval_rejects_invalid_scores(bad_score):
    with pytest.raises(ValueError, match="pair_score"):
        fixed_pair_interval([0.5, bad_score], 3)


@pytest.mark.parametrize("population_size", [0, -1, 1.5])
def test_fixed_pair_interval_requires_a_positive_integer_population(population_size):
    with pytest.raises(ValueError, match="population_size"):
        fixed_pair_interval([], population_size)


def test_fixed_pair_interval_rejects_more_scores_than_openings():
    with pytest.raises(ValueError, match="population_size"):
        fixed_pair_interval([0.5, 0.5], 1)


@pytest.mark.parametrize("confidence", [0.0, 1.0, float("nan")])
def test_fixed_pair_interval_rejects_invalid_confidence(confidence):
    with pytest.raises(ValueError, match="confidence"):
        fixed_pair_interval([], 1, confidence)


def test_optional_stop_interval_and_verdict_under_exact_correlated_null():
    # Uniformly sample six of 16 fixed pairs without replacement. In eight
    # pairs A wins both games, in the other eight A loses both. Enumerate
    # the 64 possible ordered prefixes, and test the actual stopped result.
    false_gain = missed = 0.0
    for path in product((0.0, 1.0), repeat=6):
        probability = comb(10, 8 - int(sum(path))) / comb(16, 8)
        test = SequentialTest(0, 20, 0.05, 0.05, 6, 16)
        for score in path:
            if test.update(score) != "continue":
                break
        low, high = test.interval()
        false_gain += probability * (test.verdict == "gain")
        missed += probability * ((low is not None and low > 0) or (high is not None and high < 0))
    assert false_gain <= 0.05
    assert missed <= 0.05


@pytest.mark.parametrize(
    "label, null_counts, gain_counts, mean_limit, seed",
    [
        ("perfectly correlated, no draws", (2500, 0, 0, 0, 2500),
         (2350, 0, 0, 0, 2650), 2200, 20261212),
        ("60% draws, mixed pair outcomes", (500, 1000, 2000, 1000, 500),
         (350, 1000, 2000, 1000, 650), 900, 20261213),
        ("90% draws, no decisive games paired together", (0, 500, 4000, 500, 0),
         (0, 200, 4000, 800, 0), 220, 20261214),
    ],
)
def test_simulation_error_rates_and_average_pairs(label, null_counts, gain_counts, mean_limit, seed):
    # Scores 0/.25/.5/.75/1 represent LL, LD, DD, WD and WW respectively.
    # Each population is exact, so only the uniform sampling order varies.
    # A gain of 20.871... Elo corresponds to a score of 0.53.
    size, cap, runs = 5000, 4000, 400
    alpha = beta = 0.05
    target = 400 * log10(0.53 / 0.47)
    rng = random.Random(seed)
    for true_score, counts, wrong, right in (
        (0.5, null_counts, "gain", "no gain"),
        (0.53, gain_counts, "no gain", "gain"),
    ):
        population = [score for i, count in enumerate(counts) for score in [i / 4] * count]
        assert len(population) == size and mean(population) == true_score
        verdicts = {"gain": 0, "no gain": 0, "inconclusive": 0}
        pair_counts = []
        for _ in range(runs):
            test = SequentialTest(0, target, alpha, beta, cap, size)
            for score in rng.sample(population, cap):
                if test.update(score) != "continue":
                    break
            verdicts[test.verdict] += 1
            pair_counts.append(test.pairs)
        error = verdicts[wrong] / runs
        average = mean(pair_counts)
        true_elo = 400 * log10(true_score / (1 - true_score))
        print(
            f"{label}, true Elo {true_elo:.3f}: {average:.1f} mean pairs, "
            f"{error:.2%} wrong, {verdicts['inconclusive'] / runs:.2%} inconclusive"
        )
        assert error <= (alpha if wrong == "gain" else beta)
        assert verdicts[right] / runs >= 0.90
        assert average < mean_limit


def test_runner_orders_pairs_independently_of_worker_count(tmp_path):
    """Exercise the CLI, both seats, deterministic random seeding and append-only logging."""
    import json
    import subprocess
    import sys
    from pathlib import Path

    root = Path(__file__).resolve().parents[1]
    log = tmp_path / "experiments.jsonl"
    for workers in (1, 3):
        run = subprocess.run(
            [sys.executable, "scripts/run_test.py", "--a", "greedy", "--b", "random",
             "--nodes", "5000", "--elo0", "0", "--elo1", "50", "--max-pairs", "4",
             "--seed", "81", "--workers", str(workers), "--log", str(log)],
            cwd=root, text=True, capture_output=True, check=True, timeout=120,
        )
        assert "95% confidence sequence" in run.stdout and "W/D/L" in run.stdout
    first, second = [json.loads(line) for line in log.read_text().splitlines()]
    assert first.pop("workers") == 1 and second.pop("workers") == 3
    assert len(first["commit"]) == 40
    assert len(first["games_sha256"]) == 64
    assert first == second
    assert first["wins"] + first["draws"] + first["losses"] == 2 * first["pairs"]


def test_runner_refuses_to_run_without_an_explicit_seed(tmp_path):
    import subprocess
    import sys
    from pathlib import Path

    root = Path(__file__).resolve().parents[1]
    log = tmp_path / "experiments.jsonl"
    run = subprocess.run(
        [sys.executable, "scripts/run_test.py", "--a", "greedy", "--b", "random",
         "--nodes", "5000", "--elo1", "50", "--max-pairs", "2", "--log", str(log)],
        cwd=root, text=True, capture_output=True, timeout=120,
    )
    assert run.returncode != 0
    assert "--seed" in run.stderr and "required" in run.stderr
    assert not log.exists()  # nothing was played or logged


def test_runner_seed_is_written_to_the_log(tmp_path):
    import json
    import subprocess
    import sys
    from pathlib import Path

    root = Path(__file__).resolve().parents[1]
    log = tmp_path / "experiments.jsonl"
    subprocess.run(
        [sys.executable, "scripts/run_test.py", "--a", "greedy", "--b", "random",
         "--nodes", "5000", "--elo1", "50", "--max-pairs", "1", "--seed", "4242", "--log", str(log)],
        cwd=root, text=True, capture_output=True, check=True, timeout=120,
    )
    assert json.loads(log.read_text())["seed"] == 4242


def test_runner_self_play_scores_by_seat():
    from scripts.run_test import screen

    report = screen("engine", "engine", nodes=64, elo0=0, elo1=20, alpha=0.05, beta=0.05,
                    max_pairs=2, seed=6, workers=1, max_plies=40)
    assert report["score"] == 0.5
    assert report["wins"] == report["losses"]
    assert report["pairs"] == 2 and report["verdict"] == "inconclusive"


def test_runner_applies_a_single_explicit_budget():
    import pytest
    from scripts.run_test import with_budget

    assert with_budget("engine", 100) == "engine:nodes=100"
    assert with_budget("uci:solver@Threads=1", 100) == "uci:solver@Threads=1@nodes=100"
    assert with_budget("random:seed=7", 100) == "random:seed=7"
    for spec in ("engine:depth=3", "engine:nodes=99", "uci:solver@depth=3",
                 "uci:solver@nodes=101", "uci:solver@nodes=100@nodes=100"):
        with pytest.raises(ValueError):
            with_budget(spec, 100)


def test_runner_records_forfeits_in_both_colours(monkeypatch):
    from chessbot.arena.match import GameResult
    from scripts import run_test

    def forfeit(task):
        # The candidate returns an illegal move as White and as Black.
        result = "0-1" if task.white == "greedy" else "1-0"
        return GameResult(task.white, task.black, result, "illegal_move", "greedy", "",
                          task.opening_index, task.opening, task.opening)

    monkeypatch.setattr(run_test, "_run_task", forfeit)
    report = run_test.screen("greedy", "random", nodes=100, elo0=0, elo1=20,
                             alpha=0.025, beta=0.025, max_pairs=1, seed=2, workers=1,
                             max_plies=300)
    assert report["losses"] == 2
    assert report["forfeits"] == {"a": {"illegal_move": 2}, "b": {}}
    assert "illegal_move" in run_test.describe(report)


class _Offender:
    """A player that breaks the contract on its first move."""

    def __init__(self, mode: str) -> None:
        self.mode, self.name = mode, f"offender-{mode}"

    def new_game(self) -> None:
        pass

    def choose_move(self, board):
        import chess

        if self.mode == "raise":
            raise RuntimeError("boom")
        return chess.Move.from_uci("a1a8")  # never legal: a rook cannot jump its own pawn


def _screen_with_offender(monkeypatch, mode, a, b, max_pairs=3):
    from chessbot.arena import match
    from chessbot.arena.spec import build_player as real_build
    from scripts import run_test

    def build(spec):
        return _Offender(mode) if spec == "offender" else real_build(spec)

    monkeypatch.setattr(match, "build_player", build)
    monkeypatch.setattr(run_test, "build_player", build)
    return run_test.screen(a, b, nodes=100, elo0=0, elo1=20, alpha=0.4, beta=0.4,
                           max_pairs=max_pairs, seed=3, workers=1, max_plies=60)


@pytest.mark.parametrize("mode, termination", [("illegal", "illegal_move"), ("raise", "exception")])
def test_real_forfeit_inside_a_screen_is_a_loss_and_is_reported_per_seat(monkeypatch, mode, termination):
    # Play real games (no mocked game results). The offender loses every game,
    # and the loss is blamed on the right side in whichever seat it sits.
    report = _screen_with_offender(monkeypatch, mode, "offender", "greedy")
    games = 2 * report["pairs"]
    assert report["wins"] == 0 and report["draws"] == 0 and report["losses"] == games
    assert report["forfeits"] == {"a": {termination: games}, "b": {}}
    assert report["score"] == 0.0

    swapped = _screen_with_offender(monkeypatch, mode, "greedy", "offender")
    assert swapped["wins"] == 2 * swapped["pairs"] and swapped["losses"] == 0
    assert swapped["forfeits"] == {"a": {}, "b": {termination: 2 * swapped["pairs"]}}
    assert swapped["score"] == 1.0


def test_forfeits_are_attributed_by_seat_when_both_players_share_a_name(monkeypatch):
    # Two identical offenders: in each game the side to move forfeits, so each
    # seat-labelled player forfeits once per pair and the pair is level.
    from scripts import run_test

    report = _screen_with_offender(monkeypatch, "illegal", "offender", "offender", max_pairs=2)
    assert report["pairs"] == 2 and report["score"] == 0.5
    assert report["forfeits"] == {"a": {"illegal_move": 2}, "b": {"illegal_move": 2}}
    assert "illegal_move" in run_test.describe(report)


def test_forfeits_reach_the_experiment_log(monkeypatch, tmp_path):
    import json

    from scripts import run_test

    report = _screen_with_offender(monkeypatch, "illegal", "offender", "greedy", max_pairs=1)
    log = tmp_path / "log.jsonl"
    run_test.append_record(report, log, workers=1, commit="0" * 40)
    row = json.loads(log.read_text())
    assert row["forfeits"] == {"a": {"illegal_move": 2}, "b": {}}
    assert row["verdict"] == report["verdict"]


@pytest.mark.parametrize("seed", [0, 1, 2, 3])
def test_engine_against_a_copy_of_itself_is_level_pair_by_pair(monkeypatch, seed):
    # Same deterministic engine on both sides: swapping colours replays the very
    # same game, so every pair must score exactly 1/2 and nothing can look like a gain.
    from scripts import run_test

    pair_scores = []

    class Spy(run_test.SequentialTest):
        def update(self, pair_score):
            pair_scores.append(pair_score)
            return super().update(pair_score)

    monkeypatch.setattr(run_test, "SequentialTest", Spy)
    report = run_test.screen("engine", "engine", nodes=48, elo0=0, elo1=20, alpha=0.025,
                             beta=0.025, max_pairs=3, seed=seed, workers=1, max_plies=60)
    assert pair_scores == [0.5] * 3
    assert report["verdict"] != "gain"
    assert report["wins"] == report["losses"] and report["forfeits"] == {"a": {}, "b": {}}


def test_level_pairs_never_reach_a_gain_verdict():
    # The statistical half of the self-play check, at full length: a pool where
    # every pair is level cannot be told apart from "no gain" and never "gains".
    test = SequentialTest(0, 20, 0.025, 0.025, 4000, 5120)
    while test.verdict == "continue":
        test.update(0.5)
    assert test.verdict in ("no gain", "inconclusive")
    low, high = test.interval()
    assert low < 0 < high
