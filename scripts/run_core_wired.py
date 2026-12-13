"""The compiled core with the network and selective search wired in: proofs and measurements (issue #93).

    uv run python scripts/run_core_wired.py baseline --work DIR     # default engine == the engine on main
    uv run python scripts/run_core_wired.py reference --work DIR    # core_reference.py == the core, 100,000 positions
    uv run python scripts/run_core_wired.py parity --work DIR       # compiled engine == Python engine, with the network
    uv run python scripts/run_core_wired.py assertions --work DIR   # accumulator == full refresh at every node; sanitizers
    uv run python scripts/run_core_wired.py speed --work DIR        # nodes per second: classic, incremental, refresh
    uv run python scripts/run_core_wired.py match --work DIR --which equal-nodes --seed N ...

``DIR`` is a scratch directory for binaries and exported networks (nothing in it is committed;
use a path that is ignored or outside the repository).  Reports go to ``results/core-wired-v1/``
and name files, never directories.

The seeded cases of ``parity`` are shared with ``tests/test_core_wired.py``, which runs a sample of
every category.  Nothing here reads a clock to choose a move; ``speed`` reads one to time a fixed
number of nodes, and ``match`` budgets are node counts.
"""

from __future__ import annotations

import argparse
import functools
import hashlib
import json
import os
import platform
import random
import resource
import shutil
import statistics
import subprocess
import sys
from collections import defaultdict
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import chess
import numpy as np

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT))

from chessbot.engine.search import MATE, MATE_BOUND, Searcher  # noqa: E402
from chessbot.nn.core_reference import STATIC_SCORE_LIMIT, CoreNetworkEvaluator  # noqa: E402
from scripts import export_net_for_core as export  # noqa: E402
from scripts import run_core_selective as sel  # noqa: E402

RESULTS = REPO_ROOT / "results" / "core-wired-v1"
SEED = 9301
BASELINE_COMMIT = "6b47fb8"  # main when issue #93 was claimed

# ---------------------------------------------------------------- building

SANITIZE = "-O1 -g -fsanitize=address,undefined -fno-sanitize-recover=all"


def compiler() -> str | None:
    name = os.environ.get("CXX") or "c++"
    return name if shutil.which(name) else None


def build_core(output: Path, flags: str = "", source: Path | None = None) -> Path:
    """Compile the UCI engine with ``core/build.sh``; ``flags`` go through CORE_EXTRA_FLAGS."""
    root = source or REPO_ROOT
    env = dict(os.environ, CORE_EXTRA_FLAGS=flags)
    done = subprocess.run(["sh", str(root / "core" / "build.sh"), str(output)], cwd=root, env=env,
                          capture_output=True, text=True, timeout=600)
    if done.returncode != 0:
        raise RuntimeError(done.stdout + done.stderr)
    return output


def build_baseline(output: Path, commit: str = BASELINE_COMMIT) -> Path:
    """The UCI engine exactly as it is at ``commit`` (the default engine must still be this)."""
    tree = output.parent / f"{output.name}-source"
    shutil.rmtree(tree, ignore_errors=True)
    tree.mkdir(parents=True)
    archive = subprocess.run(["git", "archive", commit, "core"], cwd=REPO_ROOT, capture_output=True, timeout=60)
    if archive.returncode != 0:
        raise RuntimeError(archive.stderr.decode())
    subprocess.run(["tar", "-x", "-C", str(tree)], input=archive.stdout, check=True, timeout=60)
    try:
        return build_core(output, source=tree)
    finally:
        shutil.rmtree(tree, ignore_errors=True)


# ---------------------------------------------------------------- networks

class Net:
    """One network in the two formats: ``npz`` for the Python reference, ``bin`` for the core."""

    def __init__(self, name: str, npz: Path, binary: Path):
        self.name, self.npz, self.bin = name, npz, binary


def _write_net(work: Path, name: str, arrays: dict[str, np.ndarray]) -> Net:
    npz = work / f"{name}.npz"
    np.savez(npz, **{k: np.ascontiguousarray(arrays[k], dtype=np.float32) for k in export.WEIGHT_KEYS})
    binary = work / f"{name}.bin"
    binary.write_bytes(export.encode({k: np.asarray(arrays[k], dtype="<f4") for k in export.WEIGHT_KEYS}))
    return Net(name, npz, binary)


