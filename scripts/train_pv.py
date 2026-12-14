"""Train the policy-and-value network of the pilot (issue #98) on the shards of ``build_pv_data.py``.

    uv run --group train python scripts/train_pv.py --data-dir DATA --run-name b6c64-n800k \
        --channels 64 --blocks 6 --positions 800000 --epochs 4 --device mps

``--data-dir`` is the folder that holds the dataset (``pv_dataset`` by default, ``--dataset-name``).  Everything
this script writes goes to ``<data-dir>/pv_runs/<run-name>/`` (``checkpoint.pt``, ``model.pt``, ``log.jsonl``,
``done.json``); results files record relative names only.

What is trained
---------------
* **Policy**: cross-entropy of the network's move distribution (softmax over the legal moves only, illegal
  moves masked) against the search's recorded visit distribution.
* **Value**: cross-entropy of the (win, draw, loss) output against ``blend * search + (1 - blend) * result``,
  where ``search`` is the (win, draw, loss) distribution implied by the recorded ``root_q`` and ``root_d`` and
  ``result`` is the one-hot game result, both from the side to move.  Default ``blend = 0.5``.
* ``loss = policy_loss + value_weight * value_loss``; AdamW (weight decay 1e-4), linear warm-up for 200 steps,
  then cosine decay to 5%.  The training set is the first ``--positions`` rows of the train split (games in the
  order of the tar), so a smaller set is a prefix of a larger one; the order inside an epoch is a seeded
  permutation, so a run resumed from its last epoch sees the same batches.

Held-out numbers (games never seen in training): top-1 and top-3 accuracy of the policy against the recorded
best move, policy cross-entropy against the recorded distribution, value cross-entropy against the blended
target, and the mean squared error of the expected score against the search's and against the game result.

Resumable: ``checkpoint.pt`` is written after every epoch and picked up by a rerun with the same flags; a
finished run leaves ``done.json`` and a rerun does nothing.
"""

from __future__ import annotations

import argparse
import json
import math
import queue
import sys
import threading
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import numpy as np  # noqa: E402
import torch  # noqa: E402
import torch.nn.functional as F  # noqa: E402

from chessbot.pv import data as D  # noqa: E402
from chessbot.pv.network import PVNet, parameter_count, save_checkpoint, to_input  # noqa: E402

NEG = -1e9


def losses(model: PVNet, batch: dict, device: str, value_weight: float = 1.0):
    x = to_input(batch, device)
    legal = torch.from_numpy(batch["legal"]).to(device)
    policy = torch.from_numpy(batch["policy"]).to(device)
    value_t = torch.from_numpy(batch["value"]).to(device)
    logits, value = model(x)
    logits = logits.masked_fill(~legal, NEG)
    policy_loss = -(policy * F.log_softmax(logits, dim=1)).sum(1).mean()
    value_loss = -(value_t * F.log_softmax(value, dim=1)).sum(1).mean()
    return policy_loss + value_weight * value_loss, policy_loss, value_loss, logits, value


@torch.no_grad()
def evaluate(model: PVNet, ds: D.Dataset, device: str, blend: float, limit: int | None = None, batch_size: int = 1024) -> dict:
    model.eval()
    n = len(ds) if limit is None else min(limit, len(ds))
    tot = dict(top1=0.0, top3=0.0, policy=0.0, value=0.0, mse_search=0.0, mse_result=0.0)
    for s in range(0, n, batch_size):
        rows = np.arange(s, min(s + batch_size, n))
        batch = ds.batch(rows, blend)
        _, pol, val, logits, value = losses(model, batch, device)
        best = torch.from_numpy(batch["best_idx"]).to(device)
        top3 = logits.topk(3, dim=1).indices
        tot["top1"] += (top3[:, 0] == best).sum().item()
        tot["top3"] += (top3 == best[:, None]).any(1).sum().item()
        tot["policy"] += pol.item() * len(rows)
        tot["value"] += val.item() * len(rows)
        p = torch.softmax(value, dim=1)
        q = p[:, 0] - p[:, 2]
        tot["mse_search"] += ((q - torch.from_numpy(batch["search_q"]).to(device)) ** 2).sum().item()
        tot["mse_result"] += ((q - torch.from_numpy(batch["result"]).to(device)) ** 2).sum().item()
    model.train()
    return {"positions": n, **{k: v / n for k, v in tot.items()}}


def prefetch(make_batches, depth: int = 4):
    """Run ``make_batches()`` (a generator) in a thread so the GPU does not wait for NumPy."""
    q: queue.Queue = queue.Queue(depth)
    stop = object()

    def work():
        try:
            for item in make_batches():
                q.put(item)
        finally:
            q.put(stop)

    threading.Thread(target=work, daemon=True).start()
    while True:
        item = q.get()
        if item is stop:
            return
        yield item


