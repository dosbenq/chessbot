"""The compiled core with the network and selective search wired in is the Python engine (issue #93).

``scripts/run_core_wired.py`` holds the seeded cases and the full proofs (1,900+ searches, 100,000
positions, the byte comparison with the engine on ``main``, sanitizers, the speed table).  These tests
run a seeded sample of every category, so a one-sided change to either engine shows up here.  Everything
that needs the compiled engine skips when no C++ compiler is available.
"""

from __future__ import annotations

import ast
import os
import re
import subprocess
import sys
from pathlib import Path

import chess
import numpy as np
import pytest

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT))

from chessbot.engine.search import MATE_BOUND, Searcher  # noqa: E402
from chessbot.nn.core_reference import (  # noqa: E402
    STATIC_SCORE_LIMIT,
    CoreNetworkEvaluator,
    clamp_static,
    round_centipawns,
)
from scripts import export_net_for_core as export  # noqa: E402
from scripts import run_core_wired as wired  # noqa: E402
from tests.test_core_nnue import build_check, run_tool, seeded_positions  # noqa: E402

SAMPLE_SCALE = 0.025  # about 50 searches over every category and both modes


def _need_compiler() -> None:
    if wired.compiler() is None:
        pytest.skip(f"C++ compiler {os.environ.get('CXX') or 'c++'!r} is unavailable (set CXX to select one)")


@pytest.fixture(scope="session")
def work(tmp_path_factory):
    _need_compiler()
    return tmp_path_factory.mktemp("wired")


@pytest.fixture(scope="session")
def nets(work):
    return wired.make_nets(work / "nets")


@pytest.fixture(scope="session")
def core(work):
    return wired.build_core(work / "chessbot-core")


@pytest.fixture(scope="session")
def checked_core(work):
    return wired.build_core(work / "chessbot-core-check", "-DCORE_CHECK_EVAL_STATE")


def _session(binary: Path, commands: list[str], timeout: int = 300) -> list[str]:
    done = subprocess.run([str(binary)], input="\n".join([*commands, "quit", ""]), capture_output=True, text=True,
                          timeout=timeout)
    assert done.returncode == 0, done.stderr
    return done.stdout.splitlines()


def _one(binary: Path, nets, net: str, selective: bool, fen: str, depth: int = 0, nodes: int = 0,
         moves: tuple[str, ...] = ()) -> list:
    case = wired._case("test", selective, fen, list(moves), depth, nodes, net)
    return wired.uci_results(binary, [case], nets)[0][0]


# ---------------------------------------------------------------- the reference arithmetic

def test_reference_rounding_and_clamp():
    assert [round_centipawns(v) for v in (0.5, 1.5, 2.5, -0.5, -1.5, 0.49999999)] == [0, 2, 2, 0, -2, 0]
    assert round_centipawns(1e300) == 2**30 and round_centipawns(-1e300) == -(2**30) and round_centipawns(float("nan")) == 0
    assert STATIC_SCORE_LIMIT == MATE_BOUND - 1
    assert [clamp_static(v) for v in (0, 29_871, 29_872, 30_000, 10**9, -29_871, -29_872, -10**9)] == [
        0, 29_871, 29_871, 29_871, 29_871, -29_871, -29_871, -29_871]


def test_clamp_constant_is_the_same_in_the_core_and_inside_the_mate_band():
    header = (REPO_ROOT / "core" / "search.hpp").read_text()
    assert int(re.search(r"max_static_score = ([\d']+);", header).group(1).replace("'", "")) == STATIC_SCORE_LIMIT
    # main.cpp prints a score as a mate above 29,872, the search treats it as a mate above MATE_BOUND
    main = (REPO_ROOT / "core" / "main.cpp").read_text()
    assert "result.score > 29872" in main and MATE_BOUND == 29_872


def test_reference_imports_nothing_from_the_train_group():
    source = (REPO_ROOT / "chessbot" / "nn" / "core_reference.py").read_text()
    imported = {n.split(".")[0] for node in ast.walk(ast.parse(source)) if isinstance(node, ast.Import | ast.ImportFrom)
                for n in ([a.name for a in node.names] if isinstance(node, ast.Import) else [node.module or ""])}
    assert not imported & {"torch", "torchvision", "tensorboard", "sklearn", "scipy", "pandas"}, imported
    done = subprocess.run([sys.executable, "-c",
                           "import sys, chessbot.nn.core_reference; sys.exit('torch' in sys.modules)"],
                          cwd=REPO_ROOT, capture_output=True, timeout=120)
    assert done.returncode == 0


