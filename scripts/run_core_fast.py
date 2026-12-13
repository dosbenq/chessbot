"""The compiled core's integer network: proofs and measurements (issue #101).

    uv run python scripts/run_core_fast.py guard --work DIR         # no network / exact float network == the engine on main
    uv run python scripts/run_core_fast.py quantisation --work DIR  # integer against float, 100,000 positions
    uv run python scripts/run_core_fast.py reference --work DIR     # core_reference.py == the core, 100,000 positions
    uv run python scripts/run_core_fast.py parity --work DIR        # compiled engine == Python engine, integer network
    uv run python scripts/run_core_fast.py assertions --work DIR    # lazy == refresh at every evaluation; sanitizers; builds agree
    uv run python scripts/run_core_fast.py profile --work DIR       # counts of pushes, evaluations, slots computed
    uv run python scripts/run_core_fast.py speed --work DIR         # nodes per second, every configuration
    uv run python scripts/run_core_fast.py match --work DIR --which equal-nodes --seed N ...

``DIR`` is a scratch directory for binaries and networks (nothing in it is committed).  Reports go to
``results/core-fast-v1/``.  Run ``match`` from the repository root with the binary and networks given by relative
paths (the arena names a player by the file's base name, never by its directory).

Most of the machinery is ``scripts/run_core_wired.py`` (the same seeded searches, the same byte comparison, the same
UCI plumbing); this file changes what a "network" is (the integer file) and what is compared.  Nothing here reads a
clock to choose a move; ``speed`` reads one to time a fixed number of nodes, and ``match`` budgets are node counts.
"""

from __future__ import annotations

import argparse
import functools
import hashlib
import json
import os
import platform
import random
import re
import resource
import statistics
import subprocess
import sys
from collections import defaultdict
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import chess

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT))

from chessbot.engine.search import MATE_BOUND, Searcher  # noqa: E402
from chessbot.nn import core_reference as ref  # noqa: E402
from chessbot.nn.core_reference import CoreIntNetworkEvaluator  # noqa: E402
from scripts import export_net_for_core as export  # noqa: E402
from scripts import run_core_wired as wired  # noqa: E402
from tests import test_core_nnue_int as tint  # noqa: E402

RESULTS = REPO_ROOT / "results" / "core-fast-v1"
SEED = 10101
MAIN_COMMIT = "2f42415"  # main when issue #101 was claimed: the engine the guard compares with

# ---------------------------------------------------------------- networks and builds

SANITIZE = wired.SANITIZE
# Build variants.  The default build is vector (NEON where available) and lazy.
VARIANTS = {
    "plain": "",
    "no-prefetch": "-DCORE_NNUE_NO_PREFETCH",
    "eager": "-DCORE_NNUE_EAGER",
    "portable": "-DCORE_NNUE_NO_NEON",
    "portable-eager": "-DCORE_NNUE_NO_NEON -DCORE_NNUE_EAGER",
    "scalar": "-DCORE_NNUE_NO_NEON -fno-vectorize -fno-slp-vectorize",
    "scalar-eager": "-DCORE_NNUE_NO_NEON -fno-vectorize -fno-slp-vectorize -DCORE_NNUE_EAGER",
    "counters": "-DCORE_NNUE_COUNTERS",
    "counters-eager": "-DCORE_NNUE_COUNTERS -DCORE_NNUE_EAGER",
}


def build_variant(work: Path, name: str, extra: str = "") -> Path:
    return wired.build_core(work / f"core-{name}", f"{VARIANTS[name]} {extra}".strip())


def int_nets(work: Path) -> dict[str, wired.Net]:
    """The integer networks as ``wired.Net`` objects (``bin`` is the ``CBNI`` file; there is no ``.npz``)."""
    paths = tint.synthetic_int_nets(work / "int-nets")
    return {name: wired.Net(name, None, path) for name, path in paths.items()}


def write(name: str, report: dict, out: Path) -> None:
    wired.write(name, report, out)


# ---------------------------------------------------------------- the guard (step 1)

