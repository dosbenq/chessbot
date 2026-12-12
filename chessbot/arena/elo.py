"""Elo maths: pairwise differences, joint ladder fits and honest error bars.

Everything here is plain Python (no numpy/scipy) so it can be read top to
bottom. Ratings are *relative to the ladder they were measured on*; they are
not Lichess or FIDE ratings.

Conventions
-----------
* A game scores 1 for a win, 0.5 for a draw, 0 for a loss.
* The logistic Elo model: expected score of A against B is
  ``1 / (1 + 10 ** (-(rA - rB) / 400))``.
* Pairwise point estimates and finite confidence endpoints are never artificially
  clamped to +-``ELO_CAP`` (800). A 100% or 0% score means the point estimate
  and the unmeasured tail are infinite; we never print or store ``inf``, we
  store ``None`` (``null`` in JSON) and report an open bound instead (see
  ``EloEstimate.bound``).
"""

from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass

#: Two-sided 95% normal quantile.
Z95 = 1.959963984540054
#: One-sided 2.5% tail used for exact sweep bounds (two-sided 95%).
_TAIL = 0.025
#: Cap used for bounded stand-in ratings in ``fit_ladder`` (never used to clamp
#: finite pairwise estimates or measured interval endpoints).
ELO_CAP = 800.0
_K = math.log(10.0) / 400.0  # converts Elo units to the natural-log odds scale


def _to_elo_or_none(score: float) -> float | None:
    """Convert an expected score in (0, 1) to Elo, or ``None`` at 0 / 1."""
    if score <= 0.0 or score >= 1.0:
        return None
    return 400.0 * math.log10(score / (1.0 - score))


def format_interval_bounds(low: float | None, high: float | None) -> str:
    """Format an Elo interval, showing unmeasured ends as open (``-inf`` / ``+inf``)."""
    lo = "-inf" if low is None else f"{low:+.0f}"
    hi = "+inf" if high is None else f"{high:+.0f}"
    left = "(" if low is None else "["
    right = ")" if high is None else "]"
    return f"{left}{lo}, {hi}{right}"


def score_to_elo(score: float) -> float:
    """Convert an expected score in [0, 1] to an Elo difference.

    0 and 1 would be -inf/+inf, so only those endpoints are clamped to +-``ELO_CAP``.
    """
    if score <= 0.0:
        return -ELO_CAP
    if score >= 1.0:
        return ELO_CAP
    return 400.0 * math.log10(score / (1.0 - score))


def elo_to_score(elo: float) -> float:
    """Expected score of a player who is ``elo`` points stronger."""
    return 1.0 / (1.0 + 10.0 ** (-elo / 400.0))


@dataclass(frozen=True)
class EloEstimate:
    """Elo difference of A over B with a 95% interval.

    ``bound`` is ``None`` when both endpoints are measured. It is ``">"`` for a
    100% score (upper end unmeasured / open: ``elo is None, high is None``),
    ``"<"`` for a 0% score (lower end unmeasured / open: ``elo is None, low is
    None``), and ``"?"`` when no games were played (both ends open).
    """

    elo: float | None
    low: float | None
    high: float | None
    score: float
    games: int
    wins: int
    draws: int
    losses: int
    bound: str | None = None
    openings: int | None = None

    def format(self) -> str:
        """Human text: ``+191``, ``> +340``, ``< -340``, or ``undetermined``."""
        if self.bound == "?":
            return "undetermined"
        if self.bound == ">":
            assert self.low is not None
            return f"> {self.low:+.0f}"
        if self.bound == "<":
            assert self.high is not None
            return f"< {self.high:+.0f}"
        assert self.elo is not None
        return f"{self.elo:+.0f}"

    def format_interval(self) -> str:
        """Human interval; unmeasured ends are shown as open (``+inf`` / ``-inf``)."""
        return format_interval_bounds(self.low, self.high)

    def to_dict(self) -> dict:
        out = {
            "elo": None if self.elo is None else round(self.elo, 1),
            "low": None if self.low is None else round(self.low, 1),
            "high": None if self.high is None else round(self.high, 1),
            "bound": self.bound,
            "score": round(self.score, 4),
            "games": self.games,
            "wins": self.wins,
            "draws": self.draws,
            "losses": self.losses,
        }
        if self.openings is not None:
            out["openings"] = self.openings
        return out


