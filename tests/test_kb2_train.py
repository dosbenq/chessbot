"""kb2 trainer, exporter and quantisation-aware forward pass (skipped without the ``train`` group)."""

import json
import random
import subprocess
import sys
from pathlib import Path

import chess
import numpy as np
import pytest

torch = pytest.importorskip("torch")

from chessbot.nn import kb2_reference as REF  # noqa: E402
from chessbot.nn import kb_features as KF  # noqa: E402
from chessbot.nn.features import encode  # noqa: E402
from chessbot.nn.kb2_model import Kb2Net, numpy_forward  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
import export_kb2  # noqa: E402

VALUES = {chess.PAWN: 100, chess.KNIGHT: 320, chess.BISHOP: 330, chess.ROOK: 500, chess.QUEEN: 900}


def boards(count: int, seed: int) -> list[chess.Board]:
    return export_kb2.random_boards(count, seed, 100)


def rows_of(bs) -> torch.Tensor:
    return torch.from_numpy(np.stack([encode(b)[0] for b in bs]).astype(np.int64))


def material(board: chess.Board) -> int:
    """Side to move's material balance in cp (a learnable synthetic target)."""
    s = 0
    for p in board.piece_map().values():
        v = VALUES.get(p.piece_type, 0)
        s += v if p.color == board.turn else -v
    return s


@pytest.fixture(scope="module")
def random_net() -> Kb2Net:
    torch.manual_seed(3)
    net = Kb2Net("gather")
    with torch.no_grad():
        net.table.normal_(0, 0.12)
        net.table[-1].zero_()
        net.bias.normal_(0.3, 0.3)
        net.outw.normal_(0, 0.08)
        net.outb.normal_(0, 0.1)
        net.clip_()
    return net


def test_float_model_matches_numpy(random_net):
    bs = boards(40, 1)
    w1, b1, outw, outb = random_net.export_arrays()
    with torch.no_grad():
        got = random_net(rows_of(bs)).numpy()
    for b, g in zip(bs, got):
        us, them = KF.kb_features(b, REF.BUCKETS)
        want = numpy_forward(w1, b1, outw, outb, us, them, KF.output_head(KF.piece_count(b)))
        assert abs(g - want) < 2e-2 + 1e-4 * abs(want)


@pytest.mark.parametrize("mode", ["bag", "dense"])
def test_first_layer_modes_agree(random_net, mode):
    other = Kb2Net.from_arrays(*random_net.export_arrays(), mode=mode)
    rows = rows_of(boards(20, 2))
    with torch.no_grad():
        assert torch.allclose(random_net(rows), other(rows), atol=2e-2)


def test_export_round_trip(random_net, tmp_path):
    arrays = random_net.export_arrays()
    report = export_kb2.export(arrays, tmp_path / "net.bin", 60, seed=4)
    q = REF.decode((tmp_path / "net.bin").read_bytes())
    want = REF.quantise(*arrays)
    for key in want:
        assert np.array_equal(q[key], want[key])
    assert report["positions"] == 60 and report["mean_abs_error_cp"] < 0.1 * report["mean_abs_cp"]


def test_qat_forward_equals_integer_reference(random_net):
    bs = boards(60, 5)
    net = Kb2Net.from_arrays(*random_net.export_arrays(), mode="gather", qat=True)
    q = REF.quantise(*net.export_arrays())
    rows = rows_of(bs)
    exact = net.forward_exact(rows).numpy()
    assert exact.tolist() == [REF.evaluate_q(q, b) for b in bs]
    with torch.no_grad():  # the float32 training path differs only by the two dropped floors
        train_path = net(rows).numpy()
    assert np.max(np.abs(train_path - exact)) < 1.5


def test_qat_gradient_flows(random_net):
    net = Kb2Net.from_arrays(*random_net.export_arrays(), mode="gather", qat=True)
    loss = net(rows_of(boards(8, 6))).pow(2).mean()
    loss.backward()
    assert net.table.grad.abs().sum() > 0 and net.outw.grad.abs().sum() > 0


def test_clip_keeps_bounds():
    net = Kb2Net("gather")
    with torch.no_grad():
        net.table.fill_(5.0)
        net.bias.fill_(-5.0)
        net.outw.fill_(9.0)
    net.clip_()
    assert net.table[:-1].abs().max() <= 1.98 and net.bias.abs().max() <= 1.98 and net.outw.abs().max() <= 1.98
    assert net.table[-1].abs().max() == 0
    REF.quantise(*net.export_arrays())  # accepted by the quantiser


def make_shards(directory: Path, games: int, seed: int, with_sources: bool) -> None:
    """Synthetic shards in the ``run_selfplay`` / shard_data layout; score = material, result = its sign."""
    directory.mkdir(parents=True, exist_ok=True)
    rng = random.Random(seed)
    bs = boards(games * 4, seed)
    x = np.stack([encode(b) for b in bs]).astype(np.uint16)
    y = np.array([max(-2000, min(2000, material(b))) for b in bs], np.int16)
    result = np.sign(y).astype(np.int8)
    split = np.array([0 if rng.random() < 0.85 else 1 for _ in bs], np.uint8)
    np.savez(directory / ("s0-00000.npz" if with_sources else "s00000.npz"), x=x, y=y, result=result, split=split,
             src=np.zeros(len(bs), np.uint16))
    if with_sources:
        (directory / "sources.json").write_text(json.dumps({"sources": [{"name": "a.pgn", "id": 0}]}))
        (directory / "completed.json").write_text(json.dumps(["a.pgn"]))


def test_end_to_end_training_reduces_loss(tmp_path):
    make_shards(tmp_path / "leela", 150, 1, True)
    make_shards(tmp_path / "self", 100, 2, False)
    out = tmp_path / "run"
    cmd = [sys.executable, str(ROOT / "scripts" / "train_kb2.py"), "--out-dir", str(out),
           "--source", f"leela={tmp_path / 'leela'},lam=0.8,weight=2", "--source", f"self={tmp_path / 'self'},lam=0.5,weight=1",
           "--steps", "30", "--batch-size", "128", "--lr", "3e-3", "--device", "cpu", "--warmup", "3", "--log-every", "10",
           "--val-every", "15", "--ckpt-every", "10", "--window-rows", "400", "--check-positions", "20",
           "--export-bin", str(out / "kb2.bin")]
    done = subprocess.run(cmd, capture_output=True, text=True, cwd=ROOT)
    assert done.returncode == 0, done.stderr[-2000:]
    log = [json.loads(line) for line in (out / "log.jsonl").read_text().splitlines()]
    trains = [r["train_loss"] for r in log if "train_loss" in r]
    assert trains[-1] < trains[0]
    assert set(next(r for r in log if "train_loss_by_source" in r)["train_loss_by_source"]) == {"leela", "self"}
    prov = json.loads((out / "provenance.json").read_text())
    assert [s["name"] for s in prov["sources"]] == ["leela", "self"] and prov["sources"][0]["train_rows"] > 0
    assert prov["trained_at_commit"] and prov["result"]["export"]["positions"] == 20
    REF.decode((out / "kb2.bin").read_bytes())
    with np.load(out / "weights.npz") as z:
        assert np.abs(z["w1"]).max() <= 1.98 + 1e-6
    # resume: a finished run continues with nothing left to do; --resume is required to reuse the directory
    again = subprocess.run(cmd, capture_output=True, text=True, cwd=ROOT)
    assert again.returncode != 0
    res = subprocess.run(cmd + ["--resume"], capture_output=True, text=True, cwd=ROOT)
    assert res.returncode == 0, res.stderr[-2000:]
