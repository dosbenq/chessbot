"""Export, check and measure the networks of issue #107 in the compiled core; write the report.

    # one grid entry after another: train (scripts/train_lc0.py), export + check, short match; skips finished steps
    uv run --group train python scripts/run_lc0_experiment.py run --data-dir DATA --grid results/network-lc0/grid.json --work WORK
    # the one confirmation of the chosen candidate (scripts/run_test.py, exactly as in the issue) and the informational matches
    uv run python scripts/run_lc0_experiment.py confirm --data-dir DATA --grid ... --work WORK --candidate NAME
    uv run python scripts/run_lc0_experiment.py inform  --data-dir DATA --grid ... --work WORK --candidate NAME
    uv run python scripts/run_lc0_experiment.py report  --data-dir DATA --grid ... --out results/network-lc0

``DATA`` is the private data folder (``lc0_runs/`` inside it holds the runs and the weights); ``WORK`` is a scratch
folder for the built binaries, exported ``.bin`` files and the private match log (use a path without spaces: the arena
splits UCI specs at ``@``).  Nothing here puts a path in a committed file: reports name files by base name only.

Every exported network is checked before any match: the compiled core's value for a seeded sample of positions equals,
bit for bit, ``chessbot/nn/core_reference.py`` (the check of ``tests/test_core_nnue.py``).  Matches are
``scripts/run_test.py`` runs at equal nodes with the core's ``EvalFile`` and ``Selective`` options.  Nothing reads a clock.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import random
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

import chess
import numpy as np

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT))
sys.path.insert(0, str(REPO_ROOT / "scripts"))

import export_net_for_core as export  # noqa: E402
from chessbot.nn.core_reference import CoreNetworkEvaluator  # noqa: E402

RUNS = "lc0_runs"
CORE_NAME = "chessbot-core"
CHECK_NAME = "nnue_check"
REFERENCE_NET = "eval_net.bin"


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def load_grid(path: Path) -> dict:
    return json.loads(Path(path).read_text())


def run_dir(data: Path, name: str) -> Path:
    return data / RUNS / name


def git_head() -> str:
    return subprocess.run(["git", "rev-parse", "HEAD"], cwd=REPO_ROOT, capture_output=True, text=True).stdout.strip()


# ---------------------------------------------------------------- binaries and export

def build(work: Path) -> None:
    work.mkdir(parents=True, exist_ok=True)
    for script, out in (("core/build.sh", CORE_NAME), ("core/tools/build_nnue_check.sh", CHECK_NAME)):
        if not (work / out).exists():
            subprocess.run(["sh", script, str(work / out)], cwd=REPO_ROOT, check=True)


def sample_fens(count: int, seed: int) -> list[str]:
    rng = random.Random(seed)
    fens: list[str] = []
    while len(fens) < count:
        board = chess.Board()
        for _ in range(rng.randint(0, 120)):
            moves = list(board.legal_moves)
            if not moves:
                break
            board.push(rng.choice(moves))
        if any(board.legal_moves):
            fens.append(board.fen())
    return fens


def export_and_check(weights: Path, out_bin: Path, work: Path, count: int = 2000, seed: int = 20261213) -> dict:
    """Write the core's file, then compare the core's value with ``core_reference`` on a seeded sample."""
    data = export.encode(export.read_arrays(weights, "psq768-v1"), "psq768-v1")
    out_bin.write_bytes(data)
    fens = sample_fens(count, seed)
    done = subprocess.run([str(work / CHECK_NAME), str(out_bin), "eval"], input="\n".join(fens) + "\n", capture_output=True,
                          text=True, timeout=900)
    if done.returncode != 0:
        raise RuntimeError(f"nnue_check failed: {done.stderr[:300]}")
    rows = [line.split() for line in done.stdout.splitlines()]
    if len(rows) != count:
        raise RuntimeError(f"nnue_check answered {len(rows)} of {count} positions")
    oracle = CoreNetworkEvaluator(weights)
    boards = [chess.Board(f) for f in fens]
    core_float = np.array([float(r[1]) for r in rows])
    ref_float = np.array([oracle.evaluate_float(b) for b in boards])
    core_cp = np.array([int(r[0]) for r in rows])
    ref_cp = np.array([oracle(b) for b in boards])
    result = {
        "positions": count, "seed": seed, "bytes": len(data), "bin_sha256": hashlib.sha256(data).hexdigest(),
        "float_bit_equal": int((core_float == ref_float).sum()), "max_abs_diff_cp": float(np.abs(core_float - ref_float).max()),
        "cp_equal": int((core_cp == ref_cp).sum()), "cp_range": [int(ref_cp.min()), int(ref_cp.max())],
    }
    result["ok"] = result["float_bit_equal"] == count and result["cp_equal"] == count
    return result


# ---------------------------------------------------------------- matches

def spec(work: Path, net: Path | None, selective: bool = True) -> str:
    parts = [f"uci:{work / CORE_NAME}"]
    if net is not None:
        parts.append(f"EvalFile={net}")
    if selective:
        parts.append("Selective=true")
    return "@".join(parts)


def last_record(log: Path) -> dict:
    return json.loads(log.read_text().strip().splitlines()[-1])


def play(work: Path, a: str, b: str, *, nodes: int, seed: int, elo0: float, elo1: float, alpha: float | None, beta: float | None,
         max_pairs: int | None, workers: int = 2) -> tuple[dict, str]:
    """Run ``scripts/run_test.py`` and return its record from the private log and the command with placeholders."""
    log = work / "matches.jsonl"
    cmd = ["--a", a, "--b", b, "--nodes", str(nodes), "--elo0", str(elo0), "--elo1", str(elo1), "--seed", str(seed)]
    for flag, value in (("--alpha", alpha), ("--beta", beta), ("--max-pairs", max_pairs)):
        if value is not None:
            cmd += [flag, str(value)]
    full = [sys.executable, str(REPO_ROOT / "scripts" / "run_test.py"), *cmd, "--workers", str(workers), "--log", str(log)]
    done = subprocess.run(full, cwd=REPO_ROOT, capture_output=True, text=True)
    if done.returncode != 0:
        raise RuntimeError(done.stderr[-500:] or done.stdout[-500:])
    shown = " ".join(f"'{c}'" if c.startswith("uci:") else c for c in cmd)
    shown = shown.replace(str(work / CORE_NAME), "<core>").replace(str(work) + "/", "")
    return last_record(log), "uv run python scripts/run_test.py " + shown + " --workers 2 --log <private log>"


def match_summary(record: dict, command: str) -> dict:
    keep = ("a", "b", "nodes", "seed", "elo0", "elo1", "alpha", "beta", "max_pairs", "population", "pairs", "wins", "draws",
            "losses", "verdict", "score", "elo_a_minus_b", "confidence_sequence_95", "forfeits", "games_sha256")
    return {"command": command, **{k: record[k] for k in keep}, "run_test_commit": record["commit"]}


def short_match(work: Path, grid: dict, name: str, net: Path) -> dict:
    m = grid["short_match"]
    record, command = play(work, spec(work, net), spec(work, work / REFERENCE_NET), nodes=m["nodes"], seed=m["seed"], elo0=m["elo0"],
                           elo1=m["elo1"], alpha=m["alpha"], beta=m["beta"], max_pairs=m["pairs"])
    return match_summary(record, command)


# ---------------------------------------------------------------- the steps

def step_run(args) -> int:
    data, work, grid = Path(args.data_dir), Path(args.work), load_grid(args.grid)
    build(work)
    if not (work / REFERENCE_NET).exists():
        subprocess.run([sys.executable, str(REPO_ROOT / "scripts" / "export_net_for_core.py"), str(work / REFERENCE_NET)], check=True)
    (data / "lc0_logs").mkdir(parents=True, exist_ok=True)
    for entry in grid["runs"]:
        name = entry["name"]
        if args.only and name not in args.only:
            continue
        rd = run_dir(data, name)
        if not (rd / "done").exists():
            train = [sys.executable, str(REPO_ROOT / "scripts" / "train_lc0.py"), "--data-dir", str(data), "--name", name,
                     "--data", entry["data"], "--lam", str(entry["lam"]), "--epochs", str(entry["epochs"]),
                     "--completed", str(Path(args.snapshot or data / RUNS / "completed_snapshot.json")),
                     "--seed", str(grid["seed"]), "--batch-size", str(grid["batch_size"]), "--lr", str(grid["lr"])]
            with (data / "lc0_logs" / f"{name}.log").open("a") as log:
                subprocess.run(train, check=True, stdout=log, stderr=subprocess.STDOUT)
        net = work / f"{name}.bin"
        if not (rd / "export_check.json").exists() or not net.exists():  # the export is deterministic: redo it freely
            info = export_and_check(rd / "weights.npz", net, work)
            (rd / "export_check.json").write_text(json.dumps(info, indent=2) + "\n")
            if not info["ok"]:
                raise SystemExit(f"{name}: the core's value differs from core_reference; no match is played")
        if not (rd / "match_short.json").exists():
            (rd / "match_short.json").write_text(json.dumps(short_match(work, grid, name, net), indent=2) + "\n")
            print(f"{name}: {json.loads((rd / 'match_short.json').read_text())['elo_a_minus_b']}", flush=True)
    return 0


def step_confirm(args) -> int:
    data, work, grid = Path(args.data_dir), Path(args.work), load_grid(args.grid)
    c = grid["confirmation"]
    rd = run_dir(data, args.candidate)
    if (rd / "confirmation.json").exists():
        raise SystemExit("the confirmation has been played; it is never rerun")
    record, command = play(work, spec(work, work / f"{args.candidate}.bin"), spec(work, work / REFERENCE_NET), nodes=c["nodes"],
                           seed=c["seed"], elo0=c["elo0"], elo1=c["elo1"], alpha=None, beta=None, max_pairs=None)
    (rd / "confirmation.json").write_text(json.dumps(match_summary(record, command), indent=2) + "\n")
    print(json.dumps(match_summary(record, command), indent=2))
    return 0


def step_inform(args) -> int:
    data, work, grid = Path(args.data_dir), Path(args.work), load_grid(args.grid)
    c = grid["confirmation"]
    rd = run_dir(data, args.candidate)
    out = {}
    # label -> (candidate file, reference file or None for the classic evaluation)
    others = {"classic": (work / f"{args.candidate}.bin", None),
              **{n: (work / f"{args.candidate}.bin", Path(p)) for n, p in (x.split("=", 1) for x in args.other)}}
    if args.int_format:  # both networks exported with --format int (files NAME_int.bin and eval_net_int.bin in WORK)
        others["integer-format"] = (work / f"{args.candidate}_int.bin", work / "eval_net_int.bin")
    for label, (cand, net) in others.items():
        record, command = play(work, spec(work, cand), spec(work, net), nodes=c["nodes"], seed=c["informational_seed"],
                               elo0=c["elo0"], elo1=c["elo1"], alpha=None, beta=None, max_pairs=c["informational_max_pairs"])
        out[label] = match_summary(record, command)
        print(label, out[label]["wins"], out[label]["draws"], out[label]["losses"], out[label]["elo_a_minus_b"], flush=True)
    (rd / "informational.json").write_text(json.dumps(out, indent=2) + "\n")
    return 0


def step_report(args) -> int:
    data, grid, out = Path(args.data_dir), load_grid(args.grid), Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    rows, runs = [], {}
    for entry in grid["runs"]:
        rd = run_dir(data, entry["name"])
        if not (rd / "summary.json").exists():
            continue
        s = json.loads((rd / "summary.json").read_text())
        m = json.loads((rd / "match_short.json").read_text()) if (rd / "match_short.json").exists() else None
        e = json.loads((rd / "export_check.json").read_text()) if (rd / "export_check.json").exists() else None
        runs[entry["name"]] = {"summary": {k: v for k, v in s.items() if k not in ("history",)}, "history": s["history"], "export_check": e,
                               "match_short": m}
        for extra in ("confirmation", "informational"):
            if (rd / f"{extra}.json").exists():
                runs[entry["name"]][extra] = json.loads((rd / f"{extra}.json").read_text())
        L, V = s["final_leela_val"], s["final_lichess_val"]
        short = (f"{m['wins']}/{m['draws']}/{m['losses']}, {m['elo_a_minus_b']:+.0f}" if m and m["elo_a_minus_b"] is not None else "-")
        rows.append(f"| {entry['name']} | {entry['data']} | {entry['lam']} | {s['train_rows']:,} | {s['epochs']} | {s['hours']:.2f} | "
                    f"{L['search_loss']:.5f} | {V['loss']:.5f} | {short} |")
    table = ("| run | data | lambda | train rows | epochs | hours | Leela val loss | Lichess val loss | short match W/D/L, Elo |\n"
             "|---|---|---|---|---|---|---|---|---|\n" + "\n".join(rows) + "\n")
    (out / "runs.md").write_text(table)
    report = {"grid": grid, "runs": runs, "generated_utc": datetime.now(timezone.utc).strftime("%Y-%m-%d"), "report_commit": git_head()}
    (out / "report.json").write_text(json.dumps(report, indent=2) + "\n")
    print(table)
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="step", required=True)
    for name, fn in (("run", step_run), ("confirm", step_confirm), ("inform", step_inform), ("report", step_report)):
        p = sub.add_parser(name)
        p.add_argument("--data-dir", required=True)
        p.add_argument("--grid", required=True, type=Path)
        if name == "report":
            p.add_argument("--out", required=True)
        else:
            p.add_argument("--work", required=True)
        if name == "run":
            p.add_argument("--only", nargs="*", default=None)
            p.add_argument("--snapshot", default=None, help="completed-sources snapshot (default: <data>/lc0_runs/completed_snapshot.json)")
        if name in ("confirm", "inform"):
            p.add_argument("--candidate", required=True)
        if name == "inform":
            p.add_argument("--other", nargs="*", default=[], help="LABEL=net.bin of further references (besides the classic evaluation)")
            p.add_argument("--int-format", action="store_true", help="also the candidate against eval_net, both in the integer format")
        p.set_defaults(fn=fn)
    args = parser.parse_args()
    return args.fn(args)


if __name__ == "__main__":
    raise SystemExit(main())