def make_nets(work: Path) -> dict[str, Net]:
    """The shipped network and three synthetic ones.

    ``wide`` (hidden 64) and ``hidden128`` have output weights large enough that their raw
    value passes +-29,871 in a good share of positions, so the clamp is on the path of the
    search; ``saturated`` is above the clamp everywhere.  All pass the core's loader.
    """
    work.mkdir(parents=True, exist_ok=True)
    nets = {}
    with np.load(export.DEFAULT_WEIGHTS, allow_pickle=False) as data:
        nets["shipped"] = _write_net(work, "shipped", {k: data[k] for k in export.WEIGHT_KEYS})
    rng = np.random.default_rng(SEED)

    def random_net(name, hidden, ft_sd, ft_mean, out_sd, out_bias):
        return _write_net(work, name, {
            "ft_weight": rng.normal(0, ft_sd, (768, hidden)),
            "ft_bias": rng.normal(ft_mean, 0.3, hidden),
            "out_weight": rng.normal(0, out_sd, 2 * hidden),
            "out_bias": np.array([out_bias]),
        })

    nets["wide"] = random_net("wide", 64, 0.3, 0.3, 12.0, 0.0)
    nets["hidden128"] = random_net("hidden128", 128, 0.15, 0.2, 0.1, 0.05)
    nets["saturated"] = random_net("saturated", 64, 0.3, 0.3, 0.5, 90.0)
    return nets


# ---------------------------------------------------------------- cases

# Per category: (searches with selective on, searches with it off) at scale 1.0.
CATEGORIES = {
    "general": (150, 150),
    "node-budget": (200, 200),
    "in-check": (120, 100),
    "mate": (150, 100),
    "near-mate-band": (150, 150),
    "zugzwang": (100, 80),
    "repetition": (60, 50),
    "fifty-move": (60, 50),
    "stalemate-trap": (40, 40),
}
NODE_BUDGETS = [1, 2, 7, 30, 100, 333, 1000, 2500, 6000]


def _case(category, selective, fen, moves, depth, nodes, net):
    return {"category": category, "selective": selective, "fen": fen, "moves": moves,
            "depth": depth, "nodes": nodes, "net": net}


def _live_fen(rng, plies, check_bias=0.0):
    board = sel._playout(rng, plies, check_bias=check_bias)
    return board.fen() if sel._live(board) else chess.STARTING_FEN


def generate(seed: int = SEED, scale: float = 1.0, max_depth: int = 4) -> list[dict]:
    """Seeded searches: every case has a node cap, so none is slow in the Python reference.

    Both the selective and the plain search appear in every category.  The caps make some depth-limited
    searches stop in the middle of an iteration, which is wanted: the abort path is part of the proof.
    """
    cases = []
    for name, counts in CATEGORIES.items():
        for selective, full in zip((True, False), counts):
            rng = random.Random(f"{seed}/{name}/{selective}")
            for i in range(max(1, round(full * scale))):
                net = "shipped" if i % 5 else rng.choice(["shipped", "hidden128"])
                moves: list[str] = []
                depth = nodes = 0
                if name == "general":
                    fen, depth, nodes = _live_fen(rng, rng.randint(0, 100)), rng.randint(1, min(3, max_depth)), 12_000
                elif name == "node-budget":
                    fen = _live_fen(rng, rng.randint(0, 90), check_bias=0.1)
                    nodes = rng.choice(NODE_BUDGETS)
                    depth = rng.randint(2, 5) if rng.random() < 0.25 else 0
                elif name == "in-check":
                    fen, depth, nodes = sel._in_check_position(rng), rng.randint(2, min(4, max_depth)), 15_000
                elif name == "mate":
                    fen, depth, nodes = sel._mate_position(rng), rng.randint(3, 5), 15_000
                    net = rng.choice(["shipped", "shipped", "wide", "saturated"])
                elif name == "near-mate-band":
                    # Static values past the mate band: a network whose raw output is often above it.
                    net = rng.choice(["wide", "wide", "saturated"])
                    if rng.random() < 0.4:
                        fen = sel._mate_position(rng)
                    else:
                        fen = _live_fen(rng, rng.randint(0, 90), check_bias=0.1)
                    depth, nodes = rng.randint(2, min(4, max_depth)), rng.choice([300, 1500, 6000])
                elif name == "zugzwang":
                    fen, depth, nodes = sel._zugzwang_position(rng), rng.randint(3, 5), 15_000
                elif name == "repetition":
                    fen, moves = sel._repetition_case(rng)
                    depth, nodes = rng.randint(3, 4), 15_000
                elif name == "fifty-move":
                    fen, depth, nodes = sel._fifty_move_position(rng), rng.randint(3, 4), 15_000
                else:  # stalemate-trap
                    fen, moves = sel._entombed_position(rng)
                    depth, nodes = rng.randint(4, 5), 15_000
                cases.append(_case(name, selective, fen, moves, depth, nodes, net))
    return cases


