"""Calibration reporting and CLI without a real external engine."""

from __future__ import annotations

import hashlib
import json
import shlex
import subprocess
import sys
import textwrap
from pathlib import Path

import pytest

from chessbot.arena.calibration import calibration_report, public_spec, summarize_scale
from chessbot.arena.match import GameResult, MatchResult
from scripts.run_calibration import measure_speed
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


@pytest.mark.parametrize("side", ["subject", "opponent"])
def test_scale_summary_requires_matching_network_digests(side):
    low, high = _report(1600, [0.75, 0.75]), _report(1800, [0.25, 0.25])
    low["metadata"][side] = {"eval_sha256": "a" * 64}
    with pytest.raises(ValueError, match="different EvalFile digests"):
        summarize_scale([low, high])
    high["metadata"][side] = {"eval_sha256": "b" * 64}
    with pytest.raises(ValueError, match="different EvalFile digests"):
        summarize_scale([low, high])
    high["metadata"][side]["eval_sha256"] = "a" * 64
    summary = summarize_scale([low, high], bootstrap_samples=50)
    assert summary["eval_sha256"] == {side: "a" * 64}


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


def test_level_report_keeps_only_uci_name_and_sanitizes_evalfile_paths(tmp_path):
    fake = Fake(tmp_path)
    source = fake.script.read_text()
    fake.script.write_text(source.replace(
        'print("id name fake", flush=True)',
        'print("id name fake", flush=True)\n'
        '        print("id author private-author-marker", flush=True)\n'
        '        print("id vendor private-vendor-marker", flush=True)\n'
        '        print("option name EvalFile type string default none", flush=True)',
    ))
    script = Path(__file__).resolve().parents[1] / "scripts" / "run_calibration.py"
    out = tmp_path / "level.json"
    a = f"uci:{fake.command}@nodes=1@EvalFile=relative/net.nnue"
    b = f"uci:{fake.command}@nodes=2@EvalFile=/private/models/net.nnue"
    run = subprocess.run([sys.executable, str(script), "--a", a, "--b", b,
                          "--games", "2", "--max-plies", "10", "--out", str(out)],
                         capture_output=True, text=True)
    assert run.returncode == 0, run.stderr
    report = json.loads(out.read_text())
    assert report["metadata"]["subject"]["uci_id"] == {"name": "fake"}
    assert report["metadata"]["opponent"]["uci_id"] == {"name": "fake"}
    assert report["metadata"]["subject"]["options"] == {"EvalFile": "net.nnue"}
    assert report["metadata"]["opponent"]["options"] == {"EvalFile": "net.nnue"}
    assert all("eval_sha256" not in report["metadata"][side] for side in ("subject", "opponent"))
    assert report["subject_spec"].endswith("@EvalFile=net.nnue")
    assert report["opponent_spec"].endswith("@EvalFile=net.nnue")
    assert report["opponent_version"] == "fake"
    assert "private-author-marker" not in out.read_text()
    assert "private-vendor-marker" not in out.read_text()
    assert "/private/" not in out.read_text()
    assert "relative/" not in out.read_text()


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


SPEED_UCI = textwrap.dedent("""
    import sys
    import chess

    logfile, tag = sys.argv[1:3]
    own_core = tag == "core"
    board = chess.Board()
    loaded = selective = False
    for line in sys.stdin:
        parts = line.split()
        if not parts:
            continue
        command = parts[0]
        if command == "uci":
            print("id name " + ("chessbot-core" if own_core else "speed-" + tag), flush=True)
            if own_core:
                print("option name EvalFile type string default <empty>", flush=True)
                print("option name Selective type check default false", flush=True)
            print("option name Threads type spin default 1 min 1 max 8", flush=True)
            print("uciok", flush=True)
        elif command == "setoption" and own_core:
            option = parts[2].casefold()
            if option == "evalfile":
                path = " ".join(parts[4:])
                loaded = False
                if path not in ("", "<empty>"):
                    with open(path, "rb") as handle:
                        loaded = handle.read() == b"CBNI-valid-fixture"
                    if not loaded:
                        print("info string error integer network file: checksum mismatch", flush=True)
            elif option == "selective":
                selective = parts[4] == "true"
        elif command == "isready":
            print("readyok", flush=True)
        elif command == "position":
            board = chess.Board()
            if "moves" in parts:
                for move in parts[parts.index("moves") + 1:]:
                    board.push_uci(move)
        elif command == "go":
            if own_core and not (loaded and selective):
                raise RuntimeError("search started without the requested options")
            with open(logfile, "a") as handle:
                handle.write(tag + " " + line)
            print("info nodes 11", flush=True)
            print("bestmove " + sorted(board.legal_moves, key=lambda move: move.uci())[0].uci(), flush=True)
        elif command == "quit":
            with open(logfile, "a") as handle:
                handle.write(tag + " quit\\n")
            break
""")


def _speed_specs(tmp_path, count=3):
    script = tmp_path / "speed_uci.py"
    script.write_text(SPEED_UCI)
    log = tmp_path / "speed.log"
    specs = [f"uci:{shlex.join([sys.executable, str(script), str(log), str(i)])}@nodes={10 + i}"
             + ("@Threads=1" if i == 2 else "")
             for i in range(count)]
    return specs, log