def _wilson_elo(
    mean_score: float,
    ss: float,
    units: int,
    games: int,
    wins: int,
    draws: int,
    losses: int,
    openings: int | None = None,
) -> EloEstimate:
    """Empirical-variance effective-sample-size Wilson 95% interval mapped to Elo.

    Method and properties:
    * Separates the observed ``mean_score`` from its sampling uncertainty over
      ``units`` independent units (openings when paired, games when unpaired).
    * For 100% and 0% sweeps, uses the exact one-sided 2.5% binomial limit
      ``0.025 ** (1 / units)`` (and its mirror) and leaves the unmeasured tail
      open (``None`` in Elo and JSON, ``+inf`` / ``-inf`` in text).
    * In the interior (``0 < mean_score < 1``), estimates the variance of the
      mean from observed deviations ``ss`` with a vanishing ``0.5 * vb`` floor
      (``var_mean = (ss + 0.5 * vb) / (units * (units - 1))``) so all-draw
      records stay non-degenerate without over-widening draw-heavy matches, then
      computes a normal-approximation Wilson interval at ``n_eff = vb / var_mean``.
    * Enforces a monotone envelope ``sw_lo * mean_score ** (1 / units)`` (and
      mirror) near the boundaries so no near-sweep can claim a stronger bound
      than a full sweep.
    * Coverage is approximate and oscillates slightly with discrete ``units``;
      intervals from only a handful of openings are indicative rather than
      exact.
    """
    sw_lo = _TAIL ** (1.0 / units)
    if mean_score <= 0.0:
        p_low, p_high = 0.0, 1.0 - sw_lo
    elif mean_score >= 1.0:
        p_low, p_high = sw_lo, 1.0
    else:
        vb = mean_score * (1.0 - mean_score)
        var_mean = (ss + 0.5 * vb) / (units * (units - 1)) if units > 1 else vb
        n_eff = max(1.0, vb / var_mean)
        z2 = Z95 * Z95
        denom = 1.0 + z2 / n_eff
        center = (mean_score + z2 / (2.0 * n_eff)) / denom
        half = Z95 * math.sqrt(vb / n_eff + z2 / (4.0 * n_eff * n_eff)) / denom
        p_low = max(0.0, center - half)
        p_high = min(1.0, center + half)
        p_low = min(p_low, sw_lo * (mean_score ** (1.0 / units)))
        p_high = max(p_high, 1.0 - sw_lo * ((1.0 - mean_score) ** (1.0 / units)))

    elo = _to_elo_or_none(mean_score)
    low = _to_elo_or_none(p_low)
    high = _to_elo_or_none(p_high)
    bound: str | None = None
    if high is None and low is not None:
        bound = ">"
    elif low is None and high is not None:
        bound = "<"
    elif low is None and high is None:
        bound = "?"
    return EloEstimate(elo, low, high, mean_score, games, wins, draws, losses, bound, openings)


def elo_difference(wins: int, draws: int, losses: int) -> EloEstimate:
    """Elo of A over B from direct W/D/L counts, with a 95% interval.

    Assumptions: for callers without opening-pairing information, each game is
    treated as an independent unit in ``{0, 0.5, 1}``. When both colours of
    each opening were played against deterministic opponents, prefer
    ``paired_elo_difference`` (used by ``MatchResult.elo`` and ladder pairs) so
    correlated games from the same opening are not treated as independent.
    """
    if min(wins, draws, losses) < 0:
        raise ValueError("wins, draws and losses must be non-negative")
    n = wins + draws + losses
    if n == 0:
        return EloEstimate(None, None, None, 0.5, 0, 0, 0, 0, "?")
    score = (wins + 0.5 * draws) / n
    ss = wins * (1.0 - score) ** 2 + draws * (0.5 - score) ** 2 + losses * score**2
    return _wilson_elo(score, ss, n, n, wins, draws, losses)


def paired_elo_difference(
    pair_scores: Sequence[float],
    wins: int | None = None,
    draws: int | None = None,
    losses: int | None = None,
) -> EloEstimate:
    """Elo of A over B using each opening pair as one independent unit.

    ``pair_scores`` holds one mean score in ``[0, 1]`` per opening (typically in
    ``{0, 1/4, 1/2, 3/4, 1}`` from playing White and Black on that opening).
    Actual ``wins``/``draws``/``losses`` and ``games`` are preserved when
    supplied; ``openings`` records ``len(pair_scores)``.

    Assumptions: openings are independent draws from the opening distribution,
    while the two reversed-colour games within one opening are combined into a
    single bounded pair score before estimating uncertainty.
    """
    if (wins is None) != (draws is None) or (draws is None) != (losses is None):
        raise ValueError("wins, draws and losses must all be provided or all omitted")
    m = len(pair_scores)
    if wins is not None:
        assert draws is not None and losses is not None
        if min(wins, draws, losses) < 0:
            raise ValueError("wins, draws and losses must be non-negative")
        games = wins + draws + losses
        w, d, l = wins, draws, losses
    else:
        games = 2 * m
        w = d = l = 0
    if m == 0:
        if games != 0:
            raise ValueError("cannot have games with zero openings")
        return EloEstimate(None, None, None, 0.5, 0, 0, 0, 0, "?", openings=0)
    for s in pair_scores:
        if not 0.0 <= s <= 1.0:
            raise ValueError(f"opening pair score {s!r} must be in [0, 1]")
    mean_pair = sum(pair_scores) / m
    if wins is not None:
        if games == 0 or games % m != 0:
            raise ValueError(f"total games ({games}) must be a positive multiple of openings ({m})")
        observed_score = (w + 0.5 * d) / games
        if abs(observed_score - mean_pair) > 1e-12:
            raise ValueError(
                f"W/D/L score ({observed_score:.6f}) contradicts opening pair mean ({mean_pair:.6f})"
            )
    else:
        observed_score = mean_pair
    ss = sum((s - mean_pair) ** 2 for s in pair_scores)
    return _wilson_elo(observed_score, ss, m, games, w, d, l, openings=m)


