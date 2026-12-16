"""The WebAssembly build of the compiled core plays exactly like the native one (issue #179, stage 2).

Builds the native core (``core/build.sh``) and the WebAssembly core (``scripts/build_wasm.sh``) into a
temporary folder, then searches every position of ``tests/data/engine_golden.json`` (153 positions:
openings, middlegame playouts, sparse endgames, checks, mates and repetitions, each a FEN plus the moves
that lead to the root) at a fixed node limit with both, under the same options, and requires the same
``bestmove`` line and the same ``info`` line (depth, score and node count) for every one.  Two option
sets are checked: the web2 baseline with the shipped network (what the site uses) and the default
options with the classic evaluation.

The WebAssembly side runs under Node (``core/wasm/node-run.js``).  Every search builds its own tables
(``core/README.md``), so each position starts with an empty hash in both engines.

Skips, with the reason, when Node, a C++ compiler or Emscripten (``em++`` on PATH, or ``EMSDK``) is
missing, so a machine without emsdk stays green.

Speed (for ``docs/site/wasm.md``), from the repository root::

    uv run python tests/test_wasm_parity.py --speed [--nodes 200000] [--rounds 3]
"""

from __future__ import annotations

import functools
import http.server
import json
import os
import shutil
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import ClassVar

import pytest

REPO_ROOT = Path(__file__).resolve().parents[1]
GOLDEN = REPO_ROOT / "tests" / "data" / "engine_golden.json"
NODE_RUN = REPO_ROOT / "core" / "wasm" / "node-run.js"
NODES = 20_000

# The web2 levels' recorded baseline (docs/web2.md); EvalFile is added with the exported network.
BASELINE = [("Selective", "true"), ("QsSee", "true"), ("Rfp", "true"), ("Futility", "true"),
            ("CheckExt", "true"), ("LmrLog", "true"), ("NullDynamic", "true"), ("Hash", "64"),
            ("Pvs", "true"), ("SeeOrder", "true"), ("EndgameScale", "true")]


def emscripten_available() -> bool:
    if shutil.which("em++"):
        return True
    emsdk = os.environ.get("EMSDK")
    return bool(emsdk) and (Path(emsdk) / "upstream" / "emscripten" / "em++").exists()


def missing_tool() -> str | None:
    if shutil.which("node") is None:
        return "Node is not on PATH (needed to run the WebAssembly build)"
    if shutil.which(os.environ.get("CXX") or "c++") is None:
        return f"C++ compiler {os.environ.get('CXX') or 'c++'!r} is unavailable (set CXX to select one)"
    if not emscripten_available():
        return "Emscripten is not installed (put em++ on PATH or set EMSDK; see docs/site/wasm.md)"
    return None


def positions() -> list[str]:
    """The golden positions as UCI ``position`` arguments, in file order."""
    out = []
    for p in json.loads(GOLDEN.read_text())["positions"]:
        arg = f"fen {p['start_fen']}"
        if p["moves"]:
            arg += " moves " + " ".join(p["moves"])
        out.append(arg)
    return out


def build(work: Path) -> tuple[Path, Path]:
    """Native binary and WebAssembly folder (with eval_net.cbni), built from this checkout."""
    native = work / "chessbot-core"
    subprocess.run(["sh", str(REPO_ROOT / "core" / "build.sh"), str(native)], check=True, capture_output=True,
                   timeout=900)
    dist = work / "dist"
    env = {**os.environ, "PYTHON": f"{sys.executable}"}
    done = subprocess.run(["sh", str(REPO_ROOT / "scripts" / "build_wasm.sh"), str(dist)], capture_output=True,
                          text=True, timeout=900, env=env, check=False)
    assert done.returncode == 0, done.stdout + done.stderr
    return native, dist


def native_results(binary: Path, options, net: Path | None, cases: list[str], nodes: int) -> list[tuple]:
    commands = ["uci"] + [f"setoption name {n} value {v}" for n, v in options]
    if net is not None:
        commands.append(f"setoption name EvalFile value {net}")
    for case in cases:
        commands += ["ucinewgame", f"position {case}", f"go nodes {nodes}"]
    commands.append("quit")
    done = subprocess.run([str(binary)], input="\n".join(commands) + "\n", capture_output=True, text=True,
                          timeout=1800, check=False)
    assert done.returncode == 0, done.stderr
    lines = done.stdout.splitlines()
    assert not [x for x in lines if x.startswith("info string error")], lines
    results, info = [], None
    for line in lines:
        if line.startswith("info depth"):
            info = line
        elif line.startswith("bestmove"):
            results.append((line, info))
            info = None
    assert len(results) == len(cases)
    return results


def wasm_run(dist: Path, options, net: Path | None, cases: list[str], nodes: int, work: Path) -> tuple[list[dict], dict]:
    job = work / "job.json"
    job.write_text(json.dumps({"dist": str(dist), "net": str(net) if net else None, "options": options,
                               "nodes": nodes, "positions": cases}))
    done = subprocess.run(["node", str(NODE_RUN), str(job)], capture_output=True, text=True, timeout=1800,
                          check=False)
    assert done.returncode == 0, done.stderr
    rows = [json.loads(x) for x in done.stdout.splitlines()]
    return rows[:-1], rows[-1]


def wasm_results(dist: Path, options, net: Path | None, cases: list[str], nodes: int, work: Path) -> list[tuple]:
    rows, _ = wasm_run(dist, options, net, cases, nodes, work)
    assert len(rows) == len(cases)
    assert not [r for r in rows if "error" in r], rows
    return [(f"bestmove {r['bestmove']}", r["info"]) for r in rows]


# ------------------------------------------------------------------------------------------- tests

