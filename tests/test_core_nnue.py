"""Prove the compiled network evaluation against the NumPy evaluator.

What is checked (``core/nnue.*``, ``core/tools/nnue_check.cpp``):

* ``scripts/export_net_for_core.py`` writes a file the core loads and refuses a damaged one;
* on 100,000 seeded positions the core's centipawns equal ``chessbot.nn.infer`` within a
  stated floating-point tolerance, and every position where the rounded integer differs
  is one where NumPy's own value lies within that tolerance of a rounding boundary;
* on seeded random move sequences (castling, en passant, promotions, captures, king
  moves) the incrementally updated first layer equals a full refresh after every move and
  after every undo, exactly;
* the same under AddressSanitizer and UBSan.

Everything compiles a private binary and skips when no C++ compiler is available.  The same
module writes the summaries in ``results/core-nnue-v1/``::

    uv run python tests/test_core_nnue.py --work SCRATCH_DIR --out results/core-nnue-v1
"""

from __future__ import annotations

import json
import os
import random
import shutil
import statistics
import subprocess
import sys
from pathlib import Path

import chess
import numpy as np
import pytest

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT))

from chessbot.nn.infer import NetworkEvaluator  # noqa: E402
from scripts import export_net_for_core as export  # noqa: E402

SEED = 7501
POSITIONS = int(os.environ.get("NNUE_POSITIONS", "100000"))
LINES = int(os.environ.get("NNUE_LINES", "3000"))
TOLERANCE_CP = 1e-3  # stated bound on |core - NumPy| in unrounded centipawns
SANITIZE_FLAGS = "-O1 -g -fsanitize=address,undefined -fno-sanitize-recover=all"

SPECIAL_STARTS = [
    "r3k2r/pppqpppp/2n2n2/3p4/3P4/2N2N2/PPPQPPPP/R3K2R w KQkq - 0 1",
    "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1",
    "r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 0 1",
    "4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 2",
    "4k3/8/8/8/3Pp3/8/8/4K3 b - d3 0 2",
    "1r5k/P7/8/8/8/8/7p/K5R1 w - - 0 1",
    "7k/7P/8/8/8/8/p7/1R5K b - - 0 1",
    "r1bqk2r/pP1p1ppp/2n2n2/2b1p3/8/5N2/PPPP1PpP/RNBQK2R w KQkq - 0 1",
]


# ---------------------------------------------------------------- building

def _compiler() -> str:
    compiler = os.environ.get("CXX") or "c++"
    if shutil.which(compiler) is None:
        pytest.skip(f"C++ compiler {compiler!r} is unavailable (set CXX to select one)")
    return compiler


def build_check(output: Path, flags: str | None = None) -> subprocess.CompletedProcess:
    env = dict(os.environ)
    if flags is not None:
        env["NNUE_CHECK_FLAGS"] = flags
    return subprocess.run(
        ["sh", "core/tools/build_nnue_check.sh", str(output)],
        cwd=REPO_ROOT, capture_output=True, text=True, timeout=300, env=env,
    )


def export_net(output: Path, weights: Path | None = None) -> Path:
    args = [sys.executable, str(REPO_ROOT / "scripts" / "export_net_for_core.py"), str(output)]
    if weights is not None:
        args += ["--weights", str(weights)]
    done = subprocess.run(args, capture_output=True, text=True, timeout=120, cwd=REPO_ROOT)
    assert done.returncode == 0, done.stdout + done.stderr
    return output


def run_tool(binary: Path, net: Path, mode: str, lines: list[str], *extra: str, timeout: int = 900):
    return subprocess.run(
        [str(binary), str(net), mode, *extra],
        input="\n".join(lines) + "\n", capture_output=True, text=True, timeout=timeout,
    )


@pytest.fixture(scope="session")
def check_binary(tmp_path_factory):
    _compiler()
    binary = tmp_path_factory.mktemp("nnue") / "nnue_check"
    build = build_check(binary)
    assert build.returncode == 0, build.stdout + build.stderr
    return binary


