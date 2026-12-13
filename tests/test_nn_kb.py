"""The king-bucketed network: feature contract, incremental update, NumPy inference, PyTorch agreement.

Nothing here needs the private training data or trained weights; the PyTorch tests are skipped without
the ``train`` group.
"""

import pickle
import random
import subprocess
import sys
from pathlib import Path

import chess
import numpy as np
import pytest

from chessbot.nn import kb_features as KF
from chessbot.nn.features import MAX_ACTIVE, encode
from chessbot.nn.kb_infer import (
    WEIGHT_KEYS,
    IncrementalAccumulators,
    KBEvaluator,
    board_views,
    load_weights,
    random_weights,
)

ROOT = Path(__file__).resolve().parent.parent
BUCKETS = KF.SUPPORTED_BUCKETS


def random_positions(games: int, seed: int, max_plies: int = 120) -> list[chess.Board]:
    rng = random.Random(seed)
    out = []
    for _ in range(games):
        board = chess.Board()
        for _ in range(rng.randint(0, max_plies)):
            moves = list(board.legal_moves)
            if not moves:
                break
            board.push(rng.choice(moves))
            out.append(board.copy())
    return out


POSITIONS = random_positions(60, 1)


def mirror_files(board: chess.Board) -> chess.Board:
    """Left-right mirror of the piece placement (file f -> 7 - f); castling and en passant dropped."""
    out = chess.Board(None)
    for sq, piece in board.piece_map().items():
        out.set_piece_at(sq ^ 7, piece)
    out.turn = board.turn
    return out


# ------------------------------------------------------------------------------------------ features


def test_bucket_tables_cover_exactly_the_bucket_count():
    for nb in BUCKETS:
        table = KF.bucket_table(nb)
        mirrored = [k for k in range(64) if (k & 7) < 4]
        assert sorted(set(table[mirrored].tolist())) == list(range(nb))
        for k in range(64):  # a king and its left-right mirror share a bucket
            assert table[k] == table[k ^ 7]


@pytest.mark.parametrize("nb", BUCKETS)
def test_board_path_equals_row_path_exactly(nb):
    for board in POSITIONS[:400]:
        us, them = KF.kb_features(board, nb)
        row = encode(board)[0]  # the existing contract's 'us' row
        row_us, row_them = KF.kb_from_us_row(row, nb)
        assert us == row_us.tolist() and them == row_them.tolist()
        assert max(us + them) < nb * 768 and len(us) == len(them) == len(board.piece_map()) <= MAX_ACTIVE


def test_them_row_is_derived_from_us_row():
    from chessbot.nn.features import PAD

    for board in POSITIONS[:300]:
        enc = encode(board)
        derived = KF.them_from_us(enc[0])
        assert derived.tolist() == enc[1].tolist()
        assert (derived == PAD).sum() == (enc[1] == PAD).sum()


@pytest.mark.parametrize("nb", BUCKETS)
def test_features_identical_for_colour_flipped_board(nb):
    for board in POSITIONS[:300]:
        assert KF.kb_features(board, nb) == KF.kb_features(board.mirror(), nb)


@pytest.mark.parametrize("nb", BUCKETS)
def test_left_right_mirror_gives_the_same_inputs(nb):
    for board in POSITIONS[:300]:
        a, b = KF.kb_features(board, nb), KF.kb_features(mirror_files(board), nb)
        assert [sorted(v) for v in a] == [sorted(v) for v in b]


def test_king_files_after_mirroring_are_a_to_d():
    for board in POSITIONS[:200]:
        for colour in (chess.WHITE, chess.BLACK):
            k = KF.view_king_square(board, colour)
            _, mask = KF.bucket_and_mirror(k, 16)
            assert ((k ^ mask) & 7) < 4


def test_known_king_buckets():
    # king g1 mirrors to b1; king e1 mirrors to d1; with 32 buckets they are rank 0, files 1 and 3
    assert KF.bucket_and_mirror(chess.G1, 32) == (1, 7)
    assert KF.bucket_and_mirror(chess.E1, 32) == (3, 7)
    assert KF.bucket_and_mirror(chess.B1, 32) == (1, 0)
    assert KF.bucket_and_mirror(chess.A1, 1) == (0, 0)


def test_numpy_bitboard_views_equal_the_contract():
    for nb in BUCKETS:
        for board in POSITIONS[:300]:
            us, them, n = board_views(board, nb)
            ref_us, ref_them = KF.kb_features(board, nb)
            assert us.tolist() == ref_us and them.tolist() == ref_them and n == len(ref_us)


