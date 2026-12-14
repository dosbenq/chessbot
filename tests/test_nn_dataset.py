"""The dataset reader (chessbot/nn/dataset.py) and the builder script (scripts/build_dataset.py).

Everything here runs on tiny fixtures generated inside the tests: no download, no data
directory.  Tests that need the optional ``train`` group are skipped without it.
"""

import collections
import hashlib
import importlib.util
import json
import random
import struct
import subprocess
import sys
from pathlib import Path

import chess
import numpy as np
import pytest

from chessbot.nn import dataset as D
from chessbot.nn import features as F

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "build_dataset.py"
_spec = importlib.util.spec_from_file_location("build_dataset_script", SCRIPT)
B = importlib.util.module_from_spec(_spec)
sys.modules["build_dataset_script"] = B
_spec.loader.exec_module(B)


# ----------------------------------------------------------------------------- reader


def random_boards(count, seed=0):
    rng = random.Random(seed)
    boards = []
    while len(boards) < count:
        board = chess.Board()
        for _ in range(rng.randint(2, 120)):
            moves = list(board.legal_moves)
            if not moves:
                break
            board.push(rng.choice(moves))
        boards.append(board)
    return boards


def write_fixture(data_dir, n_by_split=None, seed=0):
    n_by_split = n_by_split or {"train": 23, "val": 5, "test": 4}
    boards = random_boards(sum(n_by_split.values()), seed)
    rng = np.random.default_rng(seed)
    start = 0
    for split, n in n_by_split.items():
        chunk = boards[start : start + n]
        start += n
        x = np.stack([F.encode(b) for b in chunk])
        y = rng.integers(-F.TARGET_CLIP, F.TARGET_CLIP + 1, n).astype(np.int16)
        white = np.array([b.turn for b in chunk], np.uint8)
        depth = rng.integers(20, 60, n).astype(np.uint8)
        D.array_path(data_dir, split, "x").parent.mkdir(parents=True, exist_ok=True)
        for name, array in (("x", x), ("y", y), ("white_to_move", white), ("depth", depth)):
            np.save(D.array_path(data_dir, split, name), array)
    return boards


def test_load_split_and_validate(tmp_path):
    write_fixture(tmp_path)
    train = D.load_split(tmp_path, "train")
    assert len(train) == 23 and train.x.shape == (23, 2, 32) and train.x.dtype == np.uint16
    assert train.y.dtype == np.int16
    D.validate(train)
    for split in D.SPLITS:
        D.validate(D.load_split(tmp_path, split, mmap=True))
    mapped = D.load_split(tmp_path, "val", mmap=True)
    assert isinstance(mapped.x, np.memmap)


def test_batches_cover_every_row_once(tmp_path):
    write_fixture(tmp_path)
    train = D.load_split(tmp_path, "train")
    batches = list(D.iter_batches(train, 5))
    assert [len(b.y) for b in batches] == [5, 5, 5, 5, 3]
    assert np.array_equal(np.concatenate([b.y for b in batches]), train.y)
    assert np.array_equal(np.concatenate([b.us for b in batches]), train.x[:, 0])
    assert np.array_equal(np.concatenate([b.them for b in batches]), train.x[:, 1])
    assert batches[0].us.shape == (5, 32) and batches[0].us.dtype == np.uint16
    assert [len(b.y) for b in D.iter_batches(train, 5, drop_last=True)] == [5, 5, 5, 5]


def test_shuffle_is_a_deterministic_permutation(tmp_path):
    write_fixture(tmp_path)
    train = D.load_split(tmp_path, "train")

    def rows(**kw):
        return [(b.us.tobytes(), int(y)) for b in D.iter_batches(train, 4, shuffle=True, **kw) for y in b.y]

    first, again = rows(seed=1, epoch=0), rows(seed=1, epoch=0)
    assert first == again
    assert rows(seed=1, epoch=1) != first
    assert sorted(y for _, y in first) == sorted(int(v) for v in train.y)
    # Each batch keeps a row's views and target together.
    for batch in D.iter_batches(train, 4, shuffle=True, seed=3):
        for us, them, y in zip(batch.us, batch.them, batch.y):
            hits = [i for i in range(len(train)) if np.array_equal(train.x[i, 0], us) and train.y[i] == y]
            assert hits and np.array_equal(train.x[hits[0], 1], them)


