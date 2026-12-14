"""The move ordering options of issue #109, stage 3 (HistoryMalus, CounterMove, ContHistory, SeeOrder,
ThreatOrder), through core/tools/qs_check.cpp and the UCI binary. Tests skip when no C++ compiler is
present.

The main test replays the ordering trace of the search (``qs_check --trace``, built with
-DCORE_ORDER_STATS: for every node of the main search the moves in the order they are searched with
their ordering scores, and the move that cut the node off) against a model of the ordering written
here from the issue's description, independently of search.cpp: it keeps its own killers, history,
counter-move and continuation tables, updates them from the cut-offs of the trace, and demands that
every score of every move of every node equals the model's. A change to a constant, a table index,
an update rule or a guard of an option therefore fails the test that names that option, not only a
frozen digest. ``test_results_over_a_seeded_set_are_frozen`` records digests as the pruning stage did;
regenerate them (``python -m tests.test_core_ordering``) only on purpose and say so in the pull request."""

from __future__ import annotations

import hashlib
import os
import random
import re
import shutil
import subprocess
from collections import defaultdict

import chess
import pytest

from scripts import run_core_search_stage as stage
from scripts import run_core_selective as selective
from scripts.run_core_search_stage import build_tool

NEW_OPTIONS = ["HistoryMalus", "CounterMove", "ContHistory", "SeeOrder", "ThreatOrder"]
WORDS = {"HistoryMalus": "malus", "CounterMove": "counter", "ContHistory": "conthist", "SeeOrder": "seeorder",
         "ThreatOrder": "threat"}
BASE = "selective,see"
ORDER_VALUE = [0, 1, 3, 3, 5, 9, 100]
SEE_VALUE = [0, 100, 300, 300, 500, 900, 20_000]
HIST_MAX = 16_384
KILLER1, KILLER2, COUNTER, THREAT, LOSING = 900_000, 800_000, 750_000, 710_000, -1_000_000
TT = 10_000_000


def _compiler():
    compiler = os.environ.get("CXX") or "c++"
    if shutil.which(compiler) is None:
        pytest.skip(f"C++ compiler {compiler!r} is unavailable (set CXX to select one)")


@pytest.fixture(scope="session")
def tool(tmp_path_factory):
    _compiler()
    return build_tool(tmp_path_factory.mktemp("ordering") / "qs-check")


@pytest.fixture(scope="session")
def trace_tool(tmp_path_factory):
    _compiler()
    return build_tool(tmp_path_factory.mktemp("ordering-trace") / "qs-trace", "-DCORE_ORDER_STATS")


@pytest.fixture(scope="session")
def uci_binary(tmp_path_factory):
    _compiler()
    binary = tmp_path_factory.mktemp("ordering-uci") / "chessbot-core"
    build = subprocess.run(["sh", "core/build.sh", str(binary)], cwd=stage.REPO_ROOT, capture_output=True,
                           text=True, timeout=600)
    assert build.returncode == 0, build.stderr
    return binary


def _rows(binary, lines):
    return [line.split() for line in stage.run_tool(binary, ["--batch"], lines)]


def _one(binary, options, fen, depth=0, nodes=0):
    (row,) = _rows(binary, [f"{options}\t{depth}\t{nodes}\t{fen}\t"])
    return row[0], int(row[1]), int(row[2]), int(row[3])


# ----------------------------------------------------------------------------- the model
def tdiv(a: int, b: int) -> int:
    """Integer division truncating toward zero, as C++ does."""
    q = abs(a) // abs(b)
    return q if (a < 0) == (b < 0) else -q


def bounded(value: int, delta: int) -> int:
    return value + delta - tdiv(value * abs(delta), HIST_MAX)


def cheapest(board: chess.Board, squares) -> int:
    return min(SEE_VALUE[board.piece_type_at(s)] for s in squares)