def test_reference_refuses_what_the_core_loader_refuses(tmp_path):
    arrays = {"ft_weight": np.zeros((768, 64), "<f4"), "ft_bias": np.full(64, 2.0, "<f4"),
              "out_weight": np.full(128, 1e5, "<f4"), "out_bias": np.zeros(1, "<f4")}
    path = tmp_path / "big.npz"
    np.savez(path, **arrays)
    with pytest.raises(ValueError, match="output layer too large"):
        CoreNetworkEvaluator(path)(chess.Board())
    arrays.update(out_weight=np.zeros(128, "<f4"), ft_weight=np.full((768, 64), 65.0, "<f4"))
    np.savez(path, **arrays)
    with pytest.raises(ValueError, match="exceeds"):
        CoreNetworkEvaluator(path)(chess.Board())


@pytest.mark.parametrize("name", ["shipped", "wide", "hidden128", "saturated"])
def test_reference_equals_the_core_bit_for_bit(work, nets, name):
    """Every network, 1,500 positions each (the shipped one has 100,000 in test_core_nnue and in the report)."""
    tool = work / "nnue_check"
    if not tool.exists():
        build = build_check(tool)
        assert build.returncode == 0, build.stdout + build.stderr
    boards = list(seeded_positions(1500, seed=31))
    done = run_tool(tool, nets[name].bin, "eval", [b.fen() for b in boards])
    assert done.returncode == 0, done.stderr
    reference = CoreNetworkEvaluator(nets[name].npz)
    beyond = 0
    for board, row in zip(boards, done.stdout.splitlines(), strict=True):
        cp, value = int(row.split()[0]), float(row.split()[1])
        assert reference.evaluate_float(board) == value
        assert reference.evaluate(board) == cp
        assert reference(board) == max(-STATIC_SCORE_LIMIT, min(STATIC_SCORE_LIMIT, cp))
        beyond += abs(cp) > STATIC_SCORE_LIMIT
    if name in ("wide", "saturated"):
        assert beyond >= 100, f"{name}: only {beyond} of 1500 values pass the clamp"
    if name == "shipped":
        assert beyond == 0


# ---------------------------------------------------------------- the same engine

@pytest.mark.parametrize("category", wired.CATEGORIES)
def test_compiled_engine_equals_python_engine_with_the_network(core, checked_core, nets, category):
    cases = [c for c in wired.generate(scale=SAMPLE_SCALE) if c["category"] == category]
    assert {c["selective"] for c in cases} == {True, False}
    report = wired.parity(core, nets, cases, workers=1, checked=checked_core)
    assert report["mismatches"] == 0, report["first_mismatches"]
    assert report["mate_scores_compared_at_ply_resolution"]["raw_mismatches"] == 0


def test_sample_covers_the_hard_cases(core, checked_core, nets):
    cases = wired.generate(scale=SAMPLE_SCALE)
    report = wired.parity(core, nets, cases, workers=1, checked=checked_core)
    assert report["mate_scores_compared_at_ply_resolution"]["raw_mismatches"] == 0
    rows = [row for per_mode in report["by_category"].values() for row in per_mode.values()]
    assert sum(r["stopped_by_node_budget"] for r in rows) >= 8, "searches that stop in the middle of an iteration"
    assert sum(r["root_in_check"] for r in rows) >= 6, "roots in check"
    assert sum(r["mate_scores"] for r in rows) >= 3, "mate scores"
    assert sum(r["null_move_cutoffs"] for r in rows) >= 2 and sum(r["lmr_researches"] for r in rows) >= 2
    assert len(cases) >= 40


def test_default_search_options_are_classic_and_full_width(core, nets):
    """No EvalFile, Selective off: the answers of the engine are those of the classic search."""
    fen = "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1"
    classic = Searcher().search(chess.Board(fen), depth=3)
    assert _one(core, nets, "", False, fen, depth=3) == [classic.move.uci(), classic.score, classic.depth, classic.nodes]


