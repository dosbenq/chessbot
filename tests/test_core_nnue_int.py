"""The integer network of the compiled core (``core/nnue_int.*``, issue #101) against its NumPy reference.

What is checked, all against ``core/nnue_int.hpp`` as the definition:

* the exporter writes the integer format, refuses weights that cannot be represented or could overflow, and
  reports the quantisation error; the core's loader refuses the same files;
* the core's integer value equals ``chessbot/nn/core_reference.py`` (``CoreIntNetworkEvaluator``) bit for bit;
* the vector kernels equal the portable ones, and the lazily updated accumulator equals a full refresh at every
  evaluation, after catch-ups over several plies, pops and re-pushes, also for a king-dependent feature set;
* the exact float network and the default engine are untouched (``scripts/run_core_fast.py guard`` has the
  byte comparison with the engine on ``main``).

Everything compiles a private driver (its source is ``DRIVER`` below; nothing outside the tests names it) and
skips when no C++ compiler is available.  ``scripts/run_core_fast.py`` imports the helpers for the big runs.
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

from chessbot.nn import core_reference as ref  # noqa: E402
from chessbot.nn.core_reference import CoreIntNetworkEvaluator  # noqa: E402
from scripts import export_net_for_core as export  # noqa: E402
from tests.test_core_nnue import random_lines, run_tool, seeded_positions  # noqa: E402

SEED = 10101
SANITIZE_FLAGS = "-O1 -g -fsanitize=address,undefined -fno-sanitize-recover=all"

# --------------------------------------------------------------------------------------------- the driver

DRIVER = r'''
// Test driver for core/nnue_int.*: links board.cpp, nnue.cpp (for the contract only) and nnue_int.cpp.
//   driver NET eval          one FEN per line: "S cp cp_portable" from a full refresh (vector and portable kernels)
//   driver NET lines [toy]   "FEN [uci moves]" per line: lazy pushes, evaluations at seeded plies, pops and
//                            re-pushes; every evaluation and every ply is compared with a full refresh
//   driver NET kernels       random rows: vector kernels against the portable ones
//   driver NET pop0          pop at depth 0 is refused
// "toy" replaces the contract by a king-dependent feature set (files mirrored when the view's own king is on
// the e-h files), so that the refresh path of the lazy stack runs.
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <iostream>
#include <iterator>
#include <sstream>
#include <string>
#include <vector>

#include "board.hpp"
#include "nnue.hpp"
#include "nnue_int.hpp"

using namespace core;
using namespace core::nnue_int;

namespace {

class ToyKing final : public nnue::FeatureSet {
public:
    std::string name() const override { return "psq768-v1"; }
    int count() const override { return 768; }
    bool depends_on_king() const override { return true; }
    int index(bool view, int piece, bool colour, int square, int own_king) const override {
        const int s = (view == WHITE ? square : square ^ 56) ^ ((own_king >= 0 && (own_king & 7) >= 4) ? 7 : 0);
        return (colour == view ? 0 : 384) + (piece - PAWN) * 64 + s;
    }
    bool refresh_needed(bool, int from, int to) const override { return ((from & 7) >= 4) != ((to & 7) >= 4); }
};

std::vector<unsigned char> read_file(const std::string& path) {
    std::ifstream in(path, std::ios::binary);
    return std::vector<unsigned char>((std::istreambuf_iterator<char>(in)), std::istreambuf_iterator<char>());
}

Move find_move(const Board& board, const std::string& uci) {
    for (Move m : board.legal_moves()) if (m.uci() == uci) return m;
    std::fprintf(stderr, "illegal move %s\n", uci.c_str());
    std::exit(2);
}

struct Rng {
    std::uint64_t state;
    std::uint32_t next() {
        state = state * 6364136223846793005ULL + 1442695040888963407ULL;
        return std::uint32_t(state >> 33);
    }
};

Accumulator fresh_of(const Network& net, const Board& board) {
    Accumulator fresh;
    fresh.turn = board.turn;
    for (const bool view : {WHITE, BLACK}) net.refresh_view(board, view, fresh.view[view].data());
    return fresh;
}

struct Counts {
    long lines = 0, plies = 0, evaluations = 0, catch_ups = 0, deep_catch_ups = 0, peeks = 0, mismatches = 0, sums_differ = 0;
};

void check_line(const Network& net, const std::string& text, Counts& c, std::uint64_t seed) {
    std::istringstream words(text);
    std::string fen, word;
    for (int i = 0; i < 6; ++i) { words >> word; fen += (i ? " " : "") + word; }
    std::vector<Board> boards{Board::from_fen(fen)};
    AccumulatorStack stack(net);
    stack.refresh(boards[0]);
    Rng rng{seed};
    auto verify = [&](const char* what) {
        const Board& board = boards.back();
        const Accumulator fresh = fresh_of(net, board);
        // peek must not change anything and must already equal the full refresh (pending plies applied to a copy)
        Accumulator peeked;
        stack.peek(peeked);
        ++c.peeks;
        if (!same_state(peeked, fresh, net.hidden())) { ++c.mismatches; std::printf("MISMATCH peek %s ply %d\n", what, stack.depth()); }
        const Accumulator& acc = stack.accumulator();
        if (!same_state(acc, fresh, net.hidden())) { ++c.mismatches; std::printf("MISMATCH %s ply %d\n", what, stack.depth()); }
        if (net.output_sum(acc, false) != net.output_sum(fresh, true)) ++c.sums_differ;
        ++c.evaluations;
    };
    // the line is walked forward; a seeded coin decides at each ply whether to evaluate, to try and undo a
    // sibling, and how many plies to take back and replay at the end
    while (words >> word) {
        const Board before = boards.back();  // a copy: boards grows below
        if (rng.next() % 3 == 0) {  // a sibling: push, maybe evaluate, pop (the slot is reused by the real move)
            for (Move other : before.legal_moves()) {
                if (rng.next() % 4) continue;
                PieceChanges changes;
                const Board sibling = before.after(other, &changes);
                stack.push(sibling, changes);
                boards.push_back(sibling);
                if (rng.next() % 2) verify("sibling");
                stack.pop();
                boards.pop_back();
                break;
            }
        }
        const Move m = find_move(before, word);
        PieceChanges changes;
        const Board next = before.after(m, &changes);
        stack.push(next, changes);
        boards.push_back(next);
        ++c.plies;
        if (rng.next() % 3 == 0) { verify("line"); }
    }
    // evaluate at the end (a catch-up over every pending ply), then undo and re-evaluate at random depths
    verify("end");
    while (stack.depth() > 0) {
        stack.pop();
        boards.pop_back();
        if (rng.next() % 3 == 0) verify("pop");
    }
    verify("root");
    ++c.lines;
}

} // namespace

int main(int argc, char** argv) {
    if (argc < 3) return 2;
    try {
        const std::string mode = argv[2];
        const bool toy = argc > 3 && std::string(argv[3]) == "toy";
        const Network net = Network::parse(read_file(argv[1]), toy ? std::make_unique<ToyKing>() : nullptr);
        if (mode == "eval") {
            AccumulatorStack stack(net);
            for (std::string text; std::getline(std::cin, text);) {
                if (text.empty()) continue;
                const Board board = Board::from_fen(text);
                stack.refresh(board);
                const Accumulator& acc = stack.accumulator();
                const std::int64_t s = net.output_sum(acc, false), p = net.output_sum(acc, true);
                std::printf("%lld %d %d\n", (long long)s, centipawns(s), centipawns(p));
            }
        } else if (mode == "lines") {
            Counts c;
            std::uint64_t seed = 12345;
            for (std::string text; std::getline(std::cin, text);) {
                if (text.empty()) continue;
                check_line(net, text, c, seed++);
            }
            std::printf("lines=%ld plies=%ld evaluations=%ld peeks=%ld mismatches=%ld sums_differ=%ld\n", c.lines, c.plies,
                        c.evaluations, c.peeks, c.mismatches, c.sums_differ);
            return c.mismatches || c.sums_differ ? 1 : 0;
        } else if (mode == "kernels") {
            Rng rng{99};
            long bad = 0, trials = 0;
            for (int t = 0; t < 20000; ++t) {
                const int n = 64 * (1 + int(rng.next() % 4));
                std::vector<std::int16_t> in(n), rows(6 * n), a(n), w(n);
                const int range = t % 3 == 0 ? 30000 : (t % 3 == 1 ? 300 : 8);
                for (auto& v : in) v = std::int16_t(int(rng.next() % (2 * range + 1)) - range);
                for (auto& v : rows) v = std::int16_t(int(rng.next() % (2 * range + 1)) - range);
                for (auto& v : a) v = std::int16_t(int(rng.next() % 65536) - 32768);
                for (auto& v : w) v = std::int16_t(int(rng.next() % 16001) - 8000);
                const int adds = int(rng.next() % 3), subs = int(rng.next() % 3);
                const std::int16_t* add[4];
                const std::int16_t* sub[4];
                for (int i = 0; i < adds; ++i) add[i] = rows.data() + i * n;
                for (int i = 0; i < subs; ++i) sub[i] = rows.data() + (3 + i) * n;
                std::vector<std::int16_t> o1(n), o2(n);
                kernel::update_scalar(o1.data(), in.data(), add, adds, sub, subs, n);
#ifdef CORE_NNUE_NEON
                kernel::update_neon(o2.data(), in.data(), add, adds, sub, subs, n);
                bad += o1 != o2;
                bad += kernel::dot_scalar(a.data(), w.data(), n) != kernel::dot_neon(a.data(), w.data(), n);
#else
                o2 = o1;
#endif
                bad += o1 != o2;
                ++trials;
            }
#ifdef CORE_NNUE_NEON
            std::printf("vector=neon trials=%ld bad=%ld\n", trials, bad);
#else
            std::printf("vector=none trials=%ld bad=%ld\n", trials, bad);
#endif
            return bad ? 1 : 0;
        } else if (mode == "pop0") {
            AccumulatorStack stack(net);
            stack.refresh(Board::from_fen("4k3/8/8/8/8/8/8/4K3 w - - 0 1"));
            try { stack.pop(); } catch (const std::logic_error&) { std::printf("refused\n"); return 0; }
            std::printf("accepted\n");
            return 1;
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


def compiler() -> str | None:
    name = os.environ.get("CXX") or "c++"
    return name if shutil.which(name) else None


def build_driver(output: Path, flags: str = "-O3 -DNDEBUG") -> subprocess.CompletedProcess:
    """Compile the driver; ``flags`` replace the default optimisation flags (e.g. ``-DCORE_NNUE_NO_NEON``)."""
    source = output.with_suffix(".cpp")
    source.write_text(DRIVER)
    core = REPO_ROOT / "core"
    return subprocess.run(
        [compiler() or "c++", "-std=c++17", *flags.split(), "-ffp-contract=off", "-Wall", "-Wextra", "-Wpedantic",
         f"-I{core}", str(core / "board.cpp"), str(core / "nnue.cpp"), str(core / "nnue_int.cpp"), str(source), "-o", str(output)],
        capture_output=True, text=True, timeout=600)


def export_int(output: Path, weights: Path | None = None) -> Path:
    args = [sys.executable, str(REPO_ROOT / "scripts" / "export_net_for_core.py"), str(output), "--format", "int"]
    if weights is not None:
        args += ["--weights", str(weights)]
    done = subprocess.run(args, capture_output=True, text=True, timeout=300, cwd=REPO_ROOT)
    assert done.returncode == 0, done.stdout + done.stderr
    return output


def synthetic_int_nets(work: Path) -> dict[str, Path]:
    """Integer networks written directly (no float source): the shipped one, hidden 128, and three whose raw
    value passes the search clamp (+-29,871) in many positions, so that the clamp is on the search's path."""
    work.mkdir(parents=True, exist_ok=True)
    nets = {"shipped": export_int(work / "shipped.int.bin")}
    rng = np.random.default_rng(10101)

    def write(name, hidden, ft_sd, ft_mean, out_sd, out_bias, sign=1):
        q = {
            "ft_weight": np.rint(rng.normal(0, ft_sd, (768, hidden)) * ref.INT_QA).astype("<i2"),
            "ft_bias": np.rint(rng.normal(ft_mean, 0.3, hidden) * ref.INT_QA).astype("<i2"),
            "out_weight": np.rint(sign * np.clip(rng.normal(0, out_sd, 2 * hidden), -7.9, 7.9) * ref.INT_QB).astype("<i2"),
            "out_bias": int(round(out_bias * 2 ** (ref.INT_FT_SHIFT + ref.INT_OUT_SHIFT))),
        }
        assert ref.int_bounds_violation(q["ft_weight"], q["ft_bias"].astype(np.int64), q["out_weight"]) is None, name
        path = work / f"{name}.int.bin"
        path.write_bytes(export.encode_int(q))
        return path

    nets["hidden128"] = write("hidden128", 128, 0.15, 0.2, 0.1, 0.05)
    nets["wide"] = write("wide", 64, 0.3, 0.6, 7.5, 40.0)
    nets["wideneg"] = write("wideneg", 64, 0.3, 0.6, 7.5, -40.0, sign=-1)
    nets["saturated"] = write("saturated", 64, 0.3, 0.3, 0.5, 90.0)
    return nets


