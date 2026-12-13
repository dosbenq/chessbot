"""The policy-and-value pilot (issue #98): encoding, search, and (when PyTorch is installed) the network.

Everything that needs PyTorch skips by itself when the ``train`` group is not installed.
"""

import random
import subprocess
import sys
from pathlib import Path

import chess
import numpy as np
import pytest

from chessbot.nn import lc0_format as L
from chessbot.pv import encoding as E
from chessbot.pv.search import HashEvaluator, Node, Search, SearchResult, TERMINAL

ROOT = Path(__file__).resolve().parents[1]
FIXTURE = ROOT / "tests" / "lc0_fixture" / "fixture.tar"


def needs_torch():
    return pytest.importorskip("torch")


# --------------------------------------------------------------------------- isolation


def test_pv_is_not_imported_by_the_engine_or_the_default_arena():
    code = (
        "import sys, chessbot.engine, chessbot.nn.infer, chessbot.arena, chessbot.arena.spec, chessbot.player\n"
        "bad = [m for m in sys.modules if m == 'chessbot.pv' or m.startswith('chessbot.pv.')]\n"
        "assert not bad, bad\n"
    )
    subprocess.run([sys.executable, "-c", code], check=True, cwd=ROOT)
    for path in list((ROOT / "chessbot" / "engine").rglob("*.py")) + [ROOT / "chessbot" / "nn" / "infer.py"] + list(
        (ROOT / "chessbot" / "arena").rglob("*.py")
    ):
        text = path.read_text(encoding="utf-8")
        assert "chessbot.pv" not in text and "from . import pv" not in text and "from .pv" not in text, path


def test_encoding_and_search_do_not_import_torch():
    code = "import sys, chessbot.pv.encoding, chessbot.pv.search\nassert 'torch' not in sys.modules\n"
    subprocess.run([sys.executable, "-c", code], check=True, cwd=ROOT)


# --------------------------------------------------------------------------- moves


SPECIAL_FENS = [
    chess.STARTING_FEN,
    "r3k2r/pppppppp/8/8/8/8/PPPPPPPP/R3K2R w KQkq - 0 1",  # both castlings, white
    "r3k2r/pppppppp/8/8/8/8/PPPPPPPP/R3K2R b KQkq - 0 1",  # both castlings, black
    "4k3/1P6/8/8/8/8/6p1/4K3 w - - 0 1",  # white promotes on b8
    "4k3/1P6/8/8/8/8/6p1/4K3 b - - 0 1",  # black promotes on g1
    "r3k2r/1P4P1/8/8/8/8/1p4p1/R3K2R w KQkq - 0 1",  # promotion with capture, all four pieces
    "r3k2r/1P4P1/8/8/8/8/1p4p1/R3K2R b KQkq - 0 1",
    "4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 2",  # en passant, white
    "4k3/8/8/8/3pP3/8/8/4K3 b - e3 0 2",  # en passant, black
    "rnbqkbnr/ppp1pppp/8/8/3pP3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 3",
]


def random_positions(n_games: int, plies: int, seed: int):
    rng = random.Random(seed)
    for _ in range(n_games):
        board = chess.Board()
        for _ in range(plies):
            moves = list(board.legal_moves)
            if not moves:
                break
            board.push(rng.choice(moves))
            yield board.copy()


def check_round_trip(board: chess.Board) -> int:
    seen = {}
    for move in board.legal_moves:
        index = E.move_to_index(move, board)
        assert 0 <= index < E.NUM_MOVES
        assert index not in seen, f"{move} and {seen[index]} share index {index} in {board.fen()}"
        seen[index] = move
        assert E.move_from_index(index, board) == move, (board.fen(), move)
    moves, idx = E.legal_move_indices(board)
    assert list(idx) == sorted(idx) and len(set(idx.tolist())) == len(moves) == board.legal_moves.count()
    return len(seen)


