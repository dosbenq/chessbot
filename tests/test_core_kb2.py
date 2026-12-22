"""The kb2 network of the compiled core (``core/nnue_kb2.*``) against its integer oracle (``kb2_reference``).

Checked, with docs/kb2-network.md as the definition:

* the core's centipawns equal ``kb2_reference.evaluate_q`` exactly on >= 500 positions, both from a fresh
  refresh and after incremental updates (captures, castling, promotions, en passant, king moves across
  buckets and mirror sides, pops and re-pushes), for the vector and the portable kernels;
* the vector kernels equal the scalar ones; the incremental state equals a full recomputation;
* the UCI binary loads the file through ``EvalFile`` (selected by the magic ``CBK2``), searches
  deterministically, and refuses a damaged file;
* without a CBK2 file nothing changes (the other core tests cover that bit for bit).

Compiles a private driver and the UCI binary; skips when no C++ compiler is available.
"""

from __future__ import annotations

import os
import random
import shutil
import struct
import subprocess
import sys
from pathlib import Path

import chess
import numpy as np
import pytest

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT))

from chessbot.nn import kb2_reference as K2  # noqa: E402
from tests.test_core_nnue import random_lines, seeded_positions  # noqa: E402

DRIVER = r'''
// driver NET eval            FEN per line: "S cp cp_portable" from a fresh State (cache refresh)
// driver NET lines           "FEN moves" per line: lazy pushes, evaluations at seeded plies, pops, re-pushes;
//                            prints "line ply cp" per evaluation, aborts the line on an inconsistent state
// driver NET kernels         vector kernels against the portable ones on random data
#include <cstdio>
#include <fstream>
#include <iostream>
#include <iterator>
#include <sstream>
#include <string>
#include <vector>

#include "board.hpp"
#include "nnue_kb2.hpp"

using namespace core;
using namespace core::nnue_kb2;

namespace {
struct Rng {
    std::uint64_t state;
    std::uint32_t next() {
        state = state * 6364136223846793005ULL + 1442695040888963407ULL;
        return std::uint32_t(state >> 33);
    }
};
Move find_move(const Board& board, const std::string& uci) {
    for (Move m : board.legal_moves()) if (m.uci() == uci) return m;
    std::fprintf(stderr, "illegal move %s\n", uci.c_str());
    std::exit(2);
}
int raw_cp(const Network& net, State& st, const Board& b, bool portable) {
    const Accumulator& acc = st.accumulator();
    const int head = head_for(__builtin_popcountll(b.all()));
    const bool us = acc.turn;
    return centipawns(net.output_sum(acc.view[us], acc.view[!us], head, portable), net.out_bias(head));
}
}  // namespace

int main(int argc, char** argv) {
    if (argc < 3) return 2;
    try {
        const std::string mode = argv[2];
        const Network net = Network::load(argv[1]);
        if (mode == "eval") {
            for (std::string text; std::getline(std::cin, text);) {
                if (text.empty()) continue;
                const Board b = Board::from_fen(text);
                State st(net, b);
                const Accumulator& acc = st.accumulator();
                const int head = head_for(__builtin_popcountll(b.all()));
                const std::int64_t s = net.output_sum(acc.view[acc.turn], acc.view[!acc.turn], head);
                std::printf("%lld %d %d\n", (long long)s, raw_cp(net, st, b, false), raw_cp(net, st, b, true));
            }
        } else if (mode == "lines") {
            std::uint64_t seed = 777;
            int line_no = 0, bad = 0;
            long extra = 0;
            for (std::string text; std::getline(std::cin, text); ++line_no) {
                if (text.empty()) continue;
                std::istringstream words(text);
                std::string fen, w;
                for (int i = 0; i < 6; ++i) { words >> w; fen += (i ? " " : "") + w; }
                std::vector<Board> boards{Board::from_fen(fen)};
                State st(net, boards[0]);
                Rng rng{seed++};
                auto verify = [&](bool print) {
                    if (!st.consistent(boards.back())) { ++bad; std::printf("INCONSISTENT %d %d\n", line_no, st.depth()); }
                    if (st.depth() != int(boards.size()) - 1) { ++bad; std::printf("DEPTH %d\n", line_no); }
                    const int a = raw_cp(net, st, boards.back(), false), p = raw_cp(net, st, boards.back(), true);
                    if (a != p) { ++bad; std::printf("PORTABLE %d\n", line_no); }
                    if (print) std::printf("%d %d %d\n", line_no, st.depth(), a);
                };
                verify(true);
                std::vector<std::string> moves;
                while (words >> w) moves.push_back(w);
                for (const std::string& uci : moves) {
                    const Board before = boards.back();
                    if (rng.next() % 3 == 0) {  // a sibling: push, maybe evaluate, pop
                        for (Move other : before.legal_moves()) {
                            if (rng.next() % 4) continue;
                            PieceChanges ch;
                            const Board sib = before.after(other, &ch);
                            st.push(sib, ch);
                            boards.push_back(sib);
                            if (rng.next() % 2) verify(false);
                            st.pop();
                            boards.pop_back();
                            break;
                        }
                    }
                    PieceChanges ch;
                    const Board next = before.after(find_move(before, uci), &ch);
                    st.push(next, ch);
                    boards.push_back(next);
                    if (rng.next() % 2 == 0) verify(true);  // otherwise a later evaluation catches up
                }
                verify(true);
                extra += long(st.refreshes()) - 2;  // refreshes beyond the two of the root
                while (st.depth() > 0) {
                    st.pop();
                    boards.pop_back();
                    if (rng.next() % 3 == 0) verify(true);
                }
            }
            std::printf("DONE bad=%d refreshes=%ld\n", bad, extra);
            return bad ? 1 : 0;
        } else if (mode == "kernels") {
            Rng rng{99};
            long bad = 0, trials = 0;
            std::printf("vector=%s\n", kernel::vector_name());
            for (int t = 0; t < 20000; ++t) {
                const int n = 128 * (1 + int(rng.next() % 8));
                std::vector<std::int16_t> in(n), rows(6 * n), a(n), w(n);
                const int range = t % 3 == 0 ? 30000 : (t % 3 == 1 ? 500 : 8);
                for (auto& v : in) v = std::int16_t(int(rng.next() % (2 * range + 1)) - range);
                for (auto& v : rows) v = std::int16_t(int(rng.next() % (2 * range + 1)) - range);
                for (auto& v : a) v = std::int16_t(int(rng.next() % 65536) - 32768);
                for (auto& v : w) v = std::int16_t(int(rng.next() % 255) - 127);
                if (t % 5 == 0) for (int j = 0; j < n; ++j) { a[j] = 255 + int(rng.next() % 3); w[j] = (t % 10 == 0) ? 127 : -127; }
                const int adds = int(rng.next() % 5), subs = int(rng.next() % 5);
                const std::int16_t* add[4];
                const std::int16_t* sub[4];
                for (int i = 0; i < adds; ++i) add[i] = rows.data() + i * n;
                for (int i = 0; i < subs; ++i) sub[i] = rows.data() + (1 + i) * n;
                std::vector<std::int16_t> o1(n), o2(n);
                kernel::update_scalar(o1.data(), in.data(), add, adds, sub, subs, n);
                kernel::update(o2.data(), in.data(), add, adds, sub, subs, n);
                bad += o1 != o2;
                bad += kernel::dot_scalar(a.data(), w.data(), n) != kernel::dot(a.data(), w.data(), n);
                ++trials;
            }
            std::printf("trials=%ld bad=%ld\n", trials, bad);
            return bad ? 1 : 0;
        } else {
            return 2;
        }
    } catch (const std::exception& e) {
        std::fprintf(stderr, "driver: %s\n", e.what());
        return 3;
    }
    return 0;
}
'''