def conformance(binary: Path) -> dict:
    """Run the conformance suite against the engine at depth 3 and count passes."""
    done = subprocess.run([sys.executable, str(REPO_ROOT / "scripts" / "run_conformance.py"), "--player",
                           f"uci:{binary}@depth=3", "--scale", "full"], capture_output=True, text=True, timeout=3600,
                          cwd=REPO_ROOT)
    passed = total = 0
    for line in done.stdout.splitlines():
        found = re.match(r"^\S+\s+(\d+)/(\d+)\s+(PASS|FAIL)", line)
        if found:
            passed += int(found.group(1))
            total += int(found.group(2))
    return {"passed": passed, "total": total, "exit_status": done.returncode}


def compare_streams(new: Path, old: Path, lines: list[str]) -> dict:
    a, b = wired.run_stream(new, lines), wired.run_stream(old, lines)
    report = {"commands": len(lines), "searches": b.stdout.count(b"bestmove"), "bytes_compared": len(b.stdout),
              "stdout_identical": a.stdout == b.stdout, "stderr_identical": a.stderr == b.stderr,
              "exit_status": [a.returncode, b.returncode], "stdout_sha256": hashlib.sha256(b.stdout).hexdigest()}
    if not report["stdout_identical"]:
        x, y = a.stdout.splitlines(), b.stdout.splitlines()
        first = next((i for i, (p, q) in enumerate(zip(x, y)) if p != q), min(len(x), len(y)))
        report["first_difference"] = {"line": first, "new": x[first:first + 1], "main": y[first:first + 1]}
    return report


def guard(work: Path, searches: int, parity_scale: float, workers: int, with_conformance: bool = True) -> dict:
    """With no network and with the exact float network the engine answers bytes-for-bytes as the engine on main."""
    new = wired.build_core(work / "core-guard-new")
    old = wired.build_baseline(work / f"core-{MAIN_COMMIT}", MAIN_COMMIT)
    nets = wired.make_nets(work / "nets")
    stream = wired.command_stream(wired.SEED, searches)
    report: dict = {"reference": f"UCI engine built from core/ at {MAIN_COMMIT}", "stream_seed": wired.SEED,
                    "excluded": "timed `go` and `bench` (they print a clock-dependent figure); `uci` is not in the stream "
                                "(no option was added, so its answer is unchanged)"}
    report["default_engine"] = compare_streams(new, old, stream)
    for selective in (False, True):
        prefix = [stream[0], f"setoption name EvalFile value {nets['shipped'].bin}",
                  f"setoption name Selective value {'true' if selective else 'false'}"]
        report["exact_float_network_" + ("selective" if selective else "full_width")] = compare_streams(
            new, old, prefix + stream[1:])
    # the exact network, compiled engine against the Python engine: the cases of the wired report, node counts included
    cases = wired.generate(scale=parity_scale)
    checked = wired.build_core(work / "core-guard-check", "-DCORE_CHECK_EVAL_STATE")
    exact = wired.parity(new, nets, cases, workers, checked=checked)
    report["exact_float_network_parity"] = {key: exact[key] for key in
                                            ("searches", "mismatches", "by_mode", "cases_sha256", "compared")} | {
        "mate_scores_raw_mismatches": exact["mate_scores_compared_at_ply_resolution"]["raw_mismatches"],
        "scale": parity_scale}
    if with_conformance:
        report["conformance_new"] = conformance(new)
        report["conformance_main"] = conformance(old)
    report["ok"] = (all(report[k]["stdout_identical"] and report[k]["stderr_identical"] for k in report
                        if k.startswith(("default_engine", "exact_float_network_")) and "stdout_identical" in report[k])
                    and report["exact_float_network_parity"]["mismatches"] == 0
                    and (not with_conformance or (report["conformance_new"]["passed"] == report["conformance_new"]["total"] == 699)))
    return report


# ---------------------------------------------------------------- quantisation and reference

def quantisation(count: int) -> dict:
    arrays = {key: export.np.load(export.DEFAULT_WEIGHTS)[key] for key in export.WEIGHT_KEYS}
    data = export.encode_int(export.quantise_int(arrays))
    report = export.quantisation_error(export.DEFAULT_WEIGHTS, data, count, 20261213)
    report["format"] = {"ft_scale": ref.INT_QA, "out_scale": ref.INT_QB, "final": "cp = floor((25 * S + 2^14) / 2^15)"}
    report["network"] = "chessbot/nn/weights/eval_net.npz"
    return report