def test_move_encoding_round_trips_on_special_positions():
    total = sum(check_round_trip(chess.Board(fen)) for fen in SPECIAL_FENS)
    assert total > 150


def test_move_encoding_covers_underpromotions_castling_and_en_passant():
    board = chess.Board("r3k2r/1P4P1/8/8/8/8/1p4p1/R3K2R w KQkq - 0 1")
    promos = {m.promotion for m in board.legal_moves if m.promotion}
    assert promos == {chess.QUEEN, chess.ROOK, chess.BISHOP, chess.KNIGHT}
    assert len({E.move_to_index(m, board) for m in board.legal_moves if m.promotion and m.from_square == chess.B7}) == 8
    for fen in (SPECIAL_FENS[1], SPECIAL_FENS[2]):
        castle = chess.Board(fen)
        assert sum(castle.is_castling(m) for m in castle.legal_moves) == 2
    ep = chess.Board("4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 2")
    assert any(ep.is_en_passant(m) for m in ep.legal_moves)


def test_move_encoding_round_trips_on_many_seeded_positions():
    count = 0
    for board in random_positions(n_games=60, plies=90, seed=2024):
        count += check_round_trip(board)
    assert count > 3000


# --------------------------------------------------------------------------- positions


def fixture_games():
    with open(FIXTURE, "rb") as f:
        return [(name, L.parse_records(data)) for name, data in L.iter_games(f)]


def test_compact_form_from_a_board_equals_the_one_from_the_record():
    """Train/play parity: replay every fixture game with python-chess and compare every position."""
    checked = 0
    for _, recs in fixture_games():
        if not L.starts_from_standard_position(recs[0]):
            continue
        board = L.decode_board(recs[0])
        for i, rec in enumerate(recs):
            assert E.board_to_compact(board) == E.record_to_compact(rec), f"record {i}"
            checked += 1
            if i + 1 < len(recs):
                move = L.move_from_index(int(rec["played_idx"]), board)
                assert move in board.legal_moves
                board.push(move)
    assert checked > 100


def test_vectorised_compact_form_matches_the_per_record_form():
    for _, recs in fixture_games()[:3]:
        batch = E.records_to_compact(recs)
        for i in range(0, len(recs), 7):
            planes, castle, ep, rule50 = E.record_to_compact(recs[i])
            assert tuple(int(v) for v in batch["planes"][i]) == planes
            assert (int(batch["castle"][i]), int(batch["ep"][i]), int(batch["rule50"][i])) == (castle, ep, rule50)


def test_planes_of_the_start_position_and_of_black_are_in_the_side_to_move_frame():
    board = chess.Board()
    x = E.compact_to_planes(**E.stack_compact([E.board_to_compact(board)]))
    assert x.shape == (1, E.NUM_PLANES, 8, 8)
    assert x[0, 0].sum() == 8 and x[0, 0, 1].sum() == 8  # our pawns on rank index 1
    assert x[0, 5, 0, 4] == 1 and x[0, 11, 7, 4] == 1  # our king e1, theirs e8
    assert x[0, 12:16, 0, 0].tolist() == [1, 1, 1, 1] and x[0, 18].min() == 1
    board.push_san("e4")
    black = E.compact_to_planes(**E.stack_compact([E.board_to_compact(board)]))
    assert black[0, 0, 1].sum() == 8 and black[0, 5, 0, 4] == 1  # Black's pawns and king look like White's did
    assert black[0, 6, 4, 4] == 1  # their (White's) e-pawn on e4 is on rank index 7 - 3 = 4 in Black's frame
    board.push_san("d5")
    board.push_san("e5")
    board.push_san("f5")
    x = E.compact_to_planes(**E.stack_compact([E.board_to_compact(board)]))
    assert board.ep_square == chess.F6 and x[0, 16].sum() == 1 and x[0, 16, 5, 5] == 1


# --------------------------------------------------------------------------- search (no torch)


