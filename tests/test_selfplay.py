"""The self-play generator (``core/tools/selfplay.cpp``, ``scripts/run_selfplay.py``), issue #103.

What is proved here, each by its own test:

* every game of a seeded set of 2,000 replays move for move in python-chess as legal, ends where
  python-chess says it ends with the same result, and every stored row equals ``features.encode``
  of the replayed position (``test_two_thousand_games_replay_in_python_chess``);
* the stored score, depth, node count and best move of a position equal what the real engine binary
  returns over UCI for that position, with the same history, at that budget (classic, exact network
  and integer network evaluators, selective on and off, ``test_stored_search_equals_the_uci_engine``);
* the same seed gives byte-identical shards for 1 and for several processes, whatever order they finish
  in; an interrupted run (killed) and a run extended later resume without losing or repeating a game;
* counts reconcile; every filter flag does what it says; adjudication ends games where it should;
* the tool is clean under the address and undefined-behaviour sanitizers.

All of it compiles private binaries and skips cleanly when no C++ compiler is available.  The same
module writes the summaries in ``results/selfplay-v1/``::

    uv run python tests/test_selfplay.py --work SCRATCH_DIR --out results/selfplay-v1
"""

from __future__ import annotations

import argparse
import json
import os
import signal
import subprocess
import sys
import time
from pathlib import Path

import chess
import numpy as np
import pytest

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT))

from scripts import run_core_wired as wired  # noqa: E402
from scripts import run_selfplay as sp  # noqa: E402

SANITIZE_FLAGS = "-O1 -g -fsanitize=address,undefined -fno-sanitize-recover=all"
MATE_BAND = 30_000 - 128


def _need_compiler() -> None:
    if sp.compiler() is None:
        pytest.skip(f"C++ compiler {os.environ.get('CXX') or 'c++'!r} is unavailable (set CXX to select one)")


@pytest.fixture(scope="session")
def work(tmp_path_factory):
    _need_compiler()
    return tmp_path_factory.mktemp("selfplay")


@pytest.fixture(scope="session")
def tool(work):
    return sp.build_tool(work / "bin" / "selfplay")


@pytest.fixture(scope="session")
def engine(work):
    return wired.build_core(work / "bin" / "chessbot-core")


def make_test_nets(directory: Path) -> dict:
    """The shipped and synthetic exact networks, and the shipped network in the integer format ("CBNI")."""
    made = wired.make_nets(directory)
    integer = directory / "shipped-int.bin"
    done = subprocess.run([sys.executable, str(REPO_ROOT / "scripts" / "export_net_for_core.py"), str(integer), "--format", "int"],
                          capture_output=True, text=True, cwd=REPO_ROOT)
    assert done.returncode == 0, done.stderr
    assert integer.read_bytes()[:4] == b"CBNI"
    made["integer"] = wired.Net("integer", made["shipped"].npz, integer)
    return made


@pytest.fixture(scope="session")
def nets(work):
    return make_test_nets(work / "nets")


def cfg_of(**over) -> dict:
    cfg = {**sp.DEFAULTS, "eval_sha256": None}
    cfg.update(over)
    return cfg


def play(binary: Path, first: int, games: int, eval_file=None, **over) -> list[dict]:
    """Run the tool directly and parse its stream."""
    out, _ = sp.run_tool(binary, sp.tool_args(cfg_of(**over), first, games, eval_file))
    return sp.parse_stream(out)


def uci_move(code: int) -> str:
    return chess.Move(code & 63, (code >> 6) & 63, ((code >> 12) & 7) or None).uci()


def run_driver(binary: Path, out: Path, shards: int, workers: int, **over) -> None:
    argv = ["run", "--out", str(out), "--shards", str(shards), "--workers", str(workers), "--tool", str(binary)]
    for key, value in over.items():
        flag = "--" + key.replace("_", "-")
        argv += [flag] if value is True else [flag, str(value)]
    assert sp.main(argv) == 0


# ---------------------------------------------------------------- legality, features, results