SEED = 20260
POSITIONS = 600
LINES = 60


def _compiler() -> str:
    name = os.environ.get("CXX") or "c++"
    if shutil.which(name) is None:
        pytest.skip(f"C++ compiler {name!r} is unavailable")
    return name


def build_driver(output: Path, flags: str = "-O2 -DNDEBUG") -> subprocess.CompletedProcess:
    source = output.with_suffix(".cpp")
    source.write_text(DRIVER)
    core = REPO_ROOT / "core"
    return subprocess.run(
        [_compiler(), "-std=c++17", *flags.split(), "-ffp-contract=off", "-Wall", "-Wextra", "-Wpedantic",
         f"-I{core}", str(core / "board.cpp"), str(core / "nnue_kb2.cpp"), str(source), "-o", str(output)],
        capture_output=True, text=True, timeout=600)


def random_q(seed: int = SEED) -> dict[str, np.ndarray]:
    """A random network inside the contract's bounds (float uniform, then the contract's quantiser)."""
    rng = np.random.default_rng(seed)
    w1 = rng.uniform(-0.3, 0.3, (K2.BUCKETS * 768, K2.HIDDEN)).astype(np.float32)
    b1 = rng.uniform(-0.3, 0.3, K2.HIDDEN)
    outw = rng.uniform(-1.9, 1.9, (K2.HEADS, 2 * K2.HIDDEN))
    outb = rng.uniform(-0.5, 0.5, K2.HEADS)
    return K2.quantise(w1, b1, outw, outb)


