"""Train (or fine-tune) the kb2 evaluation network (docs/kb2-network.md).

    uv run --group train python scripts/train_kb2.py --out-dir RUN \
        --source leela=DATA/lc0_dataset,weight=0.6,lam=0.7 \
        --source lichess=DATA,kind=lichess,weight=0.2,lam=1.0 \
        --source selfplay=DATA/selfplay,weight=0.2,lam=0.5 \
        --epochs 2 --export-bin RUN/kb2.bin

Data.  Each ``--source NAME=PATH[,key=value...]`` is one data directory.  Keys: ``kind`` (``auto``, ``shards``,
``selfplay``, ``lichess``), ``weight`` (share of every batch; default: proportional to its training rows),
``lam`` (the blend, default 1), ``completed`` (a snapshot JSON for ``kind=shards``), ``max_shards``.
Kinds: ``shards`` is a directory with ``sources.json``/``completed.json`` (Leela-converted shards and the
Stockfish-games shards, ``chessbot.nn.shard_data.ShardSet``); ``selfplay`` is a directory of ``s*.npz`` written
by ``scripts/run_selfplay.py`` (or any ``.npz`` with ``x y result split``); ``lichess`` is a directory that has
``dataset/{train,val}_{x,y,...}.npy`` (``chessbot.nn.dataset``; these rows have no game result, so lam is 1).
``auto`` picks by what is in the directory.

Target: ``lam * sigmoid(score / 400) + (1 - lam) * (result + 1) / 2``; loss: mean squared error of
``sigmoid(prediction / 400)`` against it.  Validation rows are the ``val`` split of each source (a function
of the game, so a game is never split); the first ``--val-rows`` of each are kept in memory.

Memory.  Nothing is loaded whole: shards are read a window of ``--window-rows`` rows at a time in a background
thread (Lichess arrays are memory-mapped), shuffled inside the window, and every source is cycled
epoch after epoch.  Memory use is about ``2 * sources * window-rows * 132`` bytes plus the model (about
0.3 GB with the defaults).  An "epoch" is one pass over the sum of the training rows of all sources (so with
``weight`` not proportional to the rows, a source is seen more or less than once per epoch).

Resume and fine-tune.  ``--resume`` continues from ``<out-dir>/checkpoint.pt`` (model, optimiser, step); the
data order restarts at the epoch of each source it had reached (rows of a half-read epoch may repeat).
``--init FILE`` (a weights ``.npz`` or a checkpoint) starts a new run from those weights.  ``--qat`` trains
with the integer arithmetic of the contract (straight-through rounding).

Output in ``--out-dir``: ``checkpoint.pt`` (atomic), ``log.jsonl``, ``weights.npz`` (w1 b1 outw outb, float32),
``provenance.json``, and with ``--export-bin`` the ``CBK2`` file after a self-check.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import subprocess
import sys
import time
import traceback
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import torch

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT))
sys.path.insert(0, str(REPO_ROOT / "scripts"))

import export_kb2  # noqa: E402
from chessbot.nn.kb2_model import OUT_SCALE, Kb2Net  # noqa: E402
from chessbot.nn.shard_data import (  # noqa: E402
    RESULT_UNKNOWN, NpzShard, Rows, ShardReader, ShardSet, _ArrayChunk, background,
)

K = OUT_SCALE
KINDS = ("auto", "shards", "selfplay", "lichess")


# ------------------------------------------------------------------------------------------------ data


@dataclass
class Source:
    name: str
    path: Path
    kind: str = "auto"
    weight: float | None = None
    lam: float = 1.0
    completed: str | None = None
    max_shards: int | None = None
    train: ShardReader | None = None
    val_rows: Rows | None = None
    info: dict = field(default_factory=dict)


def parse_source(text: str) -> Source:
    name, sep, rest = text.partition("=")
    if not sep or not name:
        raise argparse.ArgumentTypeError(f"--source needs NAME=PATH[,key=value...], got {text!r}")
    parts = rest.split(",")
    src = Source(name=name, path=Path(parts[0]).expanduser())
    for item in parts[1:]:
        key, sep, value = item.partition("=")
        if not sep:
            raise argparse.ArgumentTypeError(f"bad option {item!r} in --source {name}")
        if key == "kind":
            if value not in KINDS:
                raise argparse.ArgumentTypeError(f"kind must be one of {KINDS}")
            src.kind = value
        elif key == "weight":
            src.weight = float(value)
        elif key == "lam":
            src.lam = float(value)
        elif key == "completed":
            src.completed = value
        elif key == "max_shards":
            src.max_shards = int(value)
        else:
            raise argparse.ArgumentTypeError(f"unknown option {key!r} in --source {name}")
    if not 0.0 <= src.lam <= 1.0:
        raise argparse.ArgumentTypeError("lam must be in [0, 1]")
    return src


def detect_kind(path: Path) -> str:
    if (path / "completed.json").exists():
        return "shards"
    if (path / "dataset" / "train_x.npy").exists():
        return "lichess"
    if any(path.glob("s*.npz")):
        return "selfplay"
    raise SystemExit(f"{path}: cannot tell what kind of data this is; pass kind=")


def lichess_chunks(data_dir: Path, splits: tuple[str, ...], chunk_rows: int = 1 << 16) -> list:
    from chessbot.nn.dataset import load_split
    from chessbot.nn.shard_data import _code

    chunks = []
    for name in splits:
        arrays = load_split(data_dir, name, mmap=True)
        for start in range(0, len(arrays), chunk_rows):
            chunks.append(_ArrayChunk(f"lichess-{name}-{start}", arrays, _code(name), start, min(len(arrays), start + chunk_rows)))
    return chunks


def open_source(src: Source, seed: int, window_rows: int, val_limit: int) -> None:
    kind = detect_kind(src.path) if src.kind == "auto" else src.kind
    src.kind = kind
    if kind == "shards":
        completed = json.loads(Path(src.completed).read_text()) if src.completed else None
        shard_set = ShardSet(src.path, completed=completed, max_shards=src.max_shards)
        chunks, src.info["sources_used"] = shard_set.chunks, shard_set.sources_used
    elif kind == "selfplay":
        paths = sorted(p for p in src.path.glob("s*.npz"))[: src.max_shards]
        chunks = [NpzShard(p) for p in paths]
    else:
        chunks = lichess_chunks(src.path, ("train", "val"))
    src.train = ShardReader(chunks, "train", seed, window_rows)
    val_reader = ShardReader(chunks, "val", seed, min(window_rows, 1 << 18))
    parts, n = [], 0
    for window in val_reader.windows(0):
        parts.append(window)
        n += len(window.y)
        if n >= val_limit:
            break
    src.val_rows = Rows(*(np.concatenate([p[i] for p in parts])[:val_limit] for i in range(3))) if parts else None
    src.info.update({"kind": kind, "path": src.path.name, "shards": len(chunks), "train_rows": len(src.train),
                     "val_rows_total": len(val_reader), "val_rows_used": 0 if src.val_rows is None else len(src.val_rows.y)})


class Stream:
    """Endless shuffled rows of one source: ``take(n)`` returns the next ``n``; epochs follow each other."""

    def __init__(self, reader: ShardReader, consumed: int = 0) -> None:
        self.reader = reader
        self.consumed = consumed
        self.epoch = consumed // max(1, len(reader))
        self._windows = iter(())
        self._buf: Rows | None = None

    def _refill(self) -> None:
        try:
            self._buf = next(self._windows)
        except StopIteration:
            self._windows = self.reader.windows(self.epoch)
            self.epoch += 1
            self._buf = next(self._windows)

    def take(self, n: int) -> Rows:
        out: list[Rows] = []
        need = n
        while need:
            if self._buf is None or len(self._buf.y) == 0:
                self._refill()
            m = min(need, len(self._buf.y))
            out.append(Rows(self._buf.x[:m, 0], self._buf.y[:m], self._buf.result[:m]))
            self._buf = Rows(self._buf.x[m:], self._buf.y[m:], self._buf.result[m:])
            need -= m
        self.consumed += n
        return Rows(*(np.concatenate([o[i] for o in out]) if len(out) > 1 else out[0][i] for i in range(3)))


def quotas(weights: list[float], batch: int) -> list[int]:
    """Rows per source in a batch: proportional to the weights, largest remainders, summing to ``batch``."""
    total = sum(weights)
    raw = [batch * w / total for w in weights]
    q = [int(math.floor(r)) for r in raw]
    for i in sorted(range(len(q)), key=lambda j: raw[j] - q[j], reverse=True)[: batch - sum(q)]:
        q[i] += 1
    return q


def batch_stream(sources: list[Source], streams: list[Stream], batch: int, steps: int):
    """Ready batches as CPU tensors: rows int64 (B, 32), score f32, result int64, lam f32, source id int64."""
    q = quotas([s.weight for s in sources], batch)

    def make():
        for _ in range(steps):
            parts = [st.take(n) for st, n in zip(streams, q) if n]
            sid = np.concatenate([np.full(n, i, np.int64) for i, n in enumerate(q) if n])
            lam = np.concatenate([np.full(n, sources[i].lam, np.float32) for i, n in enumerate(q) if n])
            x = np.concatenate([p.x for p in parts]).astype(np.int64)
            y = np.concatenate([p.y for p in parts]).astype(np.float32)
            r = np.concatenate([p.result for p in parts]).astype(np.int64)
            yield tuple(torch.from_numpy(a) for a in (x, y, r, lam, sid))

    return background(make(), 6)


# ------------------------------------------------------------------------------------------------ loss


def blended_target(y: torch.Tensor, result: torch.Tensor, lam: torch.Tensor) -> torch.Tensor:
    """``lam * sigmoid(y / K) + (1 - lam) * (result + 1) / 2``; ``lam = 1`` where the result is unknown."""
    lam = torch.where(result == RESULT_UNKNOWN, torch.ones_like(lam), lam)
    return lam * torch.sigmoid(y / K) + (1.0 - lam) * (result.float() + 1.0) * 0.5


def lr_at(step: int, total: int, lr: float, final_share: float, warmup: int) -> float:
    if step < warmup:
        return lr * (step + 1) / warmup
    progress = (step - warmup) / max(1, total - warmup)
    return lr * (final_share + (1 - final_share) * 0.5 * (1 + math.cos(math.pi * progress)))


@torch.no_grad()
def evaluate(net: Kb2Net, sources: list[Source], device: torch.device, chunk: int = 8192) -> dict:
    out: dict[str, dict] = {}
    total_loss = total_w = 0.0
    for src in sources:
        rows = src.val_rows
        if rows is None or len(rows.y) == 0:
            continue
        sq = sq_search = ab = 0.0
        for s in range(0, len(rows.y), chunk):
            x = torch.from_numpy(rows.x[s : s + chunk, 0].astype(np.int64)).to(device)
            y = torch.from_numpy(rows.y[s : s + chunk].astype(np.float32)).to(device)
            r = torch.from_numpy(rows.result[s : s + chunk].astype(np.int64)).to(device)
            pred = net(x)
            p = torch.sigmoid(pred / K)
            lam = torch.full_like(y, src.lam)
            sq += float(((p - blended_target(y, r, lam)) ** 2).sum())
            sq_search += float(((p - torch.sigmoid(y / K)) ** 2).sum())
            ab += float((pred - y).abs().sum())
        n = len(rows.y)
        out[src.name] = {"loss": sq / n, "search_loss": sq_search / n, "mae_cp": ab / n, "n": n}
        total_loss += sq / n * src.weight
        total_w += src.weight
    out["_weighted_loss"] = total_loss / total_w if total_w else float("nan")
    return out


# ------------------------------------------------------------------------------------------------ misc


def atomic_save(obj, path: Path) -> None:
    tmp = path.with_name(path.name + ".tmp")
    torch.save(obj, tmp)
    os.replace(tmp, path)


def save_weights(net: Kb2Net, path: Path) -> None:
    w1, b1, outw, outb = net.export_arrays()
    tmp = path.with_name(path.name + ".tmp.npz")
    np.savez(tmp, w1=w1, b1=b1, outw=outw, outb=outb)
    os.replace(tmp, path)


def git_commit() -> str:
    try:
        sha = subprocess.run(["git", "rev-parse", "HEAD"], capture_output=True, text=True, check=True, cwd=REPO_ROOT).stdout.strip()
        dirty = subprocess.run(["git", "status", "--porcelain", "--untracked-files=no"], capture_output=True, text=True, cwd=REPO_ROOT).stdout.strip()
        return sha + (" (with uncommitted changes)" if dirty else "")
    except Exception:  # noqa: BLE001
        return "unknown"


def pick_device(name: str) -> torch.device:
    if name != "auto":
        return torch.device(name)
    if torch.cuda.is_available():
        return torch.device("cuda")
    if torch.backends.mps.is_available():
        return torch.device("mps")
    return torch.device("cpu")


def sync(device: torch.device) -> None:
    if device.type == "mps":
        torch.mps.synchronize()
    elif device.type == "cuda":
        torch.cuda.synchronize()


def move_optimizer_state(opt, device) -> None:
    for st in opt.state.values():
        for key, value in st.items():
            if torch.is_tensor(value):
                st[key] = value.to(device)


# ------------------------------------------------------------------------------------------------ run


def run(args) -> dict:
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    ckpt_path = out_dir / "checkpoint.pt"
    log_file = (out_dir / "log.jsonl").open("a")

    def log(record: dict) -> None:
        line = json.dumps(record)
        print(line, flush=True)
        log_file.write(line + "\n")
        log_file.flush()

    if ckpt_path.exists() and not args.resume:
        raise SystemExit(f"{ckpt_path} exists; pass --resume to continue or choose another --out-dir")
    device = pick_device(args.device)
    torch.manual_seed(args.seed)
    sources: list[Source] = args.source
    for i, src in enumerate(sources):
        open_source(src, args.seed * 1000 + i, args.window_rows, args.val_rows)
        if len(src.train) == 0:
            raise SystemExit(f"source {src.name}: no training rows")
    for src in sources:
        if src.weight is None:
            src.weight = float(len(src.train))
    epoch_rows = sum(len(s.train) for s in sources)
    steps_per_epoch = max(1, epoch_rows // args.batch_size)
    total = args.steps if args.steps else int(round(args.epochs * steps_per_epoch))
    warmup = min(args.warmup, total // 10)

    mode = args.mode or ("gather" if device.type == "mps" else "bag")
    net = Kb2Net(mode, qat=args.qat)
    if args.init:
        net.load_arrays(*export_kb2.load_arrays(args.init))
    net.to(device)
    decay = [net.table, net.outw]
    opt = torch.optim.AdamW([{"params": decay, "weight_decay": args.weight_decay},
                             {"params": [net.bias, net.outb], "weight_decay": 0.0}], lr=args.lr, betas=(0.9, 0.999))
    state = {"step": 0, "consumed": {s.name: 0 for s in sources}, "seconds": 0.0, "rows": 0, "best_val": None}
    if args.resume and ckpt_path.exists():
        ck = torch.load(ckpt_path, map_location="cpu", weights_only=False)
        net.load_state_dict(ck["model"])
        net.to(device)
        opt.load_state_dict(ck["opt"])
        move_optimizer_state(opt, device)
        state = ck["state"]
        log({"resumed": {"step": state["step"]}})
    micro = args.micro_batch or (4096 if mode == "gather" and device.type == "mps" else args.batch_size)
    micro = min(micro, args.batch_size)
    provenance = {
        "network": "kb2 (docs/kb2-network.md)", "trained_at_commit": git_commit(),
        "started_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "sources": [{"name": s.name, "lam": s.lam, "weight": s.weight, **s.info} for s in sources],
        "train_rows_total": epoch_rows, "steps_per_epoch": steps_per_epoch, "total_steps": total,
        "hyperparameters": {k: v for k, v in vars(args).items() if k != "source"} | {"mode": mode, "micro_batch": micro,
                                                                                    "k": K, "device": str(device)},
        "init": None if not args.init else Path(args.init).name,
        "loss": "MSE of sigmoid(pred/400) against lam*sigmoid(score/400)+(1-lam)*(result+1)/2",
        "stockfish": args.stockfish_note,
    }
    (out_dir / "provenance.json").write_text(json.dumps(provenance, indent=2) + "\n")
    log({"start": {k: provenance[k] for k in ("sources", "train_rows_total", "steps_per_epoch", "total_steps", "hyperparameters")},
         "parameters": net.parameter_count()})

    streams = [Stream(s.train, state["consumed"].get(s.name, 0)) for s in sources]
    names = [s.name for s in sources]
    acc_sq = torch.zeros(len(sources), device=device)
    acc_n = torch.zeros(len(sources), device=device)
    t_log, rows_log = time.perf_counter(), 0

    def save_checkpoint() -> None:
        state["consumed"] = {n: st.consumed for n, st in zip(names, streams)}
        atomic_save({"model": net.state_dict(), "opt": opt.state_dict(), "state": state}, ckpt_path)

    def validate(tag: str) -> dict:
        val = evaluate(net.eval(), sources, device)
        net.train()
        log({"val": {"tag": tag, "step": state["step"], **val}})
        return val

    net.train()
    remaining = total - state["step"]
    for x, y, r, lam, sid in batch_stream(sources, streams, args.batch_size, max(0, remaining)):
        step = state["step"]
        lr = lr_at(step, total, args.lr, args.final_lr_share, warmup)
        for group in opt.param_groups:
            group["lr"] = lr
        opt.zero_grad(set_to_none=True)
        for s in range(0, args.batch_size, micro):
            sl = slice(s, s + micro)
            xb, yb, rb, lb, sb = (t[sl].to(device) for t in (x, y, r, lam, sid))
            pred = net(xb)
            err = (torch.sigmoid(pred / K) - blended_target(yb, rb, lb)) ** 2
            (err.sum() / args.batch_size).backward()
            acc_sq.index_add_(0, sb, err.detach())
            acc_n.index_add_(0, sb, torch.ones_like(err))
        opt.step()
        net.clip_()
        state["step"] += 1
        state["rows"] += args.batch_size
        rows_log += args.batch_size
        done = state["step"]
        if done % args.log_every == 0 or done == total:
            sync(device)
            now = time.perf_counter()
            dt = now - t_log
            state["seconds"] += dt
            per = (acc_sq / acc_n.clamp(min=1)).tolist()
            log({"step": done, "lr": lr, "train_loss": float(acc_sq.sum() / acc_n.sum().clamp(min=1)),
                 "train_loss_by_source": dict(zip(names, per)), "rows_per_second": round(rows_log / dt)})
            acc_sq.zero_()
            acc_n.zero_()
            t_log, rows_log = time.perf_counter(), 0
        if done % args.val_every == 0 and done != total:
            val = validate("periodic")
            save_weights(net, out_dir / "weights.npz")
        if done % args.ckpt_every == 0 and done != total:
            save_checkpoint()
    sync(device)
    val = validate("final")
    state["best_val"] = val["_weighted_loss"]
    save_checkpoint()
    save_weights(net, out_dir / "weights.npz")
    result = {"steps": state["step"], "rows_seen": state["rows"], "train_seconds": round(state["seconds"], 1),
              "final_val": val}
    if args.export_bin:
        result["export"] = export_kb2.export(net.export_arrays(), args.export_bin, args.check_positions, args.seed)
        log({"export": result["export"]})
    provenance["finished_utc"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
    provenance["result"] = result
    (out_dir / "provenance.json").write_text(json.dumps(provenance, indent=2) + "\n")
    log({"result": result})
    return result


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--out-dir", required=True)
    p.add_argument("--source", action="append", type=parse_source, required=True, help="NAME=PATH[,kind=][,weight=][,lam=][,completed=][,max_shards=]; repeatable")
    p.add_argument("--epochs", type=float, default=1.0, help="passes over the sum of all training rows (may be fractional)")
    p.add_argument("--steps", type=int, default=0, help="train exactly this many steps (overrides --epochs)")
    p.add_argument("--batch-size", type=int, default=16384)
    p.add_argument("--micro-batch", type=int, default=0, help="gradient accumulation piece (0: whole batch; 4096 on mps)")
    p.add_argument("--lr", type=float, default=1e-3)
    p.add_argument("--final-lr-share", type=float, default=0.02)
    p.add_argument("--warmup", type=int, default=300, help="warm-up steps (at most a tenth of the run)")
    p.add_argument("--weight-decay", type=float, default=0.01)
    p.add_argument("--seed", type=int, default=0)
    p.add_argument("--device", default="auto", help="auto, mps, cuda or cpu")
    p.add_argument("--mode", default=None, choices=("gather", "bag", "dense"), help="first-layer implementation (default: gather on mps, else bag)")
    p.add_argument("--qat", action="store_true", help="quantisation-aware training (integer arithmetic, straight-through rounding)")
    p.add_argument("--init", default=None, help="start from these weights (npz or checkpoint): fine-tuning")
    p.add_argument("--resume", action="store_true")
    p.add_argument("--window-rows", type=int, default=1_000_000, help="rows shuffled together per source (memory)")
    p.add_argument("--val-rows", type=int, default=200_000, help="validation rows kept per source")
    p.add_argument("--val-every", type=int, default=2000)
    p.add_argument("--ckpt-every", type=int, default=1000)
    p.add_argument("--log-every", type=int, default=100)
    p.add_argument("--export-bin", default=None, help="write the CBK2 file here at the end (after the self-check)")
    p.add_argument("--check-positions", type=int, default=500)
    p.add_argument("--stockfish-note", default=None, help="name, version and settings of the engine that labelled the data, if any")
    args = p.parse_args()
    try:
        run(args)
    except BaseException:
        Path(args.out_dir).mkdir(parents=True, exist_ok=True)
        (Path(args.out_dir) / "failed.txt").write_text(traceback.format_exc())
        raise
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
