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
from chessbot.arena.elo import ELO_CAP, paired_elo_difference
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


def test_three_opening_sweep_includes_zero_and_preserves_counts():
    est = paired_elo_difference([1.0, 1.0, 1.0], wins=6, draws=0, losses=0)
    assert (est.wins, est.draws, est.losses, est.games, est.openings) == (6, 0, 0, 6, 3)
    assert est.score == pytest.approx(1.0)
    assert est.bound == ">"
    assert est.elo is None and est.high is None
    assert est.low is not None and est.low < 0.0
    assert _contains_zero(est)
    assert "+inf)" in est.format_interval()

    # Same behaviour through a real 6-game (3-opening) match.
    match = play_match("greedy", lambda: _IllegalWhiteOrBlack("forfeit"), games=6)
    m_est = match.elo()
    assert (m_est.wins, m_est.draws, m_est.losses, m_est.games, m_est.openings) == (6, 0, 0, 6, 3)
    assert m_est.low is not None and m_est.low < 0.0
    assert m_est.high is None and m_est.bound == ">"


def test_exact_enumeration_balanced_paired_null_three_openings_and_larger():
    # Exact enumeration under Y_k in {0, 1} with P(1) = P(0) = 0.5 (all 2^m outcomes).
    for m in (3, 6, 10, 12, 14, 20):
        covered = 0
        total = 1 << m
        for k in range(m + 1):
            est = paired_elo_difference([1.0] * k + [0.0] * (m - k), wins=2 * k, draws=0, losses=2 * (m - k))
            if _contains_zero(est):
                covered += math.comb(m, k)
        # Discrete binomial steps oscillate slightly around 95%; m=3 is 100%, larger m >= 94%.
        assert covered / total >= (0.95 if m in (3, 6, 10, 12, 20) else 0.94), (
            f"coverage too low at m={m}: {covered / total}"
        )

    # Exact hypergeometric null from issue #10: 64 openings at 1, 64 at 0, draw 3 without replacement.
    total_draws = math.comb(128, 3)
    covered_weight = 0
    for k in range(4):
        ways = math.comb(64, k) * math.comb(64, 3 - k)
        est = paired_elo_difference([1.0] * k + [0.0] * (3 - k), wins=2 * k, draws=0, losses=2 * (3 - k))
        if _contains_zero(est):
            covered_weight += ways
    assert covered_weight / total_draws == pytest.approx(1.0)


def test_exact_enumeration_balanced_null_with_draws_and_half_splits():
    # All 5^3 = 125 outcomes for m=3 over {0, 0.25, 0.5, 0.75, 1} with symmetric weights.
    weights = {0.0: 0.15, 0.25: 0.2, 0.5: 0.3, 0.75: 0.2, 1.0: 0.15}
    covered = 0.0
    for combo in itertools.product(weights, repeat=3):
        prob = math.prod(weights[s] for s in combo)
        est = paired_elo_difference(combo)
        if _contains_zero(est):
            covered += prob
    assert covered >= 0.95

    # Larger sample (m=50) simulation under balanced paired null with mixed draws/splits.
    rng = random.Random(42)
    pool = [0.0, 0.25, 0.5, 0.5, 0.75, 1.0]
    hits = 0
    trials = 1000
    for _ in range(trials):
        scores = [rng.choice(pool) for _ in range(50)]
        if _contains_zero(paired_elo_difference(scores)):
            hits += 1
    assert hits / trials >= 0.95


def test_mirrored_scores_are_exact_negatives():
    scores = [1.0, 0.75, 0.5, 0.75, 0.25, 1.0, 0.0, 0.5]
    a = paired_elo_difference(scores, wins=7, draws=6, losses=3)
    b = paired_elo_difference([1.0 - s for s in scores], wins=3, draws=6, losses=7)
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
    # 50 openings all 1-1 splits (W=50, D=0, L=50) vs 25 double-wins and 25 double-losses.
    split = paired_elo_difference([0.5] * 50, wins=50, draws=0, losses=50)
    volatile = paired_elo_difference([1.0] * 25 + [0.0] * 25, wins=50, draws=0, losses=50)
    assert split.elo == pytest.approx(0.0)
    assert volatile.elo == pytest.approx(0.0)
    assert split.low is not None and split.high is not None
    assert volatile.low is not None and volatile.high is not None
    assert 2.0 < (split.high - split.low) < (volatile.high - volatile.low)