def digest(cases: list[dict]) -> str:
    return hashlib.sha256(json.dumps(cases, sort_keys=True).encode()).hexdigest()


# ---------------------------------------------------------------- the two engines

_NET_PATHS: dict[str, str] = {}


def _init_worker(paths: dict[str, str]) -> None:
    _NET_PATHS.update(paths)


@functools.lru_cache(maxsize=None)
def _evaluator(path: str) -> CoreNetworkEvaluator:
    return CoreNetworkEvaluator(path)


def python_run(case: dict) -> tuple[list, list]:
    """The Python engine with the reference evaluator: ([move, score, depth, nodes], null/LMR counters)."""
    board = chess.Board(case["fen"])
    for uci in case["moves"]:
        board.push_uci(uci)
    evaluate = _evaluator(_NET_PATHS[case["net"]]) if case["net"] else None  # None: the classic evaluation
    searcher = Searcher(evaluate=evaluate, selective=case["selective"])
    result = searcher.search(board, depth=case["depth"] or None, nodes=case["nodes"] or None)
    return ([result.move.uci(), result.score, result.depth, result.nodes],
            [searcher.null_tries, searcher.null_cutoffs, searcher.lmr_reductions, searcher.lmr_researches])


def python_results(cases: list[dict], nets: dict[str, Net], workers: int):
    paths = {name: str(net.npz) for name, net in nets.items()}
    if workers <= 1:
        _init_worker(paths)
        runs = [python_run(c) for c in cases]
    else:
        with ProcessPoolExecutor(workers, initializer=_init_worker, initargs=(paths,)) as pool:
            runs = list(pool.map(python_run, cases, chunksize=8))
    return [r[0] for r in runs], [r[1] for r in runs]


def uci_script(cases: list[dict], nets: dict[str, Net]) -> list[str]:
    """UCI commands for the cases, in order; options are set only when they change."""
    lines: list[str] = []
    current_net: str | None = None
    current_selective: bool | None = None
    for case in cases:
        if case["net"] != current_net:
            lines.append(f"setoption name EvalFile value {nets[case['net']].bin}" if case["net"] else
                         "setoption name EvalFile")
            current_net = case["net"]
        if case["selective"] != current_selective:
            lines.append(f"setoption name Selective value {'true' if case['selective'] else 'false'}")
            current_selective = case["selective"]
        lines.append(f"position fen {case['fen']}" + (" moves " + " ".join(case["moves"]) if case["moves"] else ""))
        limits = (f"depth {case['depth']} " if case["depth"] else "") + (f"nodes {case['nodes']}" if case["nodes"] else "")
        lines.append(f"go {limits.strip()}")
    return lines


def parse_uci(output: str) -> tuple[list[list], list[str]]:
    """[move, score, depth, nodes] per search, and every other line (errors, debug)."""
    rows, other, info = [], [], None
    for line in output.splitlines():
        words = line.split()
        if line.startswith("info depth"):
            at = words.index("score")
            value = int(words[at + 2])
            if words[at + 1] == "mate":  # full moves in UCI, plies in the search
                value = MATE - (2 * value - 1) if value > 0 else -MATE - 2 * value
            info = [value, int(words[words.index("depth") + 1]), int(words[words.index("nodes") + 1])]
        elif line.startswith("bestmove"):
            rows.append([words[1], *info])
            info = None
        else:
            other.append(line)
    return rows, other


def uci_results(binary: Path, cases: list[dict], nets: dict[str, Net], timeout: int = 7200):
    script = uci_script(cases, nets)
    done = subprocess.run([str(binary)], input="\n".join([*script, "quit", ""]), capture_output=True,
                          text=True, timeout=timeout)
    if done.returncode != 0:
        raise RuntimeError(f"{binary.name} exited with {done.returncode}: {done.stderr[-2000:]}")
    rows, other = parse_uci(done.stdout)
    if len(rows) != len(cases):
        raise RuntimeError(f"expected {len(cases)} answers, got {len(rows)}; other output: {other[:5]}")
    return rows, other, done.stderr


