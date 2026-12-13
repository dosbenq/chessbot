"""Calibration reporting and CLI without a real external engine."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest

from chessbot.arena.calibration import calibration_report, public_spec, summarize_scale
from chessbot.arena.match import GameResult, MatchResult
from test_arena_uci_options import Fake


def _match(pair_scores: list[float], *, offender: str | None = None) -> MatchResult:
    outcomes = {0: ("0-1", "1-0"), 0.25: ("0-1", "1/2-1/2"),
                0.5: ("1-0", "1-0"), 0.75: ("1-0", "1/2-1/2"), 1: ("1-0", "0-1")}
    games = []
    for i, score in enumerate(pair_scores):
        first, second = outcomes[score]
        opening = ("e2e4", str(i))
        for white, black, result in (("a", "b", first), ("b", "a", second)):
            games.append(GameResult(white, black, result, "checkmate", offender, "", i, opening, ()))
    return MatchResult("a", "b", tuple(games), 100)


def _report(level: int, scores: list[float], **kwargs) -> dict:
    return calibration_report(
        _match(scores), a_spec="uci:core/chessbot-core@nodes=20000",
        b_spec=f"uci:stockfish@nodes=100000@UCI_LimitStrength=true@UCI_Elo={level}@Threads=1",
        opponent_scale="Stockfish UCI_Elo", opponent_level=level,
        opponent_version="Stockfish 19", metadata={"seed": 0}, **kwargs,
    )


def test_pair_report_has_strict_json_and_open_elo_endpoint():
    report = _report(1600, [1, 1, 1, 1])
    assert report["subject_spec"] == "uci:chessbot-core@nodes=20000"
    assert report["record"] == {"wins": 8, "draws": 0, "losses": 0}
    assert report["score_95"]["high"] == 1
    assert report["elo_offset_95"]["high"] is None
    assert report["rating_on_opponent_scale_95"]["high"] is None
    json.dumps(report, allow_nan=False)


def test_pair_interval_uses_opening_pairs():
    report = _report(1600, [0, 0.5, 0.5, 1])
    assert report["opening_pairs"] == 4
    assert report["score_95"]["estimate"] == 0.5
    assert report["score_95"]["low"] < 0.25
    assert report["elo_offset_95"]["estimate"] == 0


def test_forfeit_or_bad_pair_invalidates_report():
    with pytest.raises(ValueError, match="forfeit"):
        calibration_report(_match([0.5], offender="a"), a_spec="uci:a@nodes=1",
                           b_spec="uci:b@nodes=1", opponent_scale="x")
    match = _match([0.5])
    bad = MatchResult("a", "b", match.games[::-1], 100)
    with pytest.raises(ValueError, match="aligned"):
        calibration_report(bad, a_spec="uci:a@nodes=1", b_spec="uci:b@nodes=1", opponent_scale="x")


def test_spec_paths_are_sanitized_and_level_must_match_option():
    assert public_spec("uci:/private/engines/core@nodes=1@EvalFile=/private/models/net.nnue") == (
        "uci:core@nodes=1@EvalFile=net.nnue")
    with pytest.raises(ValueError, match="disagrees"):
        calibration_report(_match([0.5]), a_spec="uci:a@nodes=1",
                           b_spec="uci:b@nodes=1@UCI_Elo=1600",
                           opponent_scale="x", opponent_level=1700)


def test_scale_summary_brackets_and_aligns_nested_openings():
    reports = [_report(1400, [1, 0.75, 0.75, 0.5]),
               _report(1600, [0.75, 0.5, 0.5, 0]),
               _report(1900, [0.5, 0.25, 0, 0, 0, 0])]
    summary = summarize_scale(reports, bootstrap_samples=200)
    assert summary["strongest_level_beaten"] == 1400
    assert summary["weakest_level_lost_to"] == 1600
    assert 1400 < summary["crossing_50_95"]["estimate"] < 1600
    assert summary["crossing_50_95"]["samples"] == 200
    json.dumps(summary, allow_nan=False)


def test_scale_summary_refuses_mixed_scale_and_one_level():
    report = _report(1600, [0.5, 0.5])
    with pytest.raises(ValueError, match="two levels"):
        summarize_scale([report])
    other = _report(1800, [0.25, 0.25])
    other["opponent_scale"] = "other"
    with pytest.raises(ValueError, match="different"):
        summarize_scale([report, other])


def test_increasing_scores_do_not_get_a_50_percent_crossing():
    summary = summarize_scale([_report(1400, [0, 0.25]), _report(1800, [0.75, 1])], bootstrap_samples=50)
    assert summary["crossing_50_95"]["estimate"] is None


def test_cli_runs_one_stub_uci_level_and_records_settings(tmp_path):
    fake = Fake(tmp_path)
    script = Path(__file__).resolve().parents[1] / "scripts" / "run_calibration.py"
    out = tmp_path / "level.json"
    a = f"uci:{fake.command}@nodes=1"
    b = f"uci:{fake.command}@nodes=2@Threads=1"
    run = subprocess.run([sys.executable, str(script), "--a", a, "--b", b,
                          "--games", "2", "--max-plies", "10", "--scale", "stub", "--level", "2",
                          "--out", str(out)], capture_output=True, text=True)
    assert run.returncode == 0, run.stderr
    report = json.loads(out.read_text())
    assert report["games"] == 2
    assert report["metadata"]["subject"]["limit"] == {"nodes": 1}
    assert report["metadata"]["opponent"]["options"] == {"Threads": "1"}
    assert "/private/" not in out.read_text()


def test_cli_missing_engine_exits_cleanly(tmp_path):
    script = Path(__file__).resolve().parents[1] / "scripts" / "run_calibration.py"
    run = subprocess.run([sys.executable, str(script), "--a", "uci:absent-calibration-test@nodes=1",
                          "--b", "uci:also-absent-calibration-test@nodes=1", "--games", "2"],
                         capture_output=True, text=True)
    assert run.returncode == 2
    assert "cannot start external engine" in run.stderr


def test_exact_midpoint_only_counts_once_and_plateau_is_ambiguous():
    low, middle, high = _report(1400, [0.75, 1]), _report(1600, [0.25, 0.75]), _report(1900, [0.25, 0])
    assert summarize_scale([low, middle, high], bootstrap_samples=80)["crossing_50_95"]["estimate"] == 1600
    plateau = _report(1700, [0.5, 0.5])
    assert summarize_scale([low, middle, plateau, high], bootstrap_samples=80)["crossing_50_95"]["estimate"] is None


def test_unbracketed_rating_has_no_spurious_finite_estimate_or_interval():
    data = [_report(1500, [1, 0.75]), _report(1800, [0.75, 0.75])]
    crossing = summarize_scale(data, bootstrap_samples=50)["crossing_50_95"]
    assert crossing["estimate"] is crossing["high"] is crossing["low"] is None
    assert crossing["unbracketed_high"] == 50


def test_options_and_limits_fail_before_launch():
    from chessbot.arena.calibration import validate_level

    with pytest.raises(ValueError, match="duplicate"):
        public_spec("uci:stub@nodes=1@Threads=1@threads=2")
    with pytest.raises(ValueError, match="node limit"):
        public_spec("uci:stub@depth=2@nodes=3")
    with pytest.raises(ValueError, match="UCI_LimitStrength"):
        validate_level("uci:stub@nodes=1@UCI_Elo=1600", 1600)
    assert public_spec('uci:"dir with spaces/engine"@nodes=1@EvalFile=dir/file') == "uci:engine@nodes=1@EvalFile=file"