def _network_uci_specs(tmp_path, network):
    script = tmp_path / "core_uci.py"
    script.write_text(SPEED_UCI)
    log = tmp_path / "network-uci.log"
    core = shlex.join([sys.executable, str(script), str(log), "core"])
    opponent = shlex.join([sys.executable, str(script), str(log), "opponent"])
    return [f"uci:{core}@nodes=10@evalFILE={network}@selective=true", f"uci:{opponent}@nodes=11"], log


def _run_network_calibration(tmp_path, speed, specs):
    script = Path(__file__).resolve().parents[1] / "scripts" / "run_calibration.py"
    args = (["speed", *specs, "--rounds", "1", "--positions", "1"] if speed else
            ["--a", specs[0], "--b", specs[1], "--games", "2", "--workers", "2", "--max-plies", "10"])
    out = tmp_path / "calibration.json"
    run = subprocess.run([sys.executable, str(script), *args, "--out", str(out)],
                         capture_output=True, text=True)
    return run, out


@pytest.mark.parametrize("speed", [False, True])
@pytest.mark.parametrize("corrupt", [False, True])
def test_cli_rejects_bad_core_evalfile_before_searching(tmp_path, speed, corrupt):
    network = tmp_path / "bad network.bin"
    if corrupt:
        network.write_bytes(b"CBNI-corrupt-fixture")
    specs, log = _network_uci_specs(tmp_path, network)
    run, out = _run_network_calibration(tmp_path, speed, specs)
    assert run.returncode == 2, run.stderr
    assert "chessbot-core" in run.stderr and "EvalFile" in run.stderr
    assert str(tmp_path) not in run.stderr
    assert not out.exists()
    assert "go nodes" not in log.read_text()


@pytest.mark.parametrize("speed", [False, True])
def test_cli_records_the_core_network_digest(tmp_path, speed):
    network = tmp_path / "valid network.bin"
    network.write_bytes(b"CBNI-valid-fixture")
    specs, _ = _network_uci_specs(tmp_path, network)
    run, out = _run_network_calibration(tmp_path, speed, specs)
    assert run.returncode == 0, run.stderr
    report = json.loads(out.read_text())
    digest = hashlib.sha256(network.read_bytes()).hexdigest()
    if speed:
        assert report["eval_sha256"] == [digest, None]
    else:
        assert report["metadata"]["subject"]["eval_sha256"] == digest
    assert str(tmp_path) not in out.read_text()


def test_speed_cli_matches_interleaved_timing_shape_and_closes_engines(tmp_path):
    specs, log = _speed_specs(tmp_path)
    script = Path(__file__).resolve().parents[1] / "scripts" / "run_calibration.py"
    output = tmp_path / "speed.json"
    run = subprocess.run([sys.executable, str(script), "speed", *specs, "--rounds", "2",
                          "--positions", "2", "--seed", "601", "--out", str(output)],
                         capture_output=True, text=True)
    assert run.returncode == 0, run.stderr
    report = json.loads(output.read_text())
    assert set(report) == {"specs", "positions", "seed", "cpus", "rounds", "names", "ratios"}
    assert report["positions"] == 2 and report["seed"] == 601
    assert report["names"] == ["speed-0", "speed-1", "speed-2"]
    assert all(row["nodes"] == [22, 22, 22] for row in report["rounds"])
    assert all(set(row) == {"load", "nodes", "seconds", "nps"} for row in report["rounds"])
    assert all(row["nps"][0] > 0 for row in report["rounds"])
    assert all(set(ratio) == {"median", "minimum", "maximum"} for ratio in report["ratios"])
    assert report["specs"][2].endswith("@Threads=1")
    assert all("/private/" not in spec for spec in report["specs"])
    calls = log.read_text().splitlines()
    assert [line.split()[0] for line in calls if "go nodes" in line] == [
        "0", "1", "2", "0", "1", "2", "1", "2", "0",
        "0", "1", "2", "1", "0", "2", "2", "1", "0",
    ]
    assert sum("go nodes 5000" in line for line in calls) == 6
    assert sorted(line for line in calls if "quit" in line) == ["0 quit", "1 quit", "2 quit"]


def test_speed_rejects_bad_arguments_without_starting_engines(tmp_path):
    specs, log = _speed_specs(tmp_path, count=2)
    with pytest.raises(ValueError, match="rounds"):
        measure_speed(specs, rounds=0)
    with pytest.raises(ValueError, match="positions"):
        measure_speed(specs, positions=0)
    with pytest.raises(ValueError, match="node limit"):
        measure_speed(["uci:stub@depth=1", specs[1]])
    with pytest.raises(ValueError, match="distinct"):
        measure_speed([specs[0], specs[0]])
    assert not log.exists()


def test_speed_closes_started_engine_when_another_fails(tmp_path):
    specs, log = _speed_specs(tmp_path, count=1)
    with pytest.raises(ValueError, match="cannot start external engine"):
        measure_speed([specs[0], "uci:absent-calibration-speed-test@nodes=1"],
                      rounds=1, positions=1)
    assert "0 quit" in log.read_text()