def compare(cases, python_rows, cpp_rows) -> list[dict]:
    return [{"case": c, "python": p, "cpp": q} for c, p, q in zip(cases, python_rows, cpp_rows) if p != q]


def raw_mate_scores(checked: Path, cases: list[dict], nets: dict[str, Net], python_rows: list[list]) -> dict:
    """The UCI ``info`` line gives a mate in full moves, so plies 29,994 and 29,995 read alike.  A build with
    -DCORE_CHECK_EVAL_STATE also prints the raw score; compare it, for every search with a mate score in either engine."""
    picked = [i for i, row in enumerate(python_rows) if abs(row[1]) > MATE_BOUND]
    subset = [cases[i] for i in picked]
    if not subset:
        return {"mate_scores": 0, "raw_mismatches": 0}
    done = subprocess.run([str(checked)], input="\n".join([*uci_script(subset, nets), "quit", ""]),
                          capture_output=True, text=True, timeout=7200)
    if done.returncode != 0:
        raise RuntimeError(done.stderr[-2000:])
    raw = [int(line.split()[-1]) for line in done.stdout.splitlines() if line.startswith("info string raw score")]
    rows, _ = parse_uci(done.stdout)
    if len(raw) != len(subset) or len(rows) != len(subset):
        raise RuntimeError("raw score lines are missing")
    bad = [{"case": c, "python": python_rows[i], "raw_cpp_score": r}
           for c, i, r in zip(subset, picked, raw) if r != python_rows[i][1]]
    # a mate that only one engine sees would be a mismatch of the main comparison; count the C++ side too
    other_side = sum(abs(r) > MATE_BOUND for r in raw)
    return {"mate_scores": len(subset), "raw_mismatches": len(bad), "cpp_mate_scores": other_side,
            "first_raw_mismatches": bad[:3]}


def parity(binary: Path, nets: dict[str, Net], cases: list[dict], workers: int, checked: Path | None = None) -> dict:
    py, counters = python_results(cases, nets, workers)
    cc, other, _ = uci_results(binary, cases, nets)
    bad = compare(cases, py, cc)
    raw = raw_mate_scores(checked, cases, nets, py) if checked else None
    table = defaultdict(lambda: defaultdict(lambda: {"searches": 0, "mismatches": 0, "stopped_by_node_budget": 0,
                                                     "root_in_check": 0, "mate_scores": 0,
                                                     "scores_at_the_clamp": 0, "null_move_cutoffs": 0,
                                                     "lmr_researches": 0}))
    for case, row, other_row, used in zip(cases, py, cc, counters):
        entry = table[case["category"]]["selective" if case["selective"] else "full-width"]
        entry["searches"] += 1
        entry["mismatches"] += row != other_row
        entry["stopped_by_node_budget"] += bool(case["nodes"]) and row[3] >= case["nodes"]
        board = chess.Board(case["fen"])
        for uci in case["moves"]:
            board.push_uci(uci)
        entry["root_in_check"] += board.is_check()
        entry["mate_scores"] += abs(row[1]) > MATE_BOUND
        entry["scores_at_the_clamp"] += abs(row[1]) == STATIC_SCORE_LIMIT
        entry["null_move_cutoffs"] += used[1]
        entry["lmr_researches"] += used[3]
    by_mode = {mode: {"searches": sum(c["selective"] == (mode == "selective") for c in cases),
                      "mismatches": sum(c["case"]["selective"] == (mode == "selective") for c in bad)}
               for mode in ("selective", "full-width")}
    return {"searches": len(cases), "mismatches": len(bad), "by_mode": by_mode,
            "by_category": {k: dict(v) for k, v in table.items()},
            "networks": sorted({c["net"] for c in cases}), "cases_sha256": digest(cases),
            "compared": ["move", "score", "depth", "nodes"], "first_mismatches": bad[:5],
            "stray_output_lines": other[:5], "mate_scores_compared_at_ply_resolution": raw}


# ---------------------------------------------------------------- the default engine is unchanged