def run_search(fen, playouts=200, batch=16, seed=0):
    return Search(HashEvaluator(seed), playouts=playouts, batch_size=batch).search(chess.Board(fen))


def brute_mate_in_one(board):
    out = []
    for m in board.legal_moves:
        board.push(m)
        if board.is_checkmate():
            out.append(m)
        board.pop()
    return out


def brute_mate_in_two_first_moves(board):
    out = []
    for m in list(board.legal_moves):
        board.push(m)
        replies = list(board.legal_moves)
        ok = bool(replies) and not board.is_game_over()
        for r in replies:
            board.push(r)
            if not brute_mate_in_one(board):
                ok = False
            board.pop()
            if not ok:
                break
        board.pop()
        if ok:
            out.append(m)
    return out


def loses_within(board, plies):
    """Does the side to move lose by force within ``plies`` plies (the last one the mating move)?  Brute force."""
    if board.is_checkmate():
        return True
    moves = list(board.legal_moves)
    if plies < 2 or not moves:
        return False
    for m in moves:
        board.push(m)
        ok = wins_within(board, plies - 1)
        board.pop()
        if not ok:
            return False
    return True


def wins_within(board, plies):
    for m in list(board.legal_moves):
        board.push(m)
        ok = board.is_checkmate() or (plies >= 3 and loses_within(board, plies - 1))
        board.pop()
        if ok:
            return True
    return False


MATE_IN_ONE = [
    "6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1",  # back rank
    "rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR b KQkq - 1 3",  # fool's mate, Black to move
    "r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4",  # scholar's mate
]
MATE_IN_TWO = [
    "7k/8/8/8/8/8/R7/1R4K1 w - - 0 1",  # two rooks on a lone king
    "k7/8/2K5/8/8/8/8/7R w - - 0 1",  # king and rook against a lone king
]


@pytest.mark.parametrize("seed", range(4))
@pytest.mark.parametrize("fen", MATE_IN_ONE)
def test_search_finds_a_mate_in_one_with_random_weights(fen, seed):
    board = chess.Board(fen)
    assert brute_mate_in_one(board)
    result = run_search(fen, playouts=200, seed=seed)
    board.push(result.move)
    assert board.is_checkmate(), result.move


@pytest.mark.parametrize("seed", range(4))
@pytest.mark.parametrize("fen", MATE_IN_TWO)
def test_search_finds_a_mate_in_two_with_random_weights(fen, seed):
    board = chess.Board(fen)
    assert not brute_mate_in_one(board)
    winners = brute_mate_in_two_first_moves(board)
    assert winners, "the test position must have a mate in two"
    result = run_search(fen, playouts=1500, seed=seed)
    # A proven win, delivered by a move that really forces mate within the plies the search reports
    # (it may be a longer mate than the shortest one, since the search stops at the first proof).
    assert result.solved == 1 and result.mate_plies is not None and result.mate_plies <= 8
    board.push(result.move)
    assert loses_within(board, result.mate_plies - 1)


def test_terminal_positions_return_immediately_without_the_network():
    evaluator = HashEvaluator()
    mate = chess.Board("R5k1/5ppp/8/8/8/8/8/6K1 b - - 0 1")
    assert mate.is_checkmate()
    result = Search(evaluator, playouts=500).search(mate)
    assert result.move is None and result.evaluations == 0 and evaluator.calls == 0 and result.solved == -1
    stale = chess.Board("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1")
    assert stale.is_stalemate()
    result = Search(evaluator, playouts=500).search(stale)
    assert result.move is None and evaluator.calls == 0 and result.root_value == 0.0


def test_a_single_legal_move_is_returned_without_searching():
    evaluator = HashEvaluator()
    board = chess.Board("7k/8/8/8/6p1/8/2q3P1/K7 w - - 0 1")
    legal = list(board.legal_moves)
    assert len(legal) == 1
    result = Search(evaluator, playouts=500).search(board)
    assert result.move == legal[0] and evaluator.calls == 0


