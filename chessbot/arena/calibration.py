"""External-engine calibration from colour-reversed opening pairs.

The opponent's level is an experimental label under these match conditions,
not a FIDE, Lichess, or absolute rating. Each level is reported separately;
only levels with the same subject and opponent configuration may be combined.
"""

from __future__ import annotations

import json
import math
import random
import re
import statistics
from collections.abc import Sequence

from .match import MatchResult


def _elo(score: float) -> float | None:
    if not 0 < score < 1:
        return None  # An open Elo endpoint must not become a finite cap.
    return round(400 * math.log10(score / (1 - score)), 1)


def _interval(scores: Sequence[float]) -> tuple[float, float, float]:
    if not scores:
        raise ValueError("at least one opening pair is required")
    mean = statistics.mean(scores)
    if len(scores) == 1 or statistics.pvariance(scores) == 0:
        # A constant sample cannot justify a zero-width interval.
        half = math.sqrt(math.log(40) / (2 * len(scores)))
    else:
        df = len(scores) - 1
        # Cornish-Fisher approximation to Student's 97.5% quantile.
        z = 1.959963984540054
        t = z + (z**3 + z) / (4 * df) + (5*z**5 + 16*z**3 + 3*z) / (96 * df * df)
        half = t * statistics.stdev(scores) / math.sqrt(len(scores))
    return mean, max(0.0, mean - half), min(1.0, mean + half)


def _public_spec(spec: str) -> str:
    """Avoid writing a machine-specific executable path into a public result."""
    if not spec.startswith("uci:"):
        raise ValueError("calibration requires two uci: player specs")
    command, sep, options = spec[4:].partition("@")
    # A command with shell arguments can contain a path in any argument. The
    # match itself accepts it, but public summaries require a portable label.
    if "/" in command or "\\" in command:
        raise ValueError("UCI commands in calibration reports must be bare executable names")
    return spec if sep else f"uci:{command}"


def _profile(spec: str) -> str:
    return re.sub(r"@UCI_Elo=[^@]+", "", spec)


def calibration_report(
    match: MatchResult, *, a_spec: str, b_spec: str,
    opponent_scale: str, opponent_level: int | None = None,
    opponent_version: str | None = None, metadata: dict | None = None,
) -> dict:
    """Summarise one completed ``play_match`` result, with pair-aware uncertainty.

    ``match.a`` is the subject. ``opponent_scale`` names the exact scale being
    measured (for example ``Stockfish 19 UCI_Elo``); it is never silently
    combined with another scale. A forfeit invalidates calibration.
    """
    a_spec, b_spec = _public_spec(a_spec), _public_spec(b_spec)
    if not opponent_scale.strip():
        raise ValueError("opponent_scale is required")
    if opponent_level is not None and (type(opponent_level) is not int or opponent_level < 0):
        raise ValueError("opponent_level must be a non-negative integer")
    if len(match.games) < 2 or len(match.games) % 2:
        raise ValueError("a match needs complete colour-reversed opening pairs")
    if any(g.offender is not None for g in match.games):
        raise ValueError("a calibration match contains a forfeit")
    pairs = []
    for first, second in zip(match.games[::2], match.games[1::2], strict=True):
        if (first.opening != second.opening or first.opening_index != second.opening_index
                or first.white != match.a or second.black != match.a
                or first.black != match.b or second.white != match.b):
            raise ValueError("match games are not aligned colour-reversed opening pairs")
        pairs.append({"opening_index": first.opening_index, "opening": list(first.opening),
                      "score": (first.score_for(match.a) + second.score_for(match.a)) / 2})
    scores = [pair["score"] for pair in pairs]
    mean, low, high = _interval(scores)
    wins, draws, losses = match.record()
    if wins + draws + losses != len(match.games):
        raise ValueError("match record is incomplete")
    report = {
        "schema": 1,
        "note": "Opponent-scale estimate under these node limits; not a FIDE or Lichess rating.",
        "subject_spec": a_spec, "opponent_spec": b_spec,
        "opponent_profile": _profile(b_spec), "opponent_scale": opponent_scale,
        "opponent_level": opponent_level, "opponent_version": opponent_version,
        "subject_name": match.a, "opponent_name": match.b,
        "games": len(match.games), "opening_pairs": len(pairs), "max_plies": match.max_plies,
        "record": {"wins": wins, "draws": draws, "losses": losses},
        "score_95": {"estimate": round(mean, 4), "low": round(low, 4), "high": round(high, 4),
                     "method": "opening-pair t interval, Hoeffding for zero variance"},
        "elo_offset_95": {"estimate": _elo(mean), "low": _elo(low), "high": _elo(high)},
        "opening_scores": pairs,
        "metadata": metadata or {},
    }
    report["rating_on_opponent_scale_95"] = (
        None if opponent_level is None else
        {key: None if value is None else round(opponent_level + value, 1)
         for key, value in report["elo_offset_95"].items()}
    )
    json.dumps(report, allow_nan=False)
    return report