@pytest.fixture(scope="module")
def built(tmp_path_factory):
    reason = missing_tool()
    if reason:
        pytest.skip(reason)
    work = tmp_path_factory.mktemp("wasm")
    native, dist = build(work)
    return work, native, dist


def test_golden_set_is_large_and_varied():
    data = json.loads(GOLDEN.read_text())["positions"]
    assert len(data) >= 50
    assert {"opening", "playout", "sparse", "mate", "repetition"} <= {p["category"] for p in data}


@pytest.mark.parametrize("config", ["baseline-network", "default-classic"])
def test_wasm_matches_native(built, config):
    work, native, dist = built
    options, net = (BASELINE, dist / "eval_net.cbni") if config == "baseline-network" else ([], None)
    cases = positions()
    want = native_results(native, options, net, cases, NODES)
    got = wasm_results(dist, options, net, cases, NODES, work)
    diffs = [(case, w, g) for case, w, g in zip(cases, want, got) if w != g]
    assert not diffs, f"{len(diffs)} of {len(cases)} positions differ, first: {diffs[0]}"
    # The comparison is not vacuous: real searches, with node counts and scores.
    assert sum(1 for _, info in want if info and " nodes " in info) >= 140


def test_wasm_reports_errors_and_terminal_positions(built):
    work, _, dist = built
    cases = ["fen 7k/5QQ1/8/8/8/8/8/K7 b - - 0 1",  # checkmated: no search, like `go`
             "fen not a fen",
             "startpos moves e2e5"]
    rows, _ = wasm_run(dist, [], None, cases, 1000, work)
    assert rows[0]["bestmove"] == "0000" and rows[0]["nodes"] == 0
    assert rows[1] == {"error": "incomplete FEN"}
    assert rows[2] == {"error": "illegal position move"}


def test_demo_page_in_headless_browser(built):
    """demo.html, served over http, runs one search in a Worker and gets the native answer."""

    _work, native, dist = built
    probe = subprocess.run(["node", "-e", "require('playwright')"], capture_output=True, cwd=REPO_ROOT, check=False)
    if probe.returncode != 0:
        pytest.skip("the Node package playwright is not installed (needed for the browser check)")
    handler = functools.partial(QuietHandler, directory=str(dist))
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        url = f"http://127.0.0.1:{server.server_address[1]}/demo.html"
        done = subprocess.run(["node", str(REPO_ROOT / "core" / "wasm" / "demo-check.js"), url],
                              capture_output=True, text=True, timeout=300, cwd=REPO_ROOT,
                              check=False)
    finally:
        server.shutdown()
        server.server_close()
    if done.returncode != 0 and "Executable doesn't exist" in done.stderr:
        pytest.skip("Playwright's Chromium is not installed")
    assert done.returncode == 0, done.stderr
    got = json.loads(done.stdout)
    # The page searches the start position at 20,000 nodes with the baseline and the network.
    start = "fen rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
    want = native_results(native, BASELINE, dist / "eval_net.cbni", [start], 20_000)[0]
    assert (f"bestmove {got['bestmove']}", got["info"]) == want
    assert got["nodes"] == 20_000 and got["pv"] == [got["bestmove"]]


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    extensions_map: ClassVar[dict[str, str]] = {**http.server.SimpleHTTPRequestHandler.extensions_map, ".wasm": "application/wasm",
                      ".js": "text/javascript"}

    def log_message(self, *args) -> None:  # keep the test output clean
        pass


# ------------------------------------------------------------------------------------------- speed

def speed(nodes: int, rounds: int) -> None:
    """Nodes per second, native against WebAssembly in Node, baseline options with the network.

    Both search the first 15 golden positions at ``nodes`` each; the native time is measured around
    each ``go`` round trip of a warm process, the WebAssembly time around each call in Node.
    """
    import tempfile

    reason = missing_tool()
    if reason:
        sys.exit(reason)
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)
        native, dist = build(work)
        net = dist / "eval_net.cbni"
        cases = positions()[:15]
        for r in range(rounds):
            proc = subprocess.Popen([str(native)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
            assert proc.stdin and proc.stdout
            for n, v in [*BASELINE, ("EvalFile", str(net))]:
                proc.stdin.write(f"setoption name {n} value {v}\n")
            proc.stdin.write("isready\n")
            proc.stdin.flush()
            while proc.stdout.readline().strip() != "readyok":
                pass
            total, seconds = 0, 0.0
            for case in cases:
                begin = time.perf_counter()
                proc.stdin.write(f"position {case}\ngo nodes {nodes}\n")
                proc.stdin.flush()
                while True:
                    line = proc.stdout.readline()
                    if line.startswith("info depth"):
                        total += int(line.split(" nodes ")[1].split()[0])
                    if line.startswith("bestmove"):
                        break
                seconds += time.perf_counter() - begin
            proc.stdin.write("quit\n")
            proc.stdin.flush()
            proc.wait()
            _, summary = wasm_run(dist, BASELINE, net, cases, nodes, work)
            native_nps = total / seconds
            wasm_nps = summary["total_nodes"] / summary["seconds"]
            print(f"round {r + 1}: native {native_nps:,.0f} nps, wasm (node) {wasm_nps:,.0f} nps, "
                  f"ratio {wasm_nps / native_nps:.2f}")
        for name in ("chessbot-core.wasm", "chessbot-core.js", "eval_net.cbni"):
            print(f"{name}: {(dist / name).stat().st_size:,} bytes")


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--speed", action="store_true", help="print nodes per second, native against wasm")
    parser.add_argument("--nodes", type=int, default=200_000)
    parser.add_argument("--rounds", type=int, default=3)
    args = parser.parse_args()
    if args.speed:
        speed(args.nodes, args.rounds)
    else:
        parser.print_help()