@pytest.mark.parametrize("batch", [1, 5, 16])
@pytest.mark.parametrize("playouts", [1, 37, 100])
def test_root_visits_equal_the_playout_count(batch, playouts):
    for fen in (chess.STARTING_FEN, "r1bq1rk1/ppp2ppp/2np1n2/2b1p3/2B1P3/2NP1N2/PPP2PPP/R1BQ1RK1 w - - 0 7"):
        result = run_search(fen, playouts=playouts, batch=batch)
        assert sum(result.visits.values()) == playouts == result.playouts
        assert result.evaluations <= playouts + 1


def test_the_search_is_deterministic_and_leaves_the_board_alone():
    board = chess.Board("r1bq1rk1/ppp2ppp/2np1n2/2b1p3/2B1P3/2NP1N2/PPP2PPP/R1BQ1RK1 w - - 0 7")
    before = (board.fen(), len(board.move_stack))
    runs = [Search(HashEvaluator(3), playouts=300, batch_size=16).search(board) for _ in range(3)]
    assert board.fen() == before[0] and len(board.move_stack) == before[1]
    assert all(r.move == runs[0].move and r.visits == runs[0].visits for r in runs)
    assert runs[0].move in board.legal_moves


def test_fifty_move_and_repetition_draws_are_scored_exactly():
    s = Search(HashEvaluator())
    # fifty-move rule: any quiet move makes the clock 100
    board = chess.Board("7k/8/5K2/8/8/8/8/Q7 w - - 99 80")
    board.push(chess.Move.from_uci("a1a2"))
    node = Node()
    assert s._classify(board, node) and node.status == TERMINAL and node.tval == 0.0
    # but a mate on the move that reaches 100 is a mate
    board = chess.Board("7k/5Q2/5K2/8/8/8/8/8 w - - 99 80")
    board.push(chess.Move.from_uci("f7g7"))
    node = Node()
    assert s._classify(board, node) and node.tval == -1.0 and node.solved == -1
    # threefold repetition, counted with the move stack
    board = chess.Board()
    for uci in ("g1f3", "g8f6", "f3g1", "f6g8", "g1f3", "g8f6", "f3g1", "f6g8"):
        board.push(chess.Move.from_uci(uci))
    node = Node()
    assert board.is_repetition(3) and s._classify(board, node) and node.tval == 0.0
    # insufficient material
    node = Node()
    assert s._classify(chess.Board("8/8/4k3/8/8/3K4/8/6N1 w - - 0 1"), node) and node.tval == 0.0


def test_a_position_whose_every_move_draws_by_the_fifty_move_rule_stays_off_the_network():
    board = chess.Board("7k/8/5K2/8/8/8/8/Q7 w - - 99 80")  # no mate in one; every move reaches 100 plies
    evaluator = HashEvaluator()
    result = Search(evaluator, playouts=60).search(board)
    assert result.move is not None and result.playouts == 60
    assert result.terminal_visits == 60 and result.evaluations == 1  # only the root was evaluated
    assert abs(result.root_value) < 0.5


# --------------------------------------------------------------------------- the data shards (NumPy only)

sys.path.insert(0, str(ROOT / "scripts"))
import build_pv_data as B  # noqa: E402


@pytest.fixture(scope="module")
def shard_dir(tmp_path_factory):
    out = tmp_path_factory.mktemp("pv_shards")
    B.convert_tar(FIXTURE, out, {"every": 1, "games_per_shard": 1000, "limit_games": None}, workers=1, log=open("/dev/null", "w"))
    return out