def reference_step(work: Path, positions: int) -> dict:
    driver = work / "driver"
    build = tint.build_driver(driver)
    if build.returncode != 0:
        raise RuntimeError(build.stdout + build.stderr)
    portable = work / "driver-portable"
    if tint.build_driver(portable, "-O3 -DNDEBUG -DCORE_NNUE_NO_NEON").returncode != 0:
        raise RuntimeError("portable driver did not build")
    nets = tint.synthetic_int_nets(work / "int-nets")
    report = {"shipped_100k": tint.reference_parity(driver, nets["shipped"], positions)}
    report["other_networks_3000_each"] = {name: tint.reference_parity(driver, path, 3000, seed=tint.SEED + 1)
                                          for name, path in nets.items() if name != "shipped"}
    fens = [b.fen() for b in tint.seeded_positions(20000, tint.SEED + 9)]
    a = tint.run_driver(driver, nets["shipped"], "eval", fens).stdout
    b = tint.run_driver(portable, nets["shipped"], "eval", fens).stdout
    report["vector_build_equals_portable_build_on_20000_positions"] = a == b and a != ""
    kernels = tint.run_driver(driver, nets["shipped"], "kernels", []).stdout.strip()
    report["kernel_comparison"] = kernels
    lines = [" ".join([s, *m]) for s, m in tint.random_lines(3000, tint.SEED + 3)]
    lazy = tint.run_driver(driver, nets["shipped"], "lines", lines)
    toy = tint.run_driver(driver, nets["shipped"], "lines", lines[:1000], "toy")
    report["lazy_against_full_refresh"] = {"shipped": lazy.stdout.strip(), "king_dependent_toy_feature_set_1000_lines": toy.stdout.strip()}
    return report


# ---------------------------------------------------------------- parity: compiled engine against the Python engine

_NET_PATHS: dict[str, str] = {}


def _init_worker(paths: dict[str, str]) -> None:
    _NET_PATHS.update(paths)


@functools.lru_cache(maxsize=None)
def _evaluator(path: str) -> CoreIntNetworkEvaluator:
    return CoreIntNetworkEvaluator(path)


def python_run(case: dict) -> tuple[list, list]:
    board = chess.Board(case["fen"])
    for uci in case["moves"]:
        board.push_uci(uci)
    searcher = Searcher(evaluate=_evaluator(_NET_PATHS[case["net"]]), selective=case["selective"])
    result = searcher.search(board, depth=case["depth"] or None, nodes=case["nodes"] or None)
    return ([result.move.uci(), result.score, result.depth, result.nodes],
            [searcher.null_tries, searcher.null_cutoffs, searcher.lmr_reductions, searcher.lmr_researches])


def int_cases(scale: float) -> list[dict]:
    """The seeded searches of the wired report with the integer networks; half of the "wide" ones use ``wideneg``."""
    cases = wired.generate(scale=scale)
    for i, case in enumerate(cases):
        if case["net"] == "wide" and i % 2:
            case["net"] = "wideneg"
    return cases


