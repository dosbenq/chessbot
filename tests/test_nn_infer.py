"""NumPy inference: no PyTorch, exact symmetry, pickling, lazy loading, agreement with the contract.

These tests need only NumPy and the committed weights (plus synthetic weights made inside the tests).
"""

import json
import pickle
import random
import subprocess
import sys
from pathlib import Path

import chess
import numpy as np
import pytest

from chessbot.nn import infer
from chessbot.nn.features import features
from chessbot.nn.infer import DEFAULT_WEIGHTS, OUT_SCALE, WEIGHT_KEYS, NetworkEvaluator, load_weights

ROOT = Path(__file__).resolve().parent.parent


def random_boards(count: int, seed: int) -> list[chess.Board]:
    rng = random.Random(seed)
    boards = []
    while len(boards) < count:
        board = chess.Board()
        for _ in range(rng.randint(0, 150)):
            moves = list(board.legal_moves)
            if not moves:
                break
            board.push(rng.choice(moves))
        boards.append(board)
    return boards


def write_random_weights(path: Path, hidden: int = 64, seed: int = 0) -> dict[str, np.ndarray]:
    rng = np.random.default_rng(seed)
    arrays = {
        "ft_weight": rng.normal(0, 0.2, (768, hidden)).astype(np.float32),
        "ft_bias": rng.normal(0.5, 0.3, hidden).astype(np.float32),
        "out_weight": rng.normal(0, 0.3, 2 * hidden).astype(np.float32),
        "out_bias": np.array([0.1], dtype=np.float32),
    }
    np.savez(path, **arrays)
    return arrays


def reference_cp(arrays: dict[str, np.ndarray], board: chess.Board) -> float:
    """The formula written out plainly from the contract's reference lists (float64)."""
    us, them = features(board)
    w = arrays["ft_weight"].astype(np.float64)
    b = arrays["ft_bias"].astype(np.float64)
    acc = np.concatenate([w[us].sum(axis=0) + b, w[them].sum(axis=0) + b])
    acc = np.clip(acc, 0.0, 1.0)
    return OUT_SCALE * (float(acc @ arrays["out_weight"].astype(np.float64)) + float(arrays["out_bias"][0]))


def test_importing_infer_does_not_import_torch():
    code = "import sys, chessbot.nn.infer; assert 'torch' not in sys.modules, 'torch was imported'"
    subprocess.run([sys.executable, "-c", code], check=True, cwd=ROOT)


def test_active_features_equal_the_contract():
    for board in random_boards(400, seed=1):
        us, them = NetworkEvaluator._active_features(board)
        expected_us, expected_them = features(board)
        assert us.tolist() == expected_us
        assert them.tolist() == expected_them


def test_matches_a_plain_float64_formula(tmp_path):
    arrays = write_random_weights(tmp_path / "w.npz", hidden=128)
    evaluator = NetworkEvaluator(tmp_path / "w.npz")
    for board in random_boards(200, seed=2):
        assert abs(evaluator.evaluate_float(board) - reference_cp(arrays, board)) < 0.05


def test_returns_python_int_and_is_deterministic(tmp_path):
    write_random_weights(tmp_path / "w.npz")
    evaluator = NetworkEvaluator(tmp_path / "w.npz")
    board = random_boards(1, seed=3)[0]
    first = evaluator(board)
    assert type(first) is int
    assert all(evaluator(board) == first for _ in range(5))
    assert NetworkEvaluator(tmp_path / "w.npz")(board) == first


def test_mirror_symmetry_is_exact(tmp_path):
    write_random_weights(tmp_path / "w.npz", hidden=256)
    for path in (tmp_path / "w.npz", DEFAULT_WEIGHTS):
        evaluator = NetworkEvaluator(path)
        for board in random_boards(500, seed=4):
            assert evaluator(board) == evaluator(board.mirror())
            assert evaluator.evaluate_float(board) == evaluator.evaluate_float(board.mirror())


def test_only_the_position_matters_not_history_or_counters():
    evaluator = NetworkEvaluator()
    board = chess.Board()
    for san in ("e4", "e5", "Nf3", "Nc6", "Bb5"):
        board.push_san(san)
    fresh = chess.Board(board.board_fen() + " b - - 0 1")  # no history, no castling, other counters
    assert evaluator(board) == evaluator(fresh)


