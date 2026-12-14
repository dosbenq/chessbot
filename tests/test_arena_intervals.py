"""Tests for opening-pair Elo intervals, open bounds, and sweep monotonicity (#10)."""

from __future__ import annotations

import itertools
import json
import math
import random

import chess
import pytest

from chessbot.arena import (
    elo_difference,
    play_match,
    play_round_robin,
)
from chessbot.arena.elo import ELO_CAP, elo_to_score, paired_elo_difference
from chessbot.arena.match import (
    GameResult,
    ladder_markdown,
    ladder_summary,
    match_elo,
    match_markdown,
    match_summary,
)


def _contains_zero(est) -> bool:
    lo_ok = est.low is None or est.low <= 0.0
    hi_ok = est.high is None or est.high >= 0.0
    return lo_ok and hi_ok


class _IllegalWhiteOrBlack:
    def __init__(self, name: str) -> None:
        self.name = name

    def new_game(self) -> None:
        pass

    def choose_move(self, board: chess.Board) -> chess.Move:
        return chess.Move.from_uci("e2e5")


def test_three_and_four_opening_sweeps_include_zero_and_match_exact_bound():
    for m, expected_p in ((3, 0.025 ** (1.0 / 3.0)), (4, 0.025 ** (1.0 / 4.0)), (5, 0.025 ** (1.0 / 5.0))):
        est = paired_elo_difference([1.0] * m, wins=2 * m, draws=0, losses=0)
        expected_low = 400.0 * math.log10(expected_p / (1.0 - expected_p))
        assert est.low == pytest.approx(expected_low, abs=1e-9)
        assert est.low < 0.0
        assert est.high is None and est.elo is None and est.bound == ">"
        assert _contains_zero(est)
        assert (est.wins, est.draws, est.losses, est.games, est.openings) == (2 * m, 0, 0, 2 * m, m)

    # Exact direct W/D/L sweep bound restored (B2: 4/0/0 gives < -72, not > +7).
    d4 = elo_difference(4, 0, 0)
    assert d4.bound == ">" and d4.low == pytest.approx(-72.1498, abs=0.05) and d4.low < 0.0

    # Same behaviour through a real 6-game (3-opening) and 8-game (4-opening) match.
    match = play_match("greedy", lambda: _IllegalWhiteOrBlack("forfeit"), games=8)
    m_est = match.elo()
    assert (m_est.wins, m_est.draws, m_est.losses, m_est.games, m_est.openings) == (8, 0, 0, 8, 4)
    assert m_est.low is not None and m_est.low < 0.0
    assert m_est.high is None and m_est.bound == ">"


def test_exact_enumeration_balanced_paired_null_all_m_1_to_30():
    # Exact enumeration under Y_k in {0, 1} with P(1) = P(0) = 0.5 for every m in 1..30.
    for m in range(1, 31):
        covered = 0
        total = 1 << m
        for k in range(m + 1):
            est = paired_elo_difference([1.0] * k + [0.0] * (m - k), wins=2 * k, draws=0, losses=2 * (m - k))
            if _contains_zero(est):
                covered += math.comb(m, k)
        cov = covered / total
        # m <= 5 sweeps include 0 (100% coverage); discrete binomial steps stay >= 93.4%.
        if m <= 5:
            assert cov == 1.0, f"m={m} sweep excluded 0: cov={cov}"
        assert cov >= 0.93, f"coverage too low at m={m}: {cov}"

    # Exact hypergeometric null from issue #10: 64 openings at 1, 64 at 0, draw 3 or 4 without replacement.
    for m in (3, 4):
        total_draws = math.comb(128, m)
        covered_weight = 0
        for k in range(m + 1):
            ways = math.comb(64, k) * math.comb(64, m - k)
            est = paired_elo_difference([1.0] * k + [0.0] * (m - k), wins=2 * k, draws=0, losses=2 * (m - k))
            if _contains_zero(est):
                covered_weight += ways
        assert covered_weight / total_draws == pytest.approx(1.0)


def test_exact_enumeration_balanced_null_with_draws_and_half_splits():
    weights = {0.0: 0.15, 0.25: 0.2, 0.5: 0.3, 0.75: 0.2, 1.0: 0.15}
    covered = 0.0
    for combo in itertools.product(weights, repeat=3):
        prob = math.prod(weights[s] for s in combo)
        est = paired_elo_difference(combo)
        if _contains_zero(est):
            covered += prob
    assert covered >= 0.95

    rng = random.Random(42)
    pool = [0.0, 0.25, 0.5, 0.5, 0.75, 1.0]
    hits = 0
    trials = 1000
    for _ in range(trials):
        scores = [rng.choice(pool) for _ in range(50)]
        if _contains_zero(paired_elo_difference(scores)):
            hits += 1
    assert 0.92 <= hits / trials <= 0.985


