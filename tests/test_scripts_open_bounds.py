"""Experiment scripts must cope with open Elo bounds (``None`` / JSON ``null``), issue #158.

A sweep or a 0% score has an unmeasured end (``chessbot.arena.elo``). The four experiment
scripts used to do arithmetic and ``round`` on those values and raised ``TypeError``.
Ordinary (measured) output must be byte-identical to what the inline formats produced.
"""

from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path

import pytest

from chessbot.arena.match import GameResult, MatchResult

ROOT = Path(__file__).resolve().parents[1]


def _load(name: str, rel: str):
    spec = importlib.util.spec_from_file_location(name, ROOT / rel)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


NET = _load("run_network_experiment_open_bounds", "scripts/run_network_experiment.py")
NNM = _load("run_nn_match_open_bounds", "scripts/run_nn_match.py")
SRCH = _load("run_search_experiment_open_bounds", "scripts/run_search_experiment.py")
MOP = _load("run_mopup_experiment_open_bounds", "scripts/run_mopup_experiment.py")

A, B = "A", "B"


def _games(results_a: list[tuple[float, float]]) -> list[GameResult]:
    """Two colour-swapped games per opening; ``results_a[i]`` are A's scores as white, as black."""

    def result(score: float, a_is_white: bool) -> str:
        if score == 0.5:
            return "1/2-1/2"
        return "1-0" if (score == 1.0) == a_is_white else "0-1"

    games = []
    for i, (as_white, as_black) in enumerate(results_a):
        games.append(GameResult(A, B, result(as_white, True), "checkmate", None, "", i, (), ()))
        games.append(GameResult(B, A, result(as_black, False), "checkmate", None, "", i, (), ()))
    return games


SWEEP = [(1.0, 1.0), (1.0, 1.0)]
ZERO = [(0.0, 0.0), (0.0, 0.0)]
ORDINARY = [(1.0, 0.0), (0.5, 1.0), (1.0, 0.5), (0.0, 1.0)]
CASES = {"sweep": SWEEP, "zero": ZERO}


def _match(results) -> MatchResult:
    return MatchResult(A, B, tuple(_games(results)), 200)


def _strict_json(obj) -> dict:
    """Round-trip through JSON that refuses NaN and Infinity."""
    text = json.dumps(obj, allow_nan=False)
    return json.loads(text, parse_constant=lambda c: pytest.fail(f"non-finite constant {c}"))


# ---------------------------------------------------------------- run_network_experiment / run_nn_match
@pytest.mark.parametrize("mod", [NET, NNM], ids=["network", "nn_match"])
@pytest.mark.parametrize("case", CASES)
def test_describe_handles_open_bounds(mod, case):
    info = mod.describe(_match(CASES[case]), A, B)
    _strict_json(info)
    arena = info["arena_elo"]
    assert arena["elo"] is None
    wider = info["wider_interval"]
    if case == "sweep":
        assert arena["high"] is None and wider["high"] is None and wider["low"] is not None
    else:
        assert arena["low"] is None and wider["low"] is None and wider["high"] is not None


@pytest.mark.parametrize("mod", [NET, NNM], ids=["network", "nn_match"])
@pytest.mark.parametrize("case", CASES)
def test_report_lines_and_verdict_handle_open_bounds(mod, case):
    info = mod.describe(_match(CASES[case]), A, B)
    text = mod._fmt_est(info["arena_elo"], "+.1f")
    assert "None" not in text and ("inf" in text)
    verdict = mod.verdict({"decide-n20000-x": info, "decide-n5000-x": info, "decide-x": info})
    assert isinstance(verdict, str)
    if case == "zero":
        assert verdict.startswith("does not ship")
    else:
        assert verdict == "ships" or "does not ship" in verdict


def test_nn_render_row_open_bounds():
    info = NNM.describe(_match(SWEEP), A, B)
    info.update({"forfeits": {A: {"illegal_moves": 0, "exceptions": 0}}, "wall_seconds": 1})
    row = NNM.render_row(info)
    assert "None" not in row and "+inf" in row


def test_network_and_nn_ordinary_output_is_unchanged():
    est = {"elo": 12.34, "low": -4.56, "high": 30.0}
    assert NET._fmt_est(est, "+.1f") == f"{est['elo']:+.1f} [{est['low']:+.1f}, {est['high']:+.1f}]"
    assert NNM._fmt_est(est, "+.0f") == f"{est['elo']:+.0f} [{est['low']:+.0f}, {est['high']:+.0f}]"
    info = NET.describe(_match(ORDINARY), A, B)
    arena, paired = info["arena_elo"], info["paired"]
    assert info["wider_interval"] == {
        "low": min(arena["low"], paired["low"]),
        "high": max(arena["high"], paired["high"]),
    }
    assert NET.verdict({"decide-x": info}) in ("ships",) or NET.verdict({"decide-x": info}).startswith("does not ship")


# ---------------------------------------------------------------- run_search_experiment
@pytest.mark.parametrize("case", CASES)
def test_search_run_match_handles_open_bounds(case, monkeypatch, tmp_path):
    monkeypatch.setattr(SRCH, "play_match", lambda *a, **k: _match(CASES[case]))
    monkeypatch.setattr(SRCH, "factory", lambda variant, nodes: variant)
    monkeypatch.setattr(SRCH, "write_pgn", lambda games, path: None)
    summary = SRCH.run_match("full", "selective", 100, 4, 1, 0, tmp_path)
    _strict_json(summary)
    stored = json.loads(next(tmp_path.glob("*.json")).read_text())
    assert stored["arena"]["elo"] is None
    ship = summary["ship_interval"]
    assert ship["which"] == "arena"  # an open end is the widest interval
    table = SRCH.markdown({"matches": {"deciding": summary}})
    assert "None" not in table and "inf" in table