def int_parity(binary: Path, checked: Path, nets: dict[str, wired.Net], cases: list[dict], workers: int) -> dict:
    paths = {name: str(net.bin) for name, net in nets.items()}
    with ProcessPoolExecutor(workers, initializer=_init_worker, initargs=(paths,)) as pool:
        runs = list(pool.map(python_run, cases, chunksize=8))
    py, counters = [r[0] for r in runs], [r[1] for r in runs]
    cc, other, _ = wired.uci_results(binary, cases, nets)
    bad = wired.compare(cases, py, cc)
    raw = wired.raw_mate_scores(checked, cases, nets, py)
    table: dict = defaultdict(lambda: defaultdict(lambda: {"searches": 0, "mismatches": 0, "stopped_by_node_budget": 0,
                                                           "mate_scores": 0, "scores_at_the_clamp": 0,
                                                           "null_move_cutoffs": 0, "lmr_researches": 0}))
    for case, row, other_row, used in zip(cases, py, cc, counters):
        entry = table[case["category"]]["selective" if case["selective"] else "full-width"]
        entry["searches"] += 1
        entry["mismatches"] += row != other_row
        entry["stopped_by_node_budget"] += bool(case["nodes"]) and row[3] >= case["nodes"]
        entry["mate_scores"] += abs(row[1]) > MATE_BOUND
        entry["scores_at_the_clamp"] += abs(row[1]) == ref.STATIC_SCORE_LIMIT
        entry["null_move_cutoffs"] += used[1]
        entry["lmr_researches"] += used[3]
    by_mode = {mode: {"searches": sum(c["selective"] == (mode == "selective") for c in cases),
                      "mismatches": sum(c["case"]["selective"] == (mode == "selective") for c in bad)}
               for mode in ("selective", "full-width")}
    return {"searches": len(cases), "mismatches": len(bad), "by_mode": by_mode,
            "by_category": {k: dict(v) for k, v in table.items()}, "networks": sorted({c["net"] for c in cases}),
            "searches_per_network": {n: sum(c["net"] == n for c in cases) for n in sorted({c["net"] for c in cases})},
            "cases_sha256": wired.digest(cases), "compared": ["move", "score", "depth", "nodes"],
            "first_mismatches": bad[:5], "stray_output_lines": other[:5], "nodes_searched": sum(r[3] for r in cc),
            "mate_scores_compared_at_ply_resolution": raw}


# ---------------------------------------------------------------- assertions and sanitizers

def assertions(work: Path, nets: dict[str, wired.Net], searches: int, sanitizer_searches: int) -> dict:
    """Lazy state == full refresh at every node and every evaluation; every build variant answers alike; sanitizers."""
    cases = int_cases(1.0)
    rng = random.Random(f"{SEED}/assertions")
    rng.shuffle(cases)
    sample = cases[:searches]
    plain = build_variant(work, "plain")
    base_rows, _, _ = wired.uci_results(plain, sample, nets)
    report: dict = {"searches": len(sample), "seed": SEED, "nodes_searched": sum(r[3] for r in base_rows),
                    "by_mode": {"selective": sum(c["selective"] for c in sample),
                                "full-width": sum(not c["selective"] for c in sample)},
                    "networks": sorted({c["net"] for c in sample})}
    checked = wired.build_core(work / "core-check", "-DCORE_CHECK_EVAL_STATE")
    done = subprocess.run([str(checked)], input="\n".join([*wired.uci_script(sample, nets), "quit", ""]), capture_output=True,
                          text=True, timeout=7200)
    checks = sum(int(line.split()[-1]) for line in done.stdout.splitlines() if line.startswith("info string state checks"))
    rows, _ = wired.parse_uci("\n".join(line for line in done.stdout.splitlines() if not line.startswith("info string state")))
    report["state_check_build"] = {"exit_status": done.returncode, "stderr": done.stderr[-500:],
                                   "states_compared_with_a_full_refresh": checks,
                                   "answers_equal_to_the_plain_build": rows == base_rows}
    variants = {}
    for name in ("no-prefetch", "eager", "portable", "portable-eager", "scalar", "scalar-eager"):
        variant_rows, _, _ = wired.uci_results(build_variant(work, name), sample, nets)
        variants[name] = variant_rows == base_rows
    report["every_build_variant_answers_like_the_plain_build"] = variants
    sanitized = {}
    for label, flags in (("address_undefined", SANITIZE), ("address_undefined_with_state_check", SANITIZE + " -DCORE_CHECK_EVAL_STATE"),
                         ("address_undefined_eager", SANITIZE + " -DCORE_NNUE_EAGER")):
        try:
            binary = wired.build_core(work / f"core-{label}", flags)
        except RuntimeError as error:
            sanitized[label] = {"built": False, "output": str(error)[-1000:]}
            continue
        small = sample[:sanitizer_searches]
        run = subprocess.run([str(binary)], input="\n".join([*wired.uci_script(small, nets), "quit", ""]), capture_output=True,
                             text=True, timeout=7200)
        sanitized[label] = {"built": True, "flags": flags, "searches": len(small), "exit_status": run.returncode,
                            "stderr": run.stderr[-1000:], "clean": run.returncode == 0 and run.stderr == ""}
    report["sanitizers"] = sanitized
    return report