def test_lazy_loading_once_per_process(tmp_path, monkeypatch):
    write_random_weights(tmp_path / "w.npz")
    calls = []
    real = infer.load_weights
    monkeypatch.setattr(infer, "load_weights", lambda p: (calls.append(p), real(p))[1])
    evaluator = NetworkEvaluator(tmp_path / "w.npz")
    assert calls == []  # constructing reads nothing
    for board in random_boards(20, seed=5):
        evaluator(board)
    assert len(calls) == 1
    clone = pickle.loads(pickle.dumps(evaluator))
    assert len(calls) == 1  # unpickling reads nothing either
    clone(chess.Board())
    assert len(calls) == 2  # the copy loads its own, once


def test_pickle_is_tiny_and_works_in_another_process(tmp_path):
    write_random_weights(tmp_path / "w.npz", hidden=256)
    evaluator = NetworkEvaluator(tmp_path / "w.npz")
    board = random_boards(1, seed=6)[0]
    expected = evaluator(board)
    blob = pickle.dumps(evaluator)
    assert len(blob) < 2000  # the path, not the arrays
    code = (
        "import pickle, sys, chess\n"
        "ev = pickle.loads(bytes.fromhex(sys.argv[1]))\n"
        "print(ev(chess.Board(sys.argv[2])))\n"
    )
    out = subprocess.run(
        [sys.executable, "-c", code, blob.hex(), board.fen()], check=True, cwd=ROOT, capture_output=True, text=True
    )
    assert int(out.stdout) == expected


def test_load_weights_rejects_bad_files(tmp_path):
    np.savez(tmp_path / "missing.npz", ft_weight=np.zeros((768, 64), np.float32))
    with pytest.raises(ValueError, match="expected arrays"):
        load_weights(tmp_path / "missing.npz")
    arrays = write_random_weights(tmp_path / "ok.npz", hidden=64)
    arrays["out_weight"] = arrays["out_weight"][:-1]
    np.savez(tmp_path / "short.npz", **arrays)
    with pytest.raises(ValueError, match="out_weight"):
        load_weights(tmp_path / "short.npz")
    arrays = write_random_weights(tmp_path / "ok2.npz", hidden=64)
    arrays = {k: (np.zeros((768, 100), np.float32) if k == "ft_weight" else v) for k, v in arrays.items()}
    np.savez(tmp_path / "odd.npz", **arrays)
    with pytest.raises(ValueError):
        load_weights(tmp_path / "odd.npz")


# ---- the committed weights --------------------------------------------------------------------


def test_committed_weights_are_small_and_hold_only_layer_parameters():
    assert DEFAULT_WEIGHTS.exists(), "the trained weights must be committed"
    assert DEFAULT_WEIGHTS.stat().st_size < 4_000_000
    with np.load(DEFAULT_WEIGHTS, allow_pickle=False) as data:
        assert tuple(data.files) == WEIGHT_KEYS
        assert all(np.isfinite(data[k]).all() for k in data.files)
    arrays = load_weights(DEFAULT_WEIGHTS)
    hidden = arrays["ft_bias"].shape[0]
    assert sum(a.size for a in arrays.values()) == 768 * hidden + hidden + 2 * hidden + 1


def test_provenance_file_states_what_the_issue_requires():
    provenance = json.loads((DEFAULT_WEIGHTS.parent / "PROVENANCE.json").read_text())
    for key in (
        "data_source", "positions_train", "filters", "architecture", "hidden", "training_command",
        "seed", "trained_at_commit", "parameters", "result",
    ):
        assert key in provenance
    arrays = load_weights(DEFAULT_WEIGHTS)
    assert provenance["hidden"] == arrays["ft_bias"].shape[0]
    assert provenance["parameters"] == NetworkEvaluator().parameter_count


def test_sanity_positions_with_the_committed_weights():
    evaluator = NetworkEvaluator()
    start = chess.Board()
    assert abs(evaluator(start)) < 150
    queen_up = chess.Board("rnb1kbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1")
    queen_up_black_to_move = chess.Board("rnb1kbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 1")
    assert evaluator(queen_up) > 300
    assert evaluator(queen_up_black_to_move) < -300
    # bare kings and a rook against a bare king: the rook's side is clearly better
    krk = chess.Board("4k3/8/8/8/8/8/8/R3K3 w - - 0 1")
    assert evaluator(krk) > 300