def command_stream(seed: int = SEED, searches: int = 400) -> list[str]:
    """Seeded commands for the byte comparison: no timed search, no benchmark, no ``uci`` (they differ by design)."""
    rng = random.Random(f"{seed}/stream")
    lines = ["isready", "ucinewgame", "setoption name InfiniteNodes value 3000", "setoption name Nps value 250000",
             "setoption name MoveOverhead value 10", "setoption name SpeedPercent value 90"]
    for i in range(searches):
        kind = rng.random()
        if kind < 0.18:
            fen, moves = sel._repetition_case(rng)
        elif kind < 0.30:
            fen, moves = sel._entombed_position(rng)
        elif kind < 0.45:
            fen, moves = sel._zugzwang_position(rng), []
        elif kind < 0.55:
            fen, moves = sel._mate_position(rng), []
        elif kind < 0.62:
            fen, moves = sel._fifty_move_position(rng), []
        elif kind < 0.72:
            fen, moves = sel._in_check_position(rng), []
        else:
            fen, moves = _live_fen(rng, rng.randint(0, 100)), []
        lines.append(f"position fen {fen}" + (" moves " + " ".join(moves) if moves else ""))
        pick = rng.random()
        if pick < 0.45:
            lines.append(f"go depth {rng.randint(1, 4)}")
        elif pick < 0.85:
            lines.append(f"go nodes {rng.choice(NODE_BUDGETS)}")
        elif pick < 0.92:
            lines.append(f"go depth {rng.randint(2, 5)} nodes {rng.choice([50, 400, 3000])}")
        elif pick < 0.96:
            lines += ["go infinite", "stop"]
        else:
            lines.append("go")
        if i % 7 == 0:
            lines += ["eval", "legal", f"perft {rng.randint(1, 3)}"]
        if i % 11 == 0:
            lines.append(f"budget time {rng.randint(500, 600000)} inc {rng.randint(0, 5000)} "
                         f"togo {rng.randint(0, 60)} nps {rng.randint(1000, 3_000_000)}")
            lines.append(f"budget movetime {rng.randint(-50, 20000)} nps {rng.randint(1000, 3_000_000)} overhead 20")
    # Malformed and refused input must be answered the same way too.
    lines += ["position fen not a fen", "go depth 2", "position startpos moves e2e5", "eval",
              "position startpos", "setoption name Nps value fast", "setoption name Nonexistent value 1",
              "go depth 0", "go nodes x", "perft 11", "ponderhit", "debug on", "stop", "position startpos moves e2e4 e7e5",
              "go depth 3", "ucinewgame", "go depth 2"]
    return lines


def run_stream(binary: Path, lines: list[str]) -> subprocess.CompletedProcess:
    return subprocess.run([str(binary)], input=("\n".join([*lines, "quit", ""])).encode(), capture_output=True, timeout=7200)


def baseline(binary: Path, reference: Path, searches: int) -> dict:
    """The default engine answers a seeded command stream with the very bytes the engine on main does."""
    lines = command_stream(SEED, searches)
    new, old = run_stream(binary, lines), run_stream(reference, lines)
    answers = old.stdout.count(b"bestmove")
    report = {
        "commands": len(lines), "searches": answers, "bytes_compared": len(old.stdout),
        "stdout_identical": new.stdout == old.stdout, "stderr_identical": new.stderr == old.stderr,
        "exit_status": [new.returncode, old.returncode], "stdout_sha256": hashlib.sha256(old.stdout).hexdigest(),
        "reference": f"UCI engine built from core/ at {BASELINE_COMMIT}",
        "excluded": "`uci` (it lists two more options by design), timed `go` and `bench` (they print or depend on a clock)",
        "seed": SEED,
    }
    if not report["stdout_identical"]:
        a, b = new.stdout.splitlines(), old.stdout.splitlines()
        first = next((i for i, (x, y) in enumerate(zip(a, b)) if x != y), min(len(a), len(b)))
        report["first_difference"] = {"line": first, "new": a[first:first + 1], "main": b[first:first + 1]}
    return report


# ---------------------------------------------------------------- the other steps

def reference_step(work: Path, positions: int) -> dict:
    """The NumPy reference equals the core on ``positions`` positions, bit for bit (via nnue_check)."""
    from tests.test_core_nnue import build_check, evaluation_parity, export_net

    tool = work / "nnue_check"
    done = build_check(tool)
    if done.returncode != 0:
        raise RuntimeError(done.stdout + done.stderr)
    stats = evaluation_parity(tool, export_net(work / "eval_net.bin"), positions)
    stats["reference"] = "chessbot/nn/core_reference.py"
    return stats