# ------------------------------------------------------------------------------------------ incremental


def run_walks(nb: int, games: int, seed: int, dtype=np.float64):
    rng = random.Random(seed)
    weights = random_weights(nb, 16, seed)
    # small integer-valued weights: float sums are then exact in any order
    w1 = np.round(weights["ft_weight"] * 40).astype(np.float64)
    bias = np.round(weights["ft_bias"] * 40).astype(np.float64)
    events = dict(kingside=0, queenside=0, en_passant=0, promotion=0, promotion_capture=0, capture=0,
                  bucket_cross=0, mirror_cross=0, refresh=0, moves=0)
    for _ in range(games):
        board = chess.Board()
        acc = IncrementalAccumulators(w1, bias, nb, dtype)
        acc.reset(board)
        for _ply in range(260):
            moves = list(board.legal_moves)
            if not moves:
                break
            weights_ = [
                40.0 if (board.is_castling(m) or board.is_en_passant(m) or m.promotion) else
                4.0 if board.piece_type_at(m.from_square) == chess.KING else
                3.0 if board.is_capture(m) else 2.0 if board.piece_type_at(m.from_square) == chess.PAWN else 1.0
                for m in moves
            ]
            move = rng.choices(moves, weights_)[0]
            mover = board.turn
            before = KF.bucket_and_mirror(KF.view_king_square(board, mover), nb)
            events["kingside"] += board.is_kingside_castling(move)
            events["queenside"] += board.is_queenside_castling(move)
            events["en_passant"] += board.is_en_passant(move)
            events["promotion"] += move.promotion is not None
            events["promotion_capture"] += move.promotion is not None and board.is_capture(move)
            events["capture"] += board.is_capture(move)
            saved = {c: a.copy() for c, a in acc.acc.items()}
            refreshes = acc.refreshes
            acc.push(board, move)
            after = KF.bucket_and_mirror(KF.view_king_square(board, mover), nb)
            events["bucket_cross"] += before[0] != after[0]
            events["mirror_cross"] += before[1] != after[1]
            events["refresh"] += acc.refreshes - refreshes
            events["moves"] += 1
            for colour in (chess.WHITE, chess.BLACK):  # incremental == full refresh, exactly
                fresh = IncrementalAccumulators(w1, bias, nb, dtype)
                fresh.refresh_view(board, colour)
                assert np.array_equal(acc.acc[colour], fresh.acc[colour])
            if rng.random() < 0.3:  # unmake restores the accumulators exactly
                acc.pop(board)
                for c in saved:
                    assert np.array_equal(acc.acc[c], saved[c])
                acc.push(board, move)
    return events


@pytest.mark.parametrize("nb", (1, 8, 32))
def test_incremental_update_equals_full_refresh(nb):
    events = run_walks(nb, games=60, seed=nb)
    # every special event happened; a test that never castles proves nothing about castling
    required = ["kingside", "queenside", "en_passant", "promotion", "promotion_capture", "capture"]
    if nb > 1:
        required += ["bucket_cross", "refresh"]
    for name in required:
        assert events[name] > 0, (name, events)
    if nb >= 8:
        assert events["mirror_cross"] > 0, events
    if nb == 1:
        assert events["refresh"] == events["mirror_cross"] > 0


@pytest.mark.parametrize(
    "fen, uci",
    [
        ("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1", "e1g1"),  # castle kingside, bucket changes for 32
        ("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1", "e1c1"),  # castle queenside
        ("r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 0 1", "e8c8"),
        ("4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1", "e5d6"),  # en passant
        ("4k3/8/8/8/3pP3/8/8/4K3 b - e3 0 1", "d4e3"),
        ("r3k3/1P6/8/8/8/8/8/4K3 w q - 0 1", "b7a8q"),  # promotion capture
        ("4k3/P7/8/8/8/8/8/4K3 w - - 0 1", "a7a8n"),  # promotion
        ("4k3/8/8/8/8/8/8/3K4 w - - 0 1", "d1e1"),  # king crosses the mirror line d -> e
        ("4k3/8/8/8/8/8/3p4/4K3 w - - 0 1", "e1d2"),  # king captures
    ],
)
@pytest.mark.parametrize("nb", (1, 4, 16, 32))
def test_special_moves_incremental_equals_refresh(fen, uci, nb):
    board = chess.Board(fen)
    move = chess.Move.from_uci(uci)
    assert move in board.legal_moves
    rng = np.random.default_rng(3)
    w1 = rng.integers(-50, 50, (nb * 768, 8)).astype(np.float64)
    bias = rng.integers(-5, 5, 8).astype(np.float64)
    acc = IncrementalAccumulators(w1, bias, nb)
    acc.reset(board)
    acc.push(board, move)
    for colour in (chess.WHITE, chess.BLACK):
        fresh = IncrementalAccumulators(w1, bias, nb)
        fresh.refresh_view(board, colour)
        assert np.array_equal(acc.acc[colour], fresh.acc[colour])
    acc.pop(board)
    assert board.fen() == fen


