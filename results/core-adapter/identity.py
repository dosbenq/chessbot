"""Issue #106: the UCI binary built from this branch against the one built from origin/main.

    uv run python results/core-adapter/identity.py identity --main MAIN_BIN --branch BRANCH_BIN \
        --work SCRATCH_DIR --out results/core-adapter/uci-identity.json
    uv run python results/core-adapter/identity.py speed --main MAIN_BIN --branch BRANCH_BIN \
        --work SCRATCH_DIR --rounds 10 --out results/core-adapter/uci-speed.json

``identity``: for each evaluation (classic; the shipped exact network; a wide exact network whose raw
value passes the clamp; the shipped integer network) and each of Selective and QsSee off and on, a
seeded sample of the searches of scripts/run_core_search_stage.py identity_cases() (ordinary, in check,
near mate; node and depth limits) is run by both binaries, one process per configuration, and every
output line is compared. Any difference is a failure.

``speed``: nodes per second of the same fixed searches with the integer network, old and new binaries
interleaved, load averages recorded.
"""

from __future__ import annotations

import argparse
import json
import os
import random
import resource
import statistics
import subprocess
import sys
import time
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import chess

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT))

from scripts import run_core_search_stage as stage  # noqa: E402
from scripts import run_core_wired as wired  # noqa: E402

SEED = 10601
PER_CONFIGURATION = 500


def make_nets(work: Path) -> dict[str, str]:
    work.mkdir(parents=True, exist_ok=True)
    nets = wired.make_nets(work / "exact")
    integer = work / "shipped-int.bin"
    done = subprocess.run([sys.executable, str(REPO_ROOT / "scripts" / "export_net_for_core.py"), str(integer), "--format", "int"],
                          capture_output=True, text=True, cwd=REPO_ROOT)
    if done.returncode != 0:
        raise RuntimeError(done.stderr)
    assert integer.read_bytes()[:4] == b"CBNI"
    return {"classic": "", "exact-shipped": str(nets["shipped"].bin), "exact-wide": str(nets["wide"].bin),
            "integer-shipped": str(integer)}


def one(job: tuple) -> dict:
    main_binary, branch_binary, label, path, selective, qs_see, cases = job
    config = [f"setoption name Selective value {'true' if selective else 'false'}",
              f"setoption name QsSee value {'true' if qs_see else 'false'}"]
    if path:
        config.append(f"setoption name EvalFile value {path}")
    old = stage.uci_session(Path(main_binary), config, cases)
    new = stage.uci_session(Path(branch_binary), config, cases)
    differing = sum(a != b for a, b in zip(old, new)) + abs(len(old) - len(new))
    in_check = 0
    for c in cases:
        board = chess.Board(c["fen"])
        for uci in c["moves"]:
            board.push_uci(uci)
        in_check += board.is_check()
    return {"evaluation": label, "selective": selective, "qs_see": qs_see, "searches": len(cases),
            "output_lines": len(old), "differing_lines": differing, "searches_starting_in_check": in_check,
            "searches_ending_in_a_mate_score": sum(" score mate " in line for line in old)}


def identity(main_binary: Path, branch_binary: Path, work: Path, workers: int) -> dict:
    nets = make_nets(work)
    cases = stage.identity_cases()
    rng = random.Random(SEED)
    jobs = []
    for label, path in nets.items():
        for selective in (False, True):
            for qs_see in (False, True):
                sample = [dict(c, selective=selective) for c in rng.sample(cases, PER_CONFIGURATION)]
                jobs.append((str(main_binary), str(branch_binary), label, path, selective, qs_see, sample))
    with ProcessPoolExecutor(workers) as pool:
        runs = list(pool.map(one, jobs))
    return {"seed": SEED, "searches": sum(r["searches"] for r in runs),
            "output_lines_compared": sum(r["output_lines"] for r in runs),
            "differing_lines": sum(r["differing_lines"] for r in runs),
            "searches_starting_in_check": sum(r["searches_starting_in_check"] for r in runs),
            "searches_ending_in_a_mate_score": sum(r["searches_ending_in_a_mate_score"] for r in runs),
            "configurations": runs, "compared": "every output line (info and bestmove) of both binaries"}