def lr_at(step: int, total: int, base: float, warmup: int = 200) -> float:
    if step < warmup:
        return base * (step + 1) / warmup
    t = (step - warmup) / max(1, total - warmup)
    return base * (0.05 + 0.95 * 0.5 * (1 + math.cos(math.pi * min(1.0, t))))


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data-dir", type=Path, required=True)
    ap.add_argument("--dataset-name", default="pv_dataset")
    ap.add_argument("--run-name", required=True)
    ap.add_argument("--channels", type=int, default=64)
    ap.add_argument("--blocks", type=int, default=6)
    ap.add_argument("--qk-dim", type=int, default=32)
    ap.add_argument("--positions", type=int, default=None, help="train on the first N positions of the train split (default: all)")
    ap.add_argument("--epochs", type=int, default=4)
    ap.add_argument("--batch-size", type=int, default=512)
    ap.add_argument("--lr", type=float, default=1e-3)
    ap.add_argument("--blend", type=float, default=0.5, help="weight of the search's value in the value target (rest: game result)")
    ap.add_argument("--value-weight", type=float, default=1.0)
    ap.add_argument("--eval-positions", type=int, default=50000, help="held-out positions evaluated after every epoch")
    ap.add_argument("--device", default="cpu")
    ap.add_argument("--threads", type=int, default=3, help="CPU threads for PyTorch")
    ap.add_argument("--seed", type=int, default=0)
    ap.add_argument("--max-steps", type=int, default=None, help="stop after this many steps (smoke tests)")
    ap.add_argument("--summary", type=Path, default=None, help="also write done.json here (relative names only)")
    args = ap.parse_args()

    torch.set_num_threads(args.threads)
    run = args.data_dir / "pv_runs" / args.run_name
    run.mkdir(parents=True, exist_ok=True)
    if (run / "done.json").exists():
        print("already done:", args.run_name)
        return 0
    flags = {k: (str(v) if isinstance(v, Path) else v) for k, v in vars(args).items() if k not in ("data_dir", "summary", "device", "threads", "max_steps")}

    started = time.time()
    train = D.load_split(args.data_dir / args.dataset_name, "train", args.positions)
    val = D.load_split(args.data_dir / args.dataset_name, "val")
    print(f"train {len(train)} positions from {train.games()} games; val {len(val)} positions from {val.games()} games", flush=True)

    torch.manual_seed(args.seed)
    model = PVNet(args.channels, args.blocks, args.qk_dim).to(args.device)
    opt = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=1e-4)
    steps_per_epoch = len(train) // args.batch_size
    total_steps = steps_per_epoch * args.epochs
    epoch0, step = 0, 0
    ckpt = run / "checkpoint.pt"
    if ckpt.exists():
        blob = torch.load(ckpt, map_location="cpu", weights_only=False)
        if blob["flags"] != flags:
            raise SystemExit("checkpoint was written with different flags; use a new --run-name")
        model.load_state_dict(blob["state"])
        opt.load_state_dict(blob["opt"])
        epoch0, step = blob["epoch"], blob["step"]
        print(f"resumed after epoch {epoch0}", flush=True)
    model.train()
    log = (run / "log.jsonl").open("a")
    params = parameter_count(model)

    for epoch in range(epoch0, args.epochs):
        t0 = time.time()
        perm = np.random.default_rng([args.seed, epoch]).permutation(len(train))

        def batches():
            for s in range(steps_per_epoch):
                yield train.batch(perm[s * args.batch_size : (s + 1) * args.batch_size], args.blend)

        run_loss = run_pol = run_val = 0.0
        count = 0
        for batch in prefetch(batches):
            for g in opt.param_groups:
                g["lr"] = lr_at(step, total_steps, args.lr)
            loss, pol, val_l, _, _ = losses(model, batch, args.device, args.value_weight)
            opt.zero_grad(set_to_none=True)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 5.0)
            opt.step()
            step += 1
            count += 1
            if count % 50 == 0:
                run_pol += pol.item()
                run_val += val_l.item()
            if args.max_steps is not None and step >= args.max_steps:
                break
        n_log = max(1, count // 50)
        held = evaluate(model, val, args.device, args.blend, args.eval_positions)
        rec = {
            "epoch": epoch + 1, "step": step, "seconds": round(time.time() - t0, 1),
            "train_policy_loss": round(run_pol / n_log, 4), "train_value_loss": round(run_val / n_log, 4),
            "heldout": {k: round(v, 4) if isinstance(v, float) else v for k, v in held.items()},
        }
        log.write(json.dumps(rec) + "\n")
        log.flush()
        print(json.dumps(rec), flush=True)
        torch.save({"state": model.state_dict(), "opt": opt.state_dict(), "epoch": epoch + 1, "step": step, "flags": flags}, ckpt)
        if args.max_steps is not None and step >= args.max_steps:
            break

    final = evaluate(model, val, args.device, args.blend)
    save_checkpoint(run / "model.pt", model.cpu(), {"flags": flags})
    done = {
        "run": args.run_name,
        "network": model.config,
        "parameters": params,
        "train_positions": len(train),
        "train_games": train.games(),
        "epochs": args.epochs,
        "steps": step,
        "batch_size": args.batch_size,
        "blend": args.blend,
        "value_weight": args.value_weight,
        "device": args.device,
        "train_seconds": round(time.time() - started, 1),
        "heldout_split": "val",
        "heldout": {k: round(v, 5) if isinstance(v, float) else v for k, v in final.items()},
        "heldout_games": val.games(),
    }
    (run / "done.json").write_text(json.dumps(done, indent=2) + "\n")
    if args.summary:
        args.summary.parent.mkdir(parents=True, exist_ok=True)
        args.summary.write_text(json.dumps(done, indent=2) + "\n")
    print("done", json.dumps(done["heldout"]), flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
