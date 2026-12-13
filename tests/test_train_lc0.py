"""Training on shards (scripts/train_lc0.py): the target, the schedule and a tiny end-to-end run on CPU.

Skipped without PyTorch (the ``train`` dependency group).  Synthetic data only; no data directory.
"""

import json
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest

torch = pytest.importorskip("torch", reason="PyTorch is only installed with the 'train' dependency group")

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
import train_lc0 as L  # noqa: E402

from chessbot.nn.features import NUM_FEATURES, PAD  # noqa: E402
from chessbot.nn.shard_data import RESULT_UNKNOWN  # noqa: E402


def test_blended_target():
    y = torch.tensor([0.0, 400.0, -400.0, 400.0])
    result = torch.tensor([1, -1, 0, RESULT_UNKNOWN])
    search = torch.sigmoid(y / 400.0)
    assert torch.allclose(L.blended_target(y, result, 1.0, 400.0), search)  # lam = 1: the search value only
    half = L.blended_target(y, result, 0.5, 400.0)
    assert torch.allclose(half[:3], 0.5 * search[:3] + 0.5 * torch.tensor([1.0, 0.0, 0.5]))
    assert half[3] == search[3]  # no game result: the search value, whatever lam is
    assert torch.allclose(L.blended_target(y, result, 0.0, 400.0)[:3], torch.tensor([1.0, 0.0, 0.5]))


def test_learning_rate_schedule():
    lrs = [L.lr_at(s, 1000, 2e-3) for s in range(1000)]
    assert lrs[0] < lrs[50] < lrs[99] == pytest.approx(2e-3) and max(lrs) <= 2e-3 + 1e-12
    assert lrs[-1] == pytest.approx(2e-3 * 0.02, rel=0.05)
    assert all(a >= b - 1e-12 for a, b in zip(lrs[99:], lrs[100:]))


def synthetic_rows(rng, n):
    """Positions whose value is a function of one feature, so a net can learn it."""
    x = np.full((n, 2, 32), PAD, np.uint16)
    key = rng.integers(0, 6, n)
    x[:, 0, 0] = key
    x[:, 0, 1] = 100 + rng.integers(0, 40, n)
    x[:, 1, 0] = 384 + key
    x[:, 1, 1] = 500 + rng.integers(0, 40, n)
    return x, ((key - 2.5) * 120).astype(np.int16)


def make_data(root: Path):
    rng = np.random.default_rng(0)
    lc0 = root / "lc0_dataset"
    lc0.mkdir(parents=True)
    (lc0 / "sources.json").write_text(json.dumps({"sources": [{"id": 0, "name": "a.tar"}, {"id": 1, "name": "b.tar"}]}))
    (lc0 / "completed.json").write_text(json.dumps(["a.tar"]))  # b.tar is "still running"
    for src, shard in ((0, 0), (0, 1), (1, 0)):
        x, y = synthetic_rows(rng, 600)
        split = (np.arange(600) // 4 % 10 == 9).astype(np.uint8)  # a tenth is validation
        np.savez(lc0 / f"s{src:04d}-{shard:05d}.npz", x=x, y=y, result=np.sign(y).astype(np.int8), split=split,
                 src=np.full(600, src, np.uint16))
    ds = root / "dataset"
    ds.mkdir()
    for name, n in (("train", 1500), ("val", 300), ("test", 300)):
        x, y = synthetic_rows(rng, n)
        np.save(ds / f"{name}_x.npy", x)
        np.save(ds / f"{name}_y.npy", y)
        np.save(ds / f"{name}_white_to_move.npy", np.ones(n, np.uint8))
        np.save(ds / f"{name}_depth.npy", np.full(n, 20, np.uint8))


def run_cli(root: Path, name: str, *extra: str):
    cmd = [sys.executable, str(ROOT / "scripts" / "train_lc0.py"), "--data-dir", str(root), "--name", name, "--device", "cpu",
           "--epochs", "3", "--batch-size", "128", "--lr", "5e-3", "--bench-steps", "3", "--window-rows", "400", *extra]
    return subprocess.run(cmd, capture_output=True, text=True, timeout=300, cwd=ROOT)


@pytest.mark.parametrize("kind,lam", [("lc0", 0.6), ("lichess", 1.0), ("mixed", 0.7)])
def test_end_to_end_run(tmp_path, kind, lam):
    make_data(tmp_path)
    done = run_cli(tmp_path, "t", "--data", kind, "--lam", str(lam))
    assert done.returncode == 0, done.stdout + done.stderr
    run = tmp_path / "lc0_runs" / "t"
    assert (run / "done").exists() and not (run / "failed").exists()
    summary = json.loads((run / "summary.json").read_text())
    assert summary["data"] == kind and summary["hidden"] == 256 and summary["epochs"] == 3
    train_lc0 = 2 * 540  # two shards of the complete source, 540 train rows each
    assert summary["train_rows_lc0"] == {"lc0": train_lc0, "lichess": 0, "mixed": train_lc0}[kind]
    assert summary["train_rows_lichess"] == {"lc0": 0, "lichess": 1500, "mixed": 1500}[kind]
    assert summary["val_rows_lc0"] == 120 and summary["val_rows_lichess"] == 300
    assert not any("b.tar" in s for s in summary["lc0_sources_used"])
    hist = summary["history"]
    assert hist[-1]["train_loss"] < hist[0]["train_loss"]
    assert summary["numpy_parity"]["max_abs_diff_cp"] < 0.05
    weights = run / "weights.npz"
    assert summary["weights_sha256"] == L.file_sha256(weights)
    assert summary["throughput"]["gpu_rows_per_second"] > 0
    with np.load(weights, allow_pickle=False) as w:
        assert w["ft_weight"].shape == (NUM_FEATURES, 256) and w["ft_bias"].shape == (256,)
    # the export script of the compiled core accepts it
    out = tmp_path / "net.bin"
    exported = subprocess.run([sys.executable, str(ROOT / "scripts" / "export_net_for_core.py"), str(out), "--weights", str(weights)],
                              capture_output=True, text=True, cwd=ROOT)
    assert exported.returncode == 0, exported.stderr
    assert out.exists()
    # nothing was written to the inputs
    assert sorted(p.name for p in (tmp_path / "lc0_dataset").iterdir()) == sorted(
        ["sources.json", "completed.json", "s0000-00000.npz", "s0000-00001.npz", "s0001-00000.npz"])


def test_same_seed_same_weights(tmp_path):
    make_data(tmp_path)
    for name in ("a", "b"):
        assert run_cli(tmp_path, name, "--data", "mixed", "--lam", "0.7", "--bench-steps", "0").returncode == 0
    sums = [json.loads((tmp_path / "lc0_runs" / n / "summary.json").read_text())["weights_sha256"] for n in "ab"]
    assert sums[0] == sums[1]