def test_target_is_stored_as_given_and_features_decode_to_the_board(tmp_path):
    boards = write_fixture(tmp_path)
    train = D.load_split(tmp_path, "train")
    for i in (0, 7, 22):
        us, them = F.features(boards[i])
        assert train.x[i, 0][: len(us)].tolist() == us
        assert train.x[i, 1][: len(them)].tolist() == them
        assert bool(train.white_to_move[i]) == boards[i].turn


def test_load_split_errors(tmp_path):
    with pytest.raises(ValueError):
        D.load_split(tmp_path, "nonsense")
    with pytest.raises(FileNotFoundError):
        D.load_split(tmp_path, "train")
    write_fixture(tmp_path)
    np.save(D.array_path(tmp_path, "val", "y"), np.zeros(3, np.int16))  # wrong length
    with pytest.raises(ValueError):
        D.load_split(tmp_path, "val")


def test_validate_rejects_bad_arrays(tmp_path):
    write_fixture(tmp_path)
    good = D.load_split(tmp_path, "test")
    bad_pad = good.x.copy()
    bad_pad[0, 0, :] = bad_pad[0, 0, ::-1]  # padding first
    with pytest.raises(ValueError):
        D.validate(D.Split("test", bad_pad, good.y, good.white_to_move, good.depth))
    bad_y = good.y.copy()
    bad_y[0] = F.TARGET_CLIP + 1
    with pytest.raises(ValueError):
        D.validate(D.Split("test", good.x, bad_y, good.white_to_move, good.depth))


def test_dataset_module_does_not_import_torch():
    code = "import sys, chessbot.nn.dataset; assert 'torch' not in sys.modules"
    subprocess.run([sys.executable, "-c", code], check=True)


def test_torch_batches(tmp_path):
    torch = pytest.importorskip("torch", reason="needs the train dependency group")
    write_fixture(tmp_path)
    train = D.load_split(tmp_path, "train")
    us, them, y = next(D.torch_batches(train, 6))
    assert us.dtype == torch.int64 and them.dtype == torch.int64 and y.dtype == torch.float32
    assert tuple(us.shape) == (6, 32) and tuple(y.shape) == (6,)
    assert int(us.max()) <= F.PAD


# ----------------------------------------------------------------------------- builder: fetch helpers


def frame(payload: bytes) -> bytes:
    return b"\x50\x2a\x4d\x18\x04\x00\x00\x00" + struct.pack("<I", len(payload)) + payload


ZSTD_MAGIC = b"\x28\xb5\x2f\xfd"


def test_find_frame_start_and_walk_frames(tmp_path):
    a, b = frame(ZSTD_MAGIC + b"a" * 100), frame(ZSTD_MAGIC + b"b" * 50)
    noise = bytes(range(256)) * 3
    assert B.find_frame_start(noise + a + b) == len(noise)
    assert B.find_frame_start(noise) == -1
    assert B.find_frame_start(noise + a[:14]) == -1  # signature cut short: wait for more bytes
    path = tmp_path / "w.zst"
    path.write_bytes(a + b + b[:30])  # a partial third frame is ignored
    assert B.walk_frames(path) == [(0, len(a)), (len(a), len(b))]


def test_plan_windows_is_deterministic_and_inside_the_file():
    size = 22_553_228_074
    plan = B.plan_windows(size, 2_300_000_000, 36, 80_000_000, seed=0)
    assert plan == B.plan_windows(size, 2_300_000_000, 36, 80_000_000, seed=0)
    assert plan != B.plan_windows(size, 2_300_000_000, 36, 80_000_000, seed=1)
    assert plan[0]["landing"] == 0 and plan[0]["target"] == 2_300_000_000
    landings = [w["landing"] for w in plan[1:]]
    assert landings == sorted(landings) and len(set(landings)) == 36
    assert landings[0] > 2_300_000_000 and landings[-1] + 80_000_000 < size


def test_reconcile_never_undercounts(tmp_path):
    (tmp_path / "raw").mkdir()
    (tmp_path / "raw" / "win_001.zst").write_bytes(b"x" * 1000)
    state = {"network_bytes_total": 5000, "windows": {"win_001.zst": {"counted": 400}}}
    B.reconcile(tmp_path, state)
    assert state["network_bytes_total"] == 5600 and state["windows"]["win_001.zst"]["counted"] == 1000
    B.reconcile(tmp_path, state)  # idempotent
    assert state["network_bytes_total"] == 5600


