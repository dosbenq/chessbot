"""Train the king-bucketed evaluation network (#72).

    uv run --group train python scripts/train_kb.py --data-dir <dir> --name pilot-h512-b8 \
        --hidden 512 --buckets 8 --epochs 4 --export chessbot/nn/weights/eval_kb_pilot.npz

The training rows are read from ``<data-dir>/<--train-set>/train_x.npy`` (default ``dataset``, the 15.9
million rows of #32; new data goes to a ``kb_`` directory, see ``scripts/build_kb_data.py``).  Both row
layouts are accepted: ``(N, 2, 32)`` (both views, only the first is used) and ``(N, 32)`` (the ``us``
view only).  Validation always reads ``<data-dir>/<--val-set>`` (default the old ``dataset``), so every
run is scored on the same positions whatever it trained on.

Batches are built on the device: the rows sit in device memory (int16) and the king buckets, the other
view and the output head are derived there from the stored row (``kb_model.derive_inputs``).

Order, seed and resume.  The training order is a pure function of ``(seed, epoch, chunk)``: rows are
processed in chunks of ``--chunk-rows`` (default 16.7 million, the whole set when it is smaller), the chunk
order is a permutation per epoch and rows are permuted inside a chunk.  (For data larger than one chunk the
builder writes the rows already shuffled.)  A checkpoint is written atomically after every chunk and at
every epoch end to ``<data-dir>/kb_runs/<name>/checkpoint.pt``; ``--resume`` continues from it.  When
training is complete a ``done.json`` is written last.  Everything written by this script goes under
``<data-dir>/kb_runs/<name>/`` or to ``--export``.

Loss: the mean squared error between ``sigmoid(prediction / K)`` and ``sigmoid(label / K)``, K = 400,
exactly as for version 1, so validation losses are comparable with the earlier network.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import torch

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from chessbot.nn import kb_features as KF  # noqa: E402
from chessbot.nn.kb_infer import KBEvaluator  # noqa: E402
from chessbot.nn.kb_model import DEFAULT_K, KBNet, to_result  # noqa: E402


def pick_device(name: str) -> torch.device:
    if name != "auto":
        return torch.device(name)
    return torch.device("mps" if torch.backends.mps.is_available() else "cpu")


def sync(device: torch.device) -> None:
    if device.type == "mps":
        torch.mps.synchronize()


def open_rows(directory: Path, split: str):
    """``(x, y)`` memory maps; x is ``(N, 32)`` or ``(N, 2, 32)`` uint16."""
    x = np.load(directory / f"{split}_x.npy", mmap_mode="r")
    y = np.load(directory / f"{split}_y.npy", mmap_mode="r")
    if x.ndim not in (2, 3) or x.shape[-1] != 32 or len(x) != len(y):
        raise ValueError(f"{directory}/{split}: unexpected shapes {x.shape} {y.shape}")
    return x, y


def load_chunk(x, y, start: int, stop: int, device: torch.device):
    rows = np.asarray(x[start:stop])
    if rows.ndim == 3:
        rows = rows[:, 0]
    return (
        torch.from_numpy(np.ascontiguousarray(rows).astype(np.int16)).to(device),
        torch.from_numpy(np.asarray(y[start:stop]).astype(np.float32)).to(device),
    )


@torch.no_grad()
def evaluate(net: KBNet, x, y, device: torch.device, k: float, limit: int | None = None) -> dict:
    net.eval()
    n = len(y) if limit is None else min(limit, len(y))
    sq = ab = sq_cp = 0.0
    for start in range(0, n, 32768):
        rows, target = load_chunk(x, y, start, min(start + 32768, n), device)
        pred = net(rows.long())
        sq += float(((to_result(pred, k) - to_result(target, k)) ** 2).sum())
        ab += float((pred - target).abs().sum())
        sq_cp += float(((pred - target) ** 2).sum())
    net.train()
    return {"loss": sq / n, "mae_cp": ab / n, "rmse_cp": math.sqrt(sq_cp / n), "n": n}


def atomic_save(obj, path: Path) -> None:
    tmp = path.with_name(path.name + ".tmp")
    torch.save(obj, tmp)
    os.replace(tmp, path)


def git_commit() -> str:
    try:
        sha = subprocess.run(["git", "rev-parse", "HEAD"], capture_output=True, text=True, check=True).stdout.strip()
        dirty = subprocess.run(["git", "status", "--porcelain", "--untracked-files=no"], capture_output=True, text=True).stdout.strip()
        return sha + (" (with uncommitted changes)" if dirty else "")
    except Exception:  # noqa: BLE001
        return "unknown"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--data-dir", required=True, help="directory holding the datasets (read only) and kb_runs/")
    parser.add_argument("--train-set", default="dataset", help="subdirectory of --data-dir with train_x.npy / train_y.npy")
    parser.add_argument("--val-set", default="dataset", help="subdirectory with val_x.npy / val_y.npy (and test_* for --final)")
    parser.add_argument("--name", required=True, help="run name under <data-dir>/kb_runs/")
    parser.add_argument("--hidden", type=int, default=512)
    parser.add_argument("--buckets", type=int, default=8, choices=KF.SUPPORTED_BUCKETS)
    parser.add_argument("--epochs", type=int, default=4)
    parser.add_argument("--batch-size", type=int, default=16384)
    parser.add_argument("--lr", type=float, default=1e-3)
    parser.add_argument("--final-lr-share", type=float, default=0.02, help="learning rate at the end, as a share of --lr")
    parser.add_argument("--k", type=float, default=DEFAULT_K)
    parser.add_argument("--seed", type=int, default=0)
    parser.add_argument("--device", default="auto")
    parser.add_argument("--mode", default="gather", choices=("gather", "bag", "dense"))
    parser.add_argument("--train-limit", type=int, default=None, help="use only this many training rows (prefix)")
    parser.add_argument("--val-limit", type=int, default=None)
    parser.add_argument("--chunk-rows", type=int, default=1 << 24)
    parser.add_argument("--resume", action="store_true")
    parser.add_argument("--export", default=None, help="write the final weights (npz) here; PROVENANCE_kb*.json beside it")
    parser.add_argument("--final", action="store_true", help="also evaluate the test split, once")
    args = parser.parse_args()
    commit_at_start = git_commit()  # the code that trains, not whatever is checked out when training ends

    data_dir = Path(args.data_dir)
    device = pick_device(args.device)
    run_dir = data_dir / "kb_runs" / args.name
    run_dir.mkdir(parents=True, exist_ok=True)
    ckpt_path, done_path = run_dir / "checkpoint.pt", run_dir / "done.json"
    log_file = (run_dir / "log.jsonl").open("a")

    def log(record: dict) -> None:
        line = json.dumps(record)
        print(line, flush=True)
        log_file.write(line + "\n")
        log_file.flush()

    x, y = open_rows(data_dir / args.train_set, "train")
    vx, vy = open_rows(data_dir / args.val_set, "val")
    n_train = len(y) if args.train_limit is None else min(args.train_limit, len(y))
    chunk_rows = min(args.chunk_rows, n_train)
    chunks = [(s, min(s + chunk_rows, n_train)) for s in range(0, n_train, chunk_rows)]
    steps_in_chunk = [(b - a) // args.batch_size for a, b in chunks]
    steps_per_epoch = sum(steps_in_chunk)
    total_steps = steps_per_epoch * args.epochs
    warmup = min(300, total_steps // 10)

    def lr_at(step: int) -> float:
        if step < warmup:
            return args.lr * (step + 1) / warmup
        progress = (step - warmup) / max(1, total_steps - warmup)
        return args.lr * (args.final_lr_share + (1 - args.final_lr_share) * 0.5 * (1 + math.cos(math.pi * progress)))

    torch.manual_seed(args.seed)
    net = KBNet(args.hidden, args.buckets, args.mode)  # initialised on the CPU: independent of the device
    net.to(device)
    opt = torch.optim.Adam(net.parameters(), lr=args.lr)
    state = {"epoch": 0, "chunk": 0, "step": 0, "seconds": 0.0, "positions": 0, "history": [], "best": None}
    if args.resume and ckpt_path.exists():
        ck = torch.load(ckpt_path, map_location="cpu", weights_only=False)
        net.load_state_dict(ck["model"])
        net.to(device)
        opt.load_state_dict(ck["opt"])
        for st in opt.state.values():  # move the optimiser state to the device
            for key, value in st.items():
                if torch.is_tensor(value):
                    st[key] = value.to(device)
        state = ck["state"]
        log({"resumed_at": {k: state[k] for k in ("epoch", "chunk", "step")}})
    elif ckpt_path.exists():
        raise SystemExit("a checkpoint exists for this run name; pass --resume or choose another --name")
    log({"start": {"device": str(device), "train_rows": n_train, "val_rows": len(vy), "steps_per_epoch": steps_per_epoch,
                   "total_steps": total_steps, "parameters": net.parameter_count(), "hidden": args.hidden, "buckets": args.buckets,
                   "mode": args.mode, "batch_size": args.batch_size, "seed": args.seed, "lr": args.lr}})

    def save_checkpoint() -> None:
        atomic_save({"model": net.state_dict(), "opt": opt.state_dict(), "state": state}, ckpt_path)

    def val_record(tag: str) -> dict:
        val = evaluate(net, vx, vy, device, args.k, args.val_limit)
        rec = {"tag": tag, "epoch": state["epoch"], "chunk": state["chunk"], "step": state["step"], "val_loss": val["loss"],
               "val_mae_cp": val["mae_cp"], "val_rmse_cp": val["rmse_cp"], "lr": lr_at(max(0, state["step"] - 1)),
               "train_seconds": round(state["seconds"], 1),
               "positions_per_second": round(state["positions"] / state["seconds"]) if state["seconds"] else None}
        state["history"].append(rec)
        log(rec)
        return rec

    while state["epoch"] < args.epochs:
        epoch = state["epoch"]
        order = np.random.default_rng([args.seed, epoch]).permutation(len(chunks))
        while state["chunk"] < len(chunks):
            ci = int(order[state["chunk"]])
            a, b = chunks[ci]
            rows, target = load_chunk(x, y, a, b, device)
            perm = torch.from_numpy(np.random.default_rng([args.seed, epoch, ci]).permutation(b - a)).to(device)
            running = torch.zeros((), device=device)
            t0 = time.perf_counter()
            for s in range(steps_in_chunk[ci]):
                idx = perm[s * args.batch_size : (s + 1) * args.batch_size]
                for group in opt.param_groups:
                    group["lr"] = lr_at(state["step"])
                pred = net(rows[idx].long())
                loss = ((to_result(pred, args.k) - to_result(target[idx], args.k)) ** 2).mean()
                opt.zero_grad(set_to_none=True)
                loss.backward()
                opt.step()
                running += loss.detach()
                state["step"] += 1
                if (s + 1) % 200 == 0:
                    sync(device)
                    log({"progress": {"epoch": epoch, "chunk": state["chunk"], "step_in_chunk": s + 1, "step": state["step"],
                                      "train_loss_since_chunk_start": float(running) / (s + 1),
                                      "positions_per_second": round((s + 1) * args.batch_size / (time.perf_counter() - t0))}})
            sync(device)
            state["seconds"] += time.perf_counter() - t0
            state["positions"] += steps_in_chunk[ci] * args.batch_size
            state["chunk"] += 1
            del rows, target, perm
            if state["chunk"] == len(chunks):
                state["epoch"] += 1
                state["chunk"] = 0
                rec = val_record("epoch")
                atomic_save(net.state_dict(), run_dir / f"epoch_{state['epoch']:03d}.pt")  # model only, one per epoch
                if state["best"] is None or rec["val_loss"] < state["best"]["val_loss"]:
                    state["best"] = {"epoch": state["epoch"], "val_loss": rec["val_loss"]}
                save_checkpoint()
                break
            val_record("chunk")
            save_checkpoint()

    # Export the epoch with the lowest validation loss (validation data only; the test split is not used for this choice).
    exported_epoch = state["epoch"]
    if state["best"] is not None and state["best"]["epoch"] != state["epoch"]:
        exported_epoch = state["best"]["epoch"]
        net.load_state_dict(torch.load(run_dir / f"epoch_{exported_epoch:03d}.pt", map_location=device))
    final_val = evaluate(net, vx, vy, device, args.k)
    result = {"exported_epoch": exported_epoch, "last_epoch": state["epoch"], "final_val": final_val, "train_seconds": round(state["seconds"], 1),
              "positions_per_second": round(state["positions"] / max(state["seconds"], 1e-9))}

    if args.export:
        export_path = Path(args.export)
        export_path.parent.mkdir(parents=True, exist_ok=True)
        arrays = net.export_arrays()
        np.savez(export_path, **arrays)
        evaluator = KBEvaluator(export_path)
        import chess  # noqa: F401  (python-chess is a play-time dependency)

        count = min(4096, len(vy))
        rows = torch.from_numpy(np.asarray(vx[:count]).reshape(count, -1, 32)[:, 0].astype(np.int64))
        cpu = KBNet.from_arrays(arrays, "gather").eval()
        with torch.no_grad():
            ref = cpu(rows).numpy()
        worst = 0.0
        for i in range(count):
            row = rows[i].numpy()
            us, them = KF.kb_from_us_row(row, args.buckets)
            got = evaluator.forward_indices(us, them, int((row < KF.PAD_RAW).sum()))
            worst = max(worst, abs(got - float(ref[i])))
        result["parity"] = {"positions": count, "max_abs_diff_cp": worst}

    if args.final:
        tx, ty = open_rows(data_dir / args.val_set, "test")
        result["test"] = evaluate(net, tx, ty, device, args.k)  # the one and only test evaluation
    log({"result": result})

    if args.export:
        provenance = {
            "data_source": "Lichess evaluation database (CC0), https://database.lichess.org/#evals; labels are the deepest "
            "stored evaluation, side to move's view, prepared by scripts/build_dataset.py or scripts/build_kb_data.py",
            "train_set": args.train_set,
            "val_set": args.val_set,
            "train_rows": n_train,
            "val_rows": len(vy),
            "architecture": f"king buckets x768 ({args.buckets} buckets, mirrored) -> {args.hidden} per view (shared) -> clipped squared -> "
            f"concat 2x{args.hidden} -> {KF.L2_SIZE} -> {KF.L3_SIZE} -> 1, {KF.NUM_OUTPUT_HEADS} output heads by piece count; output x{KF.OUT_SCALE:g} cp",
            "hidden": args.hidden,
            "buckets": args.buckets,
            "parameters": net.parameter_count(),
            "loss": f"MSE of sigmoid(cp/{args.k}) (expected result), K={args.k}",
            "training_command": f"uv run --group train python scripts/train_kb.py --data-dir <data-dir> --train-set {args.train_set} "
            f"--val-set {args.val_set} --name {args.name} --hidden {args.hidden} --buckets {args.buckets} --epochs {args.epochs} "
            f"--batch-size {args.batch_size} --lr {args.lr} --k {args.k} --seed {args.seed} --mode {args.mode} --export {args.export}",
            "seed": args.seed,
            "epochs": args.epochs,
            "batch_size": args.batch_size,
            "device": str(device),
            "train_seconds": result["train_seconds"],
            "positions_per_second": result["positions_per_second"],
            "final_val": final_val,
            "result": result,
            "trained_at_commit": commit_at_start,
            "trained_utc": datetime.now(timezone.utc).strftime("%Y-%m-%d"),
        }
        suffix = export_path.stem.replace("eval_kb", "")
        export_path.with_name(f"PROVENANCE_kb{suffix}.json").write_text(json.dumps(provenance, indent=2) + "\n")

    done_path.write_text(json.dumps({"finished_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"), "result": result}, indent=2) + "\n")
    log({"done": True})


if __name__ == "__main__":
    main()
