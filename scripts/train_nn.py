"""Train the evaluation network by imitating the engine scores in the prepared dataset (#32).

One command trains, exports and checks one network:

    uv run --group train python scripts/train_nn.py --data-dir data --hidden 128 --epochs 40 \
        --export chessbot/nn/weights/eval_net.npz --final

Short equal-budget comparison of the three allowed hidden sizes (same seed, same data, same steps):

    uv run --group train python scripts/train_nn.py --data-dir data --compare --epochs 4

Loss.  Label and prediction are both mapped to an expected result, ``sigmoid(cp / K)``, and the loss
is the mean squared error between the two.  ``K = 400`` cp (``--k``): a position worth +400 cp is
then expected to score 73%.  Reasons: (1) Lichess fits its win-probability curve with a slope of
about 1/272 per cp on human games, and engine-versus-engine games, which is the kind of play the
labels describe, are more decisive per cp, so a somewhat larger K is not unusual; (2) with K = 400
the clipped label of +-2000 cp (also every forced mate, 13.5% of the data) maps to 0.993 / 0.007, not
exactly 1 / 0, so those positions keep pulling the output up until it is well above 1500 cp but they
do not dominate the loss, and a +-2000 error in the tail costs almost nothing; (3) the middle of the
curve, where evaluation differences decide moves, keeps a usable gradient (slope 1/1600 per cp at 0).

Not tuned on the test split: ``--final`` evaluates the test split exactly once, after training.
Data is read from ``<data-dir>/dataset`` (never written); checkpoints and logs go to
``<data-dir>/runs/`` (git-ignored).  The Apple GPU (``mps``) is used when available.
"""

from __future__ import annotations

import argparse
import json
import math
import queue
import subprocess
import sys
import threading
import time
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F_nn

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from chessbot.nn.dataset import DATASET_DIRNAME, Split, load_split  # noqa: E402
from chessbot.nn.features import NUM_FEATURES, PAD, TARGET_CLIP  # noqa: E402
from chessbot.nn.infer import HIDDEN_SIZES, NetworkEvaluator  # noqa: E402
from chessbot.nn.model import DEFAULT_K, EvalNet  # noqa: E402

PIECE_CP = np.array([100.0, 300.0, 300.0, 500.0, 900.0, 0.0], dtype=np.float32)  # kings cancel anyway


