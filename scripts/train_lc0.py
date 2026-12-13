"""Train the compiled core's network shape on Leela's data and targets (issue #107).

    uv run --group train python scripts/train_lc0.py --data-dir DATA --name NAME \
        --data lc0|lichess|mixed --lam 0.7 --epochs 12 --completed SNAPSHOT.json

The network is ``chessbot.nn.model.EvalNet`` with 256 hidden units (what ``core/nnue.hpp`` loads), the
loss is the one of ``scripts/train_nn.py`` (mean squared error in expected-result space, ``sigmoid(cp / K)``,
``K = 400``) and so are the optimiser and the learning-rate schedule (Adam, linear warm-up, cosine decay to 2%).
What differs is the data and the target:

* ``--data lc0``      Leela rows only (``<data-dir>/lc0_dataset``, the complete sources of ``--completed``)
* ``--data lichess``  the Lichess dataset only (``<data-dir>/dataset``): the control that separates the
                      new data from the new training code
* ``--data mixed``    both, every row once per epoch
* target = ``lam * sigmoid(y / K) + (1 - lam) * (result + 1) / 2`` with ``y`` the search value in centipawns
  and ``result`` the game result for the side to move (win 1, draw 0.5, loss 0).  Rows without a game
  result (Lichess) always use ``lam = 1``.

Held-out loss is reported on the Leela validation split and on the Lichess validation split, both against
the search value only (``sigmoid(y / K)``, the quantity ``eval_net.npz`` was scored on), plus, on the Leela
split, against the game result.  The test split is never read.  Nothing is written to the data directories
that are read; runs go to ``<data-dir>/lc0_runs/<name>/`` (weights, per-epoch log, summary, a ``done`` file).
Weights are never committed (issue #107); only ``summary.json`` (with the weights' SHA-256) is.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import sys
import time
import traceback
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import torch

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT))
sys.path.insert(0, str(REPO_ROOT / "scripts"))  # train_nn is a script, imported by name

import train_nn as T  # noqa: E402  (loss helpers, device choice, evaluation of a Split, parity export)
from chessbot.nn.dataset import load_split  # noqa: E402
from chessbot.nn.model import DEFAULT_K, EvalNet  # noqa: E402
from chessbot.nn.shard_data import (  # noqa: E402
    RESULT_UNKNOWN, LichessChunks, NpzShard, Rows, ShardReader, ShardSet, background, snapshot_completed,
)

DATA_KINDS = ("lc0", "lichess", "mixed")
LC0_DIRNAME = "lc0_dataset"
RUNS_DIRNAME = "lc0_runs"


def blended_target(y, result, lam: float, k: float):
    """``lam * sigmoid(y / k) + (1 - lam) * (result + 1) / 2`` as float32 tensors; ``lam = 1`` where the result is unknown."""
    search = torch.sigmoid(y / k)
    weight = torch.where(result != RESULT_UNKNOWN, torch.full_like(search, lam), torch.ones_like(search))
    return weight * search + (1.0 - weight) * (result.float() + 1.0) * 0.5


def lr_at(step: int, total: int, lr: float) -> float:
    """Linear warm-up over min(200, total // 10) steps, then cosine decay to 2% (as ``train_nn.train``)."""
    warmup = min(200, total // 10)
    if step < warmup:
        return lr * (step + 1) / warmup
    progress = (step - warmup) / max(1, total - warmup)
    return lr * (0.02 + 0.98 * 0.5 * (1 + math.cos(math.pi * progress)))


@torch.no_grad()
def evaluate_rows(net: EvalNet, rows: Rows, device: torch.device, k: float, lam: float, chunk: int = 65536) -> dict:
    """Held-out losses of ``net`` on rows with game results: search-value loss, result loss, blended loss, cp errors."""
    net.eval()
    n = len(rows.y)
    sums = dict(search=0.0, outcome=0.0, blend=0.0, ab=0.0, sq_cp=0.0)
    for s in range(0, n, chunk):
        x = torch.from_numpy(rows.x[s : s + chunk].astype(np.int64)).to(device)
        y = torch.from_numpy(rows.y[s : s + chunk].astype(np.float32)).to(device)
        r = torch.from_numpy(rows.result[s : s + chunk].astype(np.int64)).to(device)
        pred = net(x[:, 0], x[:, 1])
        p = torch.sigmoid(pred / k)
        sums["search"] += float(((p - torch.sigmoid(y / k)) ** 2).sum())
        sums["outcome"] += float(((p - (r.float() + 1.0) * 0.5) ** 2).sum())
        sums["blend"] += float(((p - blended_target(y, r, lam, k)) ** 2).sum())
        sums["ab"] += float((pred - y).abs().sum())
        sums["sq_cp"] += float(((pred - y) ** 2).sum())
    net.train()
    return {"search_loss": sums["search"] / n, "result_loss": sums["outcome"] / n, "blend_loss": sums["blend"] / n,
            "mae_cp": sums["ab"] / n, "rmse_cp": math.sqrt(sums["sq_cp"] / n), "n": n}


def tensor_batches(reader: ShardReader, epoch: int, batch_size: int, prefetch: int = 6):
    """Shuffled batches as int64 index tensors (B, 2, 32), float32 centipawns and int64 results, prepared ahead."""

    def prepared():
        for rows in reader.batches(epoch, batch_size, drop_last=True, prefetch=2):
            yield (torch.from_numpy(rows.x.astype(np.int64)), torch.from_numpy(rows.y.astype(np.float32)),
                   torch.from_numpy(rows.result.astype(np.int64)))

    return background(prepared(), prefetch)


def gpu_throughput(args, device: torch.device, batch) -> dict:
    """Rows per second of the training step alone: one resident batch, a throw-away network, synchronised timing."""
    x, y, r = (t.to(device) for t in batch)
    net = EvalNet(args.hidden, args.mode).to(device)
    opt = torch.optim.Adam(net.parameters(), lr=1e-4)

    def step() -> None:
        pred = net(x[:, 0], x[:, 1])
        loss = ((torch.sigmoid(pred / args.k) - blended_target(y, r, args.lam, args.k)) ** 2).mean()
        opt.zero_grad(set_to_none=True)
        loss.backward()
        opt.step()

    for _ in range(5):
        step()
    T.sync(device)
    t0 = time.time()
    for _ in range(args.bench_steps):
        step()
    T.sync(device)
    seconds = time.time() - t0
    return {"gpu_rows_per_second": round(args.bench_steps * len(y) / seconds), "bench_steps": args.bench_steps,
            "batch_size": len(y), "mode": args.mode}


def file_sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def build_data(args, completed: list[str]):
    """The training reader, the Leela validation rows, the Lichess validation split, and what was read."""
    data_dir = Path(args.data_dir)
    lc0 = ShardSet(data_dir / LC0_DIRNAME, completed=completed, max_shards=args.max_shards)
    val_reader = ShardReader(lc0.chunks, "val", args.seed, args.window_rows)
    leela_val = val_reader.all_rows()
    if args.val_limit:
        leela_val = Rows(*(a[: args.val_limit] for a in leela_val))
    lichess_val = load_split(data_dir, "val")
    if args.val_limit:
        lichess_val = type(lichess_val)(lichess_val.name, lichess_val.x[: args.val_limit], lichess_val.y[: args.val_limit],
                                        lichess_val.white_to_move[: args.val_limit], lichess_val.depth[: args.val_limit])
    chunks = []
    if args.data in ("lc0", "mixed"):
        chunks += lc0.chunks
    if args.data in ("lichess", "mixed"):
        chunks += LichessChunks(data_dir, splits=("train",)).chunks[: args.max_lichess_chunks]
    train_reader = ShardReader(chunks, "train", args.seed, args.window_rows)
    info = {
        "lc0_sources_used": lc0.sources_used if args.data in ("lc0", "mixed") else [],
        "lc0_sources_complete": len(completed),
        "lc0_shards_for_validation": len(lc0.chunks),
        "train_rows": len(train_reader),
        "train_rows_lc0": sum(c.count(0) for c in chunks if isinstance(c, NpzShard)),
        "train_rows_lichess": sum(c.count(0) for c in chunks if not isinstance(c, NpzShard)),
        "val_rows_lc0": len(leela_val.y),
        "val_rows_lichess": len(lichess_val),
    }
    return train_reader, leela_val, lichess_val, info


def run(args) -> dict:
    data_dir = Path(args.data_dir)
    run_dir = data_dir / RUNS_DIRNAME / args.name
    run_dir.mkdir(parents=True, exist_ok=True)
    log_file = (run_dir / "log.jsonl").open("a")

    def log(record: dict) -> None:
        line = json.dumps(record)
        print(line, flush=True)
        log_file.write(line + "\n")
        log_file.flush()

    if args.completed:
        completed = json.loads(Path(args.completed).read_text())
    else:
        completed = snapshot_completed(data_dir / LC0_DIRNAME)
    (run_dir / "completed_snapshot.json").write_text(json.dumps(sorted(completed), indent=2) + "\n")

    device = T.pick_device(args.device)
    torch.manual_seed(args.seed)
    train_reader, leela_val, lichess_val, info = build_data(args, completed)
    steps_per_epoch = len(train_reader) // args.batch_size
    total = steps_per_epoch * args.epochs
    log({"device": str(device), "args": vars(args), "data": info, "steps_per_epoch": steps_per_epoch})

    net = EvalNet(args.hidden, args.mode).to(device)
    opt = torch.optim.Adam(net.parameters(), lr=args.lr)
    history = []
    throughput = None
    step = 0
    started = time.time()
    for epoch in range(args.epochs):
        running = torch.zeros((), device=device)
        count = 0
        t_epoch = time.time()
        for x, y, r in tensor_batches(train_reader, epoch, args.batch_size):
            if throughput is None and args.bench_steps:
                throughput = gpu_throughput(args, device, (x, y, r))
                log({"throughput": throughput})
            x, y, r = x.to(device), y.to(device), r.to(device)
            for group in opt.param_groups:
                group["lr"] = lr_at(step, total, args.lr)
            pred = net(x[:, 0], x[:, 1])
            loss = ((torch.sigmoid(pred / args.k) - blended_target(y, r, args.lam, args.k)) ** 2).mean()
            opt.zero_grad(set_to_none=True)
            loss.backward()
            opt.step()
            running += loss.detach()
            count += 1
            step += 1
        T.sync(device)
        epoch_seconds = time.time() - t_epoch
        leela = evaluate_rows(net, leela_val, device, args.k, args.lam)
        lichess = T.evaluate(net, lichess_val, device, args.k)
        record = {
            "epoch": epoch + 1, "train_loss": float(running) / max(1, count), "lr": lr_at(step - 1, total, args.lr),
            "leela_val": leela, "lichess_val": lichess, "epoch_seconds": round(epoch_seconds, 1),
            "train_rows_per_second": round(count * args.batch_size / epoch_seconds),
            "elapsed_seconds": round(time.time() - started, 1),
        }
        history.append(record)
        log(record)
        np.savez(run_dir / "weights_latest.npz", **net.export_arrays())  # tiny; keeps a partial run usable
    seconds = time.time() - started

    weights = run_dir / "weights.npz"
    parity = T.export_and_check(net, lichess_val, args.k, weights)  # NumPy inference vs PyTorch on 4096 rows
    (run_dir / "weights_latest.npz").unlink(missing_ok=True)
    summary = {
        "name": args.name, "data": args.data, "lam": args.lam, "epochs": args.epochs, "batch_size": args.batch_size,
        "lr": args.lr, "k": args.k, "seed": args.seed, "hidden": args.hidden, "mode": args.mode,
        "parameters": net.parameter_count(), "device": str(device), "train_seconds": round(seconds, 1),
        "hours": round(seconds / 3600, 3), "steps": step, "rows_seen": step * args.batch_size, **info,
        "final_leela_val": history[-1]["leela_val"], "final_lichess_val": history[-1]["lichess_val"],
        "final_train_loss": history[-1]["train_loss"], "throughput": throughput, "numpy_parity": parity,
        "weights_file": f"{RUNS_DIRNAME}/{args.name}/weights.npz", "weights_sha256": file_sha256(weights),
        "trained_at_commit": T.git_commit(), "finished_utc": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M"),
        "history": [{k_: v for k_, v in h.items() if k_ not in ("lr",)} for h in history],
    }
    (run_dir / "summary.json").write_text(json.dumps(summary, indent=2) + "\n")
    log({"result": {k_: summary[k_] for k_ in ("final_leela_val", "final_lichess_val", "hours", "weights_sha256")}})
    return summary


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--data-dir", required=True, help="holds lc0_dataset/ and dataset/ (read only); runs go to lc0_runs/")
    parser.add_argument("--name", required=True, help="run name under <data-dir>/lc0_runs/")
    parser.add_argument("--data", choices=DATA_KINDS, required=True)
    parser.add_argument("--lam", type=float, default=1.0, help="weight of the search value in the target (1 = search only)")
    parser.add_argument("--completed", default=None, help="JSON list of complete source names (a snapshot); default: completed.json now")
    parser.add_argument("--epochs", type=int, required=True)
    parser.add_argument("--hidden", type=int, default=256, choices=(256,))
    parser.add_argument("--batch-size", type=int, default=16384)
    parser.add_argument("--lr", type=float, default=2e-3)
    parser.add_argument("--k", type=float, default=DEFAULT_K)
    parser.add_argument("--seed", type=int, default=0)
    parser.add_argument("--device", default="auto", help="auto, mps or cpu")
    parser.add_argument("--mode", default="dense", choices=("bag", "dense"), help="first-layer implementation")
    parser.add_argument("--window-rows", type=int, default=2_000_000, help="rows shuffled together (memory)")
    parser.add_argument("--bench-steps", type=int, default=50, help="steps of the GPU-side throughput measurement (0 = skip)")
    parser.add_argument("--max-shards", type=int, default=None, help="smoke runs: only the first N Leela shards")
    parser.add_argument("--max-lichess-chunks", type=int, default=None, help="smoke runs: only the first N chunks of Lichess")
    parser.add_argument("--val-limit", type=int, default=None, help="smoke runs: only the first N validation rows of each set")
    args = parser.parse_args()
    if not 0.0 <= args.lam <= 1.0:
        parser.error("--lam must be in [0, 1]")
    run_dir = Path(args.data_dir) / RUNS_DIRNAME / args.name
    try:
        run(args)
    except BaseException:
        run_dir.mkdir(parents=True, exist_ok=True)
        (run_dir / "failed").write_text(traceback.format_exc())
        raise
    (run_dir / "done").write_text(datetime.now(timezone.utc).isoformat() + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
