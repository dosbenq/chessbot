"""External-engine calibration from colour-reversed opening pairs.

The opponent's level is an experimental label under these match conditions,
not a FIDE, Lichess, or absolute rating. Each level is reported separately;
only levels with the same subject and opponent configuration may be combined.
"""

from __future__ import annotations

import json
import math
import os
import random
import re
import statistics
import time
from collections.abc import Sequence

import chess
import chess.engine

from .match import MatchResult
from .openings import select_openings
from .references import UciPlayer
from .spec import build_player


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


def public_spec(spec: str) -> str:
    """Avoid writing a machine-specific executable path into a public result."""
    if not spec.startswith("uci:"):
        raise ValueError("calibration requires two uci: player specs")
    keys = [setting.partition("=")[0].casefold() for setting in spec.split("@")[1:]]
    if len(set(keys)) != len(keys):
        raise ValueError("duplicate UCI option or limit")
    player = build_player(spec)
    if not isinstance(player, UciPlayer) or player.limit.nodes is None or player.limit.depth is not None:
        raise ValueError("calibration requires an explicit node limit for each player")
    # The arena already sanitizes executable, options and quoted paths.
    return player.name


def validate_level(spec: str, level: int | None) -> None:
    """Reject a mislabelled Stockfish setting before starting a long match."""
    if level is None:
        return
    if type(level) is not int or level < 0:
        raise ValueError("opponent_level must be a non-negative integer")
    options = dict(setting.casefold().split("=", 1) for setting in spec.split("@")[1:])
    if "uci_elo" in options:
        if options["uci_elo"] != str(level):
            raise ValueError("opponent_level disagrees with UCI_Elo in opponent_spec")
        if options.get("uci_limitstrength") != "true":
            raise ValueError("UCI_Elo calibration requires UCI_LimitStrength=true")


def _profile(spec: str) -> str:
    return re.sub(r"@UCI_Elo=[^@]+", "", spec, flags=re.IGNORECASE)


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
    a_spec, b_spec = public_spec(a_spec), public_spec(b_spec)
    if not opponent_scale.strip():
        raise ValueError("opponent_scale is required")
    validate_level(b_spec, opponent_level)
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
        "subject_name": a_spec, "opponent_name": b_spec,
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
    """Linear interpolation only for one descending 50% crossing."""
    crossings = set()
    for (x0, y0), (x1, y1) in zip(points, points[1:]):
        if y0 == y1 == 0.5 or y0 < y1 and y0 <= 0.5 <= y1:
            return None  # plateau or inverted crossing
        if y0 >= 0.5 >= y1:
            crossings.add(x0 + (x1 - x0) * (0.5 - y0) / (y1 - y0))
    return crossings.pop() if len(crossings) == 1 else None


def summarize_scale(reports: Sequence[dict], *, bootstrap_samples: int = 2000) -> dict:
    """Bracket and estimate the 50% crossing on one opponent scale.

    Bootstrap weights are shared by matching opening IDs across levels, so
    nested same-seed samples retain their pairing. Unbracketed resamples make
    interval endpoints open rather than disappearing from the uncertainty.
    """
    if len(reports) < 2 or bootstrap_samples < 1:
        raise ValueError("need at least two levels and one bootstrap sample")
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
    points = [(r["opponent_level"], statistics.mean(p["score"] for p in r["opening_scores"]))
              for r in ordered]
    crossing = _crossing(points)
    beaten = [level for level, score in points if score > 0.5]
    lost = [level for level, score in points if score < 0.5]
    # A line remains the same opening even if another seed changed its index.
    ids = [[tuple(p["opening"]) for p in r["opening_scores"]] for r in ordered]
    for report, keys in zip(ordered, ids, strict=True):
        if len(keys) != len(set(keys)) or not keys or len(keys) * 2 != report["games"]:
            raise ValueError("each level must have distinct and complete opening pairs")
    pool = sorted({key for keys in ids for key in keys})
    rng = random.Random(0)
    samples: list[float] = []
    open_low = open_high = ambiguous = 0
    for _ in range(bootstrap_samples):
        weights = {key: rng.expovariate(1) for key in pool}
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
                ambiguous += 1
        else:
            samples.append(value)
    samples.sort()
    # Keep out-of-range draws in the ranks. For ambiguous draws take the
    # conservative endpoint separately in each tail.
    def quantile(rank: int) -> float | None:
        return round(samples[rank], 1) if 0 <= rank < len(samples) else None

    tail = int(0.025 * bootstrap_samples)
    low = quantile(tail - open_low - ambiguous)
    high = quantile(bootstrap_samples - 1 - tail - open_low)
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
                           "samples": bootstrap_samples, "ambiguous": ambiguous,
                           "unbracketed_low": open_low, "unbracketed_high": open_high},
    }