def _crossing(points: Sequence[tuple[int, float]]) -> float | None:
    """Linear interpolation only inside an observed 50% bracket."""
    for (x0, y0), (x1, y1) in zip(points, points[1:]):
        if y0 == 0.5:
            return float(x0)
        if y1 == 0.5:
            return float(x1)
        if (y0 - 0.5) * (y1 - 0.5) < 0:
            return x0 + (x1 - x0) * (0.5 - y0) / (y1 - y0)
    return None


def summarize_scale(reports: Sequence[dict], *, bootstrap_samples: int = 2000) -> dict:
    """Bracket and estimate the 50% crossing on one opponent scale.

    Bootstrap weights are shared by matching opening IDs across levels, so
    nested same-seed samples retain their pairing. Unbracketed resamples make
    interval endpoints open rather than disappearing from the uncertainty.
    """
    if not reports or bootstrap_samples < 1:
        raise ValueError("need reports and at least one bootstrap sample")
    first = reports[0]
    identity = (first["subject_spec"], first["opponent_profile"], first["opponent_scale"],
                first["opponent_version"], first["max_plies"])
    levels = set()
    for report in reports:
        other = (report["subject_spec"], report["opponent_profile"], report["opponent_scale"],
                 report["opponent_version"], report["max_plies"])
        if other != identity:
            raise ValueError("reports have different subjects, opponent configurations, or scales")
        level = report["opponent_level"]
        if level is None or level in levels:
            raise ValueError("each report needs a unique opponent level")
        levels.add(level)
    ordered = sorted(reports, key=lambda r: r["opponent_level"])
    points = [(r["opponent_level"], r["score_95"]["estimate"]) for r in ordered]
    crossing = _crossing(points)
    beaten = [level for level, score in points if score > 0.5]
    lost = [level for level, score in points if score < 0.5]
    # Opening index identifies the arena's common selected opening at seed 0;
    # include the moves to guard against aligning different seeds by accident.
    ids = [[(p["opening_index"], tuple(p["opening"])) for p in r["opening_scores"]] for r in ordered]
    rng = random.Random(0)
    samples: list[float] = []
    open_low = open_high = 0
    for _ in range(bootstrap_samples):
        weights = {key: rng.expovariate(1) for keys in ids for key in keys}
        draw = []
        for report, keys in zip(ordered, ids, strict=True):
            pairs = report["opening_scores"]
            total = sum(weights[key] for key in keys)
            score = sum(weights[key] * pair["score"] for key, pair in zip(keys, pairs, strict=True)) / total
            draw.append((report["opponent_level"], score))
        value = _crossing(draw)
        if value is None:
            if all(score > 0.5 for _, score in draw):
                open_high += 1
            elif all(score < 0.5 for _, score in draw):
                open_low += 1
            else:
                # Non-monotone samples with no adjacent crossing are still
                # excluded from the numeric quantile, but disclosed below.
                open_low += 1
                open_high += 1
        else:
            samples.append(value)
    samples.sort()
    low = None if open_low / bootstrap_samples >= 0.025 or not samples else round(samples[max(0, int(0.025 * len(samples)) - 1)], 1)
    high = None if open_high / bootstrap_samples >= 0.025 or not samples else round(samples[min(len(samples)-1, int(0.975 * len(samples)))], 1)
    return {
        "schema": 1, "opponent_scale": first["opponent_scale"],
        "opponent_version": first["opponent_version"],
        "subject_spec": first["subject_spec"], "opponent_profile": first["opponent_profile"],
        "levels": [{"level": x, "games": r["games"], "score_95": r["score_95"],
                    "rating_on_opponent_scale_95": r["rating_on_opponent_scale_95"]}
                   for (x, _), r in zip(points, ordered, strict=True)],
        "strongest_level_beaten": max(beaten) if beaten else None,
        "weakest_level_lost_to": min(lost) if lost else None,
        "crossing_50_95": {"estimate": None if crossing is None else round(crossing, 1),
                           "low": low, "high": high,
                           "method": "opening-aligned weighted bootstrap, linear interpolation",
                           "samples": bootstrap_samples,
                           "unbracketed_low": open_low, "unbracketed_high": open_high},
    }
