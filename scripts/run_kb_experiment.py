"""Measurements for the king-bucketed network (#72): speed first, then pilot matches.

    uv run python scripts/run_kb_experiment.py speed-infer --widths 256 512 1024 1536
    uv run --group train python scripts/run_kb_experiment.py speed-train --data-dir <dir> --widths 256 512 1024
    uv run python scripts/run_kb_experiment.py occupancy --data-dir <dir>
    uv run python scripts/run_kb_experiment.py match --weights A.npz --nodes 5000 --kb-nodes M --workers 3 --out NAME

Everything is written as JSON under ``results/network-kb/`` (summaries only).  The data directory is
read only, passed at run time, and never recorded: results hold relative names.

Speed figures are CPU time of one process with the variants interleaved round after round (the order
rotates), reported with their spread and the load average, because the machine is shared.
"""

from __future__ import annotations

import argparse
import json
import os
import platform
import random
import statistics
import sys
import time
import warnings
from functools import partial
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import chess  # noqa: E402
import numpy as np  # noqa: E402

RESULTS = Path("results/network-kb")
V1_WEIGHTS = "chessbot/nn/weights/eval_net.npz"


def make_positions(count: int, seed: int) -> list[chess.Board]:
    """Seeded varied positions: random legal playouts of 4 to 90 plies, not game over, not in check."""
    rng = random.Random(seed)
    boards: list[chess.Board] = []
    while len(boards) < count:
        board = chess.Board()
        for _ in range(rng.randint(4, 90)):
            moves = list(board.legal_moves)
            if not moves:
                break
            board.push(rng.choice(moves))
        if not board.is_game_over() and not board.is_check():
            boards.append(board.copy(stack=False))
    return boards


def save(name: str, payload: dict) -> None:
    RESULTS.mkdir(parents=True, exist_ok=True)
    (RESULTS / name).write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")


def machine() -> dict:
    return {
        "machine": f"{platform.system()} {platform.machine()}, Python {platform.python_version()}",
        "cpu_count": os.cpu_count(),
        "load_average_at_end_1_5_15": [round(x, 1) for x in os.getloadavg()],
    }


# --------------------------------------------------------------------------- inference speed


def tame(arrays: dict) -> dict:
    """Scale the output layer down so a random network scores within a few centipawns of zero.

    A random network at full scale gives wild scores, and the quiescence search then explodes (tens of
    thousands of nodes for a 300-node budget), so the trees of the variants would differ wildly.  Only
    the output layer is scaled; every other layer does exactly the work of a trained network of that width.
    """
    out = dict(arrays)
    out["out_weight"] = arrays["out_weight"] * 0.02
    out["out_bias"] = arrays["out_bias"] * 0.02
    return out