# ----------------------------------------------------------------------------- builder: one line


def line_for(fen, evals):
    return json.dumps({"fen": fen, "evals": evals}, separators=(",", ":")).encode()


def one_eval(depth, cp=None, mate=None, move="e2e4", knodes=100):
    pv = {"line": move + " e7e5"}
    if cp is not None:
        pv["cp"] = cp
    if mate is not None:
        pv["mate"] = mate
    return {"pvs": [pv], "knodes": knodes, "depth": depth}


def fresh_evidence():
    return {"pv_order": collections.Counter(), "mate": collections.Counter()}


START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -"


def test_real_first_line_of_the_file_pins_the_sign():
    # The first line of lichess_db_eval.jsonl.zst (public domain data): Black to move, and the
    # engine's best move f7g7 has the LOWEST cp of the five principal variations, so cp is from
    # White's point of view.  69 for White means -69 for the side to move.
    real = (
        '{"fen":"7r/1p3k2/p1bPR3/5p2/2B2P1p/8/PP4P1/3K4 b - -","evals":[{"pvs":[{"cp":69,"line":"f7g7 e6e2 h8d8 e2d2 b7b5 c4b3 g7f6 d1e1 a6a5 a2a3"},'
        '{"cp":163,"line":"h8d8 d1e1 a6a5 a2a3 c6d7 e6e7 f7f6 e1f2 b7b5 c4b3"},{"cp":229,"line":"h8a8 d1e1 a6a5 e6h6 f7g7 h6h4 a8d8 c4d3 c6g2 d3f5"},'
        '{"cp":231,"line":"h8f8 d1e1 b7b5 c4b3 a6a5 e6h6 f7g7 h6h4 f8e8 e1f2"},{"cp":237,"line":"h8b8 d1e1 a6a5 e6h6 f7g7 h6h4 b8d8 c4d3 c6g2 d3f5"}],'
        '"knodes":4189972,"depth":46}]}'
    ).encode()
    evidence = fresh_evidence()
    failed, record, info = B.evaluate_line(real, evidence)
    assert failed == [] and record is not None
    x, y, white, depth, n_pieces, is_mate = record
    assert y == -69 and white is False and depth == 46 and n_pieces == 15 and not is_mate
    assert evidence["pv_order"] == {"black_to_move:ascending": 1}


def test_target_sign_for_both_sides_to_move():
    evidence = fresh_evidence()
    _, white_record, _ = B.evaluate_line(line_for(START, [one_eval(30, cp=311)]), evidence)
    assert white_record[1] == 311
    black_fen = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq -"
    _, black_record, _ = B.evaluate_line(line_for(black_fen, [one_eval(30, cp=311, move="e7e5")]), evidence)
    assert black_record[1] == -311  # White +311 means the side to move (Black) is 311 down
    # Same position mirrored: the features and the target are identical (side to move's view).
    mirrored_fen = chess.Board(black_fen + " 0 1").mirror().fen().rsplit(" ", 2)[0]
    _, mirror_record, _ = B.evaluate_line(line_for(mirrored_fen, [one_eval(30, cp=-311, move="e2e4")]), evidence)
    assert np.array_equal(mirror_record[0], black_record[0]) and mirror_record[1] == black_record[1]


def test_mate_mapping_and_clipping():
    evidence = fresh_evidence()
    # Positive mate = White mates; White to move => +clip; Black to move => -clip.
    assert B.evaluate_line(line_for(START, [one_eval(40, mate=7)]), evidence)[1][1] == 2000
    black_fen = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq -"
    assert B.evaluate_line(line_for(black_fen, [one_eval(40, mate=7, move="e7e5")]), evidence)[1][1] == -2000
    assert B.evaluate_line(line_for(START, [one_eval(40, cp=-9000)]), evidence)[1][1] == -2000