def test_update_cost_is_as_documented():
    nb = 16
    w1 = np.zeros((nb * 768, 4))
    acc = IncrementalAccumulators(w1, np.zeros(4), nb)
    board = chess.Board()
    acc.reset(board)
    assert acc.column_ops == 64 and acc.refreshes == 2  # a full refresh of the start position: 32 per view
    ops = acc.column_ops
    acc.push(board, chess.Move.from_uci("e2e4"))  # quiet move: 2 per view
    assert acc.column_ops - ops == 4 and acc.refreshes == 2
    acc.push(board, chess.Move.from_uci("d7d5"))
    ops = acc.column_ops
    acc.push(board, chess.Move.from_uci("e4d5"))  # capture: 3 per view
    assert acc.column_ops - ops == 6


# ------------------------------------------------------------------------------------------ inference


@pytest.fixture(scope="module")
def weights_file(tmp_path_factory):
    path = tmp_path_factory.mktemp("kb") / "eval_kb_test.npz"
    np.savez(path, **random_weights(8, 64, seed=5))
    return path


def test_weights_file_holds_layer_arrays_only(weights_file):
    with np.load(weights_file, allow_pickle=False) as data:
        assert tuple(data.files) == WEIGHT_KEYS
        assert all(data[k].dtype == np.float32 for k in data.files)
    assert load_weights(weights_file)["ft_weight"].shape == (8 * 768, 64)


def test_bad_weight_files_are_rejected(tmp_path):
    arrays = random_weights(8, 64, seed=5)
    np.savez(tmp_path / "a.npz", **{k: v for k, v in arrays.items() if k != "out_bias"})
    with pytest.raises(ValueError):
        load_weights(tmp_path / "a.npz")
    arrays["ft_weight"] = arrays["ft_weight"][:-1]
    np.savez(tmp_path / "b.npz", **arrays)
    with pytest.raises(ValueError):
        load_weights(tmp_path / "b.npz")


def test_evaluator_is_deterministic_picklable_and_colour_symmetric(weights_file):
    ev = KBEvaluator(weights_file)
    for board in POSITIONS[:150]:
        a = ev.evaluate_float(board)
        assert a == ev.evaluate_float(board)
        assert a == ev.evaluate_float(board.mirror())  # identical input lists, so identical arithmetic
        assert isinstance(ev(board), int)
    clone = pickle.loads(pickle.dumps(ev))
    assert clone(POSITIONS[5]) == ev(POSITIONS[5])
    assert len(pickle.dumps(ev)) < 1000  # the path, never the arrays


def test_evaluator_matches_incremental_accumulators(weights_file):
    ev = KBEvaluator(weights_file)
    a = load_weights(weights_file)
    rng = random.Random(0)
    board = chess.Board()
    acc = IncrementalAccumulators(a["ft_weight"], a["ft_bias"], 8, np.float64)
    acc.reset(board)
    for _ in range(80):
        moves = list(board.legal_moves)
        if not moves:
            break
        acc.push(board, rng.choice(moves))
        incremental = ev.head(acc.concatenated(board), chess.popcount(board.occupied))
        assert abs(incremental - ev.evaluate_float(board)) < 0.05


def test_engine_plays_legal_moves_with_the_network(weights_file):
    from chessbot.engine import EnginePlayer

    player = EnginePlayer(nodes=300, evaluate=KBEvaluator(weights_file))
    board = chess.Board()
    for _ in range(6):
        move = player.choose_move(board)
        assert move in board.legal_moves
        board.push(move)


def test_play_time_modules_do_not_import_torch():
    code = (
        "import sys, chessbot.nn.kb_features, chessbot.nn.kb_infer; "
        "assert 'torch' not in sys.modules, 'torch was imported'"
    )
    subprocess.run([sys.executable, "-c", code], check=True, cwd=ROOT)


def test_head_selection_by_piece_count():
    assert [KF.output_head(n) for n in (2, 5, 6, 10, 30, 31, 32)] == [0, 0, 1, 2, 7, 7, 7]


