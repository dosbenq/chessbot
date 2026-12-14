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
import run_lc0_experiment as experiment  # noqa: E402

from chessbot.nn.features import NUM_FEATURES, PAD  # noqa: E402
from chessbot.nn.shard_data import RESULT_UNKNOWN  # noqa: E402


def r2_fixture(tmp_path, monkeypatch):
    """Small restart state with successful cached checks and three requested networks."""
    from types import SimpleNamespace

    grid = {"runs_dirname": "runs", "logs_dirname": "logs", "match": {"nodes": 100},
            "opponent": {"name": "parent", "weights": "parent.npz"}, "export_check": {"positions": 3}}
    grid_path = tmp_path / "grid.json"
    grid_path.write_text(json.dumps(grid))
    cfg = experiment.R2(SimpleNamespace(grid=grid_path, data_dir=tmp_path, work=tmp_path / "work", smoke=False))
    rd = cfg.rd("candidate")
    rd.mkdir()
    (rd / "weights.npz").write_bytes(b"private weights fixture")
    (cfg.work / "candidate.bin").write_bytes(b"exact")
    integer = experiment.int_net(cfg.work, "candidate")
    integer.write_bytes(b"integer")
    experiment.jwrite(rd / "export_check.json", {"ok": True, "positions": 3, "float_bit_equal": 3, "cp_equal": 3,
                                                   "bin_sha256": experiment.sha256(cfg.work / "candidate.bin")})
    experiment.jwrite(rd / "int_export.json", {"export": "ok", "ok": True, "bin_sha256": experiment.sha256(integer),
                                                 "parity": {"positions": 3, "sums_equal": 3, "centipawns_equal": 3,
                                                            "vector_equals_portable": 3}})
    monkeypatch.setattr(experiment.export, "read_arrays", lambda *args: "arrays")
    monkeypatch.setattr(experiment.export, "quantise_int", lambda arrays: "quantised")
    monkeypatch.setattr(experiment.export, "encode_int", lambda quantised: b"reference")
    (cfg.work / "parent_int.bin").write_bytes(b"reference")
    (cfg.work / "eval_net_int.bin").write_bytes(b"reference")
    monkeypatch.setattr(experiment.subprocess, "run", lambda *args, **kwargs: pytest.fail("match was dispatched"))
    return cfg


@pytest.mark.parametrize("failure", ["cached_exact", "cached_integer", "refused", "missing", "replaced", "exact_missing"])
def test_r2_restart_rejects_invalid_candidate_before_match(tmp_path, monkeypatch, failure):
    cfg = r2_fixture(tmp_path, monkeypatch)
    rd = cfg.rd("candidate")
    exact, integer = rd / "export_check.json", rd / "int_export.json"
    if failure == "cached_exact":
        record = experiment.jread(exact)
        record["ok"] = False
        experiment.jwrite(exact, record)
    elif failure == "cached_integer":
        record = experiment.jread(integer)
        record["ok"] = False
        experiment.jwrite(integer, record)
    elif failure == "refused":
        experiment.jwrite(integer, {"export": "refused", "ok": False})
    elif failure == "missing":
        experiment.int_net(cfg.work, "candidate").unlink()
    elif failure == "replaced":
        experiment.int_net(cfg.work, "candidate").write_bytes(b"wrong")
    else:
        (cfg.work / "candidate.bin").unlink()
    with pytest.raises(SystemExit):
        experiment.play_r2(cfg, experiment.r2_spec(cfg.work, experiment.int_net(cfg.work, "candidate")),
                           experiment.r2_spec(cfg.work, experiment.int_net(cfg.work, "parent")),
                           log=cfg.match_log("screening"), seed=1, nodes=100, fixed_pairs=1)


@pytest.mark.parametrize("name", ["parent", "eval_net"])
@pytest.mark.parametrize("failure", ["missing", "replaced"])
def test_r2_restart_rejects_invalid_reference_before_match(tmp_path, monkeypatch, name, failure):
    cfg = r2_fixture(tmp_path, monkeypatch)
    path = experiment.int_net(cfg.work, name)
    if failure == "missing":
        path.unlink()
    else:
        path.write_bytes(b"wrong")
    with pytest.raises(SystemExit):
        experiment.play_r2(cfg, experiment.r2_spec(cfg.work, experiment.int_net(cfg.work, "candidate")),
                           experiment.r2_spec(cfg.work, path), log=cfg.match_log("ladder"), seed=1, nodes=100, fixed_pairs=1)


def test_r2_qat_refusal_keeps_parent_without_match(tmp_path, monkeypatch):
    cfg = r2_fixture(tmp_path, monkeypatch)
    cfg.grid.update({"runs": [{"name": "candidate", "data": "mixed", "lam": 0.7, "epochs": 10}],
                     "qat": {"name": "qat", "fraction_of_long_schedule": 0.1, "lr": 0.0002, "seed": 1,
                             "keep_rule": "positive lower bound", "match": {"seed": 2, "fixed_pairs": 1}}})
    monkeypatch.setattr(experiment, "r2_train_one", lambda *args, **kwargs: cfg.rd("qat").mkdir(exist_ok=True))
    monkeypatch.setattr(experiment, "r2_export_check", lambda cfg, name: {"export": "refused"})
    assert experiment.r2_qat(cfg, "candidate")["final"] == "candidate"
    assert "skipped" in experiment.jread(cfg.rd("qat") / "match_qat.json")
    assert experiment.r2_qat(cfg, "candidate")["final"] == "candidate"  # restart with cached refusal and skip


