"""Export, check and measure the networks of issue #107 (and, with the ``r2`` step, of issue #136) in the compiled core.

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


# ================================================================ round 2 (issue #136)
#
# One sequential, restartable driver for the whole of issue 136 (``r2``): train the four declared runs, export every network in
# both formats and check it, play the screening, select, fine-tune with the integer format's rounding in the forward pass, play
# the fine-tune against its parent, confirm, and play the ladder.  Every step writes its result file into the run folder first
# and is skipped when that file exists, so a restart never replays a match that has played a game (a restart after a crash
# before any game is allowed and is disclosed in the report).  The grid (``results/network-lc0-r2/grid.json``) was committed
# before the first training step.  Matches use the integer format with Selective=true QsSee=true, 20,000 nodes both sides, except
# the equal-time match against the classic evaluation.

QS_SEE = True
SMOKE = {"runs_dirname": "lc0r2smoke_runs", "logs_dirname": "lc0r2smoke_logs", "epochs": 1, "qat_epochs": 0.5, "nodes": 300,
         "pairs": 3, "confirm_max_pairs": 6, "ladder_pairs": 3, "speed_rounds": 2, "speed_positions": 6, "speed_nodes": 20000,
         "train_extra": ["--max-shards", "24", "--max-lichess-chunks", "24", "--val-limit", "20000", "--window-rows", "200000"]}


class R2:
    """The settings of a round-2 run: the grid, the data and work folders, and the smoke overrides."""

    def __init__(self, args) -> None:
        self.grid = load_grid(args.grid)
        self.data, self.work, self.smoke = Path(args.data_dir), Path(args.work), bool(args.smoke)
        g = self.grid
        self.runs_dirname = SMOKE["runs_dirname"] if self.smoke else g["runs_dirname"]
        self.logs_dirname = SMOKE["logs_dirname"] if self.smoke else g["logs_dirname"]
        self.runs = self.data / self.runs_dirname
        self.logs = self.data / self.logs_dirname
        self.nodes = SMOKE["nodes"] if self.smoke else g["match"]["nodes"]
        self.snapshot = self.runs / "completed_snapshot.json"
        self.train_extra = SMOKE["train_extra"] if self.smoke else []
        self.runs.mkdir(parents=True, exist_ok=True)
        self.logs.mkdir(parents=True, exist_ok=True)
        self.work.mkdir(parents=True, exist_ok=True)

    def epochs(self, entry: dict):
        return SMOKE["epochs"] if self.smoke else entry["epochs"]

    def pairs(self, declared: int) -> int:
        return SMOKE["pairs"] if self.smoke else declared

    def rd(self, name: str) -> Path:
        return self.runs / name

    def match_log(self, name: str) -> Path:
        return self.work / f"{name}.jsonl"


def jwrite(path: Path, obj) -> None:
    path.write_text(json.dumps(obj, indent=2) + "\n")


def jread(path: Path):
    return json.loads(path.read_text())


def other_jobs() -> list[dict]:
    """Scripts of this repository that other processes are running right now (names only): is the machine shared?"""
    ours = {"train_lc0.py", "run_lc0_experiment.py", "run_test.py"}
    out = subprocess.run(["ps", "-axo", "pcpu=,command="], capture_output=True, text=True).stdout
    jobs = []
    for line in out.splitlines():
        parts = line.split()
        script = next((Path(p).name for p in parts[1:] if p.endswith(".py") and "scripts" in p), None)
        if script and script not in ours and float(parts[0]) >= 5.0:
            jobs.append({"script": script, "pcpu": float(parts[0])})
    return jobs


def int_net(work: Path, name: str) -> Path:
    return work / f"{name}_int.bin"


def r2_spec(work: Path, net: Path | None) -> str:
    parts = [f"uci:{work / CORE_NAME}"]
    if net is not None:
        parts.append(f"EvalFile={net}")
    parts += ["Selective=true", "QsSee=true"]
    return "@".join(parts)


def play_r2(cfg: R2, a: str, b: str, *, log: Path, seed: int, nodes: int | None = None, nodes_a: int | None = None,
            nodes_b: int | None = None, fixed_pairs: int | None = None, elo0: float | None = None, elo1: float | None = None,
            max_pairs: int | None = None, exclude: list[Path] = ()) -> tuple[dict, str]:
    """One ``scripts/run_test.py`` match; its record from the private ``log`` and the command with placeholders."""
    for player in (a, b):
        for option in player.split("@")[1:]:
            if option.startswith("EvalFile="):
                r2_verify_net(cfg, Path(option.removeprefix("EvalFile=")))
    cmd = ["--a", a, "--b", b, "--seed", str(seed)]
    cmd += ["--nodes", str(nodes)] if nodes is not None else ["--nodes-a", str(nodes_a), "--nodes-b", str(nodes_b)]
    if fixed_pairs is not None:
        cmd += ["--fixed-pairs", str(fixed_pairs)]
    else:
        cmd += ["--elo0", str(elo0), "--elo1", str(elo1)]
        if max_pairs is not None:
            cmd += ["--max-pairs", str(max_pairs)]
    for path in exclude:
        cmd += ["--exclude-log", str(path)]
    full = [sys.executable, str(REPO_ROOT / "scripts" / "run_test.py"), *cmd, "--workers", "2", "--log", str(log)]
    done = subprocess.run(full, cwd=REPO_ROOT, capture_output=True, text=True)
    if done.returncode != 0:
        raise RuntimeError(done.stderr[-800:] or done.stdout[-800:])
    shown = " ".join(f"'{c}'" if c.startswith("uci:") else c for c in cmd)
    shown = shown.replace(str(cfg.work / CORE_NAME), "<core>").replace(str(cfg.work) + "/", "")
    return last_record(log), f"uv run python scripts/run_test.py {shown} --workers 2 --log {log.name}"


def r2_match_summary(record: dict, command: str) -> dict:
    keep = ("a", "b", "seed", "population", "pairs", "wins", "draws", "losses", "verdict", "score", "elo_a_minus_b",
            "confidence_sequence_95", "forfeits", "games_sha256", "nodes_a", "nodes_b", "mode", "fixed_pairs", "elo0", "elo1",
            "alpha", "beta", "max_pairs", "excluded_openings")
    out = {"command": command, **{k: record[k] for k in keep if k in record}, "run_test_commit": record["commit"]}
    out["games"] = 2 * record["pairs"]
    return out


# ---------------------------------------------------------------- binaries, exports and checks

def r2_prepare(cfg: R2) -> None:
    opponent = cfg.grid["opponent"]
    if sha256(cfg.data / opponent["weights"]) != opponent["weights_sha256"]:
        raise SystemExit(f"{opponent['name']}: weights file differs from the hash declared in the grid")
    build(cfg.work)
    for name, weights in (("eval_net", export.DEFAULT_WEIGHTS), (cfg.grid["opponent"]["name"], cfg.data / cfg.grid["opponent"]["weights"])):
        if not int_net(cfg.work, name).exists():
            subprocess.run([sys.executable, str(REPO_ROOT / "scripts" / "export_net_for_core.py"), str(int_net(cfg.work, name)),
                            "--format", "int", "--weights", str(weights)], check=True, capture_output=True)
    if not (cfg.work / "int_driver").exists():
        from tests import test_core_nnue_int as tint  # the integer core's reference driver (the one of the test suite)

        built = tint.build_driver(cfg.work / "int_driver")
        if built.returncode != 0:
            raise SystemExit("integer driver did not build: " + built.stderr[-300:])


def int_export_and_check(cfg: R2, name: str, weights: Path, count: int = 2000) -> dict:
    """The integer file of ``weights``, its parity with ``core_reference`` on ``count`` positions, and the rounding error."""
    from tests import test_core_nnue_int as tint

    out = int_net(cfg.work, name)
    try:
        q = export.quantise_int(export.read_arrays(weights, "psq768-v1"))
        data = export.encode_int(q)
    except ValueError as exc:
        return {"export": "refused", "message": str(exc)[:300], "ok": False}
    out.write_bytes(data)
    parity = tint.reference_parity(cfg.work / "int_driver", out, count)
    error = export.quantisation_error(weights, data, count, 20261213)
    ok = parity["sums_equal"] == count and parity["centipawns_equal"] == count
    return {"export": "ok", "bytes": len(data), "bin_sha256": hashlib.sha256(data).hexdigest(), "parity": parity,
            "quantisation": error, "ok": ok}


# ---------------------------------------------------------------- the steps

def r2_train_one(cfg: R2, entry: dict, extra: list[str], seed: int, init: Path | None = None, qat: bool = False) -> None:
    name = entry["name"]
    rd = cfg.rd(name)
    if (rd / "done").exists():
        return
    g = cfg.grid
    rd.mkdir(parents=True, exist_ok=True)
    started = {"utc": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M"), "other_jobs": other_jobs()}
    train = [sys.executable, str(REPO_ROOT / "scripts" / "train_lc0.py"), "--data-dir", str(cfg.data), "--name", name,
             "--runs-dirname", cfg.runs_dirname, "--data", entry["data"], "--lam", str(entry["lam"]),
             "--epochs", str(cfg.epochs(entry)), "--completed", str(cfg.snapshot), "--seed", str(seed),
             "--batch-size", str(g["batch_size"]), "--lr", str(entry.get("lr", g["lr"])), *cfg.train_extra, *extra]
    if init is not None:
        train += ["--init-weights", str(init)]
    if qat:
        train += ["--qat", "--bench-steps", "0"]
    with (cfg.logs / f"{name}.log").open("a") as log:
        subprocess.run(train, check=True, stdout=log, stderr=subprocess.STDOUT)
    finished = {"utc": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M"), "other_jobs": other_jobs()}
    jwrite(rd / "gpu_context.json", {"at_start": started, "at_end": finished,
                                      "note": "other_jobs: scripts of this repository running at 5% CPU or more (names only)"})


def r2_export_check(cfg: R2, name: str) -> dict:
    rd = cfg.rd(name)
    weights = rd / "weights.npz"
    exact = rd / "export_check.json"
    if not exact.exists():  # float-format export checked against the core's exact evaluator: bit for bit
        info = export_and_check(weights, cfg.work / f"{name}.bin", cfg.work)
        jwrite(exact, info)
    exact_info = jread(exact)
    count = cfg.grid["export_check"]["positions"]
    if (exact_info.get("ok") is not True or exact_info.get("positions") != count
            or exact_info.get("float_bit_equal") != count or exact_info.get("cp_equal") != count):
        raise SystemExit(f"{name}: the core's exact value differs from core_reference; no match is played")
    r2_verify_file(cfg.work / f"{name}.bin", exact_info.get("bin_sha256"))
    if not (rd / "int_export.json").exists():
        info = int_export_and_check(cfg, name, weights)
        jwrite(rd / "int_export.json", info)
    info = jread(rd / "int_export.json")
    if info.get("export") == "refused":
        return info
    parity = info.get("parity", {})
    if (info.get("export") != "ok" or info.get("ok") is not True or parity.get("sums_equal") != count
            or parity.get("centipawns_equal") != count or parity.get("vector_equals_portable") != count
            or parity.get("positions") != count):
        raise SystemExit(f"{name}: the integer core differs from core_reference; no match is played")
    r2_verify_file(int_net(cfg.work, name), info.get("bin_sha256"))
    return info


def r2_verify_file(path: Path, expected: str | None) -> None:
    if not expected or not path.is_file() or sha256(path) != expected:
        raise SystemExit(f"{path.name}: missing or changed export; no match is played")


def r2_verify_net(cfg: R2, path: Path) -> None:
    """Check every EvalFile before a match or throughput measurement can start."""
    name = path.name.removesuffix("_int.bin")
    if path.resolve() != int_net(cfg.work, name).resolve():
        raise SystemExit(f"{path.name}: unexpected EvalFile; no match is played")
    if name in ("eval_net", cfg.grid["opponent"]["name"]):
        weights = export.DEFAULT_WEIGHTS if name == "eval_net" else cfg.data / cfg.grid["opponent"]["weights"]
        data = export.encode_int(export.quantise_int(export.read_arrays(weights, "psq768-v1")))
        r2_verify_file(path, hashlib.sha256(data).hexdigest())
    else:
        info = r2_export_check(cfg, name)
        if info.get("export") != "ok":
            raise SystemExit(f"{name}: the integer export was refused; no match is played")


def r2_screen_one(cfg: R2, name: str) -> dict:
    rd = cfg.rd(name)
    if (rd / "match_screen.json").exists():
        return jread(rd / "match_screen.json")
    if r2_export_check(cfg, name)["export"] != "ok":  # out by the declared rule
        out = {"skipped": "the integer export was refused, so the run is out and no match is played"}
        jwrite(rd / "match_screen.json", out)
        return out
    s = cfg.grid["screening"]
    opp = cfg.grid["opponent"]["name"]
    record, command = play_r2(cfg, r2_spec(cfg.work, int_net(cfg.work, name)), r2_spec(cfg.work, int_net(cfg.work, opp)),
                              log=cfg.match_log("screening"), seed=s["seed"], nodes=cfg.nodes, fixed_pairs=cfg.pairs(s["fixed_pairs"]))
    out = r2_match_summary(record, command)
    jwrite(rd / "match_screen.json", out)
    print(f"{name}: screening {out['wins']}/{out['draws']}/{out['losses']} Elo {out['elo_a_minus_b']}", flush=True)
    return out


def r2_select(cfg: R2) -> dict:
    """The declared rule: highest screening Elo; every candidate within 10 Elo of it is tied; lowest validation-loss sum wins."""
    path = cfg.runs / "selection.json"
    if path.exists():
        return jread(path)
    rows = []
    for entry in cfg.grid["runs"]:
        rd = cfg.rd(entry["name"])
        s, m, e = jread(rd / "summary.json"), jread(rd / "match_screen.json"), jread(rd / "int_export.json")
        loss_sum = s["final_leela_val"]["search_loss"] + s["final_lichess_val"]["loss"]
        if "skipped" in m:
            rows.append({"name": entry["name"], "elo": None, "interval": None, "score": None, "val_loss_sum": loss_sum, "eligible": False,
                         "reason": e.get("message", m["skipped"])})
            continue
        elo = m["elo_a_minus_b"]
        if elo is None:  # a sweep: every pair lost (or won) has no finite estimate; rank it below (above) every finite one
            elo = -1e9 if m["wins"] == 0 else 1e9
        rows.append({"name": entry["name"], "elo": elo, "interval": m["confidence_sequence_95"], "score": m["score"],
                     "val_loss_sum": loss_sum, "eligible": e["export"] == "ok" and e["ok"]})
    eligible = [r for r in rows if r["eligible"]]
    best = max(r["elo"] for r in eligible)
    tied = [r for r in eligible if r["elo"] >= best - 10.0]
    chosen = min(tied, key=lambda r: r["val_loss_sum"])
    out = {"rule": cfg.grid["selection_rule"], "highest_elo": best, "tied_within_10_elo": [r["name"] for r in tied], "chosen": chosen["name"],
           "candidates": rows}
    jwrite(path, out)
    print("selected", chosen["name"], "tied", out["tied_within_10_elo"], flush=True)
    return out


def r2_qat(cfg: R2, selected: str) -> dict:
    q = cfg.grid["qat"]
    name = q["name"]
    entry = next(e for e in cfg.grid["runs"] if e["name"] == selected)
    longest = max(e["epochs"] for e in cfg.grid["runs"])
    epochs = SMOKE["qat_epochs"] if cfg.smoke else round(q["fraction_of_long_schedule"] * longest, 6)
    r2_train_one(cfg, {"name": name, "data": entry["data"], "lam": entry["lam"], "epochs": epochs, "lr": q["lr"]}, [], q["seed"],
                 init=cfg.rd(selected) / "weights.npz", qat=True)
    (cfg.rd(name) / "selected_parent.json").write_text(json.dumps({"parent": selected}) + "\n")
    exported = r2_export_check(cfg, name)
    path = cfg.rd(name) / "match_qat.json"
    if exported["export"] != "ok":
        if path.exists() and "skipped" not in jread(path):
            raise SystemExit(f"{name}: refused export conflicts with a recorded QAT match")
        if not path.exists():
            jwrite(path, {"skipped": "the integer export was refused, so no QAT match is played"})
        final = {"final": selected, "qat_kept": False, "rule": q["keep_rule"], "qat_vs_parent_interval": None}
        jwrite(cfg.runs / "final.json", final)
        return final
    if path.exists() and "skipped" in jread(path):
        raise SystemExit(f"{name}: valid export conflicts with a recorded skipped QAT match")
    if not path.exists():
        m = q["match"]
        record, command = play_r2(cfg, r2_spec(cfg.work, int_net(cfg.work, name)), r2_spec(cfg.work, int_net(cfg.work, selected)),
                                  log=cfg.match_log("qat"), seed=m["seed"], nodes=cfg.nodes, fixed_pairs=cfg.pairs(m["fixed_pairs"]))
        out = r2_match_summary(record, command)
        jwrite(path, out)
        print(f"{name} vs {selected}: {out['wins']}/{out['draws']}/{out['losses']} Elo {out['elo_a_minus_b']} {out['confidence_sequence_95']}", flush=True)
    m = jread(path)
    low = m["confidence_sequence_95"][0]
    keep = low is not None and low > 0
    final = {"final": name if keep else selected, "qat_kept": keep, "rule": q["keep_rule"], "qat_vs_parent_interval": m["confidence_sequence_95"]}
    jwrite(cfg.runs / "final.json", final)
    return final


def r2_confirm(cfg: R2, final: str) -> dict:
    path = cfg.rd(final) / "confirmation.json"
    if path.exists():
        return jread(path)
    c = cfg.grid["confirmation"]
    opp = cfg.grid["opponent"]["name"]
    logs = [cfg.match_log("screening")]
    qat_record = cfg.rd(cfg.grid["qat"]["name"]) / "match_qat.json"
    if not qat_record.exists() or "skipped" not in jread(qat_record):
        logs.append(cfg.match_log("qat"))
    for log in logs:
        if not log.exists() or not log.read_text().strip():
            raise SystemExit(f"{log.name}: required match log is missing; confirmation is not played")
    # run_test.py refuses a sequential test longer than the openings left after the exclusion (its default is 5,000 pairs):
    # the longest possible test is every opening that the screening and fine-tune matches did not play.
    played = {i for log in logs for line in log.read_text().splitlines() for i in json.loads(line).get("opening_ids", [])}
    pool = json.loads(logs[0].read_text().splitlines()[-1])["population"]
    longest = pool - len(played)
    record, command = play_r2(cfg, r2_spec(cfg.work, int_net(cfg.work, final)), r2_spec(cfg.work, int_net(cfg.work, opp)),
                              log=cfg.match_log("confirmation"), seed=c["seed"], nodes=cfg.nodes, elo0=c["elo0"], elo1=c["elo1"],
                              max_pairs=SMOKE["confirm_max_pairs"] if cfg.smoke else longest, exclude=logs)
    out = r2_match_summary(record, command)
    jwrite(path, out)
    print(f"confirmation: {out['wins']}/{out['draws']}/{out['losses']} {out['verdict']} Elo {out['elo_a_minus_b']} {out['confidence_sequence_95']}", flush=True)
    return out


def _median(values: list[float]) -> float:
    ordered = sorted(values)
    mid = len(ordered) // 2
    return ordered[mid] if len(ordered) % 2 else (ordered[mid - 1] + ordered[mid]) / 2


def r2_speed(cfg: R2, final: str) -> dict:
    """Interleaved UCI throughput, final integer network against the classic evaluation (both Selective, QsSee), as the stage-2
    measurement of results/core-search: one process per configuration per round, the order rotating, ratios within each round."""
    import os
    import time

    path = cfg.runs / "speed.json"
    if path.exists():
        return jread(path)
    r2_verify_net(cfg, int_net(cfg.work, final))
    s = cfg.grid["ladder"]["speed"]
    rounds = SMOKE["speed_rounds"] if cfg.smoke else s["rounds"]
    count = SMOKE["speed_positions"] if cfg.smoke else s["positions"]
    nodes = SMOKE["speed_nodes"] if cfg.smoke else s["nodes_per_position"]
    fens = sample_fens(count, s["position_seed"])
    sets = {"classic": None, "integer-net": int_net(cfg.work, final)}

    def once(net: Path | None) -> float:
        lines = ["setoption name Selective value true", "setoption name QsSee value true"]
        if net is not None:
            lines.append(f"setoption name EvalFile value {net}")
        for fen in fens:
            lines += [f"position fen {fen}", f"go nodes {nodes}"]
        lines.append("quit")
        begin = time.perf_counter()
        run = subprocess.run([str(cfg.work / CORE_NAME)], input="\n".join(lines) + "\n", capture_output=True, text=True, timeout=7200)
        seconds = time.perf_counter() - begin
        total, last = 0, 0
        for line in run.stdout.splitlines():
            if line.startswith("info") and " nodes " in line:
                last = int(line.split(" nodes ")[1].split()[0])
            elif line.startswith("bestmove"):
                total += last
        return total / seconds

    names = list(sets)
    per_round = []
    for r in range(rounds):
        order = names[r % len(names):] + names[:r % len(names)]
        before = os.getloadavg()[0]
        row = {name: once(sets[name]) for name in order}
        per_round.append({"nps": row, "order": order, "load_before": before, "load_after": os.getloadavg()[0]})
    ratios = [p["nps"]["integer-net"] / p["nps"]["classic"] for p in per_round]
    loads = [x for p in per_round for x in (p["load_before"], p["load_after"])]
    out = {"nodes_per_position": nodes, "positions": count, "rounds": rounds, "sets": ["classic", "integer-net"],
           "median_nps": {n: _median([p["nps"][n] for p in per_round]) for n in names},
           "median_ratio_integer_net_to_classic": _median(ratios), "min_ratio": min(ratios), "max_ratio": max(ratios),
           "load_average_1min_range": [min(loads), max(loads)], "per_round": per_round}
    jwrite(path, out)
    print("speed ratio (integer net / classic):", out["median_ratio_integer_net_to_classic"], flush=True)
    return out


def r2_ladder(cfg: R2, final: str) -> dict:
    out = {}
    lad = cfg.grid["ladder"]
    path = cfg.rd(final) / "ladder_eval_net.json"
    if not path.exists():
        m = lad["eval_net"]
        record, command = play_r2(cfg, r2_spec(cfg.work, int_net(cfg.work, final)), r2_spec(cfg.work, int_net(cfg.work, "eval_net")),
                                  log=cfg.match_log("ladder"), seed=m["seed"], nodes=cfg.nodes,
                                  fixed_pairs=SMOKE["ladder_pairs"] if cfg.smoke else m["fixed_pairs"])
        jwrite(path, r2_match_summary(record, command))
    out["eval_net"] = jread(path)
    speed = r2_speed(cfg, final)
    path = cfg.rd(final) / "ladder_classic.json"
    if not path.exists():
        m = lad["classic"]
        ratio = speed["median_ratio_integer_net_to_classic"]
        nodes_a, nodes_b = int(round(cfg.nodes * ratio)), cfg.nodes  # the network's budget is the classic's times the measured speed ratio
        record, command = play_r2(cfg, r2_spec(cfg.work, int_net(cfg.work, final)), r2_spec(cfg.work, None), log=cfg.match_log("ladder"),
                                  seed=m["seed"], nodes_a=nodes_a, nodes_b=nodes_b,
                                  fixed_pairs=SMOKE["ladder_pairs"] if cfg.smoke else m["fixed_pairs"])
        res = r2_match_summary(record, command)
        res["speed_ratio_used"] = ratio
        jwrite(path, res)
    out["classic"] = jread(path)
    for k, v in out.items():
        print(f"ladder {k}: {v['wins']}/{v['draws']}/{v['losses']} Elo {v['elo_a_minus_b']} {v['confidence_sequence_95']}", flush=True)
    return out


def step_r2(args) -> int:
    cfg = R2(args)
    g = cfg.grid
    if not cfg.snapshot.exists():
        jwrite(cfg.snapshot, sorted(g["lc0_sources_snapshot"]))
    r2_prepare(cfg)
    for entry in g["runs"]:  # train, export, check, screen: one run after the other
        r2_train_one(cfg, entry, [], g["seed"])
        r2_export_check(cfg, entry["name"])
        r2_screen_one(cfg, entry["name"])
    selection = r2_select(cfg)
    final = r2_qat(cfg, selection["chosen"])["final"]
    r2_confirm(cfg, final)
    r2_ladder(cfg, final)
    r2_report(cfg, args.out)
    return 0


def fmt_elo(m: dict) -> str:
    """``+12.3 [+1.0, +23.4]``; a sweep has no point estimate and an open end, shown as such."""
    point = f"{m['elo_a_minus_b']:+.1f}" if m["elo_a_minus_b"] is not None else "sweep"
    low, high = m["confidence_sequence_95"]
    return f"{point} [{'-inf' if low is None else format(low, '+.1f')}, {'+inf' if high is None else format(high, '+.1f')}]"


def r2_report(cfg: R2, out_dir: str | None) -> None:
    """``report.json`` and ``runs.md``: every run's numbers, from the run folders; the paths are never written."""
    out = Path(out_dir) if out_dir else cfg.work / "report"
    out.mkdir(parents=True, exist_ok=True)
    names = [e["name"] for e in cfg.grid["runs"]] + [cfg.grid["qat"]["name"]]
    runs, rows = {}, []
    for name in names:
        rd = cfg.rd(name)
        if not (rd / "summary.json").exists():
            continue
        s = jread(rd / "summary.json")
        rec = {"summary": {k: v for k, v in s.items() if k != "history"}, "history": s["history"]}
        for key, fn in (("export_check_exact", "export_check.json"), ("export_check_int", "int_export.json"), ("gpu_context", "gpu_context.json"),
                        ("screening", "match_screen.json"), ("qat_vs_parent", "match_qat.json"), ("confirmation", "confirmation.json"),
                        ("ladder_eval_net", "ladder_eval_net.json"), ("ladder_classic", "ladder_classic.json")):
            if (rd / fn).exists():
                rec[key] = jread(rd / fn)
        runs[name] = rec
        e = rec.get("export_check_int", {})
        q = e.get("quantisation", {})
        m = rec.get("screening") or rec.get("qat_vs_parent")
        elo = fmt_elo(m) if m and "skipped" not in m else "-"
        if e.get("export") == "refused":  # out by the rule; a match of such a run played the classic evaluation (see the report)
            elo = "out: integer export refused"
        total = s["train_rows"]
        share = s["train_rows_lc0"] / total if total else 0
        rows.append(f"| {name} | {s['data']} | {s['lam']} | {s['train_rows']:,} | {share:.0%} | {s['epochs']} | {s['steps']:,} | {s['hours']:.2f} | "
                    f"{(s['throughput'] or {}).get('gpu_rows_per_second', '-')} | {s['final_leela_val']['search_loss']:.5f} | "
                    f"{s['final_lichess_val']['loss']:.5f} | {q.get('largest_abs_difference_cp', float('nan')):.1f} / "
                    f"{q.get('mean_abs_difference_cp', float('nan')):.2f} | {elo} |")
    header = ("| run | data | lambda | train rows | Leela share | epochs | steps | hours | GPU rows/s | Leela val loss | Lichess val loss | "
              "rounding error max / mean (cp) | screening Elo vs mixed-l070 |\n|---|---|---|---|---|---|---|---|---|---|---|---|---|\n")
    (out / "runs.md").write_text(header + "\n".join(rows) + "\n")
    extra = {k: jread(cfg.runs / k) for k in ("selection.json", "final.json", "speed.json") if (cfg.runs / k).exists()}
    report = {"grid": cfg.grid, "runs": runs, **{k[:-5]: v for k, v in extra.items()},
              "generated_utc": datetime.now(timezone.utc).strftime("%Y-%m-%d"), "report_commit": git_head()}
    jwrite(out / "report.json", report)
    print(header + "\n".join(rows))


def step_r2_report(args) -> int:
    r2_report(R2(args), args.out)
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
    for name, fn in (("r2", step_r2), ("r2-report", step_r2_report)):
        p = sub.add_parser(name, help="issue 136: the whole of round 2, restartable" if name == "r2" else "issue 136: rewrite the report files")
        p.add_argument("--data-dir", required=True)
        p.add_argument("--grid", required=True, type=Path)
        p.add_argument("--work", required=True)
        p.add_argument("--out", default=None, help="folder for report.json and runs.md (default: WORK/report)")
        p.add_argument("--smoke", action="store_true", help="a tiny rehearsal into separate folders (nothing of it is reported)")
        p.set_defaults(fn=fn)
    args = parser.parse_args()
    return args.fn(args)


if __name__ == "__main__":
    raise SystemExit(main())