def many_pieces_fen() -> str:
    """Sixty-four pieces: every square occupied (no legal chess, but a FEN the engine accepts)."""
    return "KQRBNPkq/qrbnpKQR/BNPkqrbn/pKQRBNPk/qrbnpKQR/BNPkqrbn/pKQRBNPk/qrbnpkqr w - - 0 1"


def full_board_capture_lines(count: int, seed: int) -> list[str]:
    """Sixty-four pieces (one king each) and a legal capture: the largest first-layer sum a board can reach."""
    rng = random.Random(seed)
    lines: list[str] = []
    while len(lines) < count:
        board = chess.Board(None)
        squares = list(range(64))
        rng.shuffle(squares)
        board.set_piece_at(squares[0], chess.Piece(chess.KING, chess.WHITE))
        board.set_piece_at(squares[1], chess.Piece(chess.KING, chess.BLACK))
        for square in squares[2:]:
            board.set_piece_at(square, chess.Piece(rng.choice([chess.KNIGHT, chess.BISHOP, chess.ROOK, chess.QUEEN]),
                                                   rng.random() < 0.5))
        board.turn = rng.random() < 0.5
        captures = [m for m in board.legal_moves if board.is_capture(m)]
        if captures:
            lines.append(" ".join([board.fen(), rng.choice(captures).uci()]))
    return lines