@pytest.mark.parametrize("skipped", [True, False])
def test_r2_confirmation_requires_only_logs_of_played_matches(tmp_path, monkeypatch, skipped):
    cfg = r2_fixture(tmp_path, monkeypatch)
    cfg.grid.update({"qat": {"name": "qat"}, "opponent": {"name": "parent"},
                     "confirmation": {"seed": 3, "elo0": 0, "elo1": 10}})
    cfg.rd("qat").mkdir()
    experiment.jwrite(cfg.rd("qat") / "match_qat.json", {"skipped": "refused"} if skipped else {"pairs": 1})
    cfg.match_log("screening").write_text(json.dumps({"population": 10, "opening_ids": [1]}) + "\n")
    def dispatch(*args, **kwargs):
        assert kwargs["exclude"] == [cfg.match_log("screening")]
        raise RuntimeError("reached confirmation match")
    monkeypatch.setattr(experiment, "play_r2", dispatch)
    if skipped:
        with pytest.raises(RuntimeError, match="reached confirmation match"):
            experiment.r2_confirm(cfg, "candidate")
    else:
        with pytest.raises(SystemExit, match="required match log is missing"):
            experiment.r2_confirm(cfg, "candidate")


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


# ---------------------------------------------------------------- issue #136: quantisation-aware training

import export_net_for_core as export  # noqa: E402

from chessbot.nn.model import EvalNet  # noqa: E402

# The loss sequence of the pre-#136 code (``scripts/train_lc0.py`` at the commit of PR 110) on this data:
# ``--data mixed --lam 0.7 --bench-steps 0`` with the other options of ``run_cli``, seed 0, CPU.
GOLDEN_FLAG_OFF_LOSSES = [0.005959528312087059, 0.009599414467811585, 0.003559432551264763]