class Model:
    """The ordering of issue #109 stage 3, from its description. ``words`` are the qs_check words."""

    def __init__(self, fen: str, words: set[str]):
        self.root = chess.Board(fen)
        self.malus = "malus" in words
        self.counter_on = "counter" in words
        self.cont_plies = 2 if "conthist2" in words else 1 if "conthist" in words else 0
        self.see_order = "seeorder" in words
        self.threat_on = "threat" in words
        self.killers: dict[int, list] = defaultdict(lambda: [None, None])
        self.history = {True: defaultdict(int), False: defaultdict(int)}
        self.counters: dict[tuple, str] = {}
        self.cont = [defaultdict(int), defaultdict(int)]
        self.open: list[dict] = []
        self.seen = defaultdict(int)  # non-vacuity counters
        self.sees: dict[str, dict[str, int]] = {}

    # -- the position of a node
    def position(self, line: list[str]):
        """The board at the end of ``line`` and, for each move of it, (piece type, target) or None for a pass."""
        board = self.root.copy(stack=False)
        steps = []
        for uci in line:
            if uci == "0000":
                board.push(chess.Move.null())
                steps.append(None)
            else:
                move = chess.Move.from_uci(uci)
                steps.append((board.piece_type_at(move.from_square), move.to_square))
                board.push(move)
        return board, steps

    # -- scores
    def threatened(self, board: chess.Board) -> set[int]:
        us = board.turn
        found = set()
        for square in board.pieces(chess.KNIGHT, us) | board.pieces(chess.BISHOP, us) | board.pieces(chess.ROOK, us) \
                | board.pieces(chess.QUEEN, us):
            enemy = board.attackers(not us, square)
            if enemy and (cheapest(board, enemy) < SEE_VALUE[board.piece_type_at(square)]
                          or not board.attackers(us, square)):
                found.add(square)
        return found

    def destination_safe(self, board: chess.Board, move: chess.Move) -> bool:
        piece = board.piece_type_at(move.from_square)
        after = board.copy(stack=False)
        after.push(move)
        enemy = after.attackers(not board.turn, move.to_square)
        if not enemy:
            return True
        return cheapest(after, enemy) >= SEE_VALUE[piece] and bool(after.attackers(board.turn, move.to_square))

    def cont_terms(self, turn, steps, piece, to) -> int:
        total = 0
        if self.cont_plies and steps and steps[-1]:
            total += self.cont[0][(turn, steps[-1], piece, to)]
        if self.cont_plies > 1 and len(steps) >= 2 and steps[-2]:
            total += self.cont[1][(turn, steps[-2], piece, to)]
        return total

    def expected(self, board, steps, ply, uci, threatened) -> int | None:
        move = chess.Move.from_uci(uci)
        piece = board.piece_type_at(move.from_square)
        if board.is_capture(move):
            victim = board.piece_type_at(move.to_square) or chess.PAWN
            by_value = 100 * ORDER_VALUE[victim] - ORDER_VALUE[piece] + 100 * ORDER_VALUE[move.promotion or 0]
            if self.see_order and self.sees[board.fen(en_passant="fen")][uci] < 0:
                self.seen["losing_captures"] += 1
                return LOSING + by_value
            return 1_000_000 + by_value
        if move.promotion:
            return 1_000_000 + 100 * ORDER_VALUE[move.promotion]
        killers = self.killers[ply]
        if killers[0] == uci:
            return KILLER1
        if killers[1] == uci:
            return KILLER2
        if self.counter_on and steps and steps[-1] and self.counters.get((board.turn, steps[-1])) == uci:
            self.seen["counter_moves"] += 1
            return COUNTER
        if self.threat_on and move.from_square in threatened and self.destination_safe(board, move):
            self.seen["threat_escapes"] += 1
            return THREAT + 10 * ORDER_VALUE[piece]
        total = self.history[board.turn][move.from_square * 64 + move.to_square]
        extra = self.cont_terms(board.turn, steps, piece, move.to_square)
        if extra:
            self.seen["nonzero_cont"] += 1
        if extra < 0:
            self.seen["negative_cont"] += 1
        total += extra
        if total < 0:
            self.seen["negative_history"] += 1
        return min(total, 700_000)

    # -- updates after a cut-off by a quiet move
    def update_cont(self, board, steps, piece, to, delta):
        turn = board.turn
        if steps and steps[-1]:
            key = (turn, steps[-1], piece, to)
            self.cont[0][key] = bounded(self.cont[0][key], delta)
        if self.cont_plies > 1 and len(steps) >= 2 and steps[-2]:
            key = (turn, steps[-2], piece, to)
            self.cont[1][key] = bounded(self.cont[1][key], delta)

    def cut(self, node: dict, uci: str):
        board, steps, ply, depth = node["board"], node["steps"], node["ply"], node["depth"]
        move = chess.Move.from_uci(uci)
        if board.is_capture(move) or move.promotion:
            return
        killers = self.killers[ply]
        if killers[0] != uci:
            killers[1] = killers[0]
            killers[0] = uci
        piece = board.piece_type_at(move.from_square)
        if self.counter_on and steps and steps[-1]:
            self.counters[(board.turn, steps[-1])] = uci
        table = self.history[board.turn]
        index = move.from_square * 64 + move.to_square
        order = node["moves"]
        tried = []
        for other in order[: order.index(uci)]:
            m = chess.Move.from_uci(other)
            if not board.is_capture(m) and not m.promotion and len(tried) < 64:
                tried.append(m)
        bonus = min(16 * depth * depth, 1_600)
        if 16 * depth * depth > 1_600:
            self.seen["capped_bonus"] += 1
        if self.malus:
            table[index] = bounded(table[index], bonus)
            for m in tried:
                table[m.from_square * 64 + m.to_square] = bounded(table[m.from_square * 64 + m.to_square], -bonus)
        else:
            table[index] += depth * depth
            if table[index] > 1_000_000:
                for key in list(table):
                    table[key] >>= 1
        if self.cont_plies:
            self.update_cont(board, steps, piece, move.to_square, bonus)
            for m in tried:
                self.update_cont(board, steps, board.piece_type_at(m.from_square), m.to_square, -bonus)