def test_two_thousand_games_replay_in_python_chess(tool, work):
    out = work / "replay"
    run_driver(tool, out, shards=8, workers=3, games_per_shard=250, nodes=100, seed=2024)
    report = sp.summarize(out)
    assert report["games"] == 2000 and report["reconciles"]
    # The sample is not accidentally easy: natural endings of several kinds, long and short games.
    ends = report["games_by_termination"]
    assert ends["checkmate"] > 200 and sum(ends.values()) == 2000
    assert report["games_by_result"]["draws"] > 0 and report["games_by_result"]["white_wins"] > 0
    rep = sp.Replay()
    for path in sorted(out.glob("s*.npz")):
        cfg, _ = sp.read_shard_meta(path)
        with np.load(path) as z:
            offs = np.concatenate([[0], np.cumsum(z["game_plies"], dtype=np.int64)])
            for i, game in enumerate(z["game_ids"]):
                sel = np.nonzero(z["game"] == game)[0]
                rows = np.zeros(len(sel), sp.ROW_DTYPE)
                rows["ply"], rows["score"], rows["move"] = z["ply"][sel], z["score"][sel], z["move"][sel]
                rows["x"] = z["x"][sel].reshape(-1, 64)
                sp.replay_game(rep, int(game), int(z["game_result"][i]), int(z["game_termination"][i]),
                               z["game_moves"][offs[i]:offs[i + 1]], rows, z["game_drops"][i], cfg)
    assert rep.failures == []
    assert rep.games == 2000 and rep.moves == report["positions_played"] and rep.rows == report["kept"]
    test_two_thousand_games_replay_in_python_chess.summary = {
        "games_replayed": rep.games, "moves_replayed": rep.moves, "rows_checked_against_features_encode": rep.rows,
        "games_by_termination": ends, "games_by_result": report["games_by_result"]}


def test_replay_with_every_flag_on_and_adjudication(tool, work):
    """Keeping every filtered class puts random plies, checks, captures and mates into the rows; the replay
    still agrees, and adjudicated games are the only ones python-chess does not call over."""
    games = play(tool, 0, 150, nodes=100, seed=9, keep_random=True, keep_in_check=True, keep_captures=True,
                 keep_mate=True, win_cp=300, win_count=4, draw_cp=10, draw_count=12, draw_min_ply=30)
    cfg = cfg_of(nodes=100, seed=9, keep_random=True, keep_in_check=True, keep_captures=True, keep_mate=True)
    rep = sp.verify_games(games, cfg)
    assert rep.failures == []
    ends = [g["termination"] for g in games]
    assert 5 in ends and 6 in ends, "both adjudications should fire in 150 games"
    for g in games:
        assert len(g["rows"]) == g["plies"] and g["drops"] == (0, 0, 0, 0)  # every position kept
        if g["termination"] == 5:  # win adjudication: the winner's score was >= 300 for the last 4 positions
            rows = g["rows"][-4:]
            sign = 1 if g["result"] == 2 else -1
            white_scores = [int(r["score"]) * (1 if r["ply"] % 2 == 0 else -1) for r in rows]
            assert g["result"] != 1 and all(sign * s >= 300 for s in white_scores), (g["game"], white_scores)
        if g["termination"] == 6:  # draw adjudication: |score| <= 10 for the last 12 positions, all past ply 30
            rows = g["rows"][-12:]
            assert g["result"] == 1 and all(abs(int(r["score"])) <= 10 and r["ply"] >= 30 for r in rows)


# ---------------------------------------------------------------- the stored search is the engine's


def uci_answers(engine: Path, setup: list[str], searches: list[tuple[list[str], int]]) -> list[dict]:
    """One engine process answering many ``position startpos moves ...`` + ``go nodes N`` pairs."""
    script = list(setup)
    for moves, nodes in searches:
        script += [f"position startpos moves {' '.join(moves)}".rstrip(), f"go nodes {nodes}"]
    done = subprocess.run([str(engine)], input="\n".join([*script, "quit", ""]), capture_output=True, text=True, timeout=600)
    assert done.returncode == 0, done.stderr
    infos = [line.split() for line in done.stdout.splitlines() if line.startswith("info depth")]
    bests = [line.split()[1] for line in done.stdout.splitlines() if line.startswith("bestmove")]
    assert len(infos) == len(bests) == len(searches), done.stdout[-500:]
    answers = []
    for info, best in zip(infos, bests):
        kind, value = info[info.index("score") + 1], int(info[info.index("score") + 2])
        answers.append({"kind": kind, "value": value, "depth": int(info[info.index("depth") + 1]),
                        "nodes": int(info[info.index("nodes") + 1]), "best": best})
    return answers


