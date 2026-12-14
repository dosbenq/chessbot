"""Anytime-valid comparisons of two players across a finite opening pool.

Each opening has a fixed score in [0, 1], the average of A's scores in its
two colour-reversed games. The test sees a prefix of a uniform random
permutation of the entire pool, with no repeated openings. This requires
per-opening outcomes (including any player RNG) to be set independently of
the sampling order. The games in each pair and the outcomes across the
pool can be arbitrarily related. The random permutation supplies the
uncertainty. Elo is the log-odds transform of the pool's mean score.

Method: Waudby-Smith and Ramdas, "Estimating means of bounded random
variables by betting", JRSSB 86 (2024), Theorem 4,
https://doi.org/10.1093/jrsssb/qkad009.

For a candidate pool mean m, after seeing n scores summing to S, the
conditional expected next score under m is (N*m - S)/(N - n). We multiply
wealth by 1 + bet*(score - that expectation). The bet is chosen before
seeing the next score and clipped to keep this multiplier nonnegative.
A positive bet tests means at or below m, and a negative bet tests means
at or above m. Under its composite null each wealth process starts at 1
and has conditional expected growth at most zero. Ville's inequality
bounds the chance it ever reaches 1/error by error. Thus checking after
every pair is valid, even when the games stop as soon as a bound is crossed.
"""

from __future__ import annotations

import math
from collections.abc import Iterable

from chessbot.arena.elo import elo_to_score


def _elo(score: float) -> float | None:
    """Transform to Elo without capping finite scores."""
    if 0.0 < score < 1.0:
        return 400.0 * (math.log10(score) - math.log10(1.0 - score))
    return None


def _log_factor(score: float, expected: float, bet: float) -> float:
    # On a downward bet the caller reflects scores and expectations about 1/2.
    bet = min(bet, 0.9 / expected) if expected > 0.0 else bet
    return math.log1p(bet * (score - expected))


class _PairHistory:
    """Retain scores and predictable bets for finite-population interval inversion."""

    def __init__(self, elo0: float, elo1: float, population_size: int) -> None:
        try:
            self._score0, self._score1 = elo_to_score(elo0), elo_to_score(elo1)
        except OverflowError as error:
            raise ValueError("Elo hypotheses must map to scores inside (0, 1)") from error
        if not 0 < self._score0 < self._score1 < 1:
            raise ValueError("Elo hypotheses must satisfy elo0 < elo1 and map inside (0, 1)")
        self._population_size = population_size
        self._total = self._sum_squares = 0.0
        self._observations: list[tuple[float, float, float]] = []

    @property
    def pairs(self) -> int:
        return len(self._observations)

    @property
    def mean_score(self) -> float | None:
        return self._total / self.pairs if self.pairs else None

    @property
    def elo_estimate(self) -> float | None:
        """Plug-in Elo from the observed mean. None denotes no finite estimate."""
        if self.pairs:
            return _elo(self._total / self.pairs)
        return None

    def _bets(self) -> tuple[float, float]:
        # Estimate drift and variance from the past scores using a small
        # warm-up prior. For small bets, expected log growth is approximately
        # bet*drift - bet**2*(variance + drift**2)/2, suggesting the ratio
        # below. Start with at least the target effect so each side keeps
        # betting even when the data so far favour the other side.
        n = self.pairs
        mean = (self._total + 1.0) / (n + 2)
        squared_deviation = self._sum_squares - self._total**2 / n if n else 0.0
        variance = (0.25 + max(0.0, squared_deviation)) / (n + 2)
        correction = self._population_size / (self._population_size - n)
        gap = self._score1 - self._score0
        upward_drift = correction * max(gap, mean - self._score0)
        downward_drift = correction * max(gap, self._score1 - mean)
        return (
            upward_drift / (variance + upward_drift**2),
            downward_drift / (variance + downward_drift**2),
        )

    def _conditional_mean(self, mean: float, total: float, remaining: int) -> float:
        # A null can become infeasible as results arrive. For the direction
        # where it is already ruled out, update() detects that directly.
        return max(0.0, min(1.0, (self._population_size * mean - total) / remaining))

    def _record(self, pair_score: float, upward_bet: float, downward_bet: float) -> None:
        self._observations.append((pair_score, upward_bet, downward_bet))
        self._total += pair_score
        self._sum_squares += pair_score**2

    def _log_wealth(self, mean: float, upward: bool) -> float:
        total = log_wealth = 0.0
        for n, (score, up, down) in enumerate(self._observations):
            expected = self._conditional_mean(mean, total, self._population_size - n)
            if upward:
                log_wealth += _log_factor(score, expected, up)
            else:
                log_wealth += _log_factor(1.0 - score, 1.0 - expected, down)
            total += score
        return log_wealth

    def _bound(self, lo: float, hi: float, threshold: float, upward: bool) -> float:
        # The unclipped bets are replayed unchanged for each candidate mean.
        # Each upward factor decreases with the conditional mean even after
        # clipping. Each downward factor increases, so bisection is enough.
        edge = lo if upward else hi
        if self._log_wealth(edge, upward) < threshold:
            return edge
        for _ in range(45):
            mid = (lo + hi) / 2.0
            rejected = self._log_wealth(mid, upward) >= threshold
            if rejected == upward:
                lo = mid
            else:
                hi = mid
        # Round outwards by returning the outside of the final bracket.
        return lo if upward else hi

    def interval(self, confidence: float = 0.95) -> tuple[float | None, float | None]:
        """Two-sided anytime-valid Elo confidence interval, with open ends as None.

        At an exhaustive sweep the exact score is 0 or 1, corresponding to
        infinite Elo. Both endpoints are None in that case. The caller can
        distinguish it from a fully open interval using the census and score.
        """
        if not 0.0 < confidence < 1.0:
            raise ValueError("confidence must be in (0, 1)")
        if self.pairs == self._population_size:
            exact = self.elo_estimate
            return exact, exact
        lo = self._total / self._population_size
        hi = (self._total + self._population_size - self.pairs) / self._population_size
        threshold = math.log(2.0) - math.log1p(-confidence)
        lower = self._bound(lo, hi, threshold, upward=True)
        upper = self._bound(lo, hi, threshold, upward=False)
        if lower > upper:
            # Both directions can reject the entire remaining feasible range.
            # In that case report the wider deterministic interval.
            lower, upper = lo, hi
        return _elo(lower), _elo(upper)