@pytest.fixture(scope="session")
def kb2(tmp_path_factory):
    _compiler()
    folder = tmp_path_factory.mktemp("kb2")
    q = random_q()
    path = folder / "random.kb2.bin"
    path.write_bytes(K2.encode(q))
    return q, path


@pytest.fixture(scope="session")
def driver(tmp_path_factory):
    binary = tmp_path_factory.mktemp("kb2drv") / "kb2_driver"
    done = build_driver(binary)
    assert done.returncode == 0, done.stdout + done.stderr
    return binary


def run(binary: Path, net: Path, mode: str, lines: list[str]):
    return subprocess.run([str(binary), str(net), mode], input="\n".join(lines) + "\n", capture_output=True,
                          text=True, timeout=900)


def test_fresh_refresh_equals_reference(kb2, driver):
    q, path = kb2
    boards = list(seeded_positions(POSITIONS, SEED))
    assert len(boards) >= 500
    done = run(driver, path, "eval", [b.fen() for b in boards])
    assert done.returncode == 0, done.stderr
    rows = [list(map(int, line.split())) for line in done.stdout.splitlines()]
    assert len(rows) == len(boards)
    values = set()
    for board, (_, cp, portable) in zip(boards, rows):
        expected = K2.evaluate_q(q, board)
        assert cp == expected == portable, board.fen()
        values.add(expected)
    assert min(values) < 0 < max(values) and len(values) > 100  # the values are not trivial


def test_incremental_updates_equal_reference(kb2, driver):
    q, path = kb2
    games = list(random_lines(LINES, SEED, max_plies=120))
    lines = [" ".join([start, *moves]) for start, moves in games]
    done = run(driver, path, "lines", lines)
    assert done.returncode == 0, done.stdout[-2000:] + done.stderr
    assert "DONE bad=0" in done.stdout
    assert int(done.stdout.split("refreshes=")[1].split()[0]) >= 100  # king moves across buckets / mirror sides
    checked = 0
    kinds = {"capture": 0, "castle": 0, "promotion": 0, "ep": 0, "king": 0}
    for line in done.stdout.splitlines():
        parts = line.split()
        if len(parts) != 3 or parts[0] == "DONE":
            continue
        g, ply, cp = map(int, parts)
        start, moves = games[g]
        board = chess.Board(start)
        for uci in moves[:ply]:
            m = chess.Move.from_uci(uci)
            kinds["capture"] += board.is_capture(m)
            kinds["castle"] += board.is_castling(m)
            kinds["promotion"] += m.promotion is not None
            kinds["ep"] += board.is_en_passant(m)
            kinds["king"] += board.piece_type_at(m.from_square) == chess.KING
            board.push(m)
        assert cp == K2.evaluate_q(q, board), (g, ply, board.fen())
        checked += 1
    assert checked >= 500
    assert all(v > 0 for v in kinds.values()), kinds


def test_vector_kernels_equal_scalar(kb2, driver):
    _, path = kb2
    done = run(driver, path, "kernels", [])
    assert done.returncode == 0, done.stdout + done.stderr
    assert "bad=0" in done.stdout