def tight_net(path: Path) -> Path:
    """The largest first-layer sums the loader accepts: 64 inputs of 511 and a bias of 63 reach exactly 32,767."""
    q = {"ft_weight": np.full((768, 64), 511, "<i2"), "ft_bias": np.full(64, 63, "<i2"),
         "out_weight": np.full(128, 100, "<i2"), "out_bias": 0}
    assert ref.int_bounds_violation(q["ft_weight"], q["ft_bias"].astype(np.int64), q["out_weight"]) is None
    q["ft_weight"][0, 0] = 512  # one more unit would be refused
    assert ref.int_bounds_violation(q["ft_weight"], q["ft_bias"].astype(np.int64), q["out_weight"]) is not None
    q["ft_weight"][0, 0] = 511
    path.write_bytes(export.encode_int(q))
    return path


def run_driver(binary: Path, net: Path, mode: str, lines: list[str], *extra: str, timeout: int = 1800):
    return subprocess.run([str(binary), str(net), mode, *extra], input="\n".join(lines) + "\n", capture_output=True,
                          text=True, timeout=timeout)


def reference_parity(binary: Path, net: Path, count: int, seed: int = SEED) -> dict:
    """Core against NumPy reference: S, centipawns, and the portable kernels, on ``count`` positions."""
    boards = list(seeded_positions(count, seed))
    boards[0] = chess.Board(many_pieces_fen())
    done = run_driver(binary, net, "eval", [b.fen() for b in boards])
    assert done.returncode == 0, done.stderr
    rows = [line.split() for line in done.stdout.splitlines()]
    assert len(rows) == count
    reference = CoreIntNetworkEvaluator(net)
    sums_equal = cp_equal = portable_equal = 0
    lo, hi, beyond = 10**9, -(10**9), 0
    for board, (s, cp, cp_portable) in zip(boards, rows, strict=True):
        total = reference.evaluate_sum(board)
        sums_equal += total == int(s)
        cp_equal += reference.evaluate(board) == int(cp)
        portable_equal += int(cp) == int(cp_portable)
        lo, hi = min(lo, int(cp)), max(hi, int(cp))
        beyond += abs(int(cp)) > ref.STATIC_SCORE_LIMIT
    return {"positions": count, "seed": seed, "sums_equal": sums_equal, "centipawns_equal": cp_equal,
            "vector_equals_portable": portable_equal, "cp_range": [lo, hi], "past_the_clamp": beyond,
            "includes_a_64_piece_board": True}