# ---------------------------------------------------------------- profile

def profile(work: Path, nets: dict[str, wired.Net]) -> dict:
    """Counts of pushes, evaluations and accumulator slots computed, on the fixed benchmark (5 positions x 50,000 nodes)."""
    report = {}
    for selective in (False, True):
        for name in ("counters", "counters-eager"):
            binary = build_variant(work, name)
            lines = [f"setoption name EvalFile value {nets['shipped'].bin}", f"setoption name Selective value {'true' if selective else 'false'}",
                     "bench", "quit"]
            done = subprocess.run([str(binary)], input="\n".join(lines) + "\n", capture_output=True, text=True, timeout=1800)
            found = re.search(r"pushes (\d+) evaluations (\d+) slots_applied (\d+) refreshes (\d+)", done.stderr)
            nodes = int(done.stdout.split("bench nodes")[1].split()[0])
            counts = {k: int(v) for k, v in zip(("pushes", "evaluations", "slots_applied", "refreshes"), found.groups())}
            counts["bench_nodes"] = nodes
            counts["evaluations_per_push"] = counts["evaluations"] / counts["pushes"]
            counts["slots_computed_per_push"] = counts["slots_applied"] / counts["pushes"]
            report[f"{'selective' if selective else 'full-width'}, {'eager' if 'eager' in name else 'lazy'}"] = counts
    return report


# ---------------------------------------------------------------- speed

def speed(work: Path, nets: dict[str, wired.Net], floats: dict[str, wired.Net], rounds: int) -> dict:
    """Nodes per second of the fixed benchmark for every configuration, interleaved and rotated between rounds."""
    binaries = {name: build_variant(work, name) for name in ("plain", "no-prefetch", "eager", "portable", "portable-eager", "scalar", "scalar-eager")}
    integer = nets["shipped"].bin
    exact = floats["shipped"].bin
    rows = [("classic", "plain", None),
            ("network, exact float inference (as on main)", "plain", exact),
            ("integer, scalar code (no vectorisation), eager", "scalar-eager", integer),
            ("integer, scalar code (no vectorisation), lazy", "scalar", integer),
            ("integer, portable code (compiler-vectorised), eager", "portable-eager", integer),
            ("integer, portable code (compiler-vectorised), lazy", "portable", integer),
            ("integer, NEON, eager", "eager", integer),
            ("integer, NEON, lazy, no prefetch", "no-prefetch", integer),
            ("integer, NEON, lazy", "plain", integer)]
    configs = [(f"{label}{', selective' if selective else ''}", binaries[variant], net, selective)
               for selective in (False, True) for label, variant, net in rows]

    def one(binary: Path, net: Path | None, selective: bool) -> tuple[int, float, float]:
        lines = [f"setoption name EvalFile value {net}" if net else "isready",
                 f"setoption name Selective value {'true' if selective else 'false'}", "bench", "quit"]
        before = resource.getrusage(resource.RUSAGE_CHILDREN)
        done = subprocess.run([str(binary)], input="\n".join(lines) + "\n", capture_output=True, text=True, timeout=3600)
        after = resource.getrusage(resource.RUSAGE_CHILDREN)
        fields = done.stdout.split("bench")[-1].split()
        nodes_run = int(fields[fields.index("nodes") + 1])
        cpu = (after.ru_utime - before.ru_utime) + (after.ru_stime - before.ru_stime)
        return nodes_run, float(fields[fields.index("nps") + 1]), nodes_run / cpu

    loads = [os.getloadavg()]
    wall: dict[str, list[float]] = {name: [] for name, *_ in configs}
    cpu_samples: dict[str, list[float]] = {name: [] for name, *_ in configs}
    nodes: dict[str, list[int]] = {name: [] for name, *_ in configs}
    for r in range(rounds):
        order = configs[r % len(configs):] + configs[:r % len(configs)]  # no configuration always goes first
        if r % 2:
            order = order[::-1]
        for name, binary, net, selective in order:
            n, nps, per_cpu = one(binary, net, selective)
            wall[name].append(nps)
            cpu_samples[name].append(per_cpu)
            nodes[name].append(n)
        loads.append(os.getloadavg())

    def summary(values):
        median = statistics.median(values)
        return {"median_nps": median, "min": min(values), "max": max(values),
                "relative_spread": (max(values) - min(values)) / median, "per_round": values}

    table = {name: summary(v) | {"nodes_per_run": sorted(set(nodes[name]))} for name, v in wall.items()}
    cpu_table = {name: summary(v) for name, v in cpu_samples.items()}
    ratios: dict = {}
    for suffix in ("", ", selective"):
        classic = f"classic{suffix}"
        for label, *_ in rows[1:]:
            name = f"{label}{suffix}"
            ratios[f"{name} / classic"] = {
                "wall_clock_per_round": summary([a / b for a, b in zip(wall[name], wall[classic])]),
                "per_cpu_second_per_round": summary([a / b for a, b in zip(cpu_samples[name], cpu_samples[classic])])}
    return {"rounds": rounds, "configurations": table, "ratios": ratios,
            "per_cpu_second": {"configurations": cpu_table,
                               "note": "nodes divided by the CPU time (user plus system) the child process used"},
            "provisional": max(t["relative_spread"] for t in table.values()) > 0.15,
            "load_average_1_5_15": loads, "logical_cpus": os.cpu_count(),
            "machine": {"system": platform.system(), "machine": platform.machine(),
                        "compiler": subprocess.run([wired.compiler() or "c++", "--version"], capture_output=True,
                                                   text=True).stdout.splitlines()[0]},
            "note": "nodes per second of `bench` (5 fixed positions, 50,000 nodes each), one process per measurement, "
                    "the order of configurations rotating and reversing between rounds. Different evaluations visit "
                    "different trees, so the ratios are of speed, not of work done. The `scalar` rows disable the "
                    "compiler's vectoriser for the whole binary (-fno-vectorize -fno-slp-vectorize), the `portable` "
                    "rows only the NEON intrinsics."}