def test_shards_hold_the_legal_moves_and_the_recorded_distribution(shard_dir):
    from chessbot.pv.data import load_split

    ds = load_split(shard_dir, "train")
    assert len(ds) > 100
    batch = ds.batch(np.arange(len(ds)))
    assert np.allclose(batch["policy"].sum(axis=1), 1.0, atol=1e-5)
    assert np.allclose(batch["value"].sum(axis=1), 1.0, atol=1e-5)
    assert batch["legal"][np.arange(len(ds)), batch["best_idx"]].all()
    assert (batch["policy"][~batch["legal"]] == 0).all()
    # the legal set and the planes of the first rows equal python-chess's, replaying the first fixture game
    _, recs = [g for g in fixture_games() if L.starts_from_standard_position(g[1][0])][0]
    board = L.decode_board(recs[0])
    first_game_rows = np.nonzero(ds.a["game"] == ds.a["game"][0])[0]
    assert len(first_game_rows) >= 8
    for i in range(8):
        row = first_game_rows[i]
        expect = {L.move_to_index(m, board) for m in board.legal_moves}
        assert set(np.nonzero(batch["legal"][row])[0].tolist()) == expect
        assert tuple(int(v) for v in batch["planes"][row]) == E.board_to_compact(board)[0]
        board.push(L.move_from_index(int(recs[i]["played_idx"]), board))


def test_value_target_is_a_blend_of_search_and_result(shard_dir):
    from chessbot.pv.data import load_split

    ds = load_split(shard_dir, "train")
    rows = np.arange(50)
    search_only, result_only = ds.batch(rows, blend=1.0)["value"], ds.batch(rows, blend=0.0)["value"]
    assert (result_only.max(axis=1) == 1.0).all()  # one-hot game result
    mixed = ds.batch(rows, blend=0.5)["value"]
    assert np.allclose(mixed, 0.5 * search_only + 0.5 * result_only, atol=1e-6)
    assert np.allclose(search_only[:, 0] - search_only[:, 2], ds.a["root_q"][rows], atol=1e-5)


def test_conversion_is_deterministic_resumable_and_reconciles(shard_dir, tmp_path):
    cfg = {"every": 1, "games_per_shard": 1000, "limit_games": None}
    again = tmp_path / "again"
    B.convert_tar(FIXTURE, again, cfg, workers=1, log=open("/dev/null", "w"))
    for path in shard_dir.glob("s*.npz"):
        assert path.read_bytes() == (again / path.name).read_bytes()
    out = B.convert_tar(FIXTURE, again, cfg, workers=1, log=open("/dev/null", "w"))
    assert out["shards_written"] == 0 and out["shards_skipped"] == 1
    rep = B.report(shard_dir)
    c = rep["counts"]
    assert c["records_read"] == c["kept"] + sum(c[f] for f in B.FILTERS)
    assert c["chess960"] > 0  # the fixture has a Chess960 game; it is dropped
    assert sum(rep["positions"].values()) == c["kept"]
    with pytest.raises(SystemExit):
        B.convert_tar(FIXTURE, again, {**cfg, "every": 2}, workers=1, log=open("/dev/null", "w"))


# --------------------------------------------------------------------------- the network and the player (PyTorch)


def tiny_weights(tmp_path, seed=0, channels=16, blocks=2):
    torch = needs_torch()
    from chessbot.pv.network import PVNet, save_checkpoint

    torch.manual_seed(seed)
    path = tmp_path / f"tiny{seed}.pt"
    save_checkpoint(path, PVNet(channels, blocks, qk_dim=8, value_hidden=16))
    return str(path)


def test_network_shapes_and_the_policy_head_covers_all_1858_moves():
    torch = needs_torch()
    from chessbot.pv.network import PVNet, parameter_count, to_input

    model = PVNet(16, 2, qk_dim=8, value_hidden=16).eval()
    boards = [chess.Board(f) for f in SPECIAL_FENS[:4]]
    x = to_input(E.stack_compact([E.board_to_compact(b) for b in boards]), "cpu")
    logits, value = model(x)
    assert logits.shape == (4, E.NUM_MOVES) and value.shape == (4, 3)
    assert parameter_count(model) > 1000
    assert torch.isfinite(logits).all() and logits[0].std() > 0