ENTER = re.compile(r"^E (\d+) (\d+) (\d+) (\d+) \[(.*?)\] (.*)$")


def trace(trace_tool, words: str, fen: str, depth: int) -> list[str]:
    out = stage.run_tool(trace_tool, ["--trace"], [f"{words}\t{depth}\t0\t{fen}\t"])
    assert out[0].startswith("S ")
    return out[1:]


def see_values(tool, fens: set[str]) -> dict[str, dict[str, int]]:
    result = {}
    for line in stage.run_tool(tool, ["--see"], sorted(fens)):
        fen, *moves = line.split("\t")
        result[fen] = {m.split(":")[0]: int(m.split(":")[1]) for m in moves}
    return result


def replay(tool, trace_tool, words: str, fen: str, depth: int) -> Model:
    """Replay the trace of one search against the model; fail on the first differing score."""
    lines = trace(trace_tool, words, fen, depth)
    model = Model(fen, set(words.split(",")))
    if model.see_order:
        fens = set()
        for text in lines:
            m = ENTER.match(text)
            if m:
                board, _ = model.position(m.group(5).split())
                fens.add(board.fen(en_passant="fen"))
        model.sees = see_values(tool, fens)
    for text in lines:
        m = ENTER.match(text)
        if m:
            ply, node_depth, pp, pt = (int(m.group(i)) for i in range(1, 5))
            line = m.group(5).split()
            board, steps = model.position(line)
            if steps and steps[-1] and (model.counter_on or model.cont_plies):
                assert (pp, pt) == steps[-1], (text[:80], steps[-1])
            threatened = model.threatened(board) if model.threat_on else set()
            moves, scores = [], []
            for item in m.group(6).split():
                uci, score = item.split(":")
                moves.append(uci)
                scores.append(int(score))
            for uci, score in zip(moves, scores):
                if score == TT:
                    continue
                want = model.expected(board, steps, ply, uci, threatened)
                assert score == want, f"{fen} depth {depth} ply {ply} line {line} move {uci}: search {score}, model {want}"
            assert scores == sorted(scores, reverse=True)
            model.open.append({"board": board, "steps": steps, "ply": ply, "depth": node_depth, "moves": moves})
        else:
            _, ply, cut = text.split()
            node = model.open.pop()
            assert node["ply"] == int(ply)
            if cut != "-":
                model.cut(node, cut)
    assert not model.open
    return model