@pytest.mark.parametrize("deciding_case,early_case", [("sweep", "zero"), ("zero", "sweep")])
def test_search_build_report_ship_rule_with_open_bounds(deciding_case, early_case, monkeypatch, tmp_path):
    out = tmp_path / "results"
    monkeypatch.setattr(SRCH, "REPO_RESULTS", tmp_path / "repo_results")
    monkeypatch.setattr(SRCH, "factory", lambda variant, nodes: variant)
    monkeypatch.setattr(SRCH, "write_pgn", lambda games, path: None)
    for case, nodes in ((deciding_case, 20_000), (early_case, 5_000)):
        monkeypatch.setattr(SRCH, "play_match", lambda *a, _c=case, **k: _match(CASES[_c]))
        SRCH.run_match("selective", "full", nodes, 4, 1, 0, out)
    summary = SRCH.build_report(out)
    _strict_json(summary)
    rule = summary["ship_rule"]
    assert rule["deciding_interval_entirely_above_zero"] is False  # 2 openings cannot show a gain
    assert rule["verdict"] == "no measurable change: do not ship"  # two openings never exclude zero
    assert "None" not in (tmp_path / "repo_results" / "summary.md").read_text()


def test_search_ordinary_output_is_unchanged():
    arena = {"elo": 12.3, "low": -4.5, "high": 30.0, "bound": None}
    paired = {"elo": 10.0, "low": -1.0, "high": 20.0}
    ship = SRCH.widest(arena, paired)
    assert ship == {"which": "arena", "low": -4.5, "high": 30.0}
    s = {"matches": {"deciding": {
        "a": "x", "b": "y", "nodes_per_move": 1, "a_wins": 1, "draws": 0, "a_losses": 0, "score": 0.5,
        "arena": arena, "paired": paired, "ship_interval": ship,
        "illegal_moves": {}, "exceptions": {},
    }}}
    assert "| +12 [-4, +30] | +10 [-1, +20] | [-4, +30] (arena) |" in SRCH.markdown(s)


# ---------------------------------------------------------------- run_mopup_experiment
@pytest.mark.parametrize("case", CASES)
def test_mopup_analyse_match_handles_open_bounds(case):
    m = MOP.analyse_match(_games(CASES[case]), A, B, 200)
    _strict_json(m)
    assert m["arena_elo"] is None
    lo, hi = m["arena_interval"]
    assert (hi is None) if case == "sweep" else (lo is None)
    # the paired t-interval is degenerate on a sweep: every value is an open bound, not +-2400
    assert m["paired"]["elo"] is None and m["paired"]["elo_interval"] == [None, None]
    row = MOP._fmt_match_elo(m)
    assert "None" not in row and "inf" in row


def test_mopup_paired_interval_open_end_is_none_not_a_stand_in():
    # Near-sweep: the upper end of the score interval passes 1, so its Elo is open, not +2400.
    games = _games([(1.0, 1.0)] * 7 + [(1.0, 0.5)])
    p = MOP.paired_interval(games, A)
    assert p["elo"] is not None and p["elo_interval"][1] is None
    assert p["elo_interval"][0] is not None and abs(p["elo_interval"][0]) < 800


def _conv(old_mated: int, new_mated: int) -> list[dict]:
    rows = []
    for e in ("KQ vs K", "KR vs K"):
        for d in ("edge", "random"):
            rows.append({"endgame": e, "defender": d, "evaluation": "classic", "depth": 2, "mated": old_mated, "positions": 10})
            rows.append({"endgame": e, "defender": d, "evaluation": "mopup", "depth": 2, "mated": new_mated, "positions": 10})
    return rows


@pytest.mark.parametrize("case", CASES)
def test_mopup_ship_verdict_handles_open_bounds(case):
    m = MOP.analyse_match(_games(CASES[case]), A, B, 200)
    verdict = MOP.ship_verdict(m, _conv(1, 9))
    # Sweep: the point estimate is open on the favourable side, so the second clause can apply.
    assert verdict["verdict"] == ("ship" if case == "sweep" else "no measurable change (do not ship)")
    flat = MOP.ship_verdict(m, _conv(5, 5))  # no conversion gain
    assert flat["verdict"] == "no measurable change (do not ship)"
    _strict_json(verdict)


def test_mopup_ordinary_output_is_unchanged():
    m = {"arena_elo": 12.3, "arena_interval": [-4.5, 30.0],
         "paired": {"elo": 10.0, "elo_interval": [-1.0, 20.0]}}
    old = (f"{m['arena_elo']:+} | [{m['arena_interval'][0]:+}, {m['arena_interval'][1]:+}] | "
           f"{m['paired']['elo']:+} | [{m['paired']['elo_interval'][0]:+}, {m['paired']['elo_interval'][1]:+}]")
    assert MOP._fmt_match_elo(m) == old
    games = _games(ORDINARY)
    p = MOP.paired_interval(games, A)
    assert None not in (p["elo"], *p["elo_interval"])
