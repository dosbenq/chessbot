"""Measurements for the policy-and-value pilot (issue #98).  Every table in ``results/pv-pilot/`` comes from here.

    speed       network inference speed (positions/s by batch size, CPU and mps) and whole-search playouts/s
    think       the pilot's seconds per move in real games (calibration for the equal-time comparisons)
    nps         the opponents' nodes per second on the same positions, interleaved repeats
    match       one Elo comparison in resumable chunks (``--a`` and ``--b`` are player specs, see below)
    report      render ``results/pv-pilot/REPORT.md`` from the JSON files in ``results/pv-pilot/``

Player specs for ``match``: ``pv:<weights>@playouts=N[@batch=B][@device=mps]`` (weights relative to
``--data-dir``) or any arena spec (``uci:core/chessbot-core@nodes=N``, ``uci:stash-14@nodes=N``).  Only one
process should use the GPU at a time: run GPU matches with one worker (the default).

Nothing here is a limit on the engine: wall-clock time is only *measured* (to set the opponents' node budgets
before the games and to report speed); no player ever reads a clock.  Results record relative names only.
"""

from __future__ import annotations

import argparse
import json
import os
import platform
import statistics
import sys
import time
from functools import partial
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import chess  # noqa: E402
import chess.engine  # noqa: E402
import numpy as np  # noqa: E402

RESULTS = Path(__file__).resolve().parents[1] / "results" / "pv-pilot"


# --------------------------------------------------------------------------- helpers


def load_state() -> dict:
    """What else the machine is doing: load averages and the heaviest other processes (names only)."""
    import subprocess

    out = subprocess.run(["ps", "-A", "-o", "pcpu=,comm="], capture_output=True, text=True).stdout.splitlines()
    rows = []
    for line in out:
        pcpu, _, comm = line.strip().partition(" ")
        try:
            rows.append((float(pcpu), os.path.basename(comm.strip())))
        except ValueError:
            continue
    rows.sort(reverse=True)
    return {
        "loadavg_1_5_15": [round(x, 1) for x in os.getloadavg()],
        "cpus": os.cpu_count(),
        "top_processes_pcpu": [{"name": n, "pcpu": p} for p, n in rows[:6]],
    }


def write_json(path: Path, obj) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, indent=2, sort_keys=True) + "\n", encoding="utf-8")


def sample_positions(n: int, seed: int = 7) -> list[chess.Board]:
    """Seeded positions from random-play games (plies 8 to 80): a fixed set for speed measurements."""
    import random

    rng = random.Random(seed)
    out = []
    while len(out) < n:
        board = chess.Board()
        for _ in range(rng.randint(8, 80)):
            moves = list(board.legal_moves)
            if not moves or board.is_game_over():
                break
            board.push(rng.choice(moves))
        if not board.is_game_over():
            out.append(board)
    return out


def spread(values: list[float]) -> dict:
    return {"median": statistics.median(values), "min": min(values), "max": max(values), "n": len(values)}


def sync(device: str) -> None:
    import torch

    if device == "mps":
        torch.mps.synchronize()


# --------------------------------------------------------------------------- speed