def cmd_speed_infer(args) -> int:
    from chessbot.engine import EnginePlayer
    from chessbot.nn import kb_features as KF
    from chessbot.nn.infer import NetworkEvaluator
    from chessbot.nn.kb_infer import IncrementalAccumulators, KBEvaluator, random_weights

    boards = make_positions(args.positions, 12345)
    players = {"v1-256": EnginePlayer(nodes=args.nodes, evaluate=NetworkEvaluator(V1_WEIGHTS))}
    evals = {"v1-256": NetworkEvaluator(V1_WEIGHTS)}
    for w in args.widths:
        ev = KBEvaluator.from_arrays(tame(random_weights(args.buckets, w, seed=1)))
        players[f"kb{args.buckets}-{w}"] = EnginePlayer(nodes=args.nodes, evaluate=ev)
        evals[f"kb{args.buckets}-{w}"] = ev
    keys = list(players)
    for p in players.values():
        p.choose_move(boards[0])  # warm-up

    def one_pass(key: str):
        nodes, cpu0 = 0, time.process_time()
        for b in boards:
            players[key].choose_move(b)
            nodes += players[key].last_nodes
        return nodes, time.process_time() - cpu0

    rounds = []
    for r in range(args.rounds):
        order = keys[r % len(keys):] + keys[: r % len(keys)]  # rotate who goes first
        res = {k: one_pass(k) for k in order}
        rounds.append({"nps": {k: res[k][0] / res[k][1] for k in keys}, "nodes": {k: res[k][0] for k in keys},
                       "load1": os.getloadavg()[0]})
        print(f"round {r + 1}: " + ", ".join(f"{k} {rounds[-1]['nps'][k]:.0f}" for k in keys) + f"; load1 {rounds[-1]['load1']:.1f}", flush=True)

    # microseconds per evaluation call on a fixed position set (independent of the tree searched)
    eval_boards = boards * max(1, 2000 // len(boards))
    micro: dict[str, list[float]] = {k: [] for k in keys}
    for r in range(args.rounds):
        for k in keys[r % len(keys):] + keys[: r % len(keys)]:
            ev, t0 = evals[k], time.process_time()
            for b in eval_boards:
                ev(b)
            micro[k].append((time.process_time() - t0) / len(eval_boards) * 1e6)

    # cost of an incremental update against a refresh (NumPy, float32 columns), per move, on a fixed walk
    inc = {}
    rng = random.Random(7)
    walk = []
    b = chess.Board()
    while len(walk) < 400:
        moves = list(b.legal_moves)
        if not moves:
            b = chess.Board()
            continue
        m = rng.choice(moves)
        walk.append((b.copy(), m))
        b.push(m)
    for w in args.widths:
        a = random_weights(args.buckets, w, seed=1)
        acc = IncrementalAccumulators(a["ft_weight"], a["ft_bias"], args.buckets, np.float32)
        t_inc = t_ref = 0.0
        for board, m in walk:
            acc.reset(board)
            bb = board.copy()
            t0 = time.process_time()
            acc.push(bb, m)
            t_inc += time.process_time() - t0
            t0 = time.process_time()
            acc.reset(bb)
            t_ref += time.process_time() - t0
        inc[str(w)] = {"push_with_incremental_update_us": round(t_inc / len(walk) * 1e6, 1),
                       "two_view_refresh_us": round(t_ref / len(walk) * 1e6, 1),
                       "note": "push includes python-chess move making, delta computation and any king-move refresh"}

    ratios = {k: [r["nps"][k] / r["nps"]["v1-256"] for r in rounds] for k in keys}
    out = {
        "what": "engine nodes per second with each evaluation (random weights), against version 1 (eval_net.npz)",
        "positions": len(boards), "node_budget_per_position": args.nodes, "rounds": args.rounds,
        "buckets": args.buckets,
        "timing": "process CPU time, single process, rotating interleaved order",
        "median_nps": {k: round(statistics.median(r["nps"][k] for r in rounds)) for k in keys},
        "ratio_over_v1": {k: {"median": round(statistics.median(v), 4), "min": round(min(v), 4), "max": round(max(v), 4)}
                          for k, v in ratios.items()},
        "microseconds_per_evaluation": {k: {"median": round(statistics.median(v), 1), "min": round(min(v), 1), "max": round(max(v), 1)}
                                        for k, v in micro.items()},
        "incremental_vs_refresh": inc,
        "load_average_1min_per_round": [round(r["load1"], 1) for r in rounds],
        "command": f"uv run python scripts/run_kb_experiment.py speed-infer --widths {' '.join(map(str, args.widths))} "
                   f"--buckets {args.buckets} --positions {args.positions} --nodes {args.nodes} --rounds {args.rounds}",
        "idle_machine": False,
        **machine(),
    }
    save(f"speed-infer-b{args.buckets}.json", out)
    print(json.dumps({k: out[k] for k in ("median_nps", "ratio_over_v1", "microseconds_per_evaluation", "incremental_vs_refresh")}, indent=1))
    return 0


# --------------------------------------------------------------------------- training speed


def cmd_speed_train(args) -> int:
    import torch

    from chessbot.nn.kb_model import KBNet, to_result

    fallback = os.environ.get("PYTORCH_ENABLE_MPS_FALLBACK")
    x_all = np.load(Path(args.data_dir) / "dataset" / "train_x.npy", mmap_mode="r")
    y_all = np.load(Path(args.data_dir) / "dataset" / "train_y.npy", mmap_mode="r")
    n = args.rows
    rows_np = np.ascontiguousarray(x_all[:n, 0]).astype(np.int16)
    y_np = np.asarray(y_all[:n]).astype(np.float32)
    results = []
    for device_name in args.devices:
        device = torch.device(device_name)
        rows = torch.from_numpy(rows_np).to(device)
        y = torch.from_numpy(y_np).to(device)
        for hidden in args.widths:
            for mode in args.modes:
                for bs in args.batch_sizes:
                    rec = {"device": device_name, "hidden": hidden, "mode": mode, "batch": bs, "buckets": args.buckets}
                    try:
                        torch.manual_seed(0)
                        net = KBNet(hidden, args.buckets, mode).to(device)
                        opt = torch.optim.Adam(net.parameters(), lr=1e-3)
                        gen = torch.Generator().manual_seed(0)
                        perm = torch.randperm(n, generator=gen).to(device)

                        def step(i: int) -> None:
                            idx = perm[(i * bs) % (n - bs) : (i * bs) % (n - bs) + bs]
                            r, t = rows[idx].long(), y[idx]
                            loss = ((to_result(net(r)) - to_result(t)) ** 2).mean()
                            opt.zero_grad(set_to_none=True)
                            loss.backward()
                            opt.step()

                        def sync() -> None:
                            if device_name == "mps":
                                torch.mps.synchronize()

                        with warnings.catch_warnings(record=True) as caught:
                            warnings.simplefilter("always")
                            for i in range(args.warmup):
                                step(i)
                            sync()
                            rates = []
                            for rep in range(args.repeats):
                                t0 = time.perf_counter()
                                for i in range(args.steps):
                                    step(args.warmup + rep * args.steps + i)
                                sync()
                                rates.append(args.steps * bs / (time.perf_counter() - t0))
                        rec.update(
                            positions_per_second_median=round(statistics.median(rates)),
                            positions_per_second_min=round(min(rates)), positions_per_second_max=round(max(rates)),
                            warnings=sorted({str(w.message)[:160] for w in caught}),
                            load1=round(os.getloadavg()[0], 1),
                        )
                        if device_name == "mps":
                            rec["mps_memory_gb"] = round(torch.mps.driver_allocated_memory() / 2**30, 2)
                    except Exception as exc:  # noqa: BLE001 - recorded: unsupported ops show up here
                        rec["error"] = f"{type(exc).__name__}: {str(exc)[:200]}"
                    results.append(rec)
                    print(json.dumps(rec), flush=True)
                    net = opt = None
                    if device_name == "mps":
                        torch.mps.empty_cache()
    out = {
        "what": "training throughput, positions per second, whole step: derive inputs, forward, backward, Adam",
        "rows_used": n, "warmup_steps": args.warmup, "steps_per_repeat": args.steps, "repeats": args.repeats,
        "PYTORCH_ENABLE_MPS_FALLBACK_set": fallback is not None,
        "torch": torch.__version__, "results": results,
        "command": f"uv run --group train python scripts/run_kb_experiment.py speed-train --data-dir <data-dir> --devices {' '.join(args.devices)} "
                   f"--widths {' '.join(map(str, args.widths))} --modes {' '.join(args.modes)} --batch-sizes {' '.join(map(str, args.batch_sizes))} "
                   f"--buckets {args.buckets} --rows {n}",
        **machine(),
    }
    save(args.out, out)
    return 0


# --------------------------------------------------------------------------- occupancy


def cmd_occupancy(args) -> int:
    from chessbot.nn import kb_features as KF

    x = np.load(Path(args.data_dir) / "dataset" / "train_x.npy", mmap_mode="r")
    sample = np.asarray(x[: args.rows, 0]).astype(np.int64)
    k = KF.own_king_square(sample)
    out = {"rows": len(sample), "buckets": {}}
    for nb in KF.SUPPORTED_BUCKETS:
        counts = np.bincount(KF.bucket_table(nb)[k], minlength=nb)
        out["buckets"][str(nb)] = {"share_per_bucket": [round(float(c) / len(k), 4) for c in counts],
                                   "smallest_share": round(float(counts.min()) / len(k), 5)}
    squares = np.bincount(k, minlength=64) / len(k)
    out["own_king_square_share_side_to_move_view"] = [round(float(s), 4) for s in squares]
    out["share_mirrored"] = round(float(KF.mirror_table()[k].astype(bool).mean()), 4)
    save("occupancy.json", out)
    print(json.dumps(out["buckets"], indent=1), "mirrored:", out["share_mirrored"])
    return 0


# --------------------------------------------------------------------------- matches


def make_engine(kind: str, name: str, nodes: int, weights: str | None = None):
    """``kind`` is ``v1`` (the 768-input network on main) or ``kb`` (a king-bucketed network)."""
    from chessbot.engine import EnginePlayer

    if kind == "v1":
        from chessbot.nn.infer import NetworkEvaluator

        return EnginePlayer(nodes=nodes, name=name, evaluate=NetworkEvaluator(V1_WEIGHTS))
    from chessbot.nn.kb_infer import KBEvaluator

    return EnginePlayer(nodes=nodes, name=name, evaluate=KBEvaluator(weights))


def cmd_match(args) -> int:
    import run_nn_match as M  # sibling script: interval helpers only
    from chessbot.arena.match import play_match, count_forfeits, tally

    kb = partial(make_engine, "kb", f"kb-n{args.kb_nodes}", args.kb_nodes, args.weights)
    v1 = partial(make_engine, "v1", f"v1-n{args.nodes}", args.nodes)
    t0 = time.time()
    match = play_match(kb, v1, games=args.games, workers=args.workers, seed=args.seed)
    a, b = match.a, match.b
    w, d, l = tally(match.games, a)
    arena = match.elo().to_dict()
    paired = M.paired_interval(M.per_opening_scores(match.games, a))
    out = {
        "what": "king-bucketed network (first) against version 1 (eval_net.npz), same search, 128-opening pool, both colours",
        "weights": args.weights, "kb_nodes": args.kb_nodes, "v1_nodes": args.nodes, "games": len(match.games),
        "workers": args.workers, "seed": args.seed,
        "wdl_kb": [w, d, l], "score": round((w + 0.5 * d) / len(match.games), 4),
        "arena_elo": arena, "paired_elo": paired,
        "illegal_or_exceptions": {a: count_forfeits(match.games, a), b: count_forfeits(match.games, b)},
        "wall_seconds": round(time.time() - t0), "load_average_at_end": [round(x, 1) for x in os.getloadavg()],
        "command": f"uv run python scripts/run_kb_experiment.py match --weights {args.weights} --nodes {args.nodes} "
                   f"--kb-nodes {args.kb_nodes} --games {args.games} --workers {args.workers} --seed {args.seed} --name {args.name}",
    }
    save(f"match-{args.name}.json", out)
    print(json.dumps({k: out[k] for k in ("wdl_kb", "score", "arena_elo", "paired_elo", "illegal_or_exceptions")}, indent=1))
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("speed-infer")
    p.add_argument("--widths", type=int, nargs="+", default=[256, 512, 1024, 1536])
    p.add_argument("--buckets", type=int, default=8)
    p.add_argument("--positions", type=int, default=40)
    p.add_argument("--nodes", type=int, default=1000)
    p.add_argument("--rounds", type=int, default=5)
    p.set_defaults(fn=cmd_speed_infer)
    p = sub.add_parser("speed-train")
    p.add_argument("--data-dir", required=True)
    p.add_argument("--devices", nargs="+", default=["mps", "cpu"])
    p.add_argument("--widths", type=int, nargs="+", default=[256, 512, 1024])
    p.add_argument("--modes", nargs="+", default=["gather", "bag", "dense"])
    p.add_argument("--batch-sizes", type=int, nargs="+", default=[4096])
    p.add_argument("--buckets", type=int, default=8)
    p.add_argument("--rows", type=int, default=400_000)
    p.add_argument("--warmup", type=int, default=3)
    p.add_argument("--steps", type=int, default=10)
    p.add_argument("--repeats", type=int, default=3)
    p.add_argument("--out", default="speed-train.json")
    p.set_defaults(fn=cmd_speed_train)
    p = sub.add_parser("match")
    p.add_argument("--weights", required=True, help="path of the kb weights (npz), relative to the repository")
    p.add_argument("--nodes", type=int, default=5000, help="node budget of version 1")
    p.add_argument("--kb-nodes", type=int, default=None, help="node budget of the kb player (default: same as --nodes)")
    p.add_argument("--games", type=int, default=256, help="games (two per opening; 256 = the full 128-opening pool)")
    p.add_argument("--workers", type=int, default=3)
    p.add_argument("--seed", type=int, default=0)
    p.add_argument("--name", required=True)
    p.set_defaults(fn=cmd_match)
    p = sub.add_parser("occupancy")
    p.add_argument("--data-dir", required=True)
    p.add_argument("--rows", type=int, default=2_000_000)
    p.set_defaults(fn=cmd_occupancy)
    args = parser.parse_args()
    if getattr(args, 'kb_nodes', 0) is None:
        args.kb_nodes = args.nodes
    return args.fn(args)


if __name__ == "__main__":
    sys.exit(main())