# ------------------------------------------------------------------------------------------------ fixtures

@pytest.fixture(scope="session")
def work(tmp_path_factory):
    if compiler() is None:
        pytest.skip(f"C++ compiler {os.environ.get('CXX') or 'c++'!r} is unavailable (set CXX to select one)")
    return tmp_path_factory.mktemp("nnue_int")


@pytest.fixture(scope="session")
def driver(work):
    binary = work / "driver"
    build = build_driver(binary)
    assert build.returncode == 0, build.stdout + build.stderr
    return binary


@pytest.fixture(scope="session")
def nets(work):
    return synthetic_int_nets(work / "nets")


# ---------------------------------------------------------------------------------------------- exporter

def _arrays(hidden: int = 64, ft: float = 0.1, out: float = 0.1, ft_bias: float = 0.1) -> dict:
    return {"ft_weight": np.full((768, hidden), ft, "<f4"), "ft_bias": np.full(hidden, ft_bias, "<f4"),
            "out_weight": np.full(2 * hidden, out, "<f4"), "out_bias": np.zeros(1, "<f4")}


def test_quantise_matches_the_definition_and_round_trips():
    arrays = _arrays(64, ft=0.5, out=-0.25)
    arrays["ft_weight"][3, 5] = -1.0078125 * 0.5  # not a multiple of 2^-7: must round to nearest even
    arrays["out_bias"][0] = 0.375
    q = export.quantise_int(arrays)
    assert q["ft_weight"][0, 0] == 64 and q["out_weight"][0] == -1024 and q["out_bias"] == 0.375 * 2**19
    assert q["ft_weight"][3, 5] == np.rint(-1.0078125 * 0.5 * 128)
    data = export.encode_int(q)
    assert data == export.encode_int(q)  # deterministic
    info = ref.decode_int_network(data)
    assert info["hidden"] == 64 and np.array_equal(info["arrays"]["ft_weight"], q["ft_weight"])
    assert int(info["arrays"]["out_bias"]) == q["out_bias"]