def assertions(work: Path, nets: dict[str, Net], searches: int, sanitizer_searches: int) -> dict:
    """Accumulator == full refresh at every node (debug build), the answers unchanged, and sanitizers clean."""
    cases = [c for c in generate(scale=1.0) if c["net"] != ""]
    rng = random.Random(f"{SEED}/assertions")
    rng.shuffle(cases)
    sample = cases[:searches]
    plain = build_core(work / "core-plain")
    checked = build_core(work / "core-check", "-DCORE_CHECK_EVAL_STATE")
    base_rows, _, _ = uci_results(plain, sample, nets)
    script = uci_script(sample, nets)
    done = subprocess.run([str(checked)], input="\n".join([*script, "quit", ""]), capture_output=True, text=True,
                          timeout=7200)
    checks = sum(int(line.split()[-1]) for line in done.stdout.splitlines() if line.startswith("info string state checks"))
    rows, _ = parse_uci("\n".join(line for line in done.stdout.splitlines() if not line.startswith("info string state")))
    report = {
        "searches": len(sample), "exit_status": done.returncode, "stderr": done.stderr[-500:],
        "nodes_searched": sum(r[3] for r in rows), "states_compared_with_a_full_refresh": checks,
        "answers_equal_to_the_build_without_the_check": rows == base_rows,
        "by_mode": {"selective": sum(c["selective"] for c in sample), "full-width": sum(not c["selective"] for c in sample)},
        "networks": sorted({c["net"] for c in sample}), "seed": SEED,
    }
    sanitized = {}
    for label, flags in (("address_undefined", SANITIZE), ("address_undefined_with_state_check", SANITIZE + " -DCORE_CHECK_EVAL_STATE")):
        try:
            binary = build_core(work / f"core-{label}", flags)
        except RuntimeError as error:
            sanitized[label] = {"built": False, "output": str(error)[-1000:]}
            continue
        small = sample[:sanitizer_searches]
        run = subprocess.run([str(binary)], input="\n".join([*uci_script(small, nets), "quit", ""]), capture_output=True,
                             text=True, timeout=7200)
        sanitized[label] = {"built": True, "flags": flags, "searches": len(small), "exit_status": run.returncode,
                            "stderr": run.stderr[-1000:], "clean": run.returncode == 0 and run.stderr == ""}
    report["sanitizers"] = sanitized
    return report