# ---------------------------------------------------------------- matches

def arena_self_check(binary: Path, nets: list[Path], selective: bool) -> bool:
    """The exact player specs must really play differently from each other (a net that did not load would be classic)."""
    import chess.engine

    def answer(net: Path | None) -> tuple:
        with chess.engine.SimpleEngine.popen_uci(str(binary), timeout=120) as engine:
            engine.configure(({"EvalFile": str(net)} if net else {}) | {"Selective": selective})
            info = engine.analyse(chess.Board(), chess.engine.Limit(nodes=3000))
            return str(info["score"].relative), info["nodes"]

    answers = [answer(n) for n in [None, *nets]]
    print(f"self-check: classic {answers[0]}, networks {answers[1:]}", flush=True)
    return len(set(answers)) == len(answers)


def match(args: argparse.Namespace) -> int:
    """Run ``scripts/run_test.py`` for one of the two matches of the Elo gate.

    run_test.py insists that every ``uci:`` player's ``nodes=`` equals ``--nodes`` (issue #100), which cannot express an
    equal-time match (the integer network searches fewer nodes than the classic evaluation in the same time).  As
    ``scripts/run_core_wired.py match`` does, this calls the same ``main()`` with ``with_budget`` accepting a spec that
    carries its own ``@nodes=``; nothing else of run_test.py is touched.  The log row's ``nodes`` field is the ``--nodes``
    value; the player names carry the true budgets.
    """
    from scripts import run_test

    binary = f"uci:{args.binary}"
    integer, exact = args.int_net, args.float_net
    if args.which == "equal-nodes":  # the quantised network against the float one: the same engine, the same nodes
        a = f"{binary}@nodes={args.nodes}@EvalFile={integer}"
        b = f"{binary}@nodes={args.nodes}@EvalFile={exact}"
        elo0, elo1, selective, nets = -20.0, 0.0, False, [integer, exact]
    else:  # equal-time: integer network plus selective against classic plus selective
        a = f"{binary}@nodes={args.network_nodes}@EvalFile={integer}@Selective=true"
        b = f"{binary}@nodes={args.nodes}@Selective=true"
        elo0, elo1, selective, nets = 0.0, 20.0, True, [integer]
    if not arena_self_check(args.binary, [Path(n) for n in nets], selective):
        raise SystemExit("refusing to run: the players do not differ as the match expects")
    original = run_test.with_budget
    run_test.with_budget = lambda spec, n: spec if "@nodes=" in spec else original(spec, n)
    sys.argv = ["run_test.py", "--a", a, "--b", b, "--nodes", str(args.nodes), "--elo0", str(elo0), "--elo1", str(elo1),
                "--seed", str(args.seed), "--workers", str(args.workers), "--log", str(args.log)]
    return run_test.main()