def test_evaluator_priors_are_a_distribution_over_the_legal_moves(tmp_path):
    needs_torch()
    from chessbot.pv.player import TorchEvaluator, cached_model

    ev = TorchEvaluator(cached_model(tiny_weights(tmp_path), "cpu"), "cpu")
    boards = [chess.Board(f) for f in SPECIAL_FENS]
    idx = [E.legal_move_indices(b)[1] for b in boards]
    priors, values = ev([E.board_to_compact(b) for b in boards], idx)
    for p, i, v in zip(priors, idx, values):
        assert len(p) == len(i) and abs(p.sum() - 1) < 1e-5 and (p >= 0).all() and -1 <= v <= 1


def test_torch_player_is_legal_deterministic_picklable_and_plays_in_the_arena(tmp_path):
    needs_torch()
    import pickle

    from chessbot.arena.match import play_game
    from chessbot.player import Player
    from chessbot.pv.player import PVPlayer

    weights = tiny_weights(tmp_path)
    p1, p2 = PVPlayer(weights, playouts=24, batch_size=8), PVPlayer(weights, playouts=24, batch_size=8)
    assert isinstance(p1, Player) and "tiny0" in p1.name and "/" not in p1.name
    board = chess.Board("r1bq1rk1/ppp2ppp/2np1n2/2b1p3/2B1P3/2NP1N2/PPP2PPP/R1BQ1RK1 w - - 0 7")
    m1, m2 = p1.choose_move(board), p2.choose_move(board)
    assert m1 == m2 and m1 in board.legal_moves and p1.last.visits == p2.last.visits
    assert pickle.loads(pickle.dumps(p1)).choose_move(board) == m1
    result = play_game(PVPlayer(weights, playouts=8, batch_size=4), PVPlayer(weights, playouts=8, batch_size=4, name="other"), max_plies=30)
    assert result.termination not in ("illegal_move", "exception")


@pytest.mark.parametrize("seed", range(3))
def test_random_torch_weights_find_mates_by_search_alone(tmp_path, seed):
    needs_torch()
    from chessbot.pv.player import PVPlayer

    player = PVPlayer(tiny_weights(tmp_path, seed), playouts=1500, batch_size=16)
    one = chess.Board(MATE_IN_ONE[0])
    one.push(player.choose_move(one))
    assert one.is_checkmate()
    two = chess.Board(MATE_IN_TWO[0])
    move = player.choose_move(two)
    assert player.last.solved == 1 and player.last.mate_plies <= 8
    two.push(move)
    assert loses_within(two, player.last.mate_plies - 1)


def test_a_training_step_runs_and_overfits_a_handful_of_positions(shard_dir):
    torch = needs_torch()
    import train_pv as T
    from chessbot.pv.data import load_split
    from chessbot.pv.network import PVNet

    ds = load_split(shard_dir, "train")
    torch.manual_seed(0)
    model = PVNet(16, 2, qk_dim=8, value_hidden=16)
    opt = torch.optim.Adam(model.parameters(), lr=3e-3)
    batch = ds.batch(np.arange(64))
    first = None
    for _ in range(40):
        loss, pol, val, _, _ = T.losses(model, batch, "cpu")
        opt.zero_grad()
        loss.backward()
        opt.step()
        first = first if first is not None else float(loss)
    assert float(loss) < first * 0.8
    held = T.evaluate(model, ds, "cpu", 0.5, limit=64)
    assert 0 <= held["top1"] <= held["top3"] <= 1 and np.isfinite(held["policy"])


# --------------------------------------------------------------------------- the search's decisions (not only forced mates)


def _kid(n, w, vl=0):
    k = Node()
    k.n, k.w, k.vl = n, w, vl
    k.status = 2  # EXPANDED
    return k