@pytest.mark.parametrize(
    "key, value, message",
    [
        ("ft_weight", 300.0, "does not fit"),         # |w| * 128 beyond int16
        ("ft_weight", 5.0, "can overflow int16"),     # 64 inputs of 5.0 * 128 = 640: 40,960 > 32,767
        ("out_weight", 9.0, "does not fit"),          # |w2| * 4096 beyond int16
    ],
)
def test_exporter_refuses_what_cannot_be_represented_or_could_overflow(key, value, message):
    arrays = _arrays(64, ft=0.1, out=0.1)
    arrays[key][:] = value
    with pytest.raises(ValueError, match=message):
        export.quantise_int(arrays)


@pytest.mark.parametrize("key", ["ft_weight", "ft_bias", "out_weight", "out_bias"])
@pytest.mark.parametrize("bad", [float("nan"), float("inf"), float("-inf")])
def test_exporter_refuses_non_finite_values(key, bad):
    arrays = _arrays(64, ft=0.1, out=0.1)
    arrays[key].reshape(-1)[0] = bad
    with pytest.raises(ValueError, match="non-finite"):
        export.quantise_int(arrays)


def test_exporter_accepts_the_largest_representable_first_layer_sum():
    # 64 inputs of w each plus bias just fit int16 at the limit; one more unit does not
    limit = 32767
    w = (limit - 128) // 64  # integer weight so that 64 * w + bias <= 32767
    arrays = _arrays(64, ft=w / 128, out=0.0, ft_bias=1.0)
    export.quantise_int(arrays)
    arrays["ft_weight"][:] = (w + 2) / 128
    with pytest.raises(ValueError, match="can overflow"):
        export.quantise_int(arrays)