def same_score(stored: int, answer: dict) -> bool:
    if abs(stored) > MATE_BAND:  # the engine prints a forced mate in moves, not the raw score
        n = (30_000 - abs(stored) + 1) // 2
        return answer["kind"] == "mate" and answer["value"] == (n if stored > 0 else -n)
    return answer["kind"] == "cp" and answer["value"] == stored


def uci_equality(tool: Path, engine: Path, games: int, nodes: int, stride: int, selective: bool = True,
                 net=None, seed: int = 5) -> dict:
    parsed = play(tool, 0, games, eval_file=str(net.bin) if net else None, nodes=nodes, seed=seed, selective=int(selective),
                  keep_random=True, keep_in_check=True, keep_captures=True, keep_mate=True)
    searches, stored = [], []
    for g in parsed:
        moves = [uci_move(int(m)) for m in g["moves"]]
        for row in g["rows"][::stride]:
            searches.append((moves[: int(row["ply"])], nodes))
            stored.append(row)
    setup = [f"setoption name Selective value {'true' if selective else 'false'}"]
    if net:
        setup.append(f"setoption name EvalFile value {net.bin}")
    answers = uci_answers(engine, setup, searches)
    bad = []
    for (moves, _), row, answer in zip(searches, stored, answers):
        same = (same_score(int(row["score"]), answer) and answer["depth"] == int(row["depth"])
                and answer["nodes"] == int(row["nodes"]) and answer["best"] == uci_move(int(row["move"])))
        if not same:
            bad.append({"ply": int(row["ply"]), "stored": [int(row["score"]), int(row["depth"]), int(row["nodes"])], "engine": answer})
    return {"searches": len(searches), "mismatches": len(bad), "first": bad[:3],
            "mate_scores": int(sum(abs(int(r["score"])) > MATE_BAND for r in stored))}


@pytest.mark.parametrize("label,selective,net_name", [("classic", True, None), ("classic-selective-off", False, None),
                                                      ("network-shipped", True, "shipped"), ("network-clamped", True, "wide"),
                                                      ("network-integer", True, "integer"),
                                                      ("network-integer-selective-off", False, "integer")])
def test_stored_search_equals_the_uci_engine(tool, engine, nets, label, selective, net_name):
    nodes = 1500 if net_name is None else 600
    result = uci_equality(tool, engine, games=12, nodes=nodes, stride=7, selective=selective,
                          net=nets[net_name] if net_name else None)
    assert result["searches"] >= 80
    assert result["mismatches"] == 0, result["first"]


def test_the_uci_comparison_would_notice_a_different_history(tool, engine):
    """Negative control: a search that does not know the game's history differs somewhere, so the
    equality above is a test of the history handling too."""
    parsed = play(tool, 0, 40, nodes=1500, seed=5, keep_random=True, keep_in_check=True, keep_captures=True, keep_mate=True)
    differing = 0
    for g in parsed:
        moves = [uci_move(int(m)) for m in g["moves"]]
        for row in g["rows"]:
            ply = int(row["ply"])
            if ply < 30 or ply % 5:
                continue
            board = chess.Board()
            for m in moves[:ply]:
                board.push_uci(m)
            if board.halfmove_clock < 6:
                continue
            fresh = subprocess.run([str(engine)], input=f"position fen {board.fen()}\ngo nodes 1500\nquit\n",
                                   capture_output=True, text=True, timeout=60).stdout.split()
            nodes_seen = int(fresh[fresh.index("nodes") + 1])
            differing += nodes_seen != int(row["nodes"]) or fresh[fresh.index("score") + 2] != str(int(row["score"]))
        if differing:
            break
    assert differing > 0


# ---------------------------------------------------------------- determinism and resuming


def files_of(out: Path) -> dict[str, bytes]:
    return {p.name: p.read_bytes() for p in sorted(out.glob("s*.npz"))}


def test_same_seed_byte_identical_for_one_and_several_processes(tool, work):
    one, many, other = work / "det1", work / "det3", work / "det_seed"
    run_driver(tool, one, shards=6, workers=1, games_per_shard=20, nodes=300, seed=77)
    run_driver(tool, many, shards=6, workers=3, games_per_shard=20, nodes=300, seed=77)
    run_driver(tool, other, shards=6, workers=2, games_per_shard=20, nodes=300, seed=78)
    a, b, c = files_of(one), files_of(many), files_of(other)
    assert len(a) == 6 and a == b
    assert a != c, "a different seed must give different games"
    # A block of games is the same whoever plays it, in whichever run.
    whole = play(tool, 0, 30, nodes=300, seed=77)
    tail = play(tool, 10, 20, nodes=300, seed=77)
    assert [(g["game"], g["moves"].tobytes(), g["rows"].tobytes()) for g in whole[10:]] == \
           [(g["game"], g["moves"].tobytes(), g["rows"].tobytes()) for g in tail]


