"""Tests for Stage 1 (#57) dataset variants, training weighting, and experiment analysis.

Runs without any dataset directory; PyTorch-specific checks skip cleanly without the ``train`` group.
"""

from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path

import chess
import numpy as np
import pytest

from chessbot.arena.match import GameResult
from chessbot.nn import dataset as D
from chessbot.nn import features as F

ROOT = Path(__file__).resolve().parents[1]


def _load_script(name: str, rel_path: str):
    spec = importlib.util.spec_from_file_location(name, ROOT / rel_path)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


B = _load_script("build_dataset_stage1_test", "scripts/build_dataset.py")
E = _load_script("run_network_experiment_test", "scripts/run_network_experiment.py")


def test_select_eval_and_non_quiet_build(tmp_path):
    board = chess.Board("r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3")
    # Capture move (Nxe5) at shallow depth 18 vs quiet move (Nc3) at depth 28
    rec = {
        "fen": "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq -",
        "evals": [
            {"depth": 28, "knodes": 1000, "pvs": [{"cp": 35, "line": "b1c3 g8f6"}]},
            {"depth": 18, "knodes": 200, "pvs": [{"cp": 110, "line": "f3e5 c6e5"}]},
        ],
    }
    raw = json.dumps(rec).encode()
    assert B.select_eval(rec["evals"], "deepest")["depth"] == 28
    assert B.select_eval(rec["evals"], "shallowest")["depth"] == 18

    ev_default = {"pv_order": {}, "mate": {}}
    failed_q, r_q, _ = B.evaluate_line(raw, ev_default, min_depth=15, eval_choice="shallowest", quiet_only=True)
    assert "capture_or_promotion" in failed_q and r_q is None

    failed_nq, r_nq, _ = B.evaluate_line(raw, ev_default, min_depth=15, eval_choice="shallowest", quiet_only=False)
    assert failed_nq == [] and r_nq is not None
    assert r_nq[1] == F.score_to_target(110, None, board.turn == chess.WHITE)
    assert r_nq[3] == 18


def test_custom_dataset_dirname_load(tmp_path):
    b = chess.Board()
    x = np.stack([F.encode(b), F.encode(b.mirror())])
    y = np.array([25, 25], dtype=np.int16)
    white = np.array([1, 0], dtype=np.uint8)
    depth = np.array([22, 22], dtype=np.uint8)
    out_dir = tmp_path / "dataset_custom"
    out_dir.mkdir(parents=True)
    for name, arr in (("x", x), ("y", y), ("white_to_move", white), ("depth", depth)):
        np.save(D.array_path(tmp_path, "val", name, dataset_dirname="dataset_custom"), arr)
    split = D.load_split(tmp_path, "val", dataset_dirname="dataset_custom")
    assert len(split) == 2 and split.depth.tolist() == [22, 22]


def test_numpy_diagnosis_and_material_diff(tmp_path):
    weights = ROOT / "chessbot" / "nn" / "weights" / "eval_net.npz"
    boards = [chess.Board(), chess.Board("4k3/8/8/8/8/8/8/4K2Q w - - 0 1"), chess.Board("4k2q/8/8/8/8/8/8/4K3 w - - 0 1")]
    x = np.stack([F.encode(b) for b in boards])
    mat = E.material_diff_cp(x)
    assert mat.tolist() == [0.0, 900.0, -900.0]

    split = D.Split(
        "val",
        x,
        np.array([20, 1200, -1200], dtype=np.int16),
        np.array([1, 1, 1], dtype=np.uint8),
        np.array([24, 24, 24], dtype=np.uint8),
    )
    res = E.evaluate_weights_numpy(weights, split)
    assert res["n"] == 3
    assert res["slices"]["overall"]["n"] == 3
    assert res["slices"]["behind_6plus"]["n"] == 1
    assert res["slices"]["level"]["n"] == 1
    assert res["slices"]["ahead_3plus"]["n"] == 1


def test_overconfidence_replay_counts_and_pgn_roundtrip(tmp_path):
    weights = ROOT / "chessbot" / "nn" / "weights" / "eval_net.npz"
    # Fool's mate (2-move loss for White): White moves are f2f3, g2g4.
    moves = ("f2f3", "e7e5", "g2g4", "d8h4")
    # Build two players using low node budget so replay matches deterministically only if moves match;
    # here test direct analyze_overconfidence with a recorded 2-move deterministic game from depth=1 engine!
    p1 = E.make_engine(str(weights), "v1-d1", depth=1)
    p2 = E.make_engine(str(weights), "v2-d1", depth=1)
    from chessbot.arena.match import play_match, write_pgn

    match = play_match(lambda: E.make_engine(str(weights), "v2-d1", depth=1), lambda: E.make_engine(str(weights), "v1-d1", depth=1), games=2, workers=1, seed=0)
    pgn_path = tmp_path / "sample.pgn"
    write_pgn(match.games, pgn_path)
    loaded = E.load_pgn_games(pgn_path)
    assert [g.moves for g in loaded] == [g.moves for g in match.games]
    for lost_player in (match.a, match.b):
        stats = E.analyze_overconfidence(loaded, lost_player, str(weights), None, 1, workers=1)
        assert stats["player"] == lost_player
        assert stats["losses_ge500"] <= stats["losses"]


def test_torch_training_helpers_and_provenance_guard(tmp_path):
    torch = pytest.importorskip("torch", reason="PyTorch is only installed with the 'train' dependency group")
    T = _load_script("train_nn_stage1_test", "scripts/train_nn.py")

    boards = [chess.Board(), chess.Board("4k3/8/8/8/8/8/8/4K2R w - - 0 1"), chess.Board("4k2r/8/8/8/8/8/8/4K3 w - - 0 1")]
    x = np.stack([F.encode(b) for b in boards])
    rows = torch.from_numpy(x.astype(np.int64))
    table = T.material_lookup_table(torch.device("cpu"))
    assert np.allclose(T.torch_material_diff_cp(rows, table).numpy(), T.material_diff_cp(x))

    y = torch.tensor([0.0, 500.0, 800.0])
    mat = torch.tensor([0.0, 500.0, -500.0])
    y_blend, w = T.compute_targets_and_weights(
        y, mat, mat_blend=0.2, mat_scale=1.0, comp_downweight=300.0, comp_margin=250.0, comp_min_weight=0.05
    )
    assert float(y_blend[2]) < float(y[2])
    assert float(w[0]) == pytest.approx(1.0)
    assert float(w[1]) == pytest.approx(1.0)
    assert 0.05 <= float(w[2]) < 0.1

    assert T.default_provenance_path(tmp_path / "eval_net.npz").name == "PROVENANCE.json"
    assert T.default_provenance_path(tmp_path / "eval_net_v2.npz").name == "PROVENANCE_eval_net_v2.json"