def test_core_loader_refuses_what_the_exporter_refuses(driver, nets, tmp_path):
    q = export.quantise_int(_arrays(256, ft=0.1, out=0.1))
    good = tmp_path / "good.bin"
    good.write_bytes(export.encode_int(q))
    assert run_driver(driver, good, "pop0", []).stdout.strip() == "refused"
    for name, change in {
        "weights overflow": lambda q: q["ft_weight"].__setitem__((slice(None), 0), 700),
        # 512 weights of -32768 (the exporter never writes -32768): QA * sum|w| = 2^31, one past int32
        "output too large": lambda q: q["out_weight"].__setitem__(slice(None), -32768),
    }.items():
        bad = {k: (v.copy() if hasattr(v, "copy") else v) for k, v in q.items()}
        change(bad)
        path = tmp_path / "bad.bin"
        path.write_bytes(export.encode_int(bad))  # the encoder does not check; the loader must
        done = run_driver(driver, path, "pop0", [])
        assert done.returncode == 3 and ("overflow" in done.stderr or "too large" in done.stderr), (name, done.stderr)
        with pytest.raises(ValueError):
            ref.decode_int_network(path.read_bytes())


def test_core_loader_refuses_damaged_files(driver, nets, tmp_path):
    data = bytearray(nets["shipped"].read_bytes())
    for label, mutated in {
        "magic": b"XXXX" + bytes(data[4:]),
        "truncated": bytes(data[:-100]),
        "flipped byte": bytes(data[:500]) + bytes([data[500] ^ 1]) + bytes(data[501:]),
        "exact-format magic": b"CBNN" + bytes(data[4:]),
    }.items():
        path = tmp_path / "damaged.bin"
        path.write_bytes(mutated)
        done = run_driver(driver, path, "pop0", [])
        assert done.returncode == 3 and "integer network file" in done.stderr, (label, done.stderr)


def test_scales_other_than_the_fixed_ones_are_refused(driver, nets, tmp_path):
    data = bytearray(nets["shipped"].read_bytes()[:-8])
    struct.pack_into("<I", data, 32, 8)
    path = tmp_path / "scale.bin"
    path.write_bytes(bytes(data) + struct.pack("<Q", ref.fnv1a64(bytes(data))))
    done = run_driver(driver, path, "pop0", [])
    assert done.returncode == 3 and "unsupported scales" in done.stderr


