"""The PyTorch model and its agreement with NumPy inference.  Skipped without the ``train`` group."""

import importlib.util
import random
import sys
from pathlib import Path

import chess
import numpy as np
import pytest

torch = pytest.importorskip("torch", reason="PyTorch is only installed with the 'train' dependency group")

from chessbot.nn.dataset import load_split  # noqa: E402
from chessbot.nn.features import NUM_FEATURES, PAD, encode  # noqa: E402
from chessbot.nn.infer import DEFAULT_WEIGHTS, OUT_SCALE, NetworkEvaluator, load_weights  # noqa: E402
from chessbot.nn.model import EvalNet  # noqa: E402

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


def batch_of(boards: list[chess.Board]):
    x = torch.from_numpy(np.stack([encode(b) for b in boards]).astype(np.int64))
    return x[:, 0], x[:, 1]


def perturbed(hidden: int, mode: str = "bag") -> EvalNet:
    torch.manual_seed(0)
    net = EvalNet(hidden, mode)
    with torch.no_grad():
        net.out.weight.normal_(0, 0.3)
        net.out.bias.fill_(0.2)
        net.table[PAD].zero_()
    return net.eval()


def test_bag_and_dense_modes_compute_the_same_function():
    us, them = batch_of(random_boards(64, seed=1))
    torch.manual_seed(1)
    bag = perturbed(64, "bag")
    dense = EvalNet(64, "dense").eval()
    dense.load_state_dict(bag.state_dict())
    with torch.no_grad():
        assert torch.allclose(bag(us, them), dense(us, them), atol=1e-3)


def test_forward_matches_the_written_out_formula():
    net = perturbed(64)
    boards = random_boards(8, seed=2)
    us, them = batch_of(boards)
    with torch.no_grad():
        out = net(us, them).numpy()
    arrays = {k: v.astype(np.float64) for k, v in net.export_arrays().items()}
    from chessbot.nn.features import features

    for board, value in zip(boards, out):
        u, t = features(board)
        acc = np.concatenate([arrays["ft_weight"][u].sum(0) + arrays["ft_bias"], arrays["ft_weight"][t].sum(0) + arrays["ft_bias"]])
        expected = OUT_SCALE * (np.clip(acc, 0, 1) @ arrays["out_weight"] + arrays["out_bias"][0])
        assert value == pytest.approx(expected, abs=0.05)


def test_padding_row_never_matters_and_gets_no_gradient():
    for mode in ("bag", "dense"):
        net = perturbed(64, mode).train()
        us, them = batch_of(random_boards(16, seed=3))
        with torch.no_grad():
            before = net(us, them).clone()
            net.table[PAD].fill_(5.0)  # garbage in the padding row must not leak into the output
            assert torch.allclose(before, net(us, them), atol=1e-4), mode
            net.table[PAD].zero_()
        net(us, them).sum().backward()
        assert float(net.table.grad[PAD].abs().sum()) == 0.0, mode
        assert float(net.table.grad[:NUM_FEATURES].abs().sum()) > 0.0


def test_parameter_count_and_export_shapes():
    for hidden in (64, 128, 256):
        net = EvalNet(hidden)
        arrays = net.export_arrays()
        assert sum(a.size for a in arrays.values()) == net.parameter_count() == 768 * hidden + 3 * hidden + 1
        assert all(a.dtype == np.float32 and a.flags["C_CONTIGUOUS"] for a in arrays.values())
    with pytest.raises(ValueError):
        EvalNet(100)


def test_export_roundtrip_and_numpy_matches_torch(tmp_path):
    net = perturbed(128)
    np.savez(tmp_path / "w.npz", **net.export_arrays())
    evaluator = NetworkEvaluator(tmp_path / "w.npz")
    boards = random_boards(300, seed=4)
    us, them = batch_of(boards)
    with torch.no_grad():
        expected = EvalNet.from_arrays(load_weights(tmp_path / "w.npz")).eval()(us, them).numpy()
    got = np.array([evaluator.evaluate_float(b) for b in boards])
    assert np.abs(got - expected).max() < 0.05
    assert [evaluator(b) for b in boards] == [round(float(v)) for v in got]


def test_a_few_steps_reduce_the_loss_on_a_learnable_target():
    torch.manual_seed(0)
    boards = random_boards(256, seed=5)
    us, them = batch_of(boards)
    values = {chess.PAWN: 100, chess.KNIGHT: 300, chess.BISHOP: 300, chess.ROOK: 500, chess.QUEEN: 900, chess.KING: 0}
    y = torch.tensor(
        [
            sum(values[p.piece_type] * (1 if p.color == b.turn else -1) for p in b.piece_map().values())
            for b in boards
        ],
        dtype=torch.float32,
    ).clamp(-2000, 2000)
    net = EvalNet(64)
    opt = torch.optim.Adam(net.parameters(), lr=5e-3)
    losses = []
    for _ in range(60):
        loss = ((torch.sigmoid(net(us, them) / 400) - torch.sigmoid(y / 400)) ** 2).mean()
        opt.zero_grad()
        loss.backward()
        opt.step()
        losses.append(float(loss.detach()))
    assert losses[-1] < 0.5 * losses[0]


def test_training_script_material_reference_counts_pieces():
    spec = importlib.util.spec_from_file_location("train_nn", ROOT / "scripts" / "train_nn.py")
    module = importlib.util.module_from_spec(spec)
    sys.modules["train_nn"] = module
    spec.loader.exec_module(module)
    boards = [chess.Board(), chess.Board("rnb1kbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 1")]
    x = np.stack([encode(b) for b in boards])
    assert module.material_diff_cp(x).tolist() == [0.0, -900.0]


def test_committed_weights_match_torch_on_random_positions():
    evaluator = NetworkEvaluator()
    net = EvalNet.from_arrays(load_weights(DEFAULT_WEIGHTS)).eval()
    boards = random_boards(500, seed=6)
    us, them = batch_of(boards)
    with torch.no_grad():
        expected = net(us, them).numpy()
    got = np.array([evaluator.evaluate_float(b) for b in boards])
    assert np.abs(got - expected).max() < 1.0


def test_committed_weights_match_torch_on_2000_held_out_positions():
    data_dir = ROOT / "data"
    if not (data_dir / "dataset" / "val_x.npy").exists():
        pytest.skip("prepared dataset not present (build it with scripts/build_dataset.py)")
    split = load_split(data_dir, "val", mmap=True)
    x = np.asarray(split.x[:: len(split) // 2000][:2000]).astype(np.int64)
    assert len(x) == 2000
    evaluator = NetworkEvaluator()
    net = EvalNet.from_arrays(load_weights(DEFAULT_WEIGHTS)).eval()
    with torch.no_grad():
        expected = net(torch.from_numpy(x[:, 0]), torch.from_numpy(x[:, 1])).numpy()
    got = np.array([evaluator.evaluate_indices(r[0][r[0] < NUM_FEATURES], r[1][r[1] < NUM_FEATURES]) for r in x])
    assert np.abs(got - expected).max() < 1.0