def speed(work: Path, nets: dict[str, Net], rounds: int) -> dict:
    """Nodes per second of the fixed benchmark (5 positions x 50,000 nodes) for each configuration."""
    classic = build_core(work / "core-plain")
    refresh = build_core(work / "core-refresh", "-DCORE_NETWORK_REFRESH")
    configs = [
        ("classic", classic, False, False), ("network, incremental", classic, True, False),
        ("network, refresh at every evaluation", refresh, True, False),
        ("classic, selective", classic, False, True), ("network, incremental, selective", classic, True, True),
        ("network, refresh at every evaluation, selective", refresh, True, True),
    ]

    def one(binary: Path, network: bool, selective: bool) -> tuple[int, float, float]:
        lines = [f"setoption name EvalFile value {nets['shipped'].bin}" if network else "isready",
                 f"setoption name Selective value {'true' if selective else 'false'}", "bench", "quit"]
        before = resource.getrusage(resource.RUSAGE_CHILDREN)
        done = subprocess.run([str(binary)], input="\n".join(lines) + "\n", capture_output=True, text=True, timeout=3600)
        after = resource.getrusage(resource.RUSAGE_CHILDREN)
        fields = done.stdout.split("bench")[-1].split()
        nodes_run = int(fields[fields.index("nodes") + 1])
        cpu = (after.ru_utime - before.ru_utime) + (after.ru_stime - before.ru_stime)
        return nodes_run, float(fields[fields.index("nps") + 1]), nodes_run / cpu  # wall-clock nps, nodes per CPU second

    loads = [os.getloadavg()]
    samples: dict[str, list[float]] = {name: [] for name, *_ in configs}
    cpu_samples: dict[str, list[float]] = {name: [] for name, *_ in configs}
    nodes: dict[str, list[int]] = {name: [] for name, *_ in configs}
    for r in range(rounds):
        order = configs[r % len(configs):] + configs[:r % len(configs)]  # rotate: no configuration always goes first
        if r % 2:
            order = order[::-1]
        for name, binary, network, selective in order:
            n, nps, per_cpu = one(binary, network, selective)
            samples[name].append(nps)
            cpu_samples[name].append(per_cpu)
            nodes[name].append(n)
        loads.append(os.getloadavg())

    def summary(values):
        median = statistics.median(values)
        return {"median_nps": median, "min": min(values), "max": max(values),
                "relative_spread": (max(values) - min(values)) / median, "per_round": values}

    table = {name: summary(v) | {"nodes_per_run": sorted(set(nodes[name]))} for name, v in samples.items()}
    cpu_table = {name: summary(v) for name, v in cpu_samples.items()}
    ratios, cpu_ratios = {}, {}
    for suffix in ("", ", selective"):
        for store, data in ((ratios, samples), (cpu_ratios, cpu_samples)):
            incremental = data[f"network, incremental{suffix}"]
            refreshed = data[f"network, refresh at every evaluation{suffix}"]
            classic_s = data[f"classic{suffix}"]
            store[f"incremental / refresh{suffix}"] = summary([a / b for a, b in zip(incremental, refreshed)])
            store[f"network (incremental) / classic{suffix}"] = summary([a / b for a, b in zip(incremental, classic_s)])
    spread = max(t["relative_spread"] for t in table.values())
    cpu_spread = max(t["relative_spread"] for t in cpu_table.values())
    return {"rounds": rounds, "configurations": table, "ratios": ratios,
            "per_cpu_second": {"configurations": cpu_table, "ratios": cpu_ratios,
                               "note": "nodes divided by the CPU time (user plus system) the child process used, "
                                       "which a busy machine disturbs much less than wall-clock time"},
            "provisional": spread > 0.15, "provisional_per_cpu_second": cpu_spread > 0.15,
            "load_average_1_5_15": loads, "logical_cpus": os.cpu_count(),
            "machine": {"system": platform.system(), "machine": platform.machine(),
                        "compiler": subprocess.run([compiler() or "c++", "--version"], capture_output=True,
                                                   text=True).stdout.splitlines()[0]},
            "note": "nodes per second of `bench` (5 fixed positions, 50,000 nodes each), one process per measurement, "
                    "the order of configurations rotating and reversing between rounds. Network searches visit "
                    "different trees than classic ones, so the ratios are of speed, not of work done."}


# ---------------------------------------------------------------- matches

def match(args: argparse.Namespace, nets: dict[str, Net]) -> int:
    """Run ``scripts/run_test.py`` for one of the three matches of the Elo gate.

    run_test.py insists that every ``uci:`` player's ``nodes=`` equals ``--nodes``, which cannot express
    an equal-time match (the network gets fewer nodes).  For the matches whose players have different budgets this
    function calls the same ``main()`` with ``with_budget`` accepting a spec that carries its own
    ``@nodes=``; nothing else of run_test.py is touched.
    """
    from scripts import run_test

    binary = args.binary
    net = nets["shipped"].bin
    classic = f"uci:{binary}"
    network = f"uci:{binary}"
    if args.which == "equal-nodes":
        a, b, nodes = f"{network}@nodes={args.nodes}@EvalFile={net}", f"{classic}@nodes={args.nodes}", args.nodes
    elif args.which == "equal-time":
        a = f"{network}@nodes={args.network_nodes}@EvalFile={net}"
        b = f"{classic}@nodes={args.nodes}"
        nodes = args.nodes
    else:  # selective-network
        a = f"{network}@nodes={args.network_nodes}@EvalFile={net}@Selective=true"
        b = f"{classic}@nodes={args.nodes}"
        nodes = args.nodes
    # A path that cannot be loaded only prints `info string error`, and the "network" player would be classic.
    # So before any game: the engine, set up through a UCI library as the arena does, must answer differently.
    if not arena_self_check(binary, net, selective=(args.which == "selective-network")):
        raise SystemExit(f"refusing to run: {net} did not change the engine's answers")
    original = run_test.with_budget
    run_test.with_budget = lambda spec, n: spec if "@nodes=" in spec else original(spec, n)
    argv = ["run_test.py", "--a", a, "--b", b, "--nodes", str(nodes), "--elo0", "0", "--elo1", "20",
            "--seed", str(args.seed), "--workers", str(args.workers), "--log", str(args.log)]
    sys.argv = argv
    return run_test.main()