def test_resume_after_a_kill_and_extension(tool, work):
    full, killed = work / "res_full", work / "res_killed"
    run_driver(tool, full, shards=10, workers=2, games_per_shard=30, nodes=400, seed=5)
    argv = [sys.executable, str(REPO_ROOT / "scripts" / "run_selfplay.py"), "run", "--out", str(killed), "--shards", "10",
            "--games-per-shard", "30", "--nodes", "400", "--seed", "5", "--workers", "2", "--tool", str(tool)]
    proc = subprocess.Popen(argv, cwd=REPO_ROOT, stderr=subprocess.DEVNULL, start_new_session=True)
    deadline = time.monotonic() + 120
    while time.monotonic() < deadline and len(list(killed.glob("s*.npz"))) < 2:
        time.sleep(0.05)
    os.killpg(proc.pid, signal.SIGKILL)  # the driver and its generator processes, mid-write
    proc.wait()
    survivors = files_of(killed)
    assert len(survivors) >= 2
    # What survived is complete and correct; what was half-written is only a .tmp file.
    full_files = files_of(full)
    for name, data in survivors.items():
        assert data == full_files[name]
    run_driver(tool, killed, shards=10, workers=3, games_per_shard=30, nodes=400, seed=5)
    resumed = files_of(killed)
    assert resumed == full_files
    assert not list(killed.glob("*.tmp"))
    ids = np.concatenate([np.load(p)["game_ids"] for p in sorted(killed.glob("s*.npz"))])
    assert ids.tolist() == list(range(300)), "every game exactly once, in order"
    # Extending a finished run adds shards and leaves the existing ones untouched.
    before = {p.name: p.stat().st_mtime_ns for p in killed.glob("s*.npz")}
    run_driver(tool, killed, shards=12, workers=2, games_per_shard=30, nodes=400, seed=5)
    assert {p.name: p.stat().st_mtime_ns for p in killed.glob("s*.npz") if p.name in before} == before
    assert len(files_of(killed)) == 12
    run_driver(tool, work / "res_twelve", shards=12, workers=1, games_per_shard=30, nodes=400, seed=5)
    assert files_of(killed) == files_of(work / "res_twelve")
    # A shard written with other flags is refused, not mixed in.
    with pytest.raises(SystemExit):
        run_driver(tool, killed, shards=12, workers=1, games_per_shard=30, nodes=401, seed=5)


# ---------------------------------------------------------------- counts and filters


def totals(games: list[dict]) -> dict:
    return {"plies": sum(g["plies"] for g in games), "kept": sum(len(g["rows"]) for g in games),
            **{n: sum(g["drops"][i] for g in games) for i, n in enumerate(("random", "check", "capture", "mate"))}}


def test_counts_reconcile_and_each_flag_moves_its_own_count(tool):
    base = totals(play(tool, 0, 80, nodes=300, seed=3))
    assert base["plies"] == base["kept"] + base["random"] + base["check"] + base["capture"] + base["mate"]
    assert base["random"] == 80 * 8 and base["check"] > 0 and base["capture"] > 0 and base["mate"] > 0
    for flag, own in (("keep_random", "random"), ("keep_in_check", "check"), ("keep_captures", "capture"), ("keep_mate", "mate")):
        kept = totals(play(tool, 0, 80, nodes=300, seed=3, **{flag: True}))
        assert kept["plies"] == kept["kept"] + sum(kept[k] for k in ("random", "check", "capture", "mate"))
        if flag == "keep_random":
            # Random plies are searched when kept, so the games themselves are the same ones.
            assert kept["random"] == 0 and kept["plies"] == base["plies"]
        assert kept[own] == 0, flag
        assert kept["kept"] > base["kept"], flag
        assert kept["kept"] <= base["kept"] + base[own]


def test_the_ply_cap_ends_a_game_as_a_draw_and_the_counts_still_reconcile(tool):
    games = play(tool, 0, 40, nodes=100, seed=1, random_plies=300, max_plies=40)
    assert all(g["plies"] == 40 and g["termination"] == 7 and g["result"] == 1 for g in games if g["termination"] == 7)
    assert all(g["plies"] == sum(g["drops"]) + len(g["rows"]) for g in games)