def test_draw_heavy_coverage_and_power_match_nominal():
    # Fails if intervals are either too narrow OR over-conservative (B1 regression guard).
    rng = random.Random(20261212)

    # 50 openings, 60% draws, true 0 Elo -> coverage should sit near 95% (not 98-100%).
    cov_zero = 0
    trials = 2000
    for _ in range(trials):
        scores = []
        for _ in range(50):
            g1 = 0.5 if rng.random() < 0.6 else (1.0 if rng.random() < 0.5 else 0.0)
            g2 = 0.5 if rng.random() < 0.6 else (1.0 if rng.random() < 0.5 else 0.0)
            scores.append(0.5 * (g1 + g2))
        if _contains_zero(paired_elo_difference(scores)):
            cov_zero += 1
    assert 0.92 <= cov_zero / trials <= 0.97

    # 100 openings, 30% draws, true +50 Elo -> should exclude 0 at rate close to plain paired (~65%).
    p_true = elo_to_score(50.0)
    pw = p_true - 0.5 * 0.3
    cov_true = 0
    exc_zero = 0
    for _ in range(trials):
        scores = []
        for _ in range(100):
            r1 = rng.random()
            g1 = 1.0 if r1 < pw else (0.5 if r1 < pw + 0.3 else 0.0)
            r2 = rng.random()
            g2 = 1.0 if r2 < pw else (0.5 if r2 < pw + 0.3 else 0.0)
            scores.append(0.5 * (g1 + g2))
        est = paired_elo_difference(scores)
        cov_true += (est.low is None or est.low <= 50.0) and (est.high is None or 50.0 <= est.high)
        exc_zero += est.low is not None and est.low > 0.0
    assert 0.92 <= cov_true / trials <= 0.97
    assert exc_zero / trials >= 0.60


def test_b1_draw_heavy_pair_width_is_not_inflated():
    # From B1 review example: 2/37/1 across 20 openings -> plain paired variance gives ~[-21, +38], not [-93, +110].
    est = paired_elo_difference([0.5] * 17 + [0.75] * 2 + [0.25], wins=2, draws=37, losses=1)
    assert est.low is not None and est.high is not None
    assert (est.high - est.low) < 80.0


def test_mirrored_scores_are_exact_negatives():
    scores = [1.0, 0.75, 0.5, 0.75, 0.25, 1.0, 0.0, 0.5]
    a = paired_elo_difference(scores, wins=7, draws=5, losses=4)
    b = paired_elo_difference([1.0 - s for s in scores], wins=4, draws=5, losses=7)
    assert a.elo == pytest.approx(-b.elo)
    assert a.low == pytest.approx(-b.high)
    assert a.high == pytest.approx(-b.low)
    assert a.score == pytest.approx(1.0 - b.score)
    assert a.bound == b.bound is None

    sweep_a = paired_elo_difference([1.0] * 10, wins=20, draws=0, losses=0)
    sweep_b = paired_elo_difference([0.0] * 10, wins=0, draws=0, losses=20)
    assert sweep_a.bound == ">" and sweep_b.bound == "<"
    assert sweep_a.elo is None and sweep_b.elo is None
    assert sweep_a.high is None and sweep_b.low is None
    assert sweep_a.low == pytest.approx(-sweep_b.high)


def test_draws_and_colour_splits_reduce_variance_without_collapsing():
    split = paired_elo_difference([0.5] * 50, wins=50, draws=0, losses=50)
    volatile = paired_elo_difference([1.0] * 25 + [0.0] * 25, wins=50, draws=0, losses=50)
    assert split.elo == pytest.approx(0.0)
    assert volatile.elo == pytest.approx(0.0)
    assert split.low is not None and split.high is not None
    assert volatile.low is not None and volatile.high is not None
    assert 2.0 < (split.high - split.low) < (volatile.high - volatile.low)


def test_near_sweeps_are_not_collapsed_or_fake_capped_and_json_is_valid():
    near = paired_elo_difference([1.0] * 127 + [0.75], wins=255, draws=1, losses=0)
    assert near.bound is None
    assert near.low is not None and near.elo is not None and near.high is not None
    assert near.low < near.elo < near.high
    assert near.elo > ELO_CAP and near.high > near.elo
    d = near.to_dict()
    assert d["bound"] is None and d["openings"] == 128
    json.dumps(d, allow_nan=False)

    nine_one = elo_difference(9, 1, 0)
    assert nine_one.bound is None
    assert nine_one.low is not None and nine_one.high is not None
    assert nine_one.high > ELO_CAP
    assert "+800" not in nine_one.format_interval()

    zero_five_35 = elo_difference(0, 5, 35)
    assert zero_five_35.bound is None
    assert zero_five_35.low is not None and zero_five_35.high is not None
    assert "[-800," not in zero_five_35.format_interval()

    sweep_hi = paired_elo_difference([1.0] * 100, wins=200, draws=0, losses=0)
    sweep_lo = paired_elo_difference([0.0] * 100, wins=0, draws=0, losses=200)
    assert sweep_hi.bound == ">" and sweep_hi.elo is None and sweep_hi.high is None
    assert sweep_lo.bound == "<" and sweep_lo.elo is None and sweep_lo.low is None
    assert "+inf)" in sweep_hi.format_interval()
    assert "(-inf," in sweep_lo.format_interval()
    d_hi = sweep_hi.to_dict()
    assert d_hi["elo"] is None and d_hi["high"] is None and d_hi["low"] is not None
    json.dumps(d_hi, allow_nan=False)