def reference_losses(root: Path, kind: str, lam: float, epochs: int, batch_size: int, lr: float, window_rows: int):
    """The training loop of #107 written out again here (its step, schedule and data order): the per-epoch mean loss."""
    import argparse

    args = argparse.Namespace(data_dir=str(root), data=kind, seed=0, window_rows=window_rows, max_shards=None, max_lichess_chunks=None,
                              val_limit=None)
    completed = json.loads((root / "lc0_dataset" / "completed.json").read_text())
    torch.manual_seed(0)
    reader, _, _, _ = L.build_data(args, completed)
    total = (len(reader) // batch_size) * epochs
    net = EvalNet(256, "dense")
    opt = torch.optim.Adam(net.parameters(), lr=lr)
    step, losses = 0, []
    for epoch in range(epochs):
        running, count = torch.zeros(()), 0
        for x, y, r in L.tensor_batches(reader, epoch, batch_size):
            for group in opt.param_groups:
                group["lr"] = L.lr_at(step, total, lr)
            pred = net(x[:, 0], x[:, 1])
            loss = ((torch.sigmoid(pred / 400.0) - L.blended_target(y, r, lam, 400.0)) ** 2).mean()
            opt.zero_grad(set_to_none=True)
            loss.backward()
            opt.step()
            running += loss.detach()
            count += 1
            step += 1
        losses.append(float(running) / count)
    return losses


def test_flag_off_is_the_training_of_107(tmp_path):
    """Without --qat (and --init-weights, fractional epochs) the loss sequence is unchanged, bit for bit."""
    make_data(tmp_path)
    assert run_cli(tmp_path, "t", "--data", "mixed", "--lam", "0.7", "--bench-steps", "0").returncode == 0
    summary = json.loads((tmp_path / "lc0_runs" / "t" / "summary.json").read_text())
    losses = [h["train_loss"] for h in summary["history"]]
    assert summary["qat"] is None and summary["init_weights_sha256"] is None
    assert losses == reference_losses(tmp_path, "mixed", 0.7, 3, 128, 5e-3, 400)  # equal to the loop of #107 written out
    assert losses == pytest.approx(GOLDEN_FLAG_OFF_LOSSES, rel=1e-5)  # and to what the old code produced


def test_fake_quant_grid_clip_and_straight_through_gradient():
    x = torch.tensor([0.0, 0.003, 0.004, -0.0041, 1.0 / 128 / 2, 3.0 / 128 / 2, 300.0, -300.0], requires_grad=True)
    q = L.fake_quant(x, 7)
    grid = q.detach() * 128
    assert torch.equal(grid, torch.round(grid))  # on the grid 2^-7
    assert q.detach().tolist()[:6] == [0.0, 0.0, 1 / 128, -1 / 128, 0.0, 2 / 128]  # ties to even, like rint
    assert q.detach()[6] == 32767 / 128 and q.detach()[7] == -32767 / 128  # clipped to the int16 range
    q.sum().backward()
    assert x.grad.tolist() == [1.0] * 6 + [0.0, 0.0]  # identity inside the range, zero outside


def tiny_net(seed=0):
    torch.manual_seed(seed)
    net = EvalNet(256, "dense")
    with torch.no_grad():
        net.table[:NUM_FEATURES].normal_(0.0, 0.15)
        net.out.weight.normal_(0.0, 0.1)
    return net


def test_qat_forward_is_the_rounded_network():
    net = tiny_net()
    rng = np.random.default_rng(1)
    x, _ = synthetic_rows(rng, 64)
    idx = torch.from_numpy(x.astype(np.int64))
    pred = L.qat_forward(net, idx[:, 0], idx[:, 1])
    snapped = L.snapped_copy(net, torch.device("cpu"))
    assert torch.allclose(pred, snapped(idx[:, 0], idx[:, 1]), atol=1e-3)  # the same function as the rounded float network
    for tensor, shift in ((snapped.table[:NUM_FEATURES], 7), (snapped.bias, 7), (snapped.out.weight, 12), (snapped.out.bias, 19)):
        scaled = tensor.detach() * 2.0**shift
        assert torch.equal(scaled, torch.round(scaled))  # on the grids of the integer format


def refusal(net, path: Path):
    """What the integer export of ``net`` says: the exporter reads the file (value limit 64) and then checks the loader's bounds."""
    np.savez(path, **net.export_arrays())
    try:
        export.quantise_int(export.read_arrays(path, "psq768-v1"))
    except ValueError as exc:
        return str(exc)
    return None


def test_qat_projection_restores_the_exporters_bounds(tmp_path):
    net = tiny_net()
    with torch.no_grad():
        net.table[:100, 3] = 5.0  # 64 entries of 5.0 in one column: bias + 320 > 256, the loader would refuse it
        net.table[200:300, 4] = -5.0
        net.table[0, 5] = 90.0  # above the exporter's 64
    assert refusal(net, tmp_path / "a.npz") is not None  # the value above 64 is refused first
    with torch.no_grad():
        net.table[0, 5] = 1.0
    assert "overflow" in refusal(net, tmp_path / "b.npz")  # then the columns
    with torch.no_grad():
        net.table[0, 5] = 90.0
    touched = L.qat_project(net)
    assert touched >= 2
    L.qat_snap(net)
    assert refusal(net, tmp_path / "c.npz") is None  # no longer refused
    assert np.abs(net.export_arrays()["ft_weight"]).max() <= 64.0
    fine = tiny_net(1)  # a network that is fine is left alone
    before = fine.table.detach().clone()
    assert L.qat_project(fine) == 0 and torch.equal(fine.table, before)


def int_error(root: Path, name: str, positions: int = 300) -> dict:
    weights = root / "lc0_runs" / name / "weights.npz"
    q = export.quantise_int(export.read_arrays(weights, "psq768-v1"))
    return export.quantisation_error(weights, export.encode_int(q), positions, 7)


def test_qat_run_exports_with_a_smaller_rounding_error(tmp_path):
    """Same data, seed and schedule with and without --qat: the integer export of the QAT network is closer to its float network."""
    make_data(tmp_path)
    assert run_cli(tmp_path, "plain", "--data", "lichess", "--bench-steps", "0").returncode == 0
    done = run_cli(tmp_path, "qat", "--data", "lichess", "--bench-steps", "0", "--qat")
    assert done.returncode == 0, done.stdout + done.stderr
    summary = json.loads((tmp_path / "lc0_runs" / "qat" / "summary.json").read_text())
    assert summary["qat"]["ft_shift"] == 7 and summary["qat"]["out_shift"] == 12
    plain, qat = int_error(tmp_path, "plain"), int_error(tmp_path, "qat")
    assert qat["largest_abs_difference_cp"] < plain["largest_abs_difference_cp"]
    assert qat["mean_abs_difference_cp"] < plain["mean_abs_difference_cp"]
    assert qat["largest_abs_difference_cp"] < 0.5  # by construction: the saved weights are on the grid
    assert summary["history"][-1]["train_loss"] < summary["history"][0]["train_loss"]


def test_fine_tune_from_weights_with_fractional_epochs(tmp_path):
    make_data(tmp_path)
    assert run_cli(tmp_path, "base", "--data", "lichess", "--bench-steps", "0").returncode == 0
    base = tmp_path / "lc0_runs" / "base" / "weights.npz"
    done = run_cli(tmp_path, "ft", "--data", "lichess", "--bench-steps", "0", "--qat", "--init-weights", str(base), "--epochs", "1.4",
                   "--lr", "5e-4", "--runs-dirname", "other_runs")
    assert done.returncode == 0, done.stdout + done.stderr
    summary = json.loads((tmp_path / "other_runs" / "ft" / "summary.json").read_text())
    steps_per_epoch = 1500 // 128
    assert summary["steps"] == round(steps_per_epoch * 1.4) and len(summary["history"]) == 2
    assert summary["init_weights_sha256"] == L.file_sha256(base)
    assert not (tmp_path / "lc0_runs" / "ft").exists()