# --------------------------------------------------------------------------
# Joint ladder fit
# --------------------------------------------------------------------------


@dataclass(frozen=True)
class LadderRating:
    """One player's fitted rating. ``low``/``high`` are ``None`` when no
    honest interval exists (see ``fit_ladder``)."""

    name: str
    rating: float
    low: float | None
    high: float | None
    bound: str | None  # None, ">", "<" or "?" (open in both directions)
    score: float
    games: int

    def format(self) -> str:
        if self.bound == "?":
            return "undetermined"
        if self.bound in (">", "<"):
            return f"{self.bound} {self.rating:+.0f}"
        return f"{self.rating:+.0f}"

    def format_interval(self) -> str:
        if self.low is None or self.high is None:
            return "n/a"
        if self.low == self.high:
            return "anchor"
        return f"[{self.low:+.0f}, {self.high:+.0f}]"

    def to_dict(self) -> dict:
        return {
            "name": self.name,
            "rating": round(self.rating, 1),
            "low": None if self.low is None else round(self.low, 1),
            "high": None if self.high is None else round(self.high, 1),
            "bound": self.bound,
            "score": round(self.score, 4),
            "games": self.games,
        }


def _invert(matrix: list[list[float]]) -> list[list[float]] | None:
    """Invert a small square matrix by Gauss-Jordan; ``None`` if singular."""
    size = len(matrix)
    aug = [row[:] + [1.0 if i == j else 0.0 for j in range(size)] for i, row in enumerate(matrix)]
    for col in range(size):
        pivot = max(range(col, size), key=lambda r: abs(aug[r][col]))
        if abs(aug[pivot][col]) < 1e-12:
            return None
        aug[col], aug[pivot] = aug[pivot], aug[col]
        scale = aug[col][col]
        aug[col] = [x / scale for x in aug[col]]
        for r in range(size):
            if r != col and aug[r][col] != 0.0:
                factor = aug[r][col]
                aug[r] = [x - factor * y for x, y in zip(aug[r], aug[col])]
    return [row[size:] for row in aug]


def _mm_fit(games: list[list[float]], points: list[list[float]], prior: float) -> list[float]:
    """Maximum-likelihood ratings (Elo, mean zero) by the Zermelo/MM iteration.

    ``gamma_i`` is ``10 ** (rating_i / 400)``; the model says player i beats j
    with probability ``gamma_i / (gamma_i + gamma_j)``. The update
    ``gamma_i <- W_i / sum_j n_ij / (gamma_i + gamma_j)`` increases the
    likelihood every step and converges when the result graph is strongly
    connected. ``prior`` adds that many virtual drawn games between every pair
    (only used when the plain fit does not exist).
    """
    m = len(games)
    n = [[games[i][j] + (prior if i != j else 0.0) for j in range(m)] for i in range(m)]
    pts = [[points[i][j] + (prior / 2 if i != j else 0.0) for j in range(m)] for i in range(m)]
    total = [sum(row) for row in pts]
    gamma = [1.0] * m
    for _ in range(50000):
        new = []
        for i in range(m):
            denom = sum(n[i][j] / (gamma[i] + gamma[j]) for j in range(m) if j != i and n[i][j] > 0)
            new.append(total[i] / denom)
        mean_log = sum(math.log(x) for x in new) / m
        new = [x / math.exp(mean_log) for x in new]
        delta = max(abs(math.log(a / b)) for a, b in zip(new, gamma))
        gamma = new
        if delta < 1e-11:
            break
    return [400.0 * math.log10(g) for g in gamma]