# ------------------------------------------------------------------------------------------ torch


def test_torch_model_agrees_with_numpy_on_10000_positions(weights_file):
    torch = pytest.importorskip("torch", reason="PyTorch is only installed with the 'train' dependency group")
    from chessbot.nn.kb_model import KBNet

    boards = random_positions(160, 11, max_plies=160)
    boards = [b for b in boards if not b.is_game_over()][:10_500]
    assert len(boards) >= 10_000
    rows = torch.from_numpy(np.stack([encode(b)[0] for b in boards]).astype(np.int64))
    perturbed = random_weights(8, 64, seed=9)  # not the file: a fresh random net per test run is fine
    net = KBNet.from_arrays(perturbed, mode="gather").eval()
    ev = KBEvaluator.from_arrays(perturbed)
    for mode in ("gather", "bag", "dense"):
        net.mode = mode
        with torch.no_grad():
            ref = net(rows).numpy()
        got = np.array([ev.evaluate_float(b) for b in boards])
        assert np.max(np.abs(ref - got)) < 0.05, (mode, np.max(np.abs(ref - got)))
    # export and re-import is lossless
    again = KBNet.from_arrays(net.export_arrays()).eval()
    with torch.no_grad():
        assert torch.allclose(net(rows[:500]), again(rows[:500]), atol=1e-3)


def test_torch_derived_inputs_equal_the_contract():
    torch = pytest.importorskip("torch", reason="PyTorch is only installed with the 'train' dependency group")
    from chessbot.nn.kb_model import derive_inputs

    for nb in BUCKETS:
        boards = POSITIONS[:300]
        rows = torch.from_numpy(np.stack([encode(b)[0] for b in boards]).astype(np.int64))
        us, them, head = derive_inputs(
            rows, torch.from_numpy(KF.bucket_table(nb)), torch.from_numpy(KF.mirror_table()), nb
        )
        for i, board in enumerate(boards):
            ref_us, ref_them = KF.kb_features(board, nb)
            assert sorted(us[i][us[i] < nb * 768].tolist()) == sorted(ref_us)
            assert sorted(them[i][them[i] < nb * 768].tolist()) == sorted(ref_them)
            assert int(head[i]) == KF.output_head(chess.popcount(board.occupied))


def test_model_parameter_count_and_padding_row():
    torch = pytest.importorskip("torch", reason="PyTorch is only installed with the 'train' dependency group")
    from chessbot.nn.kb_model import KBNet

    net = KBNet(32, 4)
    assert float(net.table[-1].detach().abs().sum()) == 0.0
    assert net.parameter_count() == sum(a.size for a in net.export_arrays().values())


def test_padding_row_never_receives_a_gradient():
    torch = pytest.importorskip("torch", reason="PyTorch is only installed with the 'train' dependency group")
    from chessbot.nn.kb_model import KBNet

    rows = torch.from_numpy(np.stack([encode(b)[0] for b in POSITIONS[:64]]).astype(np.int64))
    grads = []
    for mode in ("gather", "bag", "dense"):
        torch.manual_seed(0)
        net = KBNet(16, 8, mode)
        (net(rows) ** 2).mean().backward()
        assert float(net.table.grad[-1].abs().sum()) == 0.0, mode
        grads.append(net.table.grad[:-1].clone())
    assert torch.allclose(grads[0], grads[1], atol=1e-2) and torch.allclose(grads[0], grads[2], atol=1e-2)


# ------------------------------------------------------------------------------------------ pinned layouts

# Bucket of the own king by view square, rank by rank (rank 0 first), files a..h.  Literal on purpose: a
# change of a rank group or of the file grouping of a layout must make these fail.
PINNED_BUCKET_TABLES = {
    4: [
        [0, 0, 0, 0, 0, 0, 0, 0],
        [1, 1, 1, 1, 1, 1, 1, 1],
        [2, 2, 2, 2, 2, 2, 2, 2],
        [2, 2, 2, 2, 2, 2, 2, 2],
        [3, 3, 3, 3, 3, 3, 3, 3],
        [3, 3, 3, 3, 3, 3, 3, 3],
        [3, 3, 3, 3, 3, 3, 3, 3],
        [3, 3, 3, 3, 3, 3, 3, 3],
    ],
    8: [
        [0, 0, 1, 1, 1, 1, 0, 0],
        [2, 2, 3, 3, 3, 3, 2, 2],
        [4, 4, 5, 5, 5, 5, 4, 4],
        [4, 4, 5, 5, 5, 5, 4, 4],
        [6, 6, 7, 7, 7, 7, 6, 6],
        [6, 6, 7, 7, 7, 7, 6, 6],
        [6, 6, 7, 7, 7, 7, 6, 6],
        [6, 6, 7, 7, 7, 7, 6, 6],
    ],
    16: [
        [0, 1, 2, 3, 3, 2, 1, 0],
        [4, 5, 6, 7, 7, 6, 5, 4],
        [8, 9, 10, 11, 11, 10, 9, 8],
        [8, 9, 10, 11, 11, 10, 9, 8],
        [12, 13, 14, 15, 15, 14, 13, 12],
        [12, 13, 14, 15, 15, 14, 13, 12],
        [12, 13, 14, 15, 15, 14, 13, 12],
        [12, 13, 14, 15, 15, 14, 13, 12],
    ],
}