def test_quantisation_error_report_is_consistent(tmp_path):
    arrays = np.load(export.DEFAULT_WEIGHTS)
    data = export.encode_int(export.quantise_int({k: arrays[k] for k in export.WEIGHT_KEYS}))
    report = export.quantisation_error(export.DEFAULT_WEIGHTS, data, 300, 7)
    assert report["positions"] == 300
    assert 0 < report["mean_abs_difference_cp"] < report["largest_abs_difference_cp"] < 100
    assert report["largest_abs_difference_rounded_cp"] <= report["largest_abs_difference_cp"] + 1


# -------------------------------------------------------------------------------------- reference parity

def test_final_scale_and_rounding_are_floor_of_the_exact_value():
    from fractions import Fraction
    import math

    for total in list(range(-70000, 70000, 7)) + [655, 656, -655, -656, 2**31 - 1, -(2**31), 2**32, -(2**32)]:
        exact = Fraction(400 * total, 2**19)
        assert ref.int_centipawns(total) == math.floor(exact + Fraction(1, 2)), total


@pytest.mark.parametrize("name", ["shipped", "hidden128", "wide", "wideneg", "saturated"])
def test_reference_equals_the_core_bit_for_bit(driver, nets, name):
    stats = reference_parity(driver, nets[name], 1500)
    assert stats["sums_equal"] == stats["centipawns_equal"] == stats["vector_equals_portable"] == 1500
    if name in ("wide", "wideneg", "saturated"):
        assert stats["past_the_clamp"] >= 100, stats


def test_reference_equals_the_core_on_100000_positions(driver, nets):
    count = int(os.environ.get("NNUE_INT_POSITIONS", "100000"))
    stats = reference_parity(driver, nets["shipped"], count)
    assert stats["sums_equal"] == stats["centipawns_equal"] == stats["vector_equals_portable"] == count


def test_a_board_with_64_pieces_does_not_overflow(driver, nets):
    for name in ("shipped", "wide"):
        stats = reference_parity(driver, nets[name], 20)
        assert stats["sums_equal"] == 20


def test_reference_imports_nothing_from_the_train_group():
    done = subprocess.run([sys.executable, "-c", "import sys, chessbot.nn.core_reference; sys.exit('torch' in sys.modules)"],
                           cwd=REPO_ROOT, capture_output=True, timeout=120)
    assert done.returncode == 0


# ------------------------------------------------------------------------- incremental, lazy and vector

@pytest.mark.parametrize("name", ["shipped", "hidden128"])
def test_lazy_accumulator_equals_a_full_refresh_at_every_evaluation(driver, nets, name):
    lines = [" ".join([s, *m]) for s, m in random_lines(300, SEED + 1)]
    done = run_driver(driver, nets[name], "lines", lines)
    assert done.returncode == 0, done.stdout[-500:] + done.stderr
    assert "mismatches=0" in done.stdout and "sums_differ=0" in done.stdout


def test_capture_from_a_full_board_on_the_tightest_accepted_network(driver, tmp_path):
    net = tight_net(tmp_path / "tight.int.bin")
    lines = full_board_capture_lines(60, SEED + 11)
    done = run_driver(driver, net, "lines", lines)
    assert done.returncode == 0 and "mismatches=0" in done.stdout, done.stdout + done.stderr
    fens = [line.rsplit(" ", 1)[0] for line in lines]
    done = run_driver(driver, net, "eval", fens)
    reference = CoreIntNetworkEvaluator(net)
    for fen, row in zip(fens, done.stdout.splitlines(), strict=True):
        assert reference.evaluate_sum(chess.Board(fen)) == int(row.split()[0])
    # every first-layer value is the largest the loader allows: 32,767 (no wrap), clipped to 128 by the activation
    assert set(reference.accumulators(chess.Board(fens[0])).reshape(-1).tolist()) == {32767}