def test_default_engine_equals_the_engine_on_main_byte_for_byte(core, work):
    probe = subprocess.run(["git", "cat-file", "-e", f"{wired.BASELINE_COMMIT}^{{commit}}"], cwd=REPO_ROOT,
                           capture_output=True)
    if probe.returncode != 0:
        pytest.skip("the commit of main this change was built on is not in this clone")
    reference = wired.build_baseline(work / f"core-{wired.BASELINE_COMMIT}")
    report = wired.baseline(core, reference, searches=120)
    assert report["stdout_identical"] and report["stderr_identical"], report.get("first_difference")
    assert report["searches"] >= 100 and report["exit_status"] == [0, 0]


# ---------------------------------------------------------------- options

def test_uci_lists_the_new_options(core):
    lines = _session(core, ["uci"])
    assert "option name Selective type check default false" in lines
    assert "option name EvalFile type string default <empty>" in lines
    assert lines[-1] == "uciok"


def test_options_through_a_uci_library(core, nets):
    import chess.engine

    with chess.engine.SimpleEngine.popen_uci(str(core), timeout=60) as engine:
        assert engine.options["Selective"].type == "check" and engine.options["EvalFile"].type == "string"
        engine.configure({"EvalFile": str(nets["shipped"].bin), "Selective": True})
        board = chess.Board()
        result = engine.play(board, chess.engine.Limit(nodes=3000), info=chess.engine.INFO_ALL)
        assert result.info["nodes"] >= 3000 or result.info["nodes"] > 0
        assert result.move in board.legal_moves


def test_eval_file_selects_the_network_and_empty_returns_to_classic(core, nets):
    fen = chess.STARTING_FEN
    classic = _one(core, nets, "", False, fen, depth=3)
    network = _one(core, nets, "shipped", False, fen, depth=3)
    assert network != classic
    lines = _session(core, [
        f"setoption name EvalFile value {nets['shipped'].bin}", "position startpos", "go depth 3",
        "setoption name EvalFile", "go depth 3",
        f"setoption name EvalFile value {nets['shipped'].bin}", "go depth 3",
        "setoption name EvalFile value <empty>", "go depth 3",
    ])
    infos = [line.split() for line in lines if line.startswith("info depth")]
    assert [int(i[i.index("nodes") + 1]) for i in infos] == [network[3], classic[3], network[3], classic[3]]


def test_bad_file_is_refused_and_the_previous_evaluator_stays(core, nets, tmp_path):
    good = nets["shipped"].bin
    broken = bytearray(good.read_bytes())
    broken[1000] ^= 1
    (tmp_path / "broken.bin").write_bytes(bytes(broken))
    (tmp_path / "short.bin").write_bytes(good.read_bytes()[:30])
    lines = _session(core, [
        f"setoption name EvalFile value {good}", "position startpos", "go depth 3",
        f"setoption name EvalFile value {tmp_path / 'broken.bin'}", "go depth 3",
        f"setoption name EvalFile value {tmp_path / 'short.bin'}", "go depth 3",
        f"setoption name EvalFile value {tmp_path / 'missing.bin'}", "go depth 3",
        "setoption name Selective value maybe", "go depth 3",
    ])
    errors = [line for line in lines if line.startswith("info string error")]
    assert len(errors) == 4 and "checksum" in errors[0] and "truncated" in errors[1] and "cannot open" in errors[2]
    assert "needs true or false" in errors[3]
    infos = [line for line in lines if line.startswith("info depth")]
    assert len(infos) == 5 and len(set(infos)) == 1  # the network of the first line answered every search