@pytest.mark.parametrize("nb", sorted(PINNED_BUCKET_TABLES))
def test_bucket_tables_are_pinned(nb):
    expected = [b for rank in PINNED_BUCKET_TABLES[nb] for b in rank]
    assert KF.bucket_table(nb).tolist() == expected


def test_32_bucket_table_is_one_bucket_per_mirrored_square():
    table = KF.bucket_table(32).tolist()
    assert table == [(k >> 3) * 4 + min(k & 7, 7 - (k & 7)) for k in range(64)]


# ------------------------------------------------------------------------------------------ shard settings


def _builder():
    import importlib

    scripts = str(ROOT / "scripts")
    if scripts not in sys.path:
        sys.path.insert(0, scripts)
    return importlib.import_module("build_kb_data")


def _args(**kw):
    import argparse

    return argparse.Namespace(**{"sample_fraction": 1.0, "min_depth": 20, **kw})


def test_shards_built_with_the_same_settings_are_reused(tmp_path):
    B = _builder()
    B.check_shard_config(tmp_path, B.shard_config(_args()))  # fresh directory: written
    (tmp_path / "s_000000000000.npz").write_bytes(b"x")
    B.check_shard_config(tmp_path, B.shard_config(_args()))  # same settings: accepted
    # settings that do not shape a shard may differ
    B.check_shard_config(tmp_path, B.shard_config(_args(seed=5, workers=2, limit_frames=3)))


@pytest.mark.parametrize("change", [{"min_depth": 25}, {"sample_fraction": 0.3}])
def test_shards_built_with_other_settings_are_refused(tmp_path, change):
    B = _builder()
    B.check_shard_config(tmp_path, B.shard_config(_args()))
    (tmp_path / "s_000000000000.npz").write_bytes(b"x")
    with pytest.raises(SystemExit) as exc:
        B.check_shard_config(tmp_path, B.shard_config(_args(**change)))
    assert "other settings" in str(exc.value) and list(change)[0] in str(exc.value)


def test_legacy_shards_need_an_explicit_assumption(tmp_path):
    import json

    B = _builder()
    (tmp_path / "s_000000000000.npz").write_bytes(b"x")  # a shard from before the settings were recorded
    with pytest.raises(SystemExit) as exc:
        B.check_shard_config(tmp_path, B.shard_config(_args()))
    assert "--assume-flags-match" in str(exc.value)
    assert not (tmp_path / B.CONFIG_NAME).exists()  # refusing writes nothing
    B.check_shard_config(tmp_path, B.shard_config(_args()), assume_flags_match=True)
    assert json.loads((tmp_path / B.CONFIG_NAME).read_text())["assumed"] is True
    # later runs still compare against what was recorded, assumed or not
    with pytest.raises(SystemExit):
        B.check_shard_config(tmp_path, B.shard_config(_args(min_depth=30)))
    B.check_shard_config(tmp_path, B.shard_config(_args()))


def test_leftover_temporary_shard_is_not_a_legacy_shard(tmp_path):
    B = _builder()
    (tmp_path / "s_000000000000.tmp.npz").write_bytes(b"x")
    B.check_shard_config(tmp_path, B.shard_config(_args()))


def test_build_command_refuses_before_doing_any_work(tmp_path):
    B = _builder()
    shards = tmp_path / "out" / "shards"
    shards.mkdir(parents=True)
    (shards / "s_000000000000.npz").write_bytes(b"x")
    args = _args(out=str(tmp_path / "out"), source=[str(tmp_path)], workers=1, seed=0, limit_frames=None, assume_flags_match=False)
    with pytest.raises(SystemExit):
        B.cmd_build(args)