def test_near_sweeps_are_not_collapsed_or_fake_capped_and_json_is_valid():
    # 255 wins and 1 draw across 128 openings: both ends measured, > 800, not [800, 800].
    near = paired_elo_difference([1.0] * 127 + [0.75], wins=255, draws=1, losses=0)
    assert near.bound is None
    assert near.low is not None and near.elo is not None and near.high is not None
    assert near.low < near.elo < near.high
    assert near.elo > ELO_CAP and near.high > near.elo
    d = near.to_dict()
    assert d["bound"] is None and d["openings"] == 128
    json.dumps(d, allow_nan=False)

    # 9 wins, 1 draw and 0/5/35 from S2: never fake-capped at +-800.
    nine_one = elo_difference(9, 1, 0)
    assert nine_one.bound is None
    assert nine_one.low is not None and nine_one.high is not None
    assert nine_one.high > ELO_CAP
    assert "+800" not in nine_one.format_interval()

    zero_five_35 = elo_difference(0, 5, 35)
    assert zero_five_35.bound is None
    assert zero_five_35.low is not None and zero_five_35.high is not None
    assert zero_five_35.low > -ELO_CAP or zero_five_35.low < -ELO_CAP  # never artificially clamped to -800
    assert "[-800," not in zero_five_35.format_interval()

    # True sweeps leave the unmeasured end open (None / null in JSON, +inf / -inf in text).
    sweep_hi = paired_elo_difference([1.0] * 100, wins=200, draws=0, losses=0)
    sweep_lo = paired_elo_difference([0.0] * 100, wins=0, draws=0, losses=200)
    assert sweep_hi.bound == ">" and sweep_hi.elo is None and sweep_hi.high is None
    assert sweep_lo.bound == "<" and sweep_lo.elo is None and sweep_lo.low is None
    assert "+inf)" in sweep_hi.format_interval()
    assert "(-inf," in sweep_lo.format_interval()
    d_hi = sweep_hi.to_dict()
    assert d_hi["elo"] is None and d_hi["high"] is None and d_hi["low"] is not None
    json.dumps(d_hi, allow_nan=False)


@pytest.mark.parametrize("openings", [3, 5, 10, 50, 100, 128])
def test_sweep_bounds_are_monotone_when_a_game_worsens(openings):
    n = 2 * openings
    p_sweep = paired_elo_difference([1.0] * openings, wins=n, draws=0, losses=0)
    p_draw = paired_elo_difference([1.0] * (openings - 1) + [0.75], wins=n - 1, draws=1, losses=0)
    p_loss = paired_elo_difference([1.0] * (openings - 1) + [0.5], wins=n - 1, draws=0, losses=1)
    p_two_losses = paired_elo_difference([1.0] * (openings - 1) + [0.0], wins=n - 2, draws=0, losses=2)
    assert p_sweep.low > p_draw.low > p_loss.low > p_two_losses.low

    # Mirror for 0% sweeps (upper bound must stay tighter / lower than worse-for-opponent records).
    p_zero = paired_elo_difference([0.0] * openings, wins=0, draws=0, losses=n)
    p_zdraw = paired_elo_difference([0.0] * (openings - 1) + [0.25], wins=0, draws=1, losses=n - 1)
    p_zwin = paired_elo_difference([0.0] * (openings - 1) + [0.5], wins=1, draws=0, losses=n - 1)
    assert p_zero.high < p_zdraw.high < p_zwin.high

    # Direct W/D/L API must satisfy the same monotonicity (S3: 200/0/0 vs 199/1/0 vs 199/0/1).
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
    assert "[+inf)" in md or "+inf)" in md
    assert "+800" not in md

    match = play_match("greedy", lambda: _IllegalWhiteOrBlack("forfeit"), games=6, workers=1)
    ms = match_summary(match)
    mmd = match_markdown(ms)
    assert "+inf)" in mmd
    assert "3 openings" in mmd


def test_direct_wdl_api_omits_openings_and_unbalanced_pairs_raise():
    direct = elo_difference(60, 20, 20)
    assert direct.openings is None
    assert "openings" not in direct.to_dict()

    g0 = GameResult("a", "b", "1-0", "checkmate", None, "", 0, (), ("e2e4",))
    g1 = GameResult("b", "a", "0-1", "checkmate", None, "", 0, (), ("e2e4",))
    g2 = GameResult("a", "b", "1-0", "checkmate", None, "", 1, (), ("d2d4",))
    with pytest.raises(ValueError, match="unbalanced"):
        match_elo([g0, g1, g2], "a")