def _parent(kids, priors, n=None, w=0.0):
    p = Node()
    p.moves = [chess.Move.from_uci(u) for u in ("a2a3", "b2b3", "c2c3", "d2d3")[: len(kids)]]
    p.priors, p.kids, p.status = list(priors), list(kids), 2
    p.n = n if n is not None else 1 + sum(k.n for k in kids)
    p.w = w
    return p


def test_backup_alternates_the_sign_between_plies_and_clears_virtual_loss():
    root, mid, leaf = Node(), Node(), Node()
    for node in (root, mid, leaf):
        node.vl = 1
    Search(HashEvaluator())._backup([root, mid, leaf], 0.5)
    assert (leaf.w, mid.w, root.w) == (0.5, -0.5, 0.5)  # each ply is the other side's point of view
    assert (leaf.n, mid.n, root.n) == (1, 1, 1) and (leaf.vl, mid.vl, root.vl) == (0, 0, 0)


def test_selection_prefers_the_child_that_is_bad_for_the_opponent():
    # Child 0: its side to move has lost (mean -0.8) -> good for the chooser.  Child 1 is the opposite.
    for losing_first in (True, False):
        a, b = _kid(10, -8.0), _kid(10, 8.0)
        kids = [a, b] if losing_first else [b, a]
        parent = _parent(kids, [0.5, 0.5], w=0.0)
        s = Search(HashEvaluator())
        assert s._select(parent) == (0 if losing_first else 1)
    # a virtual loss makes a child less attractive to the next descent in the batch
    a, b = _kid(10, -8.0, vl=6), _kid(10, -7.0)
    assert Search(HashEvaluator())._select(_parent([a, b], [0.5, 0.5])) == 1


def test_the_most_visited_root_move_is_played_with_ties_to_the_better_value():
    s = Search(HashEvaluator())
    s._stats = SearchResult(None)
    root = _parent([_kid(3, 0.0), _kid(50, 5.0), _kid(7, -7.0)], [0.3, 0.3, 0.4], n=61)
    assert s._result(root, 60).move == root.moves[1]  # most visits, though its value is the worst of the three
    tied = _parent([_kid(10, 2.0), _kid(10, -2.0), _kid(10, -2.0)], [0.3, 0.3, 0.4], n=31)
    assert s._result(tied, 30).move == tied.moves[1]  # equal visits: the better value for the mover, then the lowest index


class MaterialEvaluator:
    """Uniform priors and a material count (side to move, in [-1, 1]): known values for a stub network."""

    VALUES = {chess.PAWN: 1, chess.KNIGHT: 3, chess.BISHOP: 3, chess.ROOK: 5, chess.QUEEN: 9}

    def __init__(self):
        self.boards = {}

    def __call__(self, compacts, legal_indices):
        priors, values = [], []
        for (planes, *_), idx in zip(compacts, legal_indices):
            counts = [bin(p).count("1") for p in planes]
            ours = sum(counts[i] * v for i, v in enumerate(self.VALUES.values()))
            theirs = sum(counts[6 + i] * v for i, v in enumerate(self.VALUES.values()))
            priors.append(np.full(len(idx), 1.0 / len(idx)))
            values.append(float(np.tanh((ours - theirs) / 6.0)))
        return priors, values


@pytest.mark.parametrize("fen,expected", [
    ("4k3/8/8/3q4/8/8/3Q4/4K3 w - - 0 1", "d2d5"),  # a queen hangs
    ("4k3/3q4/8/8/8/8/3Q4/4K3 b - - 0 1", "d7d2"),  # the same for Black: the sign of the value is not tied to White
])
def test_with_known_values_the_search_takes_free_material(fen, expected):
    result = Search(MaterialEvaluator(), playouts=300, batch_size=8).search(chess.Board(fen))
    assert result.move.uci() == expected, result.visits