def test_portable_build_gives_the_same_values(kb2, tmp_path):
    q, path = kb2
    binary = tmp_path / "kb2_portable"
    done = build_driver(binary, "-O2 -DCORE_KB2_NO_SIMD")
    assert done.returncode == 0, done.stdout + done.stderr
    boards = list(seeded_positions(60, SEED + 1))
    out = run(binary, path, "eval", [b.fen() for b in boards])
    assert out.returncode == 0, out.stderr
    for board, line in zip(boards, out.stdout.splitlines()):
        assert int(line.split()[1]) == K2.evaluate_q(q, board)


# ------------------------------------------------------------------------------------------- UCI


@pytest.fixture(scope="session")
def engine(tmp_path_factory):
    _compiler()
    binary = tmp_path_factory.mktemp("kb2uci") / "chessbot-core"
    done = subprocess.run(["sh", str(REPO_ROOT / "core" / "build.sh"), str(binary)], capture_output=True, text=True,
                          timeout=900, cwd=REPO_ROOT)
    assert done.returncode == 0, done.stdout + done.stderr
    return binary


def uci(binary: Path, commands: list[str]) -> str:
    done = subprocess.run([str(binary)], input="\n".join([*commands, "quit"]) + "\n", capture_output=True, text=True,
                          timeout=600)
    return done.stdout + done.stderr


def search(binary: Path, net: Path, fen: str, nodes: int = 3000) -> list[str]:
    out = uci(binary, [f"setoption name EvalFile value {net}", "setoption name Selective value true",
                       f"position fen {fen}", f"go nodes {nodes}"])
    return [line for line in out.splitlines() if line.startswith(("bestmove", "info"))]


def test_uci_loads_kb2_and_is_deterministic(kb2, engine):
    _, path = kb2
    fen = "r1bq1rk1/ppp2ppp/2n2n2/3pp3/1bP5/2NP1NP1/PP2PPBP/R1BQ1RK1 w - - 0 7"
    first = search(engine, path, fen)
    assert first and first[-1].startswith("bestmove")
    assert first == search(engine, path, fen)
    # the network is in use: the score differs from the classic evaluation's
    classic = uci(engine, [f"position fen {fen}", "go nodes 3000"])
    assert "bestmove" in classic and [l for l in first if l.startswith("info")] != [
        l for l in classic.splitlines() if l.startswith("info")]


def test_uci_refuses_damaged_files(kb2, engine, tmp_path):
    _, path = kb2
    data = path.read_bytes()
    cases = {
        "flipped": data[:100000] + bytes([data[100000] ^ 1]) + data[100001:],
        "truncated": data[:-1000],
        "magic": b"CBK3" + data[4:],
        "version": data[:4] + struct.pack("<I", 2) + data[8:],
        "hidden": data[:12] + struct.pack("<I", 512) + data[16:],
    }
    for name, blob in cases.items():
        bad = tmp_path / f"{name}.bin"
        bad.write_bytes(blob)
        out = uci(engine, [f"setoption name EvalFile value {bad}", "isready"])
        assert "readyok" in out, name  # the engine stays up
        assert any(w in out.lower() for w in ("kb2", "network", "weights", "invalid", "refus", "error")), (name, out)
    # a damaged CBK2 file leaves the previous evaluator in place and loads nothing
    flipped = tmp_path / "flipped.bin"
    out = uci(engine, [f"setoption name EvalFile value {flipped}", "position startpos", "go nodes 200"])
    assert "checksum" in out


def test_weight_bound_is_refused(kb2, engine, tmp_path, monkeypatch):
    _, path = kb2
    data = bytearray(path.read_bytes())
    struct.pack_into("<h", data, 28, 600)  # b1q[0] = 600, above the bound of 505
    data[-8:] = struct.pack("<Q", K2.fnv1a64(bytes(data[:-8])))
    bad = tmp_path / "bound.bin"
    bad.write_bytes(bytes(data))
    out = uci(engine, [f"setoption name EvalFile value {bad}", "isready"])
    assert "outside" in out and "readyok" in out