def test_weights_are_read_when_the_option_is_set_not_during_a_search(core, nets, tmp_path):
    copy = tmp_path / "net.bin"
    copy.write_bytes(nets["shipped"].bin.read_bytes())
    expected = _one(core, nets, "shipped", False, chess.STARTING_FEN, depth=3)
    process = subprocess.Popen([str(core)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    process.stdin.write(f"setoption name EvalFile value {copy}\nisready\n")
    process.stdin.flush()
    assert process.stdout.readline().strip() == "readyok"
    copy.unlink()  # the file is gone before the search starts
    process.stdin.write("position startpos\ngo depth 3\nquit\n")
    process.stdin.flush()
    out = process.communicate(timeout=60)[0]
    assert f"nodes {expected[3]}" in out and "error" not in out


def test_selective_changes_the_search_and_toggles_back(core, nets):
    fen = "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1"
    off, on = _one(core, nets, "", False, fen, depth=4), _one(core, nets, "", True, fen, depth=4)
    assert off != on
    lines = _session(core, [f"position fen {fen}", "setoption name Selective value true", "go depth 4",
                            "setoption name Selective value false", "go depth 4"])
    infos = [line.split() for line in lines if line.startswith("info depth")]
    assert [int(i[i.index("nodes") + 1]) for i in infos] == [on[3], off[3]]


def test_a_saturated_network_never_reports_a_mate(core, nets):
    """Raw output 36,000 cp everywhere; the search sees exactly the clamp and prints a centipawn score."""
    lines = _session(core, [f"setoption name EvalFile value {nets['saturated'].bin}", "position startpos",
                            "go depth 1", "go depth 3"])
    infos = [line for line in lines if line.startswith("info depth")]
    assert len(infos) == 2 and all(" score cp " in line for line in infos), infos
    words = infos[0].split()
    assert abs(int(words[words.index("cp") + 1])) == STATIC_SCORE_LIMIT  # the opponent's static value, negated


def test_timed_search_measures_the_speed_again_when_the_evaluator_changes(core, nets):
    """The speed estimate comes from the evaluator and options in force when the first timed search runs."""
    lines = _session(core, [
        "position startpos", "go movetime 20", "go movetime 20",
        f"setoption name EvalFile value {nets['shipped'].bin}", "go movetime 20",
        "setoption name Selective value true", "go movetime 20", "go movetime 20",
        "setoption name EvalFile", "go movetime 20",
    ], timeout=600)
    benchmarks = [i for i, line in enumerate(lines) if line.startswith("info string benchmark")]
    searches = [i for i, line in enumerate(lines) if line.startswith("info depth")]
    # one measurement before the first search, then again before the first search after each change
    assert len(searches) == 6 and len(benchmarks) == 4
    assert [sum(b < s for b in benchmarks) for s in searches] == [1, 1, 2, 3, 3, 4]


# ---------------------------------------------------------------- assertion mode

def test_assertion_mode_compares_every_node_and_changes_no_answer(core, checked_core, nets):
    cases = [c for c in wired.generate(scale=SAMPLE_SCALE) if c["net"]][:40]
    plain, _, _ = wired.uci_results(core, cases, nets)
    done = subprocess.run([str(checked_core)], input="\n".join([*wired.uci_script(cases, nets), "quit", ""]),
                          capture_output=True, text=True, timeout=600)
    assert done.returncode == 0 and done.stderr == ""
    checks = sum(int(line.split()[-1]) for line in done.stdout.splitlines() if line.startswith("info string state checks"))
    rows, _ = wired.parse_uci("\n".join(line for line in done.stdout.splitlines() if not line.startswith("info string state")))
    assert rows == plain
    assert checks >= sum(r[3] for r in rows) > 1000  # every node, a horizon node twice


def test_assertion_mode_catches_a_wrong_accumulator(work, nets):
    """A build that drops the piece changes of captures must be stopped by the check (it has teeth)."""
    broken = wired.build_core(work / "chessbot-core-broken", "-DCORE_CHECK_EVAL_STATE -DCORE_TEST_DROP_CAPTURE_CHANGES")
    fen = "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1"
    script = [f"setoption name EvalFile value {nets['shipped'].bin}", f"position fen {fen}", "go depth 3", "quit"]
    done = subprocess.run([str(broken)], input="\n".join(script) + "\n", capture_output=True, text=True, timeout=120)
    assert done.returncode != 0 and "differs from a full refresh" in done.stderr


# ---------------------------------------------------------------- sources

def test_no_clock_in_the_search_or_the_evaluation():
    code = lambda text: re.sub(r"//[^\n]*", "", text)  # noqa: E731
    for name in ("search.cpp", "search.hpp", "nnue.cpp", "nnue.hpp", "evaluate.cpp"):
        text = code((REPO_ROOT / "core" / name).read_text())
        for forbidden in ("chrono", "<ctime>", "time(", "clock(", "steady_clock", "rand(", "random", "getenv"):
            assert forbidden not in text, (name, forbidden)
    main = (REPO_ROOT / "core" / "main.cpp").read_text()
    adapter = code(main[main.index("// --------------------------------------------------------------- the network"):
                        main.index("// ---------------------------------------------------------------- options")])
    for forbidden in ("Steady", "chrono", "time(", "clock("):
        assert forbidden not in adapter, forbidden


def test_build_script_passes_the_fp_contract_flag():
    build = (REPO_ROOT / "core" / "build.sh").read_text()
    assert "-ffp-contract=off" in build
    tools = (REPO_ROOT / "core" / "tools" / "build_nnue_check.sh").read_text()
    assert "-ffp-contract=off" in tools


def test_the_two_evaluators_have_two_names():
    nnue = (REPO_ROOT / "core" / "nnue.hpp").read_text()
    assert "class AccumulatorStack" in nnue and "class Evaluator" not in nnue
    assert "class Evaluator" in (REPO_ROOT / "core" / "search.hpp").read_text()


def test_clean_under_address_and_undefined_behaviour_sanitizers(work, nets):
    try:
        binary = wired.build_core(work / "chessbot-core-asan", wired.SANITIZE + " -DCORE_CHECK_EVAL_STATE")
    except RuntimeError:
        pytest.skip("this compiler cannot build with -fsanitize=address,undefined")
    cases = [c for c in wired.generate(scale=SAMPLE_SCALE) if c["net"]][:30]
    done = subprocess.run([str(binary)], input="\n".join([*wired.uci_script(cases, nets), "quit", ""]),
                          capture_output=True, text=True, timeout=1800)
    assert done.returncode == 0 and done.stderr == "", done.stderr[-2000:]
    rows, _ = wired.parse_uci(done.stdout)
    assert len(rows) == len(cases)


# ---------------------------------------------------------------- the review of #87: the mate clamp on a null-move cutoff

# Found by running the selective search over about 30,000 seeded positions in a build that printed a
# marker at the branch `return score > mate_bound ? beta : score` of the null-move step (classic
# evaluator, so these positions are independent of the network).  In each, the pass is answered by a
# forced mate for the side that passed, i.e. the reduced search returns a mate score above beta.
NULL_MATE_CLAMP = [
    ("8/2r4k/8/3P4/8/8/5K1p/8 w - - 0 1", 8, 150_000),
    ("8/7k/3R4/4K3/5R2/8/8/8 b - - 0 1", 7, 60_000),
    ("8/4R3/8/4R3/5K2/8/7k/8 b - - 0 1", 7, 150_000),
]


class _NullStepProbe(Searcher):
    """Counts the null-move searches that come back with a mate against the side that passed."""

    hits = 0

    def _search(self, depth, alpha, beta, ply, allow_null=True):
        result = super()._search(depth, alpha, beta, ply, allow_null)
        if not allow_null and result < -MATE_BOUND:  # only the null-move step passes allow_null=False
            self.hits += 1
        return result


@pytest.mark.parametrize(("fen", "depth", "nodes"), NULL_MATE_CLAMP)
def test_mate_found_after_a_pass_reaches_the_clamp_and_both_engines_agree(core, nets, fen, depth, nodes):
    """The review of #87: a null-move cutoff whose score is a mate must be reported as beta, not as a mate.

    The Python search reaches the branch in each position (``hits``); the compiled search visits exactly the
    same nodes with the same result, so it takes the branch too.  Removing the clamp from either search does
    not change the answer in these positions (checked over every position found), so this pins the branch, the
    node counts around it and the score, not a unique outcome.
    """
    probe = _NullStepProbe(selective=True)
    result = probe.search(chess.Board(fen), depth=depth, nodes=nodes)
    assert probe.hits >= 1 and probe.null_cutoffs >= 1
    assert _one(core, nets, "", True, fen, depth=depth, nodes=nodes) == [
        result.move.uci(), result.score, result.depth, result.nodes]