@pytest.mark.parametrize("openings", [3, 4, 5, 10, 50, 100, 128])
def test_sweep_bounds_are_monotone_when_a_game_worsens(openings):
    n = 2 * openings
    p_sweep = paired_elo_difference([1.0] * openings, wins=n, draws=0, losses=0)
    p_draw = paired_elo_difference([1.0] * (openings - 1) + [0.75], wins=n - 1, draws=1, losses=0)
    p_loss = paired_elo_difference([1.0] * (openings - 1) + [0.5], wins=n - 1, draws=0, losses=1)
    p_two_losses = paired_elo_difference([1.0] * (openings - 1) + [0.0], wins=n - 2, draws=0, losses=2)
    assert p_sweep.low > p_draw.low > p_loss.low > p_two_losses.low

    p_zero = paired_elo_difference([0.0] * openings, wins=0, draws=0, losses=n)
    p_zdraw = paired_elo_difference([0.0] * (openings - 1) + [0.25], wins=0, draws=1, losses=n - 1)
    p_zwin = paired_elo_difference([0.0] * (openings - 1) + [0.5], wins=1, draws=0, losses=n - 1)
    assert p_zero.high < p_zdraw.high < p_zwin.high

    u_sweep = elo_difference(n, 0, 0)
    u_draw = elo_difference(n - 1, 1, 0)
    u_loss = elo_difference(n - 1, 0, 1)
    assert u_sweep.low > u_draw.low > u_loss.low


def test_match_and_ladder_entry_points_agree_across_worker_counts():
    m1 = play_match("greedy", "random:seed=2", games=24, workers=1)
    m3 = play_match("greedy", "random:seed=2", games=24, workers=3)
    ladder = play_round_robin(["greedy", "random:seed=2", "random:seed=7"], games_per_pair=24, workers=2)

    s1 = match_summary(m1)
    s3 = match_summary(m3)
    ls = ladder_summary(ladder)
    assert s1["elo_a_minus_b"] == s3["elo_a_minus_b"]

    pair_row = next(p for p in ls["pairs"] if p["a"] == "greedy" and p["b"] == "random:seed=2")
    pair_comparable = {k: v for k, v in pair_row.items() if k not in ("a", "b")}
    assert pair_comparable == s1["elo_a_minus_b"]
    assert s1["elo_a_minus_b"]["openings"] == 12
    assert "12 openings" in match_markdown(s1)
    assert "Openings" in ladder_markdown(ls)


def test_markdown_formats_open_sweep_bounds_cleanly():
    ladder = play_round_robin(["greedy", lambda: _IllegalWhiteOrBlack("forfeit")], games_per_pair=6, workers=1)
    ls = ladder_summary(ladder)
    md = ladder_markdown(ls)
    assert "+inf)" in md
    assert "+800" not in md

    match = play_match("greedy", lambda: _IllegalWhiteOrBlack("forfeit"), games=6, workers=1)
    ms = match_summary(match)
    mmd = match_markdown(ms)
    assert "+inf)" in mmd
    assert "3 openings" in mmd


def test_validation_direct_wdl_contradictory_wdl_and_unbalanced_pairs():
    direct = elo_difference(60, 20, 20)
    assert direct.openings is None
    assert "openings" not in direct.to_dict()

    with pytest.raises(ValueError, match="contradicts"):
        paired_elo_difference([1.0, 1.0, 1.0], wins=0, draws=0, losses=6)
    with pytest.raises(ValueError, match="contradicts"):
        paired_elo_difference([0.5, 0.5, 0.5], wins=6, draws=0, losses=0)
    with pytest.raises(ValueError, match="multiple"):
        paired_elo_difference([1.0, 1.0, 1.0], wins=5, draws=0, losses=0)

    g0 = GameResult("a", "b", "1-0", "checkmate", None, "", 0, (), ("e2e4",))
    g1 = GameResult("b", "a", "0-1", "checkmate", None, "", 0, (), ("e2e4",))
    g2 = GameResult("a", "b", "1-0", "checkmate", None, "", 1, (), ("d2d4",))
    with pytest.raises(ValueError, match="unbalanced"):
        match_elo([g0, g1, g2], "a")