def test_bad_arguments_are_refused(tool):
    for args in ([], ["--nodes", "0"], ["--nodes", "100", "--bogus"], ["--nodes", "abc"], ["--nodes", "5", "--eval-file", "/nonexistent"],
                 ["--nodes", "5", "--win-count", "3"]):
        run = subprocess.run([str(tool), *args], capture_output=True, timeout=60)
        assert run.returncode != 0 and run.stderr.startswith(b"selfplay:"), args


# ---------------------------------------------------------------- sanitizers


def test_clean_under_address_and_undefined_behaviour_sanitizers(tool, work, nets):
    san = sp.build_tool(work / "bin" / "selfplay-san", SANITIZE_FLAGS)
    for net in (None, nets["wide"]):
        extra = {"eval_file": str(net.bin)} if net else {}
        args = sp.tool_args(cfg_of(nodes=250, seed=11, win_cp=300, win_count=4, keep_mate=True), 0, 25,
                            extra.get("eval_file"))
        fast = subprocess.run([str(tool), *args], capture_output=True, timeout=600)
        slow = subprocess.run([str(san), *args], capture_output=True, timeout=1800)
        assert slow.returncode == 0, slow.stderr.decode()[-2000:]
        assert slow.stdout == fast.stdout, "the sanitizer build plays the same games"


# ---------------------------------------------------------------- summaries


def write_summaries(work: Path, out: Path) -> None:
    """Re-run the proofs at full size and write the summaries (``results/selfplay-v1/``)."""
    work.mkdir(parents=True, exist_ok=True)
    out.mkdir(parents=True, exist_ok=True)
    tool = sp.build_tool(work / "bin" / "selfplay")
    engine = wired.build_core(work / "bin" / "chessbot-core")
    nets = make_test_nets(work / "nets")
    replay_dir = work / "replay_2000"
    run_driver(tool, replay_dir, shards=8, workers=3, games_per_shard=250, nodes=100, seed=2024)
    rep = sp.Replay()
    for path in sorted(replay_dir.glob("s*.npz")):
        cfg, _ = sp.read_shard_meta(path)
        with np.load(path) as z:
            offs = np.concatenate([[0], np.cumsum(z["game_plies"], dtype=np.int64)])
            for i, game in enumerate(z["game_ids"]):
                sel = np.nonzero(z["game"] == game)[0]
                rows = np.zeros(len(sel), sp.ROW_DTYPE)
                rows["ply"], rows["score"], rows["move"] = z["ply"][sel], z["score"][sel], z["move"][sel]
                rows["x"] = z["x"][sel].reshape(-1, 64)
                sp.replay_game(rep, int(game), int(z["game_result"][i]), int(z["game_termination"][i]),
                               z["game_moves"][offs[i]:offs[i + 1]], rows, z["game_drops"][i], cfg)
    summary = {"replay": {"seed": 2024, "nodes_per_move": 100, "games_replayed": rep.games, "moves_replayed": rep.moves,
                          "rows_checked_against_features_encode": rep.rows, "failures": rep.failures,
                          "report": {k: v for k, v in sp.summarize(replay_dir).items() if k in (
                              "games", "positions_played", "kept", "dropped_by_filter", "reconciles", "games_by_result",
                              "games_by_termination", "game_length_plies")}}}
    cases = {}
    for label, selective, net_name, nodes in (("classic", True, None, 5000), ("classic-selective-off", False, None, 5000),
                                              ("network-shipped", True, "shipped", 2000), ("network-clamped", True, "wide", 2000),
                                              ("network-integer", True, "integer", 2000)):
        r = uci_equality(tool, engine, games=30, nodes=nodes, stride=5, selective=selective, net=nets[net_name] if net_name else None)
        cases[label] = {"nodes_per_move": nodes, **r}
    summary["stored_search_vs_uci_engine"] = cases
    (out / "verification.json").write_text(json.dumps(summary, indent=2, sort_keys=True) + "\n")
    print(json.dumps(summary, indent=2, sort_keys=True))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--work", required=True, type=Path, help="scratch directory for binaries and shards")
    parser.add_argument("--out", required=True, type=Path)
    ns = parser.parse_args()
    write_summaries(ns.work, ns.out)