@pytest.fixture(scope="session")
def net_file(tmp_path_factory):
    return export_net(tmp_path_factory.mktemp("net") / "eval_net.bin")


# ---------------------------------------------------------------- positions and lines

def _special(board: chess.Board, move: chess.Move) -> bool:
    return (
        move.promotion is not None
        or board.is_castling(move)
        or board.is_en_passant(move)
        or board.is_capture(move)
        or board.piece_type_at(move.from_square) == chess.KING
    )


def random_lines(count: int, seed: int, max_plies: int = 90):
    """Seeded random games as ``(start_fen, [uci moves])``, biased towards the special moves."""
    rng = random.Random(seed)
    for game in range(count):
        start = chess.STARTING_FEN if game % 3 == 0 else SPECIAL_STARTS[game % len(SPECIAL_STARTS)]
        board = chess.Board(start)
        moves: list[str] = []
        for _ in range(rng.randint(10, max_plies)):
            legal = list(board.legal_moves)
            if not legal:
                break
            rare = [m for m in legal if board.is_en_passant(m) or board.is_castling(m)]
            special = [m for m in legal if _special(board, m)]
            if rare and rng.random() < 0.7:  # en passant and castling are rare in random play
                move = rng.choice(rare)
            else:
                move = rng.choice(special) if special and rng.random() < 0.45 else rng.choice(legal)
            moves.append(move.uci())
            board.push(move)
        yield start, moves


def random_placement(rng: random.Random) -> chess.Board:
    """Any placement the network can see: both kings, 0-30 other pieces, pawns off the back ranks."""
    board = chess.Board(None)
    squares = rng.sample(range(64), 2 + rng.randint(0, 30))
    board.set_piece_at(squares[0], chess.Piece(chess.KING, chess.WHITE))
    board.set_piece_at(squares[1], chess.Piece(chess.KING, chess.BLACK))
    for square in squares[2:]:
        kind = rng.choice([chess.PAWN, chess.KNIGHT, chess.BISHOP, chess.ROOK, chess.QUEEN])
        if kind == chess.PAWN and square // 8 in (0, 7):
            kind = chess.KNIGHT
        board.set_piece_at(square, chess.Piece(kind, rng.random() < 0.5))
    board.turn = rng.random() < 0.5
    return board