class SequentialTest(_PairHistory):
    """Stop on evidence against a score at or below elo0 or at or above elo1.

    Rejecting the first claim gives "gain" (false gain risk at most alpha
    when the pool's true Elo <= elo0). Rejecting the second gives "no gain"
    (false no-gain risk at most beta when true Elo >= elo1). Either verdict
    can occur between the hypotheses. If both cross together, the test
    reports "gain". The verdict is "inconclusive" if neither crosses
    by max_pairs.
    """

    def __init__(
        self,
        elo0: float,
        elo1: float,
        alpha: float,
        beta: float,
        max_pairs: int,
        population_size: int,
    ) -> None:
        if not 0 < alpha < 1 or not 0 < beta < 1:
            raise ValueError("alpha and beta must be in (0, 1)")
        if not isinstance(max_pairs, int) or not isinstance(population_size, int):
            raise ValueError("max_pairs and population_size must be integers")
        if not 1 <= max_pairs <= population_size:
            raise ValueError("require 1 <= max_pairs <= population_size")
        super().__init__(elo0, elo1, population_size)
        self._log_gain_threshold = -math.log(alpha)
        self._log_no_gain_threshold = -math.log(beta)
        self._max_pairs = max_pairs
        self._log_gain = self._log_no_gain = 0.0
        self._verdict = "continue"

    @property
    def verdict(self) -> str:
        return self._verdict

    def update(self, pair_score: float) -> str:
        """Consume one pair in sampling order and return the current verdict."""
        if self._verdict != "continue":
            raise RuntimeError("the sequential test has already stopped")
        if not 0.0 <= pair_score <= 1.0:
            raise ValueError("pair_score must be in [0, 1]")

        remaining = self._population_size - self.pairs
        expected0 = self._conditional_mean(self._score0, self._total, remaining)
        expected1 = self._conditional_mean(self._score1, self._total, remaining)
        upward_bet, downward_bet = self._bets()
        self._log_gain += _log_factor(pair_score, expected0, upward_bet)
        self._log_no_gain += _log_factor(1.0 - pair_score, 1.0 - expected1, downward_bet)
        self._record(pair_score, upward_bet, downward_bet)

        # Bound the missing scores by [0, 1] to reject impossible nulls,
        # including at a full census. Allow for roundoff near the boundary.
        tolerance = 1e-12 * self._population_size
        if self._total - self._score0 * self._population_size > tolerance:
            self._log_gain = math.inf
        if self._score1 * self._population_size - self._total - (remaining - 1) > tolerance:
            self._log_no_gain = math.inf

        if self._log_gain >= self._log_gain_threshold:
            self._verdict = "gain"
        elif self._log_no_gain >= self._log_no_gain_threshold:
            self._verdict = "no gain"
        elif self.pairs == self._max_pairs:
            self._verdict = "inconclusive"
        return self._verdict


def fixed_pair_interval(
    pair_scores: Iterable[float],
    population_size: int,
    confidence: float = 0.95,
    *,
    elo0: float = 0.0,
    elo1: float = 20.0,
) -> tuple[float | None, float | None]:
    """Evaluate the anytime-valid Elo interval after a fixed sample of pairs.

    Supply the pair scores in sampling order, from a uniform random permutation
    of the opening pool. The only size bound is the pool itself. The Elo settings
    tune the bets and must be fixed before sampling. Their defaults match the
    existing fixed-pair runner. To reproduce a sequential interval, pass the
    same Elo settings and confidence as that test. Open ends are represented
    by None, including both endpoints at a unanimous census.
    """
    if not isinstance(population_size, int) or population_size < 1:
        raise ValueError("population_size must be a positive integer")
    history = _PairHistory(elo0, elo1, population_size)
    for score in pair_scores:
        if history.pairs == population_size:
            raise ValueError("pair_scores cannot exceed population_size")
        if not 0.0 <= score <= 1.0:
            raise ValueError("pair_score must be in [0, 1]")
        history._record(score, *history._bets())
    return history.interval(confidence)