# ---------------------------------------------------------------- main

def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("step", choices=["guard", "quantisation", "reference", "parity", "assertions", "profile", "speed", "match"])
    parser.add_argument("--work", type=Path, required=True)
    parser.add_argument("--out", type=Path, default=RESULTS)
    parser.add_argument("--workers", type=int, default=3)
    parser.add_argument("--scale", type=float, default=1.0)
    parser.add_argument("--searches", type=int, default=400, help="guard stream length; assertions sample size")
    parser.add_argument("--sanitizer-searches", type=int, default=150)
    parser.add_argument("--positions", type=int, default=100_000)
    parser.add_argument("--rounds", type=int, default=9)
    parser.add_argument("--no-conformance", action="store_true")
    parser.add_argument("--which", choices=["equal-nodes", "equal-time"])
    parser.add_argument("--nodes", type=int, default=20_000, help="the classic player's budget; both players' for equal-nodes")
    parser.add_argument("--network-nodes", type=int, default=0, help="the integer network player's budget in equal-time")
    parser.add_argument("--seed", type=int)
    parser.add_argument("--binary", type=Path)
    parser.add_argument("--int-net", type=Path)
    parser.add_argument("--float-net", type=Path)
    parser.add_argument("--log", type=Path, default=RESULTS / "experiments.jsonl")
    args = parser.parse_args()
    if wired.compiler() is None:
        raise SystemExit("no C++ compiler found (set CXX)")
    if args.step == "match":
        if args.seed is None or not all((args.binary, args.int_net, args.which)):
            parser.error("match needs --seed, --binary, --int-net and --which")
        if args.which == "equal-nodes" and not args.float_net:
            parser.error("equal-nodes needs --float-net")
        if args.which == "equal-time" and not args.network_nodes:
            parser.error("equal-time needs --network-nodes")
        return match(args)
    args.work.mkdir(parents=True, exist_ok=True)
    args.work = args.work.resolve()
    if args.step == "guard":
        report = guard(args.work, args.searches, args.scale, args.workers, not args.no_conformance)
        write("guard.json", report, args.out)
        return 0 if report["ok"] else 1
    if args.step == "quantisation":
        write("quantisation.json", quantisation(args.positions), args.out)
        return 0
    if args.step == "reference":
        report = reference_step(args.work, args.positions)
        write("reference.json", report, args.out)
        return 0
    nets = int_nets(args.work)
    if args.step == "parity":
        cases = int_cases(args.scale)
        report = int_parity(build_variant(args.work, "plain"), wired.build_core(args.work / "core-check", "-DCORE_CHECK_EVAL_STATE"),
                            nets, cases, args.workers)
        report["seed"] = wired.SEED
        write("parity.json", report, args.out)
        return 0 if report["mismatches"] == 0 and report["mate_scores_compared_at_ply_resolution"]["raw_mismatches"] == 0 else 1
    if args.step == "assertions":
        report = assertions(args.work, nets, args.searches, args.sanitizer_searches)
        write("assertions.json", report, args.out)
        ok = (report["state_check_build"]["exit_status"] == 0 and report["state_check_build"]["answers_equal_to_the_plain_build"]
              and all(report["every_build_variant_answers_like_the_plain_build"].values())
              and all(s.get("clean") for s in report["sanitizers"].values()))
        return 0 if ok else 1
    if args.step == "profile":
        write("profile.json", profile(args.work, nets), args.out)
        return 0
    write("speed.json", speed(args.work, nets, wired.make_nets(args.work / "nets"), args.rounds), args.out)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