def speed(main_binary: Path, branch_binary: Path, work: Path, rounds: int, nodes: int) -> dict:
    nets = make_nets(work)
    fens = ["rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
            "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1",
            "rnbqkb1r/pp2pppp/3p1n2/8/3NP3/2N5/PPP2PPP/R1BQKB1R b KQkq - 2 5",
            "r1bq1rk1/pp2ppbp/2np1np1/8/3NP3/2N1BP2/PPPQ2PP/R3KB1R w KQ - 2 9",
            "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1"]

    def once(binary: Path, label: str) -> dict:
        lines = ["setoption name Selective value true", "setoption name QsSee value true",
                 f"setoption name EvalFile value {nets[label]}"]
        for fen in fens:
            lines += [f"position fen {fen}", f"go nodes {nodes}"]
        lines.append("quit")
        # Wall-clock time is what a user sees but, on a shared machine, it also counts the time the process
        # waited for a core; the CPU time (user + system) of the child is reported next to it.
        before = resource.getrusage(resource.RUSAGE_CHILDREN)
        begin = time.perf_counter()
        run = subprocess.run([str(binary)], input="\n".join(lines) + "\n", capture_output=True, text=True, timeout=3600)
        seconds = time.perf_counter() - begin
        after = resource.getrusage(resource.RUSAGE_CHILDREN)
        cpu = (after.ru_utime - before.ru_utime) + (after.ru_stime - before.ru_stime)
        total = sum(int(line.split(" nodes ")[1].split()[0]) for line in run.stdout.splitlines()
                    if line.startswith("info depth"))
        return {"wall": total / seconds, "cpu": total / cpu}

    out = {}
    for label in ("integer-shipped", "exact-shipped"):
        per_round = []
        for r in range(rounds):
            order = [("main", main_binary), ("branch", branch_binary)]
            if r % 2:
                order.reverse()
            before = os.getloadavg()
            row = {name: once(binary, label) for name, binary in order}
            per_round.append({"nps": row, "order": [n for n, _ in order], "load_before": before,
                              "load_after": os.getloadavg()})
        entry = {"rounds": rounds, "nodes_per_search": nodes, "searches_per_run": len(fens)}
        for kind in ("wall", "cpu"):
            ratios = [p["nps"]["branch"][kind] / p["nps"]["main"][kind] for p in per_round]
            entry[kind] = {"median_nps_main": statistics.median(p["nps"]["main"][kind] for p in per_round),
                           "median_nps_branch": statistics.median(p["nps"]["branch"][kind] for p in per_round),
                           "median_ratio_branch_over_main": statistics.median(ratios),
                           "min_ratio": min(ratios), "max_ratio": max(ratios)}
        entry["per_round"] = per_round
        out[label] = entry
    return out


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("command", choices=["identity", "speed"])
    parser.add_argument("--main", type=Path, required=True)
    parser.add_argument("--branch", type=Path, required=True)
    parser.add_argument("--work", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--rounds", type=int, default=10)
    parser.add_argument("--nodes", type=int, default=300_000)
    args = parser.parse_args()
    if args.command == "identity":
        report = identity(args.main, args.branch, args.work, args.workers)
        ok = report["differing_lines"] == 0
    else:
        report = speed(args.main, args.branch, args.work, args.rounds, args.nodes)
        ok = True
    args.out.write_text(json.dumps(report, indent=1) + "\n")
    print(json.dumps({k: v for k, v in report.items() if k != "configurations"} if args.command == "identity" else
                     {k: {kk: vv for kk, vv in v.items() if kk != "per_round"} for k, v in report.items()}, indent=1))
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