def cmd_speed(args) -> int:
    import torch

    from chessbot.pv.encoding import board_to_compact, stack_compact
    from chessbot.pv.network import PVNet, parameter_count, to_input
    from chessbot.pv.player import TorchEvaluator
    from chessbot.pv.search import Search

    sizes = [tuple(int(v) for v in s.split("x")) for s in args.sizes.split(",")]  # blocks x channels
    devices = args.devices.split(",")
    batches = [int(b) for b in args.batches.split(",")]
    positions = sample_positions(512)
    compacts = [board_to_compact(b) for b in positions]
    torch.set_num_threads(args.threads)
    result = {
        "note": "random weights; speed does not depend on what the weights are",
        "measured_with": {"torch": torch.__version__, "machine": platform.machine(), "threads_cpu": args.threads},
        "load_before": load_state(),
        "inference": [],
        "search": [],
    }
    for blocks, channels in sizes:
        torch.manual_seed(0)
        cpu_model = PVNet(channels, blocks).eval()
        for device in devices:
            model = PVNet(channels, blocks).eval().to(device)
            model.load_state_dict(cpu_model.state_dict())
            for bs in batches:
                x = to_input(stack_compact(compacts[:bs]), device)
                with torch.inference_mode():
                    for _ in range(3):
                        model(x)
                    sync(device)
                    rates = []
                    for _ in range(args.repeats):
                        t = time.perf_counter()
                        reps = max(3, 2048 // bs)
                        for _ in range(reps):
                            model(x)
                        sync(device)
                        rates.append(reps * bs / (time.perf_counter() - t))
                row = {"blocks": blocks, "channels": channels, "parameters": parameter_count(model), "device": device, "batch": bs, "positions_per_s": spread(rates)}
                result["inference"].append(row)
                print(f"{blocks}x{channels} {device} batch {bs}: {row['positions_per_s']['median']:.0f} positions/s", flush=True)
            for bs in args.search_batches and [int(b) for b in args.search_batches.split(",")]:
                ev = TorchEvaluator(model, device)
                boards = positions[: args.search_positions]
                Search(ev, playouts=50, batch_size=bs).search(boards[0])  # warm-up
                times, per_pos = [], []
                for b in boards:
                    t = time.perf_counter()
                    r = Search(ev, playouts=args.playouts, batch_size=bs).search(b)
                    dt = time.perf_counter() - t
                    if r.playouts:
                        times.append(r.playouts / dt)
                        per_pos.append(dt)
                row = {"blocks": blocks, "channels": channels, "device": device, "batch": bs, "playouts": args.playouts,
                       "playouts_per_s": spread(times), "seconds_per_move": spread(per_pos)}
                result["search"].append(row)
                print(f"search {blocks}x{channels} {device} batch {bs}: {row['playouts_per_s']['median']:.0f} playouts/s", flush=True)
    result["load_after"] = load_state()
    write_json(Path(args.out), result)
    return 0


# --------------------------------------------------------------------------- the pilot as an arena player


class TimedPVPlayer:
    """``PVPlayer`` that adds up the seconds it spends choosing moves and appends them to a file on ``close``."""

    def __init__(self, weights, playouts, batch_size, device, stats_file, name=None):
        from chessbot.pv.player import PVPlayer

        self.inner = PVPlayer(weights, playouts, batch_size, device, name=name)
        self.name = self.inner.name
        self.stats_file = stats_file
        self.moves = 0
        self.seconds = 0.0
        self.playouts = 0

    def new_game(self):
        self.inner.new_game()

    def choose_move(self, board):
        t = time.perf_counter()
        move = self.inner.choose_move(board)
        self.seconds += time.perf_counter() - t
        self.moves += 1
        self.playouts += self.inner.last.playouts
        return move

    def close(self):
        if self.stats_file and self.moves:
            with open(self.stats_file, "a") as f:
                f.write(json.dumps({"player": self.name, "moves": self.moves, "seconds": self.seconds, "playouts": self.playouts}) + "\n")


def parse_spec(spec: str, data_dir: Path | None, stats_file: str | None):
    """A ``pv:`` spec becomes a picklable factory; anything else stays an arena spec string."""
    if not spec.startswith("pv:"):
        return spec
    parts = spec[3:].split("@")
    weights, opts = parts[0], dict(p.split("=", 1) for p in parts[1:])
    path = str(Path(weights) if data_dir is None else data_dir / weights)
    return partial(
        TimedPVPlayer, path, int(opts.get("playouts", 800)), int(opts.get("batch", 16)), opts.get("device", "cpu"), stats_file,
        f"pv:{Path(weights).parent.name or Path(weights).stem}@playouts={int(opts.get('playouts', 800))}",
    )


# --------------------------------------------------------------------------- think time and nps


def cmd_think(args) -> int:
    """Play calibration games of the pilot against an engine on openings of a seed the matches do not use."""
    from chessbot.arena.match import GameTask, run_games
    from chessbot.arena.openings import select_openings

    stats = Path(args.out + ".stats.jsonl")
    stats.unlink(missing_ok=True)
    pilot = parse_spec(args.pilot, args.data_dir, str(stats))
    openings = select_openings(args.games // 2, args.seed)
    tasks = []
    for i, op in enumerate(openings):
        tasks += [GameTask(pilot, args.opponent, i, op, 300), GameTask(args.opponent, pilot, i, op, 300)]
    games = run_games(tasks, 1)
    per_game = [json.loads(line) for line in stats.read_text().splitlines()]
    secs = [g["seconds"] / g["moves"] for g in per_game]
    total_s, total_m = sum(g["seconds"] for g in per_game), sum(g["moves"] for g in per_game)
    # the positions the pilot saw, for the opponents' nps measurement
    fens = []
    for g in games:
        board = chess.Board()
        for j, uci in enumerate(g.moves):
            if j % 8 == 5:
                fens.append(board.fen())
            board.push_uci(uci)
    write_json(Path(args.out), {
        "pilot": per_game[0]["player"], "calibration_opponent": args.opponent, "games": len(games), "seed": args.seed,
        "pilot_moves": total_m, "seconds_per_move_mean": total_s / total_m,
        "seconds_per_move_per_game": spread(secs), "playouts_per_s_mean": sum(g["playouts"] for g in per_game) / total_s,
        "positions": fens[:200], "load": load_state(),
        "note": "seconds per move include the network calls, the tree work and positions with a single legal move (answered at once)",
    })
    print(f"pilot mean {total_s / total_m:.3f} s/move over {total_m} moves", flush=True)
    return 0


def cmd_nps(args) -> int:
    think = json.loads(Path(args.think).read_text())
    fens = think["positions"][: args.positions]
    engines = {}
    for spec in args.engines:
        command, *opts = spec.split("@")
        engines[spec] = (command, {k: v for k, v in (o.split("=", 1) for o in opts)})
    runs: dict[str, list[float]] = {s: [] for s in engines}
    rounds = args.repeats
    handles = {}
    try:
        for spec, (command, opts) in engines.items():
            eng = chess.engine.SimpleEngine.popen_uci(command)
            eng.configure(opts)
            handles[spec] = eng
        for r in range(rounds):
            for spec in (engines if r % 2 == 0 else reversed(list(engines))):  # interleaved, alternating order
                eng = handles[spec]
                nodes = 0
                t = time.perf_counter()
                for fen in fens:
                    res = eng.play(chess.Board(fen), chess.engine.Limit(nodes=args.nodes), info=chess.engine.INFO_ALL)
                    nodes += int(res.info.get("nodes", args.nodes))
                runs[spec].append(nodes / (time.perf_counter() - t))
    finally:
        for eng in handles.values():
            try:
                eng.quit()
            except Exception:
                pass
    out = {"positions": len(fens), "nodes_limit": args.nodes, "rounds": rounds, "load": load_state(), "engines": {}}
    budget_s = think["seconds_per_move_mean"]
    for spec, values in runs.items():
        med = statistics.median(values)
        out["engines"][spec.replace(os.sep, "/").split("@")[0].rsplit("/", 1)[-1] + "".join("@" + o for o in spec.split("@")[1:])] = {
            "nps": spread(values), "pilot_seconds_per_move": budget_s, "node_budget": int(round(budget_s * med)),
        }
        print(f"{spec}: median {med:.0f} nps, budget {int(round(budget_s * med))} nodes", flush=True)
    write_json(Path(args.out), out)
    return 0


# --------------------------------------------------------------------------- matches


def cmd_match(args) -> int:
    from chessbot.arena.elo import elo_difference
    from chessbot.arena.match import GameTask, run_games, tally
    from chessbot.arena.openings import select_openings

    work = args.data_dir / "pv_matches" / args.name
    work.mkdir(parents=True, exist_ok=True)
    stats = work / "pilot_time.jsonl"
    a = parse_spec(args.a, args.data_dir, str(stats))
    b = parse_spec(args.b, args.data_dir, str(stats))
    openings = select_openings(args.games // 2, args.seed)
    log = work / "games.jsonl"
    done = {}
    if log.exists():
        for line in log.read_text().splitlines():
            g = json.loads(line)
            done[(g["opening_index"], g["white"])] = g
    chunk = max(1, args.chunk)
    pending = [i for i in range(len(openings)) if not all((i, w) in done for w in ("A", "B"))]
    for s in range(0, len(pending), chunk):
        idx = pending[s : s + chunk]
        tasks = []
        for i in idx:
            tasks += [GameTask(a, b, i, openings[i], args.max_plies), GameTask(b, a, i, openings[i], args.max_plies)]
        results = run_games(tasks, args.workers)
        with open(log, "a") as f:
            for t, g in zip(tasks, results):
                rec = {"opening_index": g.opening_index, "white": "A" if t.white is a else "B", "white_name": g.white, "black_name": g.black,
                       "result": g.result, "termination": g.termination, "offender": g.offender, "detail": g.detail, "moves": list(g.moves)}
                f.write(json.dumps(rec) + "\n")
        print(f"[match {args.name}] {min(s + chunk, len(pending))}/{len(pending)} openings done", flush=True)
    games = [json.loads(line) for line in log.read_text().splitlines()]
    name_a = next(g["white_name"] for g in games if g["white"] == "A")
    name_b = next(g["white_name"] for g in games if g["white"] == "B")
    w = d = l = 0
    for g in games:
        white_is_a = g["white"] == "A"
        score = {"1-0": 1.0, "0-1": 0.0, "1/2-1/2": 0.5}[g["result"]]
        s = score if white_is_a else 1 - score
        w, d, l = w + (s == 1), d + (s == 0.5), l + (s == 0)
    est = elo_difference(w, d, l)
    times = [json.loads(line) for line in stats.read_text().splitlines()] if stats.exists() else []
    pilot_times = {}
    for t in times:
        agg = pilot_times.setdefault(t["player"], {"moves": 0, "seconds": 0.0, "playouts": 0})
        agg["moves"] += t["moves"]
        agg["seconds"] += t["seconds"]
        agg["playouts"] += t["playouts"]
    terms: dict[str, int] = {}
    for g in games:
        terms[g["termination"]] = terms.get(g["termination"], 0) + 1
    summary = {
        "name": args.name, "a": name_a, "b": name_b, "games": len(games), "a_wins": w, "draws": d, "a_losses": l,
        "elo_a_minus_b": est.to_dict(), "score_a": est.score, "terminations": dict(sorted(terms.items())),
        "forfeits": {"illegal_moves": sum(g["termination"] == "illegal_move" for g in games), "exceptions": sum(g["termination"] == "exception" for g in games)},
        "opening_seed": args.seed, "max_plies": args.max_plies, "workers": args.workers,
        "pilot_time": {k: {**v, "seconds_per_move": v["seconds"] / v["moves"]} for k, v in pilot_times.items()},
        "load_at_end": load_state(),
        "note": "Elo is relative to this match only, not an absolute rating.",
        "command": args.command_note,
    }
    write_json(RESULTS / f"match-{args.name}.json", summary)
    print(json.dumps({k: summary[k] for k in ("a", "b", "games", "a_wins", "draws", "a_losses", "elo_a_minus_b")}), flush=True)
    return 0


# --------------------------------------------------------------------------- report


def cmd_report(args) -> int:
    lines = ["# Policy-and-value pilot: measurements", "", "Generated by `scripts/run_pv_experiment.py report` from the JSON files in this folder.",
             "Elo figures are relative to this repository's own ladder, never absolute ratings.", ""]
    sp = RESULTS / "speed.json"
    if sp.exists():
        s = json.loads(sp.read_text())
        lines += ["## 1. Speed", "", f"Network inference, positions per second (median of repeats, random weights); load when measured: {s['load_before']['loadavg_1_5_15']} (1/5/15 min) on {s['load_before']['cpus']} CPUs.", "",
                  "| Network (blocks x channels) | Parameters | Device | " + " | ".join(f"batch {b}" for b in sorted({r['batch'] for r in s['inference']})) + " |", "|---|---|---|" + "---|" * len({r['batch'] for r in s['inference']})]
        keyed: dict = {}
        for r in s["inference"]:
            keyed.setdefault((r["blocks"], r["channels"], r["parameters"], r["device"]), {})[r["batch"]] = r["positions_per_s"]["median"]
        bs_all = sorted({r["batch"] for r in s["inference"]})
        for (bl, ch, par, dev), vals in keyed.items():
            lines.append(f"| {bl} x {ch} | {par:,} | {dev} | " + " | ".join(f"{vals.get(b, 0):,.0f}" for b in bs_all) + " |")
        if s["search"]:
            lines += ["", f"Whole search, playouts per second ({s['search'][0]['playouts']} playouts per move, median over positions, min-max in brackets):", "",
                      "| Network | Device | Search batch | Playouts/s | Seconds per move |", "|---|---|---|---|---|"]
            for r in s["search"]:
                p, t = r["playouts_per_s"], r["seconds_per_move"]
                lines.append(f"| {r['blocks']} x {r['channels']} | {r['device']} | {r['batch']} | {p['median']:,.0f} ({p['min']:,.0f}-{p['max']:,.0f}) | {t['median']:.2f} ({t['min']:.2f}-{t['max']:.2f}) |")
        lines.append("")
    curves = sorted(RESULTS.glob("train-*.json"))
    if curves:
        lines += ["## 2. Learning curves", "", "Held-out = games never seen in training (the `val` split, hash of the game). Top-1/top-3 against the recorded best move; value loss is cross-entropy against the blended target.", "",
                  "| Run | Network | Parameters | Train positions | Train games | Epochs | Top-1 | Top-3 | Policy CE | Value CE | MSE(expected score, search) | MSE(expected score, result) | Train min |", "|---|---|---|---|---|---|---|---|---|---|---|---|---|"]
        for p in curves:
            d = json.loads(p.read_text())
            h = d["heldout"]
            net = f"{d['network']['blocks']}x{d['network']['channels']}"
            lines.append(f"| {d['run']} | {net} | {d['parameters']:,} | {d['train_positions']:,} | {d['train_games']:,} | {d['epochs']} | {h['top1']*100:.2f}% | {h['top3']*100:.2f}% | {h['policy']:.3f} | {h['value']:.3f} | {h['mse_search']:.4f} | {h['mse_result']:.4f} | {d['train_seconds']/60:.0f} |")
        lines.append("")
    matches = sorted(RESULTS.glob("match-*.json"))
    if matches:
        lines += ["## 3. Strength", "", "| Comparison | Games | W/D/L (first player) | Elo (first - second) | 95% interval | Pilot s/move | Forfeits |", "|---|---|---|---|---|---|---|"]
        for p in matches:
            m = json.loads(p.read_text())
            e = m["elo_a_minus_b"]
            pt = "; ".join(f"{v['seconds_per_move']:.2f}" for v in m["pilot_time"].values())
            b_label = m["b"] + (" (classic full-width core of `main` at 6b47fb8, no selective search, no network)" if "chessbot-core" in m["b"] else "")
            lines.append(f"| {m['a']} vs {b_label} | {m['games']} | {m['a_wins']}/{m['draws']}/{m['a_losses']} | {e['elo']:+.0f} | [{e['low']:+.0f}, {e['high']:+.0f}] | {pt} | {m['forfeits']['illegal_moves']}+{m['forfeits']['exceptions']} |")
        lines.append("")
    runs = [json.loads(p.read_text()) for p in curves if "-b6c64-" in p.name or p.name.startswith("train-b6c64")]
    if len(runs) >= 3:
        xs = np.log10([r["train_positions"] for r in runs])
        ys = np.array([r["heldout"]["top1"] for r in runs])
        slope, icpt = np.polyfit(xs, ys, 1)
        lines += ["## 4. Projection (a projection, not a measurement)", "",
                  f"Fit on the {len(runs)} runs of the smallest network: held-out top-1 = {icpt:.3f} + {slope:.3f} x log10(positions), "
                  f"i.e. {slope*100:.1f} points of top-1 per tenfold increase in positions, at a fixed 3 epochs.",
                  "Extrapolated top-1 (same network, same recipe): " + ", ".join(
                      f"{n/1e6:.0f}M positions: {min(1.0, icpt + slope*np.log10(n))*100:.1f}%" for n in (5e7, 5e8)) + ".",
                  "Assumptions: the log-linear trend continues (it flattens in practice, so these are upper bounds for this network size); "
                  "a larger network learns faster per position (see the table above for what the two larger networks gained on the same data); "
                  "policy accuracy is a proxy for strength and its mapping to Elo is NOT measured here; training time scales linearly with "
                  "positions seen times network cost, using the measured training minutes in the table.", ""]
    lines += ["## 5. Reading the results", "",
              "- Equal time: opponents' node budgets = the pilot's measured mean seconds per move (`think.json`) x their measured nodes per second (`nps.json`, interleaved repeats; load and spread are in the files). "
              "The pilot's own seconds per move inside each match are in the strength table; where it exceeds the calibration, the opponent had less time than the pilot.",
              "- **The compiled-core row is the classic full-width core of `main` at `6b47fb8` (12 December): no selective search, no network.** "
              "It is not the engine as recommended now. Measured since on this repository's own ladder (relative Elo, 95% intervals, different setups, not to be added up): "
              "the integer network with selective search against the classic evaluation with selective search at equal time, +77.7 [+19.9, +142.9] over 200 pairs (issue 56, reviewer of #102); "
              "`QsSee`+`QsDelta` against selective search alone at equal time, +61.4 [+30.7, +93.2] over 200 pairs (pull request 111, search stage 1; the baseline decision on issue 109 keeps `QsSee` only); "
              "`Rfp`, `Futility` and `CheckExt` with the integer network, +83.2 [+37.3, +105.1] over 500 pairs (issue 109, stages 2 and 2b). "
              "So 'no measurable difference' in the table says only that the pilot matched the old classic core.",
              "- **Equal time was not exact.** Against `stash-14` the pilot used 0.574 s per move against 0.457 calibrated (about 26% more), which favours the pilot. Against the core it used 0.447 s.",
              "- **The GPU was shared during two matches.** A network training grid ran on the same GPU from about 14:30 to 16:05 UTC on 13 December, during all of `self-100-v-800` and the first part of `self-400-v-800`. "
              "Fixed-playout results are not affected, but the seconds per move of the 800-playout side in those two matches (0.77 and 0.80 in the table; 0.65 to 1.15 while shared, about 0.44 normally) are inflated. "
              "The figures of `core-800`, `stash14-800` and `self-1600-v-800` are not from the shared period. Other jobs also used the CPUs throughout. The long training run that held the GPU earlier had finished before the driver started.",
              "- Training data provenance and weight hashes (weights are not committed): `provenance.json`.", ""]
    write_json(RESULTS / "REPORT.json", {"files": sorted(p.name for p in RESULTS.glob("*.json"))})
    (RESULTS / "REPORT.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    print("wrote", RESULTS / "REPORT.md")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("speed")
    s.add_argument("--sizes", default="4x32,6x64,8x96,10x128", help="blocks x channels, comma separated")
    s.add_argument("--devices", default="cpu,mps")
    s.add_argument("--batches", default="1,16,64,256")
    s.add_argument("--search-batches", default="8,16,32")
    s.add_argument("--search-positions", type=int, default=8)
    s.add_argument("--playouts", type=int, default=400)
    s.add_argument("--repeats", type=int, default=5)
    s.add_argument("--threads", type=int, default=3)
    s.add_argument("--out", default=str(RESULTS / "speed.json"))
    t = sub.add_parser("think")
    t.add_argument("--data-dir", type=Path, required=True)
    t.add_argument("--pilot", required=True, help="pv:<weights>@playouts=N@batch=B@device=D")
    t.add_argument("--opponent", required=True, help="an arena spec")
    t.add_argument("--games", type=int, default=6)
    t.add_argument("--seed", type=int, default=1000)
    t.add_argument("--out", default=str(RESULTS / "think.json"))
    n = sub.add_parser("nps")
    n.add_argument("--think", default=str(RESULTS / "think.json"))
    n.add_argument("--engines", nargs="+", required=True, help="command@Option=value ... (no limit; --nodes sets it)")
    n.add_argument("--nodes", type=int, default=20000)
    n.add_argument("--positions", type=int, default=24)
    n.add_argument("--repeats", type=int, default=5)
    n.add_argument("--out", default=str(RESULTS / "nps.json"))
    m = sub.add_parser("match")
    m.add_argument("--data-dir", type=Path, required=True)
    m.add_argument("--name", required=True)
    m.add_argument("--a", required=True)
    m.add_argument("--b", required=True)
    m.add_argument("--games", type=int, default=100)
    m.add_argument("--seed", type=int, default=0)
    m.add_argument("--workers", type=int, default=1)
    m.add_argument("--chunk", type=int, default=2, help="openings played between saves")
    m.add_argument("--max-plies", type=int, default=300)
    m.add_argument("--command-note", default="")
    sub.add_parser("report")
    args = ap.parse_args()
    return {"speed": cmd_speed, "think": cmd_think, "nps": cmd_nps, "match": cmd_match, "report": cmd_report}[args.cmd](args)


if __name__ == "__main__":
    raise SystemExit(main())