def test_mate_sign_evidence_follows_the_principal_variation():
    # White to move, Qh5-f7 mate in 1 after the f-pawn is gone: mate +1 and Black is mated.
    fen = "rnbqkbnr/pppp1ppp/8/4p3/2B1P3/8/PPPP1PPP/RNBQK1NR w KQkq -"
    evidence = fresh_evidence()
    line = line_for(fen, [{"pvs": [{"mate": 2, "line": "d1h5 g8f6 h5f7"}], "knodes": 5, "depth": 30}])
    B.evaluate_line(line, evidence)
    assert evidence["mate"] == {"white_to_move:mate+:black_mated": 1}


def test_deepest_evaluation_is_used():
    evidence = fresh_evidence()
    evals = [one_eval(12, cp=500), one_eval(33, cp=20), one_eval(25, cp=-300)]
    assert B.evaluate_line(line_for(START, evals), evidence)[1][1] == 20


@pytest.mark.parametrize(
    "fen, ev, expected",
    [
        (START, [one_eval(19, cp=10)], ["shallow"]),
        (START, [one_eval(20, cp=10)], []),
        # Best move is a capture: Nxe5 with a knight on c4 and a black pawn on e5.
        ("rnbqkbnr/pppp1ppp/8/4p3/2N1P3/8/PPPP1PPP/R1BQKBNR w KQkq -", [one_eval(30, cp=10, move="c4e5")], ["capture_or_promotion"]),
        # Best move is a promotion.
        ("8/P6k/8/8/8/8/8/4K3 w - -", [one_eval(30, cp=900, move="a7a8q")], ["capture_or_promotion"]),
        # Side to move is in check.
        ("4k3/8/8/8/8/8/4r3/4K3 w - -", [one_eval(30, cp=-500, move="e1d1")], ["in_check"]),
        # Best move that is not legal here.
        (START, [one_eval(30, cp=10, move="e2e5")], ["no_best_move"]),
        # Black has no king: not a legal position.
        ("8/8/8/8/8/8/8/4K3 w - -", [one_eval(30, cp=0, move="e1e2")], ["illegal_position"]),
        # Side NOT to move is in check: unreachable.
        ("4k3/8/8/8/8/8/4R3/4K3 w - -", [one_eval(30, cp=0, move="e1d1")], ["illegal_position"]),
    ],
)
def test_filters(fen, ev, expected):
    failed, record, _ = B.evaluate_line(line_for(fen, ev), fresh_evidence())
    assert failed == expected
    assert (record is None) == bool(expected)


def test_malformed_lines_are_counted_not_raised():
    for bad in (b"not json", b'{"fen": 3}', b'{"fen":"x","evals":[]}', line_for(START, [{"pvs": [], "depth": 30}])):
        failed, record, info = B.evaluate_line(bad, fresh_evidence())
        assert failed == ["malformed"] and record is None and info is None


def test_castling_best_move_in_king_takes_rook_notation_is_not_a_capture():
    fen = "r3k2r/pppppppp/8/8/8/8/PPPPPPPP/R3K2R w KQkq -"
    for move in ("e1h1", "e1a1"):  # how the database writes castling
        failed, record, _ = B.evaluate_line(line_for(fen, [one_eval(30, cp=5, move=move)]), fresh_evidence())
        assert failed == [] and record is not None, move


def test_en_passant_best_move_is_a_capture():
    fen = "rnbqkbnr/ppp1pppp/8/8/3pP3/8/PPPP1PPP/RNBQKBNR b KQkq e3"
    failed, _, _ = B.evaluate_line(line_for(fen, [one_eval(30, cp=0, move="d4e3")]), fresh_evidence())
    assert failed == ["capture_or_promotion"]


def test_selection_and_split_are_stable_hashes():
    assert B.line_hash(b"abc") == B.line_hash(b"abc") and B.line_hash(b"abc") != B.line_hash(b"abd")
    fens = [f"fen{i}".encode() for i in range(20000)]
    share = sum(B.line_hash(f) < int(0.25 * 2**32) for f in fens) / len(fens)
    assert 0.23 < share < 0.27
    x = F.encode(chess.Board())
    assert B.position_key(x) == B.position_key(x.copy())
    splits = collections.Counter(B.split_of(k * 7919 + 13) for k in range(10000))
    assert 8700 < splits["train"] < 9300 and 300 < splits["val"] < 700 and 300 < splits["test"] < 700


# ----------------------------------------------------------------------------- builder: end to end