def material_lookup_table(device: torch.device) -> torch.Tensor:
    """Lookup table (PAD + 1,) returning centipawn piece value for own-piece indices ``0..383``."""
    table = np.zeros(PAD + 1, dtype=np.float32)
    idx = np.arange(384, dtype=np.int32)
    piece = np.minimum(idx // 64, 5)
    table[:384] = PIECE_CP[piece]
    return torch.from_numpy(table).to(device)


def torch_material_diff_cp(rows: torch.Tensor, mat_table: torch.Tensor) -> torch.Tensor:
    """Plain material count in cp (side to move minus opponent), vectorized on ``rows`` ``(B, 2, 32)``."""
    return mat_table[rows[:, 0]].sum(dim=1) - mat_table[rows[:, 1]].sum(dim=1)


def pick_device(name: str) -> torch.device:
    if name != "auto":
        return torch.device(name)
    if torch.backends.mps.is_available():
        return torch.device("mps")
    return torch.device("cpu")


def sync(device: torch.device) -> None:
    if device.type == "mps":
        torch.mps.synchronize()


def to_result(cp, k: float):
    return torch.sigmoid(cp / k)


def batches(split: Split, batch_size: int, seed: int, epoch: int, limit: int | None, prefetch: int = 6):
    """Shuffled batches as int64 index tensors and float32 targets, produced by a background thread."""
    n = len(split) if limit is None else min(limit, len(split))
    order = np.random.default_rng([seed, epoch]).permutation(n)
    out: queue.Queue = queue.Queue(maxsize=prefetch)

    def produce() -> None:
        for start in range(0, n - batch_size + 1, batch_size):  # drop the last partial batch
            idx = np.sort(order[start : start + batch_size])
            rows = split.x[idx].astype(np.int64)
            out.put((torch.from_numpy(rows), torch.from_numpy(split.y[idx].astype(np.float32))))
        out.put(None)

    threading.Thread(target=produce, daemon=True).start()
    while (item := out.get()) is not None:
        yield item


@torch.no_grad()
def evaluate(net: EvalNet, split: Split, device: torch.device, k: float, limit: int | None = None) -> dict:
    """Mean squared error in result space, plus centipawn MAE/RMSE, over (a prefix of) a split."""
    net.eval()
    n = len(split) if limit is None else min(limit, len(split))
    sq = ab = sq_cp = 0.0
    for start in range(0, n, 65536):
        rows = torch.from_numpy(np.asarray(split.x[start : min(start + 65536, n)]).astype(np.int64)).to(device)
        y = torch.from_numpy(split.y[start : min(start + 65536, n)].astype(np.float32)).to(device)
        pred = net(rows[:, 0], rows[:, 1])
        sq += float(((to_result(pred, k) - to_result(y, k)) ** 2).sum())
        ab += float((pred - y).abs().sum())
        sq_cp += float(((pred - y) ** 2).sum())
    net.train()
    return {"loss": sq / n, "mae_cp": ab / n, "rmse_cp": math.sqrt(sq_cp / n), "n": n}


@torch.no_grad()
def evaluate_detailed(net: EvalNet, split: Split, device: torch.device, k: float, limit: int | None = None) -> dict:
    """Overall and slice metrics (material balance, compensation, overconfidence, STM offset)."""
    net.eval()
    n = len(split) if limit is None else min(limit, len(split))
    preds = np.empty(n, dtype=np.float32)
    preds_flip = np.empty(n, dtype=np.float32)
    mat = np.empty(n, dtype=np.float32)
    for start in range(0, n, 65536):
        end = min(start + 65536, n)
        x_np = np.asarray(split.x[start:end])
        mat[start:end] = material_diff_cp(x_np)
        rows = torch.from_numpy(x_np.astype(np.int64)).to(device)
        preds[start:end] = net(rows[:, 0], rows[:, 1]).cpu().numpy()
        preds_flip[start:end] = net(rows[:, 1], rows[:, 0]).cpu().numpy()
    net.train()

    y = np.asarray(split.y[:n], dtype=np.float32)
    rp = 1.0 / (1.0 + np.exp(-np.clip(preds, -80 * k, 80 * k) / k))
    ry = 1.0 / (1.0 + np.exp(-np.clip(y, -80 * k, 80 * k) / k))
    sq = (rp - ry) ** 2
    ab = np.abs(preds - y)
    sq_cp = (preds - y) ** 2
    stm_sum = preds + preds_flip

    def summarize(mask: np.ndarray) -> dict:
        cnt = int(mask.sum())
        if cnt == 0:
            return {"n": 0}
        return {
            "n": cnt,
            "share_pct": round(100.0 * cnt / n, 2),
            "loss": round(float(sq[mask].mean()), 6),
            "mae_cp": round(float(ab[mask].mean()), 2),
            "rmse_cp": round(float(np.sqrt(sq_cp[mask].mean())), 2),
            "mean_mat_cp": round(float(mat[mask].mean()), 1),
            "mean_y_cp": round(float(y[mask].mean()), 1),
            "mean_pred_cp": round(float(preds[mask].mean()), 1),
            "bias_cp": round(float((preds[mask] - y[mask]).mean()), 1),
            "pred_ge500_pct": round(float(100.0 * (preds[mask] >= 500.0).mean()), 3),
            "pred_ge500_while_y_le0_pct": round(float(100.0 * ((preds[mask] >= 500.0) & (y[mask] <= 0.0)).mean()), 3),
        }

    comp = y - mat
    slices = {
        "overall": summarize(np.ones(n, dtype=bool)),
        "behind_all": summarize(mat < 0),
        "behind_6plus": summarize(mat <= -600),
        "behind_3to5": summarize((mat > -600) & (mat <= -300)),
        "behind_1to2": summarize((mat > -300) & (mat < 0)),
        "behind_3plus": summarize(mat <= -300),
        "level": summarize(mat == 0),
        "ahead_all": summarize(mat > 0),
        "behind_no_comp": summarize((mat < 0) & (comp < 100)),
        "behind_mod_comp": summarize((mat < 0) & (comp >= 100) & (comp < 300)),
        "behind_strong_comp": summarize((mat < 0) & (comp >= 300) & (comp < 600)),
        "behind_huge_comp": summarize((mat < 0) & (comp >= 600)),
    }
    return {
        "slices": slices,
        "stm_offset_mean_cp": round(float(stm_sum.mean()), 2),
        "stm_offset_median_cp": round(float(np.median(stm_sum)), 2),
        "pred_ge500_behind_count": int(((preds >= 500.0) & (mat < 0)).sum()),
        "pred_ge500_behind_3plus_count": int(((preds >= 500.0) & (mat <= -300)).sum()),
    }


def material_diff_cp(x: np.ndarray) -> np.ndarray:
    """Plain material count (100/300/300/500/900) in cp, side to move minus other side, from the features."""
    total = np.zeros(len(x), dtype=np.float32)
    for view, sign in ((0, 1.0), (1, -1.0)):
        idx = x[:, view].astype(np.int32)
        real = idx < NUM_FEATURES
        piece = np.minimum((idx % 384) // 64, 5)
        own = real & (idx < 384)
        total += sign * (PIECE_CP[piece] * own).sum(axis=1)
    return total


def reference_losses(train: Split, other: Split, k: float) -> dict:
    """Constant predictor and material count, fitted on a train subset, scored on ``other``."""
    n = min(len(train), 2_000_000)
    y_tr = torch.from_numpy(train.y[:n].astype(np.float32))
    constant = float(to_result(y_tr, k).mean())  # best constant in result space
    y = to_result(torch.from_numpy(other.y.astype(np.float32)), k)
    const_loss = float(((y - constant) ** 2).mean())
    m_tr = torch.from_numpy(material_diff_cp(np.asarray(train.x[:n])))
    best = min(
        (float(((to_result(s * m_tr, k) - to_result(y_tr, k)) ** 2).mean()), s) for s in np.linspace(0.2, 3.0, 57)
    )
    scale = best[1]
    m = torch.from_numpy(material_diff_cp(np.asarray(other.x)))
    material_loss = float(((to_result(scale * m, k) - y) ** 2).mean())
    return {
        "constant_result": constant,
        "constant_loss": const_loss,
        "material_scale": float(scale),
        "material_loss": material_loss,
    }


def compute_targets_and_weights(
    y: torch.Tensor,
    mat_cp: torch.Tensor,
    *,
    mat_blend: float = 0.0,
    mat_scale: float = 1.0,
    comp_downweight: float = 0.0,
    comp_margin: float = 250.0,
    comp_min_weight: float = 0.05,
    comp_exclude: float | None = None,
    disagree_downweight: float = 0.0,
    disagree_margin: float = 400.0,
    behind_weight: float = 1.0,
) -> tuple[torch.Tensor, torch.Tensor]:
    """Compute adjusted training targets and per-example weights from material balance."""
    y_target = y
    if mat_blend > 0.0:
        mat_target = torch.clamp(mat_scale * mat_cp, -float(TARGET_CLIP), float(TARGET_CLIP))
        y_target = (1.0 - mat_blend) * y + mat_blend * mat_target

    weights = torch.ones_like(y)
    behind = mat_cp < 0.0
    if behind_weight != 1.0:
        weights = torch.where(behind, weights * behind_weight, weights)
    if comp_downweight > 0.0:
        excess = torch.clamp((y - mat_cp) - comp_margin, min=0.0)
        comp_w = torch.clamp(1.0 / (1.0 + (excess / comp_downweight) ** 2), min=comp_min_weight)
        weights = torch.where(behind, weights * comp_w, weights)
    if comp_exclude is not None:
        drop = behind & ((y - mat_cp) >= comp_exclude)
        weights = torch.where(drop, torch.zeros_like(weights), weights)
    if disagree_downweight > 0.0:
        dis = torch.clamp((y - mat_cp).abs() - disagree_margin, min=0.0)
        weights = weights * torch.clamp(1.0 / (1.0 + (dis / disagree_downweight) ** 2), min=comp_min_weight)
    return y_target, weights


def train(args, train_split: Split, val_split: Split, hidden: int, device: torch.device, log) -> tuple[EvalNet, list]:
    torch.manual_seed(args.seed)
    net = EvalNet(hidden, args.mode).to(device)
    if args.weight_decay > 0.0:
        opt = torch.optim.AdamW(net.parameters(), lr=args.lr, weight_decay=args.weight_decay)
    else:
        opt = torch.optim.Adam(net.parameters(), lr=args.lr)
    mat_table = material_lookup_table(device)
    n_train = len(train_split) if args.train_limit is None else min(args.train_limit, len(train_split))
    steps_per_epoch = n_train // args.batch_size
    total = steps_per_epoch * args.epochs
    warmup = min(200, total // 10)
    uses_reweighting = (
        args.mat_blend > 0.0
        or args.comp_downweight > 0.0
        or args.comp_exclude is not None
        or args.disagree_downweight > 0.0
        or args.behind_weight != 1.0
    )

    def lr_at(step: int) -> float:
        if step < warmup:
            return args.lr * (step + 1) / warmup
        progress = (step - warmup) / max(1, total - warmup)
        return args.lr * (0.02 + 0.98 * 0.5 * (1 + math.cos(math.pi * progress)))

    history = []
    step = 0
    t0 = time.time()
    for epoch in range(args.epochs):
        running = torch.zeros((), device=device)
        count = 0
        for rows, y in batches(train_split, args.batch_size, args.seed, epoch, args.train_limit):
            rows, y = rows.to(device), y.to(device)
            for group in opt.param_groups:
                group["lr"] = lr_at(step)
            pred = net(rows[:, 0], rows[:, 1])
            if uses_reweighting:
                mat_cp = torch_material_diff_cp(rows, mat_table)
                y_target, w = compute_targets_and_weights(
                    y,
                    mat_cp,
                    mat_blend=args.mat_blend,
                    mat_scale=args.mat_scale,
                    comp_downweight=args.comp_downweight,
                    comp_margin=args.comp_margin,
                    comp_min_weight=args.comp_min_weight,
                    comp_exclude=args.comp_exclude,
                    disagree_downweight=args.disagree_downweight,
                    disagree_margin=args.disagree_margin,
                    behind_weight=args.behind_weight,
                )
                sq_err = (to_result(pred, args.k) - to_result(y_target, args.k)) ** 2
                w_sum = w.sum()
                loss = (sq_err * w).sum() / torch.clamp(w_sum, min=1.0)
            else:
                y_target = y
                loss = ((to_result(pred, args.k) - to_result(y_target, args.k)) ** 2).mean()
            if args.cp_loss_weight > 0.0:
                loss = loss + args.cp_loss_weight * F_nn.smooth_l1_loss(
                    pred / args.k, y_target / args.k, beta=0.5
                )
            if args.stm_sym_weight > 0.0:
                pred_flip = net(rows[:, 1], rows[:, 0])
                stm_loss = (((pred + pred_flip - args.stm_target_cp) / args.k) ** 2).mean()
                loss = loss + args.stm_sym_weight * stm_loss
            opt.zero_grad(set_to_none=True)
            loss.backward()
            opt.step()
            running += loss.detach()
            count += 1
            step += 1
        sync(device)
        val = evaluate(net, val_split, device, args.k, args.val_limit)
        record = {
            "hidden": hidden,
            "epoch": epoch + 1,
            "train_loss": float(running) / max(1, count),
            "val_loss": val["loss"],
            "val_mae_cp": val["mae_cp"],
            "val_rmse_cp": val["rmse_cp"],
            "lr": lr_at(step - 1),
            "seconds": round(time.time() - t0, 1),
        }
        history.append(record)
        log(record)
    return net, history


def export_and_check(net: EvalNet, split: Split, k: float, path: Path | None, count: int = 4096) -> dict:
    """Export the weights (if a path is given) and compare NumPy inference with PyTorch (CPU)."""
    arrays = net.export_arrays()
    if path is not None:
        path.parent.mkdir(parents=True, exist_ok=True)
        np.savez(path, **arrays)
    evaluator = NetworkEvaluator(path) if path is not None else None
    cpu = EvalNet.from_arrays(arrays, "bag").eval()  # independent module on CPU, embedding-bag path
    x = np.asarray(split.x[:count]).astype(np.int64)
    with torch.no_grad():
        ref = cpu(torch.from_numpy(x[:, 0]), torch.from_numpy(x[:, 1])).numpy()
    worst = 0.0
    if evaluator is not None:
        for row, expected in zip(x, ref):
            us, them = row[0][row[0] < NUM_FEATURES], row[1][row[1] < NUM_FEATURES]
            worst = max(worst, abs(evaluator.evaluate_indices(us, them) - float(expected)))
    return {"positions": int(count), "max_abs_diff_cp": worst}


def git_commit() -> str:
    try:
        sha = subprocess.run(["git", "rev-parse", "HEAD"], capture_output=True, text=True, check=True).stdout.strip()
        dirty = subprocess.run(["git", "status", "--porcelain", "--untracked-files=no"], capture_output=True, text=True).stdout.strip()
        return sha + (" (with uncommitted changes)" if dirty else "")
    except Exception:  # noqa: BLE001
        return "unknown"


def default_provenance_path(export_path: Path) -> Path:
    """Keep v1's PROVENANCE.json intact when exporting candidate or v2 weights."""
    if export_path.name == "eval_net.npz":
        return export_path.with_name("PROVENANCE.json")
    return export_path.with_name(f"PROVENANCE_{export_path.stem}.json")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--data-dir", default="data", help="directory holding dataset/ (read only) and runs/")
    parser.add_argument("--dataset-dirname", default=DATASET_DIRNAME, help="train dataset subdirectory under --data-dir")
    parser.add_argument("--eval-dataset-dirname", default=None, help="val/test dataset subdirectory (defaults to --dataset-dirname)")
    parser.add_argument("--hidden", type=int, default=128, choices=HIDDEN_SIZES)
    parser.add_argument("--epochs", type=int, default=30)
    parser.add_argument("--batch-size", type=int, default=16384)
    parser.add_argument("--lr", type=float, default=2e-3)
    parser.add_argument("--weight-decay", type=float, default=0.0)
    parser.add_argument("--k", type=float, default=DEFAULT_K, help="expected-result scale, cp")
    parser.add_argument("--seed", type=int, default=0)
    parser.add_argument("--device", default="auto", help="auto, mps or cpu")
    parser.add_argument("--mode", default="dense", choices=("bag", "dense"), help="first-layer implementation")
    parser.add_argument("--train-limit", type=int, default=None, help="use only this many training positions")
    parser.add_argument("--val-limit", type=int, default=None)
    parser.add_argument("--mat-blend", type=float, default=0.0, help="blend target toward clipped material diff in [0, 1]")
    parser.add_argument("--mat-scale", type=float, default=1.0, help="multiplier applied to material diff for --mat-blend")
    parser.add_argument("--comp-downweight", type=float, default=0.0, help="scale cp for down-weighting compensation when behind in material")
    parser.add_argument("--comp-margin", type=float, default=250.0, help="free margin (y - mat) in cp before compensation down-weighting starts")
    parser.add_argument("--comp-min-weight", type=float, default=0.05, help="minimum weight for down-weighted examples")
    parser.add_argument("--comp-exclude", type=float, default=None, help="hard-exclude behind positions where y - mat >= threshold")
    parser.add_argument("--disagree-downweight", type=float, default=0.0, help="symmetric scale cp for down-weighting |y - mat| disagreement")
    parser.add_argument("--disagree-margin", type=float, default=400.0, help="free margin |y - mat| before symmetric down-weighting starts")
    parser.add_argument("--behind-weight", type=float, default=1.0, help="weight multiplier for behind-in-material positions")
    parser.add_argument("--stm-sym-weight", type=float, default=0.0, help="regularization weight for pred(us,them)+pred(them,us)")
    parser.add_argument("--stm-target-cp", type=float, default=40.0, help="target sum pred(us,them)+pred(them,us) in cp")
    parser.add_argument("--cp-loss-weight", type=float, default=0.0, help="optional SmoothL1 centipawn loss weight")
    parser.add_argument("--compare", action="store_true", help="train every allowed hidden size, report, export nothing")
    parser.add_argument("--export", default=None, help="write the final weights (npz) here")
    parser.add_argument("--provenance", default=None, help="optional path for the provenance JSON")
    parser.add_argument("--final", action="store_true", help="after training: references and the one test-split evaluation")
    parser.add_argument("--name", default=None, help="run name under <data-dir>/runs/")
    args = parser.parse_args()

    data_dir = Path(args.data_dir)
    eval_dirname = args.eval_dataset_dirname or args.dataset_dirname
    device = pick_device(args.device)
    name = args.name or datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    run_dir = data_dir / "runs" / name
    run_dir.mkdir(parents=True, exist_ok=True)
    log_file = (run_dir / "log.jsonl").open("a")

    def log(record: dict) -> None:
        line = json.dumps(record)
        print(line, flush=True)
        log_file.write(line + "\n")
        log_file.flush()

    np.random.seed(args.seed)
    train_split = load_split(data_dir, "train", dataset_dirname=args.dataset_dirname)
    val_split = load_split(data_dir, "val", dataset_dirname=eval_dirname)
    log({"device": str(device), "train": len(train_split), "val": len(val_split), "args": vars(args)})

    if args.compare:
        for hidden in HIDDEN_SIZES:
            t = time.time()
            net, history = train(args, train_split, val_split, hidden, device, log)
            final = evaluate(net, val_split, device, args.k)
            log({"compare": hidden, "val": final, "seconds": round(time.time() - t, 1)})
        return

    started = time.time()
    net, history = train(args, train_split, val_split, args.hidden, device, log)
    seconds = time.time() - started
    torch.save({"state": net.state_dict(), "hidden": args.hidden, "args": vars(args)}, run_dir / "model.pt")

    val = evaluate(net, val_split, device, args.k)
    val_detailed = evaluate_detailed(net, val_split, device, args.k)
    result = {"final_val": val, "val_detailed": val_detailed, "train_seconds": round(seconds, 1)}
    export_path = Path(args.export) if args.export else None
    result["parity"] = export_and_check(net, val_split, args.k, export_path)

    if args.final:
        refs = reference_losses(train_split, val_split, args.k)
        result["val_references"] = refs
        test_split = load_split(data_dir, "test", dataset_dirname=eval_dirname)
        result["test"] = evaluate(net, test_split, device, args.k)  # the one and only test evaluation
        result["test_detailed"] = evaluate_detailed(net, test_split, device, args.k)
        result["test_references"] = reference_losses(train_split, test_split, args.k)
        result["test_references"]["material_scale_note"] = "scale fitted on train only"
    log({"result": result})

    if export_path is not None:
        prov_path = Path(args.provenance) if args.provenance else default_provenance_path(export_path)
        provenance = {
            "data_source": "Lichess evaluation database (CC0), https://database.lichess.org/#evals, "
            "prepared by scripts/build_dataset.py (#32 / #57); targets are side to move's view",
            "train_dataset_dirname": args.dataset_dirname,
            "eval_dataset_dirname": eval_dirname,
            "positions_train": len(train_split),
            "positions_val": len(val_split),
            "architecture": f"768 -> {args.hidden} (shared, sum of <=32 rows + bias, both perspectives) -> clip[0,1] -> concat 2x{args.hidden} -> 1; output x400 cp",
            "hidden": args.hidden,
            "parameters": net.parameter_count(),
            "loss": f"MSE of sigmoid(cp/{args.k}) (expected result), K={args.k}",
            "training_command": "uv run --group train python scripts/train_nn.py " + " ".join(sys.argv[1:]),
            "args": vars(args),
            "seed": args.seed,
            "device": str(device),
            "train_seconds": round(seconds, 1),
            "final_epoch_train_loss": history[-1]["train_loss"],
            "result": result,
            "trained_at_commit": git_commit(),
            "trained_utc": datetime.now(timezone.utc).strftime("%Y-%m-%d"),
        }
        prov_path.parent.mkdir(parents=True, exist_ok=True)
        prov_path.write_text(json.dumps(provenance, indent=2) + "\n")


if __name__ == "__main__":
    main()