def arena_self_check(binary: Path, net: Path, selective: bool) -> bool:
    import chess.engine

    def answer(options: dict) -> tuple:
        with chess.engine.SimpleEngine.popen_uci(str(binary), timeout=120) as engine:
            engine.configure(options)
            info = engine.analyse(chess.Board(), chess.engine.Limit(nodes=3000))
            return str(info["score"].relative), info["nodes"]

    with_net = answer({"EvalFile": str(net), "Selective": selective})
    classic = answer({"Selective": selective})
    print(f"self-check: with the network {with_net}, classic {classic}", flush=True)
    return with_net != classic


def self_check(nets: dict[str, Net], binary: Path, spec_extra: str = "") -> dict:
    """Before a match: the exact player spec must really play differently from classic."""
    cases = [_case("check", False, chess.STARTING_FEN, [], 0, 3000, "shipped"),
             _case("check", False, "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1", [], 0, 3000, "shipped")]
    with_net, _, _ = uci_results(binary, cases, nets)
    classic = [dict(c, net="") for c in cases]
    without, _, _ = uci_results(binary, classic, nets)
    return {"network_rows": with_net, "classic_rows": without, "differ": with_net != without}


# ---------------------------------------------------------------- main

def write(name: str, report: dict, out: Path) -> None:
    out.mkdir(parents=True, exist_ok=True)
    text = json.dumps(report, indent=2, allow_nan=False) + "\n"
    (out / name).write_text(text)
    print(f"== {name}\n{text[:6000]}")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("step", choices=["baseline", "reference", "parity", "assertions", "speed", "match", "selfcheck"])
    parser.add_argument("--work", type=Path, required=True, help="scratch directory for binaries and exported networks")
    parser.add_argument("--out", type=Path, default=RESULTS)
    parser.add_argument("--workers", type=int, default=3)
    parser.add_argument("--scale", type=float, default=1.0)
    parser.add_argument("--searches", type=int, default=400, help="baseline stream length; assertions sample size")
    parser.add_argument("--sanitizer-searches", type=int, default=150)
    parser.add_argument("--positions", type=int, default=100_000)
    parser.add_argument("--rounds", type=int, default=6)
    parser.add_argument("--which", choices=["equal-nodes", "equal-time", "selective-network"])
    parser.add_argument("--nodes", type=int, default=20_000)
    parser.add_argument("--network-nodes", type=int, default=0)
    parser.add_argument("--seed", type=int)
    parser.add_argument("--binary", type=Path)
    parser.add_argument("--log", type=Path, default=RESULTS / "experiments.jsonl")
    args = parser.parse_args()
    if compiler() is None:
        raise SystemExit("no C++ compiler found (set CXX)")
    args.work.mkdir(parents=True, exist_ok=True)
    args.work = args.work.resolve()

    if args.step == "reference":
        write("reference.json", reference_step(args.work, args.positions), args.out)
        return 0
    nets = make_nets(args.work)
    if args.step == "baseline":
        report = baseline(build_core(args.work / "core-plain"), build_baseline(args.work / f"core-{BASELINE_COMMIT}"),
                          args.searches)
        write("baseline.json", report, args.out)
        return 0 if report["stdout_identical"] and report["stderr_identical"] else 1
    if args.step == "parity":
        cases = generate(scale=args.scale)
        report = parity(build_core(args.work / "core-plain"), nets, cases, args.workers,
                        checked=build_core(args.work / "core-check", "-DCORE_CHECK_EVAL_STATE"))
        report["seed"] = SEED
        write("parity.json", report, args.out)
        return 0 if report["mismatches"] == 0 and report["mate_scores_compared_at_ply_resolution"]["raw_mismatches"] == 0 else 1
    if args.step == "assertions":
        report = assertions(args.work, nets, args.searches, args.sanitizer_searches)
        write("assertions.json", report, args.out)
        ok = (report["exit_status"] == 0 and report["answers_equal_to_the_build_without_the_check"]
              and all(s.get("clean") for s in report["sanitizers"].values()))
        return 0 if ok else 1
    if args.step == "speed":
        write("speed.json", speed(args.work, nets, args.rounds), args.out)
        return 0
    if args.step == "selfcheck":
        report = self_check(nets, build_core(args.work / "core-plain"))
        print(json.dumps(report))
        return 0 if report["differ"] else 1
    if args.seed is None or args.binary is None:
        parser.error("match needs --seed and --binary")
    return match(args, nets)


if __name__ == "__main__":
    raise SystemExit(main())