def fabricated_lines(count, seed=1):
    """Database-like lines for random positions; White's-view cp is 100 x material, so signs are checkable."""
    rng = random.Random(seed)
    lines, truth = [], {}
    for board in random_boards(count, seed):
        quiet = [m for m in board.legal_moves if not board.is_capture(m) and not m.promotion]
        if not quiet:
            continue
        move = rng.choice(quiet)
        cp = 100 * B.material_diff(board)
        fen = " ".join(board.fen().split(" ")[:4])
        lines.append(line_for(fen, [one_eval(12, cp=999), one_eval(25, cp=cp, move=board.uci(move) if not board.is_castling(move) else board.uci(move, chess960=True))]))
        if not board.is_check():
            truth[fen] = (cp if board.turn else -cp, board.turn)
    return lines, truth


def write_window(data_dir, lines, cut_fraction=0.5):
    """One window file with two frames, cut in the middle of a line like the real file."""
    zstandard = pytest.importorskip("zstandard", reason="needs the train dependency group")
    text = b"\n".join(lines) + b"\n"
    cut = int(len(text) * cut_fraction)
    cctx = zstandard.ZstdCompressor()
    raw = data_dir / "raw"
    raw.mkdir(parents=True)
    (raw / "win_000.zst").write_bytes(frame(cctx.compress(text[:cut])) + frame(cctx.compress(text[cut:])))
    state = {"network_bytes_total": 0, "etag": None, "content_length": None, "windows": {"win_000.zst": {"target": 10**9}}}
    (data_dir / B.STATE_NAME).write_text(json.dumps(state))
    return text, cut


def digest(directory):
    return {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(directory.glob("*.npy"))}


def test_end_to_end_build_on_a_fabricated_window(tmp_path):
    lines, truth = fabricated_lines(400)
    _, cut = write_window(tmp_path, lines)
    report = B.build_dataset(tmp_path, fraction=1.0, min_depth=20, workers=1)

    # Two frames were cut mid-line: both halves of that line are dropped, everything else is read.
    assert report["lines_read"] == len(lines) - 1
    assert report["selected_by_hash"] == report["lines_read"]
    assert sum(report["filters_sequential_dropped"].values()) + report["kept_before_dedup"] == report["selected_by_hash"]
    assert report["filters_sequential_dropped"]["in_check"] > 0 and report["kept_before_dedup"] >= len(truth) - 1
    assert report["kept"] + report["duplicates_dropped"] == report["kept_before_dedup"]
    sizes = report["split_sizes"]
    assert sum(sizes.values()) == report["kept"] and sizes["train"] > sizes["val"]

    # Arrays load, satisfy the contract, and the splits share no network input.
    seen = {}
    total = 0
    for split in D.SPLITS:
        data = D.load_split(tmp_path, split)
        D.validate(data)
        assert len(data) == sizes[split]
        for row in data.x:
            key = row.tobytes()
            assert key not in seen, "an input appears twice"
            seen[key] = split
        total += len(data)
    assert total == report["kept"]

    # Sign: every stored target is the side to move's view of White's cp = 100 x material.
    clip = F.TARGET_CLIP
    expected = {
        F.encode(chess.Board(fen + " 0 1")).tobytes(): max(-clip, min(clip, target)) for fen, (target, _) in truth.items()
    }
    for split in D.SPLITS:
        data = D.load_split(tmp_path, split)
        for row, y in zip(data.x, data.y):
            assert expected[row.tobytes()] == int(y)
    assert any(t != 0 for t in expected.values())

    # Same command, same files; and the worker count does not matter for a single window of two frames.
    first = digest(tmp_path / D.DATASET_DIRNAME)
    B.build_dataset(tmp_path, fraction=1.0, min_depth=20, workers=1)
    assert digest(tmp_path / D.DATASET_DIRNAME) == first
    assert (tmp_path / D.DATASET_DIRNAME / "report.json").exists()


def test_build_without_cached_frames_stops_with_a_clear_message(tmp_path):
    (tmp_path / B.STATE_NAME).write_text(json.dumps({"network_bytes_total": 0, "windows": {}}))
    with pytest.raises(SystemExit):
        B.build_dataset(tmp_path, fraction=0.3, min_depth=20, workers=1)