def measure_speed(specs: Sequence[str], *, rounds: int = 8, positions: int = 8,
                  seed: int = 601) -> dict:
    """Interleave node-limited UCI searches to compare observed throughput.

    Each round resets the engines' game tokens, warms each on the start
    position at 5,000 nodes, then searches the same opening positions. The
    interleaving and JSON fields match the original exploratory measurement.
    Timings depend on machine load and are not playing-strength ratings.
    """
    if len(specs) < 2:
        raise ValueError("speed measurement needs at least two UCI specs")
    for label, value in (("rounds", rounds), ("positions", positions)):
        if type(value) is not int or value < 1:
            raise ValueError(f"{label} must be a positive integer")
    if type(seed) is not int:
        raise ValueError("seed must be an integer")
    safe_specs = [public_spec(spec) for spec in specs]
    if len(set(safe_specs)) != len(safe_specs):
        raise ValueError("speed measurement needs distinct player specs")
    boards = []
    for line in select_openings(positions, seed):
        board = chess.Board()
        for move in line:
            board.push_uci(move)
        boards.append(board)
    players: list[UciPlayer] = []
    result = {"specs": safe_specs, "positions": positions, "seed": seed,
              "cpus": os.cpu_count(), "rounds": []}
    try:
        for spec in specs:
            player = build_player(spec)
            if not isinstance(player, UciPlayer):  # public_spec already checks
                raise ValueError("speed measurement requires UCI specs")
            players.append(player)
        engines = [player.start_engine() for player in players]
        names = []
        for engine in engines:
            name = engine.id.get("name")
            if not isinstance(name, str) or not name:
                raise ValueError("a UCI engine did not report an id name")
            names.append(name.replace("\\", "/").rsplit("/", 1)[-1])
        result["names"] = names
        for round_index in range(rounds):
            load = os.getloadavg()[0]
            elapsed = [0.0] * len(players)
            counts = [0] * len(players)
            # Fresh game token per round; retain each engine's hash within it.
            for player, engine in zip(players, engines, strict=True):
                player.new_game()
                engine.play(chess.Board(), chess.engine.Limit(nodes=5000), game=player._game_token)
            for board_index, board in enumerate(boards):
                for slot in range(len(players)):
                    index = (round_index + board_index + (slot if round_index % 2 == 0 else -slot)) % len(players)
                    player = players[index]
                    start = time.perf_counter()
                    answer = engines[index].play(board, player.limit, game=player._game_token,
                                                 info=chess.engine.INFO_BASIC)
                    elapsed[index] += time.perf_counter() - start
                    if answer.move not in board.legal_moves:
                        raise ValueError(f"{safe_specs[index]} returned an illegal move in speed measurement")
                    nodes = answer.info.get("nodes")
                    if type(nodes) is not int or nodes < 1:
                        raise ValueError(f"{safe_specs[index]} did not report a valid node count")
                    counts[index] += nodes
            nps = [round(count / seconds) for count, seconds in zip(counts, elapsed, strict=True)]
            if nps[0] < 1:
                raise ValueError(f"{safe_specs[0]} reported no measurable throughput")
            result["rounds"].append({"load": round(load, 2), "nodes": counts,
                                     "seconds": [round(seconds, 6) for seconds in elapsed], "nps": nps})
        result["ratios"] = []
        for index in range(len(players)):
            ratios = [row["nps"][index] / row["nps"][0] for row in result["rounds"]]
            result["ratios"].append({"median": statistics.median(ratios),
                                     "minimum": min(ratios), "maximum": max(ratios)})
        json.dumps(result, allow_nan=False)
        return result
    finally:
        for player in players:
            player.close()