def fit_ladder(
    results: Mapping[tuple[str, str], tuple[int, int, int]],
    anchor: str,
    players: Sequence[str] | None = None,
) -> list[LadderRating]:
    """Fit all players jointly and anchor ``anchor`` at exactly 0.

    ``results[(a, b)] = (wins, draws, losses)`` from a's point of view. Several
    entries for the same pair are added together.

    Why joint: fitting each pair separately ignores that A-vs-B, B-vs-C and
    A-vs-C results must agree on one scale. The joint fit uses every game to
    place every player (a Bradley-Terry model, draws counting half).

    Intervals come from the inverse Fisher information of the fit with the
    anchor held fixed, so every interval is "relative to the anchor". It treats
    each game as a coin flip with the fitted probability, which ignores that
    draws make real outcomes less variable: intervals are therefore slightly
    *wider* than necessary, never narrower.

    When does a rating exist? Say "i reaches j" if i scored something against
    j, directly or through a chain of opponents. Player i's rating relative to
    the anchor is finite exactly when each reaches the other. Everyone in the
    anchor's mutually-reaching group gets an exact rating and interval, fitted
    on the games inside the group (games against a player outside it are 100%
    one way and carry no finite information about the group). This stays true
    when one player sweeps the field: the others are still measured properly.

    A player outside the group is only bounded: ``">"`` if it reaches the anchor
    but not vice versa (stronger than any finite figure), ``"<"`` for the
    reverse, ``"?"`` if neither reaches the other. Its number is a stand-in
    from a refit with a tiny virtual-draw prior (capped at +-800) and has no
    interval; read the bound, not the number. A finite rating is never clamped.
    """
    names: list[str] = list(players) if players is not None else []
    for a, b in results:
        for name in (a, b):
            if name not in names:
                names.append(name)
    if anchor not in names:
        raise ValueError(f"anchor {anchor!r} is not one of the players")
    m = len(names)
    index = {name: i for i, name in enumerate(names)}
    games = [[0.0] * m for _ in range(m)]
    points = [[0.0] * m for _ in range(m)]
    for (a, b), (w, d, l) in results.items():
        if a == b:
            raise ValueError("a player cannot play itself")
        if min(w, d, l) < 0:
            raise ValueError("negative result count")
        i, j = index[a], index[b]
        g = w + d + l
        games[i][j] += g
        games[j][i] += g
        points[i][j] += w + 0.5 * d
        points[j][i] += l + 0.5 * d

    # reach[i][j]: i scored something against j, directly or through a chain.
    reach = [[i == j or points[i][j] > 0 for j in range(m)] for i in range(m)]
    for k in range(m):
        for i in range(m):
            if reach[i][k]:
                for j in range(m):
                    if reach[k][j]:
                        reach[i][j] = True
    a = index[anchor]
    group = [i for i in range(m) if reach[i][a] and reach[a][i]]  # includes the anchor
    in_group = set(group)

    # Exact fit inside the anchor's group (no prior, so nothing is invented).
    sub_games = [[games[i][j] for j in group] for i in group]
    sub_points = [[points[i][j] for j in group] for i in group]
    sub = _mm_fit(sub_games, sub_points, 0.0) if len(group) > 1 else [0.0]
    pos = {i: k for k, i in enumerate(group)}
    exact = {i: sub[pos[i]] - sub[pos[a]] for i in group}
    cov: dict[int, float] = {}
    if len(group) > 1:
        # Information matrix of the log-likelihood (Elo units), anchor row/col removed.
        size = len(group)
        info = [[0.0] * size for _ in range(size)]
        for x in range(size):
            for y in range(x + 1, size):
                if sub_games[x][y] > 0:
                    p = elo_to_score(sub[x] - sub[y])
                    w = sub_games[x][y] * p * (1 - p) * _K * _K
                    info[x][x] += w
                    info[y][y] += w
                    info[x][y] -= w
                    info[y][x] -= w
        keep = [x for x in range(size) if x != pos[a]]
        inverse = _invert([[info[x][y] for y in keep] for x in keep])
        if inverse is not None:
            cov = {group[x]: inverse[k][k] for k, x in enumerate(keep)}

    standin: list[float] = []
    if len(group) < m:
        fitted = _mm_fit(games, points, 0.1)
        standin = [r - fitted[a] for r in fitted]

    out: list[LadderRating] = []
    for name in names:
        i = index[name]
        n_games = int(sum(games[i]))
        score = sum(points[i]) / n_games if n_games else 0.5
        if i in in_group:
            low = high = None
            if i == a:
                low = high = 0.0
            elif i in cov:
                half = Z95 * math.sqrt(max(cov[i], 0.0))
                low, high = exact[i] - half, exact[i] + half
            out.append(LadderRating(name, exact[i], low, high, None, score, n_games))
            continue
        up, down = reach[i][a], reach[a][i]
        bound = ">" if up and not down else "<" if down and not up else "?"
        rating = max(-ELO_CAP, min(ELO_CAP, standin[i]))
        out.append(LadderRating(name, rating, None, None, bound, score, n_games))
    return out