def seeded_positions(count: int, seed: int = SEED):
    """``count`` distinct network inputs (placement and side to move): playouts and random placements."""
    rng = random.Random(seed)
    seen: set[str] = set()
    game = 0
    while len(seen) < count:
        if rng.random() < 0.1:
            candidates = [random_placement(rng)]
        else:
            start = chess.STARTING_FEN if game % 2 == 0 else SPECIAL_STARTS[game // 2 % len(SPECIAL_STARTS)]
            game += 1
            board = chess.Board(start)
            candidates = []
            for _ in range(rng.randint(20, 140)):
                legal = list(board.legal_moves)
                if not legal:
                    break
                captures = [m for m in legal if board.is_capture(m)]
                board.push(rng.choice(captures) if captures and rng.random() < 0.3 else rng.choice(legal))
                candidates.append(board.copy(stack=False))
        for board in candidates:
            key = board.board_fen() + ("w" if board.turn else "b")
            if key not in seen and len(seen) < count:
                seen.add(key)
                yield board


def line_text(start: str, moves: list[str]) -> str:
    return " ".join([start, *moves])


# ---------------------------------------------------------------- the measurements

class FixedPointOracle:
    """NumPy replica of the core's own arithmetic, independent of the C++ code.

    First layer: int64 sums of ``rint(W * 2^40)`` rows plus bias.  Output layer: the clipped sums
    scaled by 2^-40, float64 products added strictly in index order (``cumsum`` is sequential,
    not pairwise), plus the bias, times 400.  The core must reproduce it bit for bit.
    """

    def __init__(self, path: Path = export.DEFAULT_WEIGHTS):
        with np.load(path, allow_pickle=False) as data:
            fixed = lambda a: np.rint(np.ldexp(a.astype(np.float64), 40)).astype(np.int64)  # noqa: E731
            self.weight, self.bias = fixed(data["ft_weight"]), fixed(data["ft_bias"])
            self.out_weight = data["out_weight"].astype(np.float64)
            self.out_bias = float(data["out_bias"][0])

    def __call__(self, board: chess.Board) -> float:
        us, them = NetworkEvaluator._active_features(board)
        acc = np.concatenate((self.bias + self.weight[us].sum(axis=0), self.bias + self.weight[them].sum(axis=0)))
        x = np.clip(np.ldexp(acc.astype(np.float64), -40), 0.0, 1.0)
        return 400.0 * (float(np.cumsum(x * self.out_weight)[-1]) + self.out_bias)


def evaluation_parity(binary: Path, net: Path, count: int, evaluator: NetworkEvaluator | None = None) -> dict:
    boards = list(seeded_positions(count))
    evaluator = evaluator or NetworkEvaluator()
    fens = [board.fen() for board in boards]
    done = run_tool(binary, net, "eval", fens)
    assert done.returncode == 0, done.stderr
    rows = [line.split() for line in done.stdout.splitlines()]
    assert len(rows) == count
    core_cp = np.array([int(r[0]) for r in rows])
    core_float = np.array([float(r[1]) for r in rows])
    numpy_float = np.array([evaluator.evaluate_float(b) for b in boards])
    numpy_cp = np.array([evaluator(b) for b in boards])
    oracle = FixedPointOracle()
    oracle_float = np.array([oracle(b) for b in boards])
    diff = np.abs(core_float - numpy_float)
    different = np.flatnonzero(core_cp != numpy_cp)
    # A rounded value can only differ where NumPy's unrounded value is within the float
    # difference of a boundary x.5; show it for every one of them.
    to_boundary = np.abs(np.abs(numpy_float - np.floor(numpy_float)) - 0.5)
    unexplained = [int(i) for i in different if to_boundary[i] > TOLERANCE_CP]
    return {
        "positions": count,
        "seed": SEED,
        "bit_equal_to_fixed_point_oracle": int((core_float == oracle_float).sum()),
        "rounded_equal_to_oracle": int((core_cp == np.rint(oracle_float)).sum()),
        "rounded_equal": int((core_cp == numpy_cp).sum()),
        "rounded_different": int(different.size),
        "rounded_different_fraction": float(different.size / count),
        "max_abs_diff_cp": float(diff.max()),
        "mean_abs_diff_cp": float(diff.mean()),
        "p99_abs_diff_cp": float(np.quantile(diff, 0.99)),
        "max_rounded_diff_cp": int(np.abs(core_cp - numpy_cp).max()),
        "tolerance_cp": TOLERANCE_CP,
        "differences_beyond_tolerance": int((diff > TOLERANCE_CP).sum()),
        "rounded_differences_not_explained_by_tolerance": unexplained,
        "worst_boundary_distance_of_a_rounded_difference_cp":
            float(to_boundary[different].max()) if different.size else None,
        "cp_range": [int(numpy_cp.min()), int(numpy_cp.max())],
    }


def incremental_check(binary: Path, net: Path, count: int, seed: int = SEED + 1) -> dict:
    lines = [line_text(start, moves) for start, moves in random_lines(count, seed)]
    done = run_tool(binary, net, "check", lines)
    assert done.returncode == 0, done.stdout + done.stderr
    fields = dict(item.split("=") for item in done.stdout.split())
    return {key: int(value) for key, value in fields.items()} | {"seed": seed}


def benchmark(binary: Path, net: Path, lines_count: int = 600, rounds: int = 9) -> dict:
    lines = [line_text(s, m) for s, m in random_lines(lines_count, SEED + 2, max_plies=70)]
    loads = [os.getloadavg()]
    done = run_tool(binary, net, "bench", lines, str(rounds))
    loads.append(os.getloadavg())
    assert done.returncode == 0, done.stderr
    per = {"refresh": [], "incremental": []}
    checksums: dict[int, set[str]] = {}
    evals = 0
    for line in done.stdout.splitlines():
        item = dict(part.split("=") for part in line.split())
        evals = int(item["evals"])
        per[item["strategy"]].append(evals / float(item["seconds"]))
        checksums.setdefault(int(item["round"]), set()).add(item["checksum"])
    assert all(len(v) == 1 for v in checksums.values()), "the two strategies must evaluate identically"

    def summary(values):
        med = statistics.median(values)
        return {"median": med, "min": min(values), "max": max(values), "relative_spread": (max(values) - min(values)) / med,
                "per_round": values}

    ratios = [i / r for i, r in zip(per["incremental"], per["refresh"], strict=True)]
    return {
        "evaluations_per_round": evals, "rounds": rounds, "lines": lines_count,
        "refresh_evals_per_s": summary(per["refresh"]),
        "incremental_evals_per_s": summary(per["incremental"]),
        "incremental_over_refresh": summary(ratios),
        "provisional": max(summary(per["refresh"])["relative_spread"],
                           summary(per["incremental"])["relative_spread"]) > 0.15,
        "load_average_1_5_15_before_and_after": loads,
        "logical_cpus": os.cpu_count(),
        "note": "each round times both strategies over the same lines, the order alternating; both make every "
                "move with Board::after, which is part of the time",
    }


def sanitizer_run(output_dir: Path, net: Path) -> dict:
    binary = output_dir / "nnue_check_asan"
    build = build_check(binary, SANITIZE_FLAGS)
    if build.returncode != 0:
        return {"built": False, "build_output": (build.stdout + build.stderr)[-2000:]}
    positions = [b.fen() for b in seeded_positions(3000, SEED + 3)]
    lines = [line_text(s, m) for s, m in random_lines(500, SEED + 4)]
    results = {"built": True, "flags": SANITIZE_FLAGS}
    for name, mode, data, extra in (("eval", "eval", positions, ()), ("check", "check", lines, ()),
                                    ("bench", "bench", lines[:40], ("1",))):
        done = run_tool(binary, net, mode, data, *extra, timeout=1800)
        results[name] = {"exit_status": done.returncode, "stderr": done.stderr[-2000:],
                         "stdout_tail": done.stdout.splitlines()[-1] if done.stdout else ""}
    results["clean"] = all(results[k]["exit_status"] == 0 and results[k]["stderr"] == "" for k in ("eval", "check", "bench"))
    return results


# ---------------------------------------------------------------- tests

def test_export_round_trip_and_determinism(tmp_path):
    first = export_net(tmp_path / "a.bin")
    second = export_net(tmp_path / "b.bin")
    assert first.read_bytes() == second.read_bytes()
    info = export.decode(first.read_bytes())
    assert (info["contract"], info["inputs"], info["hidden"]) == ("psq768-v1", 768, 256)
    with np.load(export.DEFAULT_WEIGHTS, allow_pickle=False) as data:
        for key in export.WEIGHT_KEYS:
            np.testing.assert_array_equal(info["arrays"][key], data[key].astype("<f4"))


def test_export_refuses_pickled_and_malformed_weights(tmp_path):
    pickled = tmp_path / "pickled.npz"
    np.savez(pickled, ft_weight=np.array([{"a": 1}], dtype=object), ft_bias=np.zeros(64),
             out_weight=np.zeros(128), out_bias=np.zeros(1))
    with pytest.raises(ValueError):
        export.read_arrays(pickled, "psq768-v1")
    wrong = tmp_path / "wrong.npz"
    np.savez(wrong, ft_weight=np.zeros((768, 64)), ft_bias=np.zeros(64), out_weight=np.zeros(64), out_bias=np.zeros(1))
    with pytest.raises(ValueError, match="out_weight"):
        export.read_arrays(wrong, "psq768-v1")
    nonfinite = tmp_path / "nan.npz"
    weight = np.zeros((768, 64))
    weight[3, 3] = np.nan
    np.savez(nonfinite, ft_weight=weight, ft_bias=np.zeros(64), out_weight=np.zeros(128), out_bias=np.zeros(1))
    with pytest.raises(ValueError, match="non-finite"):
        export.read_arrays(nonfinite, "psq768-v1")


def test_core_refuses_damaged_files(check_binary, net_file, tmp_path):
    data = bytearray(net_file.read_bytes())
    fen = [chess.STARTING_FEN]
    cases = {}
    flipped = bytearray(data)
    flipped[1000] ^= 0x01
    cases["checksum"] = bytes(flipped)
    cases["truncated"] = bytes(data[:-100])
    cases["magic"] = b"XXXX" + bytes(data[4:])
    renamed = bytearray(data[:8] + b"kb-unknown".ljust(16, b"\0") + data[24:-8])
    cases["contract"] = bytes(renamed) + export.struct.pack("<Q", export.fnv1a64(bytes(renamed)))
    for name, content in cases.items():
        path = tmp_path / f"{name}.bin"
        path.write_bytes(content)
        done = run_tool(check_binary, path, "eval", fen)
        assert done.returncode == 2, name
        assert "network file" in done.stderr, (name, done.stderr)
    missing = run_tool(check_binary, tmp_path / "nope.bin", "eval", fen)
    assert missing.returncode == 2


def test_other_hidden_sizes_match_numpy(check_binary, tmp_path):
    rng = np.random.default_rng(3)
    positions = list(seeded_positions(300, seed=11))
    for hidden in (64, 128):
        weights = tmp_path / f"net{hidden}.npz"
        np.savez(weights, ft_weight=rng.normal(0, 0.15, (768, hidden)).astype(np.float32),
                 ft_bias=rng.normal(0.2, 0.2, hidden).astype(np.float32),
                 out_weight=rng.normal(0, 0.1, 2 * hidden).astype(np.float32),
                 out_bias=np.array([0.05], dtype=np.float32))
        net = export_net(tmp_path / f"net{hidden}.bin", weights)
        done = run_tool(check_binary, net, "eval", [b.fen() for b in positions])
        assert done.returncode == 0, done.stderr
        evaluator = NetworkEvaluator(weights)
        for board, row in zip(positions, done.stdout.splitlines(), strict=True):
            assert abs(float(row.split()[1]) - evaluator.evaluate_float(board)) < TOLERANCE_CP


def _expected_changes(board: chess.Board, move: chess.Move) -> list[str]:
    """The documented order: victim off, mover off, mover (or promoted piece) on, rook off, rook on."""
    turn = int(board.turn)
    piece = board.piece_type_at(move.from_square)
    out = []
    if board.is_en_passant(move):
        victim = move.to_square + (-8 if board.turn else 8)
        out.append(f"-{chess.PAWN},{1 - turn},{victim}")
    elif board.is_capture(move):
        out.append(f"-{board.piece_type_at(move.to_square)},{1 - turn},{move.to_square}")
    out.append(f"-{piece},{turn},{move.from_square}")
    out.append(f"+{move.promotion or piece},{turn},{move.to_square}")
    if board.is_castling(move):
        kingside = chess.square_file(move.to_square) > chess.square_file(move.from_square)
        rook_from = move.from_square + 3 if kingside else move.from_square - 4
        rook_to = move.from_square + 1 if kingside else move.from_square - 1
        out += [f"-{chess.ROOK},{turn},{rook_from}", f"+{chess.ROOK},{turn},{rook_to}"]
    return out


def test_piece_change_order_is_pinned_for_every_move_kind(check_binary, net_file):
    fens = [chess.STARTING_FEN, *SPECIAL_STARTS, "r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 0 1",
            "r3k2r/1P4P1/8/8/8/8/1p4p1/R3K2R w KQkq - 0 1", "4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 2"]
    fens += [b.fen() for b in seeded_positions(300, seed=21)]
    done = run_tool(check_binary, net_file, "changes", fens)  # one list is reused for every move
    assert done.returncode == 0, done.stderr
    rows = iter(done.stdout.splitlines())
    kinds = set()
    for fen in fens:
        board = chess.Board(fen)
        for move in board.legal_moves:
            expected = [move.uci(), *_expected_changes(board, move)]
            assert next(rows).split() == expected, (fen, move.uci())
            kinds.add("castle" if board.is_castling(move) else "ep" if board.is_en_passant(move)
                      else "promo-capture" if move.promotion and board.is_capture(move)
                      else "promo" if move.promotion else "capture" if board.is_capture(move) else "quiet")
    assert next(rows, None) is None
    assert kinds == {"castle", "ep", "promo-capture", "promo", "capture", "quiet"}


def test_pop_at_depth_zero_is_refused(check_binary, net_file):
    done = run_tool(check_binary, net_file, "pop0", [])
    assert done.returncode == 0 and done.stdout.strip() == "refused"


def _hand_built(out_weight: np.ndarray, out_bias: float = 0.0, hidden: int = 256, ft_bias: float = 2.0) -> dict:
    return {"ft_weight": np.zeros((768, hidden), "<f4"), "ft_bias": np.full(hidden, ft_bias, "<f4"),
            "out_weight": out_weight.astype("<f4"), "out_bias": np.array([out_bias], "<f4")}


@pytest.mark.parametrize("weight", [1e5, 3e38])
def test_unbounded_output_layer_is_refused_by_exporter_and_loader(check_binary, tmp_path, weight):
    arrays = _hand_built(np.full(512, weight))
    npz = tmp_path / "big.npz"
    np.savez(npz, **arrays)
    with pytest.raises(ValueError, match="output layer too large"):
        export.read_arrays(npz, "psq768-v1")
    done = subprocess.run([sys.executable, str(REPO_ROOT / "scripts" / "export_net_for_core.py"),
                           str(tmp_path / "x.bin"), "--weights", str(npz)], capture_output=True, text=True)
    assert done.returncode != 0 and not (tmp_path / "x.bin").exists()
    hand = tmp_path / "hand.bin"  # a valid file (right checksum) that the exporter would never write
    hand.write_bytes(export.encode(arrays))
    done = run_tool(check_binary, hand, "eval", [chess.STARTING_FEN])
    assert done.returncode == 2 and "output layer too large" in done.stderr, done.stderr


def test_output_layer_just_below_the_bound_loads(check_binary, tmp_path):
    ok = tmp_path / "ok.bin"  # 400 * 512 * w is just below 2^30
    ok.write_bytes(export.encode(_hand_built(np.full(512, 0.999 * 2**30 / (400 * 512)))))
    done = run_tool(check_binary, ok, "eval", [chess.STARTING_FEN])
    assert done.returncode == 0, done.stderr
    cp = int(done.stdout.split()[0])
    assert 0 < cp <= 2**30


def test_loader_accepts_only_the_hidden_sizes_the_exporter_writes(check_binary, tmp_path):
    for hidden in (7, 100):
        path = tmp_path / f"h{hidden}.bin"
        path.write_bytes(export.encode(_hand_built(np.zeros(2 * hidden), hidden=hidden)))
        done = run_tool(check_binary, path, "eval", [chess.STARTING_FEN])
        assert done.returncode == 2 and "hidden size" in done.stderr, hidden


def test_evaluation_equals_numpy_on_100000_positions(check_binary, net_file):
    stats = evaluation_parity(check_binary, net_file, POSITIONS)
    assert stats["positions"] == POSITIONS
    assert stats["bit_equal_to_fixed_point_oracle"] == POSITIONS, stats
    assert stats["rounded_equal_to_oracle"] == POSITIONS, stats
    assert stats["differences_beyond_tolerance"] == 0, stats
    assert stats["max_abs_diff_cp"] < TOLERANCE_CP, stats
    assert stats["rounded_differences_not_explained_by_tolerance"] == [], stats
    assert stats["max_rounded_diff_cp"] <= 1, stats


def test_incremental_state_equals_full_refresh(check_binary, net_file):
    counts = incremental_check(check_binary, net_file, LINES)
    assert counts["mismatches"] == 0, counts
    assert counts["lines"] == LINES and counts["undos"] == counts["plies"]
    # the sequences really contain every kind of move that changes pieces in unusual ways
    assert counts["castles"] >= LINES // 10 and counts["en_passant"] >= LINES // 20, counts
    assert counts["promotions"] >= LINES // 10 and counts["captures"] >= LINES and counts["king_moves"] >= LINES, counts


def test_known_special_moves(check_binary, net_file):
    lines = [
        "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1 e1g1 e8c8 a1e1 d8d1 e1d1",
        "4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 2 e5d6 e8d7 e1d2",
        "1r5k/P7/8/8/8/8/7p/K5R1 w - - 0 1 a7b8q h8h7 b8b2",
        "7k/7P/8/8/8/8/p7/1R5K b - - 0 1 a2b1n h1g2",
    ]
    done = run_tool(check_binary, net_file, "check", lines)
    assert done.returncode == 0, done.stdout
    assert "mismatches=0" in done.stdout and "castles=2" in done.stdout and "en_passant=1" in done.stdout


def test_benchmark_strategies_agree(check_binary, net_file):
    stats = benchmark(check_binary, net_file, lines_count=30, rounds=2)
    assert stats["evaluations_per_round"] > 0
    assert len(stats["refresh_evals_per_s"]["per_round"]) == 2


def test_no_clock_and_no_randomness_in_the_evaluator():
    import re

    source = "".join((REPO_ROOT / "core" / name).read_text() for name in ("nnue.cpp", "nnue.hpp"))
    code = re.sub(r"//[^\n]*", "", source)  # the header comments say "no clock, no randomness"
    for forbidden in ("chrono", "<ctime>", "time(", "clock(", "rand(", "random", "mt19937", "getenv"):
        assert forbidden not in code, forbidden


def test_clean_under_address_and_undefined_behaviour_sanitizers(tmp_path, net_file):
    _compiler()
    binary = tmp_path / "nnue_check_asan"
    build = build_check(binary, SANITIZE_FLAGS)
    if build.returncode != 0:
        pytest.skip("this compiler cannot build with -fsanitize=address,undefined")
    positions = [b.fen() for b in seeded_positions(400, SEED + 3)]
    lines = [line_text(s, m) for s, m in random_lines(120, SEED + 4)]
    for mode, data, extra in (("eval", positions, ()), ("check", lines, ()), ("bench", lines[:20], ("1",))):
        done = run_tool(binary, net_file, mode, data, *extra, timeout=1200)
        assert done.returncode == 0 and done.stderr == "", (mode, done.stderr[-2000:])


# ---------------------------------------------------------------- the summaries

def main() -> None:
    import argparse
    import platform

    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--out", type=Path, default=REPO_ROOT / "results" / "core-nnue-v1")
    parser.add_argument("--positions", type=int, default=POSITIONS)
    parser.add_argument("--lines", type=int, default=LINES)
    parser.add_argument("--rounds", type=int, default=9)
    parser.add_argument("--speed-only", action="store_true", help="redo only speed.json (the measurement load disturbs most)")
    parser.add_argument("--work", type=Path, required=True, help="scratch directory for the binaries and the exported file")
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    args.work.mkdir(parents=True, exist_ok=True)
    binary = args.work / "nnue_check"
    build = build_check(binary)
    assert build.returncode == 0, build.stdout + build.stderr
    net = export_net(args.work / "eval_net.bin")

    def save(name: str, report: dict) -> None:
        text = json.dumps(report, indent=2, allow_nan=False) + "\n"
        (args.out / name).write_text(text)
        print(f"== {name}\n{text}")

    if not args.speed_only:
        save("evaluation-parity.json", evaluation_parity(binary, net, args.positions))
        save("incremental.json", incremental_check(binary, net, args.lines))
        save("sanitizers.json", sanitizer_run(args.work, net))
    # Speed last and alone: it is the measurement most disturbed by machine load.
    report = benchmark(binary, net, rounds=args.rounds)
    report["machine"] = {"system": platform.system(), "machine": platform.machine(),
                         "compiler": subprocess.run([os.environ.get("CXX") or "c++", "--version"],
                                                    capture_output=True, text=True).stdout.splitlines()[0]}
    save("speed.json", report)


if __name__ == "__main__":
    main()