def test_king_dependent_feature_set_refreshes_the_right_views(driver, nets):
    lines = [" ".join([s, *m]) for s, m in random_lines(300, SEED + 2)]
    done = run_driver(driver, nets["shipped"], "lines", lines, "toy")
    assert done.returncode == 0, done.stdout[-500:] + done.stderr
    assert "mismatches=0" in done.stdout


def test_vector_kernels_run_and_agree(driver, nets):
    done = run_driver(driver, nets["shipped"], "kernels", [])
    assert done.returncode == 0, done.stdout + done.stderr
    assert "bad=0" in done.stdout


def test_portable_build_gives_the_same_integers(work, driver, nets):
    portable = work / "driver_portable"
    build = build_driver(portable, "-O3 -DNDEBUG -DCORE_NNUE_NO_NEON")
    assert build.returncode == 0, build.stdout + build.stderr
    fens = [b.fen() for b in seeded_positions(2000, SEED + 5)]
    a = run_driver(driver, nets["shipped"], "eval", fens)
    b = run_driver(portable, nets["shipped"], "eval", fens)
    assert a.returncode == b.returncode == 0 and a.stdout == b.stdout
    assert "vector=none" in run_driver(portable, nets["shipped"], "kernels", []).stdout


def test_pop_at_depth_zero_is_refused(driver, nets):
    assert run_driver(driver, nets["shipped"], "pop0", []).stdout.strip() == "refused"


def test_clean_under_address_and_undefined_behaviour_sanitizers(work, nets):
    binary = work / "driver_asan"
    build = build_driver(binary, SANITIZE_FLAGS)
    assert build.returncode == 0, build.stdout + build.stderr
    fens = [b.fen() for b in seeded_positions(1500, SEED + 6)] + [many_pieces_fen()]
    lines = [" ".join([s, *m]) for s, m in random_lines(120, SEED + 7)] + full_board_capture_lines(20, SEED + 8)
    for name in ("shipped", "wide"):
        for mode, data, extra in (("eval", fens, ()), ("lines", lines, ()), ("lines", lines[:40], ("toy",)), ("kernels", [], ())):
            done = run_driver(binary, nets[name], mode, data, *extra)
            assert done.returncode == 0 and done.stderr == "", (name, mode, done.stdout[-300:], done.stderr[-800:])


def test_no_clock_randomness_or_floating_point_in_the_integer_evaluator():
    text = (REPO_ROOT / "core" / "nnue_int.cpp").read_text() + (REPO_ROOT / "core" / "nnue_int.hpp").read_text()
    code = "\n".join(line.split("//")[0] for line in text.splitlines())
    for word in ("chrono", "rand(", "random", "double", "float ", "time(", "fma"):
        assert word not in code, word


def _tight_file(path: Path, weight: int, bias: int) -> Path:
    q = {"ft_weight": np.full((768, 64), weight, "<i2"), "ft_bias": np.full(64, bias, "<i2"),
         "out_weight": np.zeros(128, "<i2"), "out_bias": 0}
    path.write_bytes(export.encode_int(q))
    return path


@pytest.mark.parametrize("weight, bias, accepted", [
    (511, 63, True),     # 64 * 511 + 63 = 32,767: the largest sum int16 holds
    (511, 64, False),    # 32,768
    (-511, -64, True),   # -64 * 511 - 64 = -32,768: the smallest
    (-511, -65, False),  # -32,769
])
def test_engine_loader_overflow_bound_is_exact_at_its_edge(work, tmp_path, weight, bias, accepted):
    from scripts import run_core_wired as wired

    binary = wired.build_core(work / "engine-bound") if not (work / "engine-bound").exists() else work / "engine-bound"
    net = _tight_file(tmp_path / "tight.bin", weight, bias)
    done = subprocess.run([str(binary)], input=f"setoption name EvalFile value {net}\nquit\n", capture_output=True,
                          text=True, timeout=120)
    assert ("info string error" not in done.stdout) == accepted, done.stdout
    if not accepted:
        assert "overflow" in done.stdout