def positions(count: int, seed: int) -> list[str]:
    rng = random.Random(seed)
    fens = stage._playout_fens(seed, count)
    fens += [selective._in_check_position(rng) for _ in range(max(1, count // 4))]
    return fens


SETS = [["malus"], ["counter"], ["conthist"], ["conthist2"], ["seeorder"], ["threat"],
        ["malus", "counter", "conthist2", "seeorder", "threat"], ["malus", "conthist"]]
NONVACUOUS = {"malus": "negative_history", "counter": "counter_moves", "conthist": "nonzero_cont",
              "conthist2": "nonzero_cont", "seeorder": "losing_captures", "threat": "threat_escapes"}


@pytest.mark.parametrize("extra", SETS, ids=lambda e: "+".join(e))
def test_every_ordering_score_equals_the_model(tool, trace_tool, extra):
    """The ordering of each option (and of the sets of them) against the model, over seeded positions
    searched to depth 4 and 5 with the capture search and null moves on."""
    words = ",".join([BASE, *extra])
    totals = defaultdict(int)
    for k, fen in enumerate(positions(6, 31)):
        model = replay(tool, trace_tool, words, fen, 5 if k < 3 else 4)
        for name, count in model.seen.items():
            totals[name] += count
    for option in extra:
        assert totals[NONVACUOUS[option]] > 0, f"the replay never exercised {option}"


def test_the_model_with_no_option_is_the_original_ordering(tool, trace_tool):
    """History as it was: plus depth squared, halved above 1,000,000; no negative score ever."""
    for fen in positions(4, 37):
        model = replay(tool, trace_tool, BASE, fen, 4)
        assert model.seen["negative_history"] == 0 and model.seen["counter_moves"] == 0


def test_history_malus_lowers_the_moves_tried_before_a_cut_off_and_caps_the_bonus(tool, trace_tool):
    """Negative history scores appear (only the malus makes them), the scores equal the model's, and a
    deep search of a small position reaches cut-offs at depth 8 and more, where the bonus is capped."""
    negative = sum(replay(tool, trace_tool, f"{BASE},malus", fen, 5).seen["negative_history"]
                   for fen in positions(3, 3)[:3])
    assert negative > 0
    deep = replay(tool, trace_tool, f"{BASE},malus", "8/8/4k3/8/8/4K3/4P3/8 w - - 0 1", 12)
    assert deep.seen["capped_bonus"] > 0


def test_counter_move_is_the_quiet_refutation_of_the_previous_move(tool, trace_tool):
    """A move scores 750,000 only with the option, and then it is the quiet move that last cut the
    position after the same previous move (the replay recomputes that from the cut-offs)."""
    fen = positions(1, 5)[0]
    for line in trace(trace_tool, BASE, fen, 4):
        assert f":{COUNTER} " not in line
    assert replay(tool, trace_tool, f"{BASE},counter", fen, 4).seen["counter_moves"] > 0


def test_cont_history_scores_follow_the_previous_move_and_fade_with_its_own_malus(tool, trace_tool):
    """Without HistoryMalus the continuation tables still take a malus: negative terms appear."""
    models = [replay(tool, trace_tool, f"{BASE},conthist", fen, 5) for fen in positions(3, 7)[:3]]
    assert sum(m.seen["nonzero_cont"] for m in models) > 0 and sum(m.seen["negative_cont"] for m in models) > 0


# ------------------------------------------------------------- the options, each in a fixed position
def root_order(trace_tool, words, fen):
    """The moves of the root in the order the first iteration searches them, with scores."""
    first = trace(trace_tool, words, fen, 1)[0]
    m = ENTER.match(first)
    return [(item.split(":")[0], int(item.split(":")[1])) for item in m.group(6).split()]


def test_see_order_searches_a_losing_capture_after_the_quiet_moves(trace_tool):
    # Qxd5 exd5 wins a pawn for a queen: the capture is first without the option, last with it.
    fen = "4k3/8/4p3/3p4/8/8/8/3QK3 w - - 0 1"
    without = [m for m, _ in root_order(trace_tool, BASE, fen)]
    with_option = [m for m, _ in root_order(trace_tool, f"{BASE},seeorder", fen)]
    assert without[0] == "d1d5"
    assert with_option[-1] == "d1d5" and len(with_option) == len(without)
    assert sorted(with_option) == sorted(without)


def test_see_order_keeps_a_capture_that_wins_or_trades_evenly_ahead(trace_tool):
    # The pawn on d5 is undefended: Qxd5 wins it and stays first.
    fen = "4k3/8/8/3p4/8/8/8/3QK3 w - - 0 1"
    assert root_order(trace_tool, f"{BASE},seeorder", fen)[0][0] == "d1d5"


def test_threat_order_puts_the_escape_of_an_attacked_piece_ahead_of_the_quiet_moves(trace_tool):
    # The knight on e4 is attacked by the pawn on d5 (a cheaper piece) and undefended.
    fen = "4k3/8/8/3p4/4N3/8/8/4K3 w - - 0 1"
    order = root_order(trace_tool, f"{BASE},threat", fen)
    knight = [m for m, s in order if m.startswith("e4") and s >= THREAT]
    assert len(knight) == 8  # every knight move goes to a safe square
    assert all(m.startswith("e4") for m, _ in order[:8])
    # Without the option nothing separates the knight's moves from the king's.
    assert all(s == 0 for _, s in root_order(trace_tool, BASE, fen))


def test_threat_order_does_not_move_to_a_square_that_is_just_as_dangerous(trace_tool):
    # Ng5 walks into the pawn on h6.
    fen = "4k3/8/7p/3p4/4N3/8/8/4K3 w - - 0 1"
    scores = dict(root_order(trace_tool, f"{BASE},threat", fen))
    assert scores["e4g5"] < THREAT <= scores["e4c3"]


def test_threat_order_ignores_an_attacked_pawn_and_the_king(trace_tool):
    fen = "4k3/8/8/3p4/4P3/8/8/4K3 w - - 0 1"  # the pawn e4 is attacked and undefended
    # (the capture exd5 scores as a capture; every quiet move scores below the threat band)
    assert all(s < THREAT or s >= 1_000_000 for _, s in root_order(trace_tool, f"{BASE},threat", fen))


# --------------------------------------------------------------------------------- UCI and identity
def test_options_listed_and_off_by_default(uci_binary):
    run = subprocess.run([str(uci_binary)], input="uci\nquit\n", capture_output=True, text=True, timeout=60)
    for name in NEW_OPTIONS:
        assert f"option name {name} type check default false" in run.stdout.splitlines()


def test_uci_setoption_false_is_the_default_and_each_option_reaches_the_search(uci_binary):
    fen = "r1bq1rk1/pp2ppbp/2np1np1/8/3NP3/2N1BP2/PPPQ2PP/R3KB1R w KQ - 3 9"

    def talk(*commands):
        run = subprocess.run([str(uci_binary)], input="\n".join([*commands, "quit"]) + "\n", capture_output=True,
                             text=True, timeout=120)
        assert run.returncode == 0, run.stderr
        return run.stdout.splitlines()

    go = ["setoption name Selective value true", "setoption name QsSee value true", f"position fen {fen}",
          "go depth 6"]
    default = talk(*go)
    assert default == talk(*[f"setoption name {n} value false" for n in NEW_OPTIONS], *go)
    for name in NEW_OPTIONS:
        on = talk(f"setoption name {name} value true", *go)
        assert on != default, name
        assert on[-1].startswith("bestmove")


@pytest.mark.parametrize("word", ["malus", "counter", "conthist", "conthist2", "seeorder", "threat"])
def test_deterministic(tool, word):
    fens = stage._playout_fens(11, 10)
    lines = [f"{BASE},{word}\t4\t0\t{fen}\t" for fen in fens] + [f"{BASE},{word}\t0\t3000\t{fen}\t" for fen in fens]
    assert _rows(tool, lines) == _rows(tool, lines)


def test_the_options_change_the_search_but_not_the_set_of_moves_it_may_return(tool):
    """Each option alone reaches the search (a different node count somewhere) and every move it
    returns is legal."""
    fens = stage._playout_fens(5, 20)
    base = _rows(tool, [f"{BASE}\t4\t0\t{fen}\t" for fen in fens])
    for word in ("malus", "counter", "conthist", "seeorder", "threat"):
        got = _rows(tool, [f"{BASE},{word}\t4\t0\t{fen}\t" for fen in fens])
        assert [r[3] for r in got] != [r[3] for r in base], word
        for fen, row in zip(fens, got):
            assert chess.Move.from_uci(row[0]) in chess.Board(fen).legal_moves


def test_see_order_saves_nodes_on_a_seeded_set(tool):
    fens = stage._playout_fens(5, 40)
    totals = {words: sum(int(r[3]) for r in _rows(tool, [f"{words}\t5\t0\t{fen}\t" for fen in fens]))
              for words in (BASE, f"{BASE},seeorder")}
    assert totals[f"{BASE},seeorder"] < totals[BASE]


# ----------------------------------------------------------------------------------------- frozen
def frozen_positions() -> list[str]:
    rng = random.Random(4343)
    fens = stage._playout_fens(4344, 40)
    fens += [selective._in_check_position(rng) for _ in range(30)]
    fens += [selective._mate_position(rng) for _ in range(20)]
    fens += [stage._soup(rng).fen() for _ in range(20)]
    return fens


FROZEN_SETS = [f"{BASE},malus", f"{BASE},counter", f"{BASE},conthist", f"{BASE},conthist2", f"{BASE},seeorder",
               f"{BASE},threat", f"{BASE},rfp,futility,checkext,malus,counter,conthist2,seeorder,threat",
               "malus,counter,conthist,seeorder,threat"]


def digest(binary, options, fens) -> str:
    lines = []
    for depth in (1, 2, 3, 4, 5, 6):
        lines += [f"{options}\t{depth}\t0\t{fen}\t" for fen in fens]
    for nodes in (500, 3000):
        lines += [f"{options}\t0\t{nodes}\t{fen}\t" for fen in fens]
    out = subprocess.run([str(binary), "--batch"], input="\n".join(lines) + "\n", capture_output=True,
                         text=True, timeout=900).stdout
    return hashlib.sha256(out.encode()).hexdigest()[:16]


FROZEN = {
    "selective,see,malus": "01e06362422f2e56",
    "selective,see,counter": "82368b2d13342bd3",
    "selective,see,conthist": "b9b06433e9b15790",
    "selective,see,conthist2": "6f2819f76a8f3fc4",
    "selective,see,seeorder": "bb1b3096ec733275",
    "selective,see,threat": "707f1dbe791d1850",
    "selective,see,rfp,futility,checkext,malus,counter,conthist2,seeorder,threat": "d2c6765b77a43c1d",
    "malus,counter,conthist,seeorder,threat": "8d0d203348330e92",
}


def test_results_over_a_seeded_set_are_frozen(tool):
    fens = frozen_positions()
    got = {options: digest(tool, options, fens) for options in FROZEN_SETS}
    assert got == FROZEN, "the search changed; if that was intended, regenerate FROZEN (see the module docstring)"


def test_clean_under_address_and_undefined_behaviour_sanitizers(tmp_path, tool):
    try:
        sanitized = build_tool(tmp_path / "qs-sanitized", "-fsanitize=address,undefined -fno-sanitize-recover=all -g -O1")
    except RuntimeError as error:
        pytest.skip(f"sanitizers are unavailable: {error}")
    fens = stage._playout_fens(29, 25)
    lines = []
    for options in ("selective,see,rfp,futility,checkext,malus,counter,conthist2,seeorder,threat",
                    "malus,counter,conthist,seeorder,threat"):
        lines += [f"{options}\t4\t0\t{fen}\t" for fen in fens] + [f"{options}\t0\t5000\t{fen}\t" for fen in fens]
    run = subprocess.run([str(sanitized), "--batch"], input="\n".join(lines) + "\n", capture_output=True, text=True,
                         timeout=900)
    assert run.returncode == 0, run.stderr
    assert [line.split() for line in run.stdout.splitlines()] == _rows(tool, lines)


if __name__ == "__main__":  # print the digests to paste into FROZEN
    import sys
    import tempfile

    with tempfile.TemporaryDirectory() as directory:
        binary = build_tool(__import__("pathlib").Path(directory) / "qs-check")
        positions_ = frozen_positions()
        print({options: digest(binary, options, positions_) for options in FROZEN_SETS}, file=sys.stdout)
