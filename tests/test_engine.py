"""Tests for the classical baseline engine (issue #1).

They check correctness properties (finds mates, never returns an illegal move,
respects its limits, is deterministic), not playing strength.
"""

from __future__ import annotations

import os
import pickle
import random
import sys
from pathlib import Path

import chess
import chess.engine
import pytest

from chessbot.engine import EnginePlayer, evaluate
from chessbot.engine import search as search_module
from chessbot.engine.search import MATE, MATE_BOUND, Searcher, position_key
from chessbot.player import Player

REPO_ROOT = Path(__file__).resolve().parent.parent

MIDDLEGAME = "r1bq1rk1/ppp2ppp/2np1n2/2b1p3/2B1P3/2NP1N2/PPP2PPP/R1BQ1RK1 w - - 0 7"
MATE_IN_1 = "6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1"  # Ra8#
MATE_IN_2 = "k7/8/2K5/8/8/8/8/7R w - - 0 1"  # Kc7 then Rh8#
MATE_IN_2_B = "1k6/8/1K6/8/8/8/R7/8 w - - 0 1"


def random_positions(count: int, seed: int) -> list[chess.Board]:
    """Positions from seeded random playouts (not all are sensible chess)."""
    rng = random.Random(seed)
    boards = []
    while len(boards) < count:
        board = chess.Board()
        for _ in range(rng.randint(0, 60)):
            moves = list(board.legal_moves)
            if not moves:
                break
            board.push(rng.choice(moves))
        if not board.is_game_over():
            boards.append(board)
    return boards


# ---------------------------------------------------------------- tactics
def test_mate_in_one():
    board = chess.Board(MATE_IN_1)
    player = EnginePlayer(depth=2)
    move = player.choose_move(board)
    board.push(move)
    assert board.is_checkmate()
    assert player.last_score == MATE - 1


@pytest.mark.parametrize("fen", [MATE_IN_2, MATE_IN_2_B])
def test_mate_in_two_is_forced(fen):
    board = chess.Board(fen)
    player = EnginePlayer(depth=4)
    move = player.choose_move(board)
    assert player.last_result.mate_in == 2
    board.push(move)
    # Every reply must allow an immediate mate, checked independently of the engine.
    replies = list(board.legal_moves)
    assert replies
    for reply in replies:
        board.push(reply)
        assert any(
            _is_mate_after(board, m) for m in board.legal_moves
        ), f"reply {reply} escapes mate"
        board.pop()


def _is_mate_after(board: chess.Board, move: chess.Move) -> bool:
    board.push(move)
    try:
        return board.is_checkmate()
    finally:
        board.pop()


def test_fastest_mate_is_preferred_even_with_deeper_search():
    # Several mates exist; with plenty of depth the engine must still take
    # the mate in one, not a slower one.
    board = chess.Board("6k1/5ppp/8/8/8/8/Q4PPP/R5K1 w - - 0 1")
    for depth in (2, 3, 4):
        player = EnginePlayer(depth=depth)
        move = player.choose_move(board)
        assert _is_mate_after(board, move)
        assert player.last_score == MATE - 1


def test_mate_score_is_stable_across_depth_and_table_reuse():
    """Mate distance must not change as the table fills (ply-relative storage)."""
    board = chess.Board(MATE_IN_2)
    searcher = Searcher()
    results = [searcher.search(board, depth=d).score for d in (3, 4, 5, 6)]
    assert results == [MATE - 3] * 4
    assert all(score > MATE_BOUND for score in results)


@pytest.mark.parametrize(
    "fen, moves_to_mate",
    [
        ("1K6/8/8/3R4/7R/8/8/1k6 w - - 0 1", 3),
        ("8/5k2/8/8/8/7R/4R3/2K5 w - - 0 1", 3),
    ],
)
@pytest.mark.parametrize("depth", [5, 6])
def test_mate_distance_survives_table_hits_at_other_plies(fen, moves_to_mate, depth):
    """Deep searches reuse mate scores stored at a different ply.

    If the store or the probe forgets to convert between "distance from the
    root" and "distance from this node", a mate in n is reported as a longer
    (or shorter) mate. These positions transpose a lot, so the table is hit.
    """
    result = Searcher().search(chess.Board(fen), depth=depth)
    assert result.mate_in == moves_to_mate
    assert result.score == MATE - (2 * moves_to_mate - 1)


def test_being_mated_scores_negative_and_symmetric():
    board = chess.Board(MATE_IN_2)
    board.push(chess.Move.from_uci("c6c7"))  # black to move, mated in 1
    result = Searcher().search(board, depth=3)
    assert result.score == -(MATE - 2)
    assert result.mate_in == -1


def test_wins_material():
    board = chess.Board("4k3/8/8/3q4/8/8/8/3RK3 w - - 0 1")
    move = EnginePlayer(depth=3).choose_move(board)
    assert move == chess.Move.from_uci("d1d5")


def test_does_not_hang_material():
    # The white queen is attacked by the c5 pawn; it must move or capture.
    board = chess.Board("4k3/8/8/2p5/3Q4/8/8/4K3 w - - 0 1")
    move = EnginePlayer(depth=3).choose_move(board)
    board.push(move)
    queen_square = next(iter(board.pieces(chess.QUEEN, chess.WHITE)))
    assert not any(m.to_square == queen_square for m in board.legal_moves)


def test_avoids_stalemate_at_depth_one_and_with_a_node_budget():
    # White is a queen up. Qxb6 wins the knight but is stalemate; the king
    # capture Kxb6 is safe. There is no mate in one, so only stalemate
    # detection at the horizon keeps the engine from Qxb6.
    board = chess.Board("k7/8/1nK5/8/8/8/8/1Q6 w - - 0 1")
    stalemating = chess.Move.from_uci("b1b6")
    board.push(stalemating)
    assert board.is_stalemate()
    board.pop()
    assert not any(_is_mate_after(board, m) for m in board.legal_moves)
    for player in (EnginePlayer(depth=1), EnginePlayer(nodes=1)):
        move = player.choose_move(board)
        assert move != stalemating
        board.push(move)
        assert not board.is_stalemate()
        board.pop()


def test_sees_stalemate_after_a_check_evasion_in_quiescence():
    """Real game: depth 2 played Kd7?? and White forced stalemate with c6+.

    Black is far ahead. After Kd7 the reply c5-c6+ is a check, every Black
    reply is an evasion, and the resulting position is stalemate for White: it
    is reached inside quiescence, after an evasion.
    """
    board = chess.Board("7r/p1p3pp/3k4/2P5/8/3b4/5r2/K7 b - - 0 28")
    bad = chess.Move.from_uci("d6d7")
    for depth in (1, 2, 3):
        assert EnginePlayer(depth=depth).choose_move(board) != bad
    # And the search score of the trap line really is a draw, not a big plus.
    trap = board.copy()
    trap.push(bad)
    assert Searcher().search(trap, depth=1).score <= 0


def test_won_endgame_converts_without_stalemate_or_repetition():
    """King and queen against a randomly moving king: mate, no draw."""
    board = chess.Board("8/8/8/4k3/8/8/2Q5/K7 w - - 0 1")
    player = EnginePlayer(depth=4)
    rng = random.Random(7)
    for _ in range(200):
        if board.is_game_over(claim_draw=True):
            break
        if board.turn == chess.WHITE:
            board.push(player.choose_move(board))
        else:
            board.push(rng.choice(list(board.legal_moves)))
        assert not board.is_stalemate()
        assert not board.is_repetition(3)
    assert board.is_checkmate()


@pytest.mark.parametrize("depth", [1, 3])
def test_does_not_repeat_a_position_when_winning(depth):
    """Don't walk back into a position from the game history while winning.

    King and queen against king, no mate in one. We find the move ``m`` the
    engine plays when it has no history, then build a history in which the
    position after ``m`` has already occurred (m, a king step, m reversed, the
    step reversed). A repetition-aware engine must now play something else; an
    engine without repetition detection is deterministic and plays ``m``
    again.
    """
    start = chess.Board("8/8/8/4k3/8/8/2Q5/K7 w - - 0 1")
    m = EnginePlayer(depth=depth).choose_move(start)
    board = None
    after = start.copy()
    after.push(m)
    assert not after.is_game_over()
    for r in list(after.legal_moves):
        trial = start.copy(stack=False)
        undo_white = chess.Move(m.to_square, m.from_square)
        trial.push(m)
        trial.push(r)
        if undo_white not in trial.legal_moves:
            continue
        trial.push(undo_white)
        undo_black = chess.Move(r.to_square, r.from_square)
        if undo_black not in trial.legal_moves:
            continue
        trial.push(undo_black)
        board = trial
        break
    assert board is not None, "no reversible shuffle found for this position"
    assert board.fen().split()[:4] == start.fen().split()[:4]
    seen_after_m = start.copy()
    seen_after_m.push(m)
    choice = EnginePlayer(depth=depth).choose_move(board)
    assert choice != m
    board.push(choice)
    assert board._transposition_key() != seen_after_m._transposition_key()


def test_repetition_in_game_history_is_scored_as_a_draw():
    """The side that is lost takes the repetition the game history offers.

    White (to move after the shuffle) is a queen up, but Black's king can step
    back to a square that already occurred in the game. The search must score
    that as a draw (0), not as the lost material balance, and Black picks it.
    """
    board = chess.Board("4k3/8/8/8/8/8/8/Q3K3 b - - 0 1")
    for uci in ("e8d8", "e1d1", "d8e8", "d1e1"):
        board.push_uci(uci)
    # Black to move; e8d8 recreates the position after black's first move.
    result = Searcher().search(board, depth=3)
    assert result.move == chess.Move.from_uci("e8d8")
    assert result.score == 0
    # Without the history the same position is clearly lost for Black.
    fresh = chess.Board(board.fen())
    assert Searcher().search(fresh, depth=3).score < -500


def test_position_key_distinguishes_positions_python_hash_would_alias():
    """Python hashes ints mod 2**61 - 1, so f8/g8/h8 alias a1/b1/c1 there."""
    a = chess.Board("r7/4k3/8/8/8/8/4K3/8 b - - 0 1")
    b = a.copy()
    a.push_uci("a8a1")
    b.push_uci("a8f8")
    assert position_key(a) != position_key(b)
    # Same position reached by different move orders gets the same key.
    one = chess.Board()
    two = chess.Board()
    for uci in ("g1f3", "g8f6", "b1c3", "b8c6"):
        one.push_uci(uci)
    for uci in ("b1c3", "b8c6", "g1f3", "g8f6"):
        two.push_uci(uci)
    assert position_key(one) == position_key(two)
    # An en-passant square only counts when the capture is actually legal.
    ep_legal = chess.Board("4k3/8/8/8/3pP3/8/8/4K3 b - e3 0 1")
    ep_ignored = chess.Board("4k3/8/8/8/3pP3/8/8/4K3 b - - 0 1")
    assert ep_legal.has_legal_en_passant()
    assert position_key(ep_legal) != position_key(ep_ignored)
    no_capture = chess.Board("4k3/8/8/8/4P3/8/8/4K3 b - e3 0 1")
    assert not no_capture.has_legal_en_passant()
    assert position_key(no_capture) == position_key(
        chess.Board("4k3/8/8/8/4P3/8/8/4K3 b - - 0 1")
    )
    # Castling rights claimed without the rook are cleaned, as in python-chess.
    ghost = chess.Board("4k3/8/8/8/8/8/8/4K3 w KQ - 0 1")
    assert position_key(ghost) == position_key(chess.Board("4k3/8/8/8/8/8/8/4K3 w - - 0 1"))
    assert ghost._transposition_key() == chess.Board("4k3/8/8/8/8/8/8/4K3 w - - 0 1")._transposition_key()
    # Side to move and castling rights are part of the key.
    assert position_key(chess.Board(chess.STARTING_FEN)) != position_key(
        chess.Board("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 1")
    )
    assert position_key(chess.Board("4k3/8/8/8/8/8/8/R3K3 w Q - 0 1")) != position_key(
        chess.Board("4k3/8/8/8/8/8/8/R3K3 w - - 0 1")
    )


# ------------------------------------------------------ search correctness
class _NoTableSearcher(Searcher):
    """A searcher whose transposition table never remembers anything."""

    def _reset(self):
        super()._reset()

        class Forgetful(dict):
            def __setitem__(self, key, value):
                pass

        self.tt = Forgetful()


@pytest.mark.parametrize(
    "fen",
    [
        "k6K/8/8/6pP/8/8/7P/8 w - - 0 1",
        "8/3K4/8/8/3k1P2/1P1p4/5P2/8 b - - 0 1",
    ],
)
def test_transposition_table_does_not_change_the_score(fen):
    """Table on and table off must agree.

    These pawn endings transpose heavily and are searched deep enough (8
    plies) for lower and upper bounds to cut off. If bounds were treated as
    exact values the scores would differ (855 vs 860-style disagreements).
    """
    board = chess.Board(fen)
    with_tt = Searcher().search(board, depth=8)
    without = _NoTableSearcher().search(board, depth=8)
    assert with_tt.score == without.score


def test_table_off_matches_table_on_for_shallow_searches_too():
    for fen in (chess.STARTING_FEN, MIDDLEGAME, MATE_IN_2):
        board = chess.Board(fen)
        assert Searcher().search(board, depth=3).score == _NoTableSearcher().search(board, depth=3).score


def test_fifty_move_rule_scores_zero():
    # Up a queen but the clock says the game is drawn.
    board = chess.Board("4k3/8/8/8/8/8/8/Q3K3 w - - 100 80")
    assert Searcher().search(board, depth=2).score == 0
    # ... but checkmate on the hundredth ply still wins.
    board = chess.Board("6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 99 80")
    assert Searcher().search(board, depth=1).score == MATE - 1


def test_insufficient_material_is_a_draw():
    board = chess.Board("4k3/8/8/8/8/8/8/3BK3 w - - 0 1")
    assert Searcher().search(board, depth=3).score == 0


# ---------------------------------------------------- contract and limits
def test_legal_move_and_board_untouched_on_random_positions():
    shallow = EnginePlayer(depth=1)
    deeper = EnginePlayer(depth=2)
    for i, board in enumerate(random_positions(300, seed=2024)):
        player = deeper if i % 6 == 0 else shallow
        before_fen = board.fen()
        before_stack = list(board.move_stack)
        move = player.choose_move(board)
        assert move in board.legal_moves
        assert board.fen() == before_fen
        assert board.move_stack == before_stack


def test_legal_move_on_random_positions_with_node_budget():
    player = EnginePlayer(nodes=300)
    for board in random_positions(60, seed=99):
        assert player.choose_move(board) in board.legal_moves


def test_deterministic():
    board = chess.Board(MIDDLEGAME)
    first = EnginePlayer(depth=3).choose_move(board)
    second = EnginePlayer(depth=3).choose_move(board)
    player = EnginePlayer(depth=3)
    assert player.choose_move(board) == first == second
    # The same instance after searching other things gives the same answer.
    player.choose_move(chess.Board())
    assert player.choose_move(board) == first
    assert EnginePlayer(nodes=3000).choose_move(board) == EnginePlayer(nodes=3000).choose_move(board)


@pytest.mark.parametrize("budget", [1, 10, 100, 1000, 5000])
def test_node_budget_is_respected(budget):
    board = chess.Board(MIDDLEGAME)
    depth_one_nodes = EnginePlayer(depth=1)
    depth_one_nodes.choose_move(board)
    floor = depth_one_nodes.last_nodes  # depth 1 always completes
    player = EnginePlayer(nodes=budget)
    move = player.choose_move(board)
    assert move in board.legal_moves
    assert player.last_depth >= 1
    assert player.last_nodes <= max(budget, floor)


def test_node_budget_one_still_returns_a_depth_one_move():
    board = chess.Board()
    player = EnginePlayer(nodes=1)
    move = player.choose_move(board)
    assert move in board.legal_moves
    assert player.last_depth == 1
    depth_one = EnginePlayer(depth=1)
    depth_one.choose_move(board)
    assert player.last_nodes == depth_one.last_nodes  # nothing beyond depth 1


def test_depth_and_nodes_stops_at_whichever_comes_first():
    board = chess.Board(MIDDLEGAME)
    capped_by_depth = EnginePlayer(depth=2, nodes=10_000_000)
    capped_by_depth.choose_move(board)
    assert capped_by_depth.last_depth == 2
    capped_by_nodes = EnginePlayer(depth=20, nodes=2000)
    capped_by_nodes.choose_move(board)
    assert capped_by_nodes.last_depth < 20
    assert capped_by_nodes.last_nodes <= 2000


def test_depth_limit_is_never_cut_short_by_a_node_cap(monkeypatch):
    """``depth=N`` means N plies: the node limit must be genuinely unbounded.

    (It used to reuse the score infinity, 1,000,000, so deep searches silently
    stopped one iteration early.) We check the limit the search actually runs
    with rather than burning a million nodes.
    """
    seen = []
    original = Searcher._search_root

    def spy(self, *args, **kwargs):
        seen.append(self.node_limit)
        return original(self, *args, **kwargs)

    monkeypatch.setattr(Searcher, "_search_root", spy)
    EnginePlayer(depth=2).choose_move(chess.Board())
    assert seen and all(limit >= 10**12 for limit in seen)
    seen.clear()
    EnginePlayer(depth=2, nodes=500).choose_move(chess.Board(MIDDLEGAME))
    assert seen and all(limit == 500 for limit in seen)


def test_search_statistics_are_exposed():
    player = EnginePlayer(depth=3)
    assert player.last_nodes is None
    player.choose_move(chess.Board())
    assert player.last_depth == 3
    assert player.last_nodes > 0
    assert isinstance(player.last_score, int)


def test_names_and_argument_validation():
    assert EnginePlayer(depth=3).name == "engine-d3"
    assert EnginePlayer(nodes=20000).name == "engine-n20000"
    assert EnginePlayer(depth=3, name="x").name == "x"
    with pytest.raises(ValueError):
        EnginePlayer()
    with pytest.raises(ValueError):
        EnginePlayer(depth=0)
    with pytest.raises(ValueError):
        EnginePlayer(nodes=0)


def test_is_a_player():
    assert isinstance(EnginePlayer(depth=1), Player)


def test_pickle_roundtrip():
    player = EnginePlayer(depth=2, name="pickled")
    board = chess.Board(MIDDLEGAME)
    expected = player.choose_move(board)
    clone = pickle.loads(pickle.dumps(player))
    assert clone.name == "pickled"
    assert clone.choose_move(board) == expected


def _counting_eval(board):
    _counting_eval.calls += 1
    return 0


_counting_eval.calls = 0


def _constant_eval(board):
    return 123


def test_custom_evaluate_is_used():
    _counting_eval.calls = 0
    EnginePlayer(depth=2, evaluate=_counting_eval).choose_move(chess.Board())
    assert _counting_eval.calls > 0

    # With a constant evaluation every leaf is worth 123 to the side to move
    # there, so a depth-1 root sees -123.
    player = EnginePlayer(depth=1, evaluate=_constant_eval)
    player.choose_move(chess.Board())
    assert player.last_score == -123


def test_custom_evaluate_is_picklable_when_module_level():
    player = pickle.loads(pickle.dumps(EnginePlayer(depth=1, evaluate=_constant_eval)))
    player.choose_move(chess.Board())
    assert player.last_score == -123


# -------------------------------------------------------------- evaluation
def test_evaluation_is_symmetric_under_mirror():
    boards = random_positions(200, seed=5) + [chess.Board(MIDDLEGAME), chess.Board()]
    for board in boards:
        assert evaluate(board) == evaluate(board.mirror()), board.fen()


def test_evaluation_start_is_balanced_and_material_matters():
    assert evaluate(chess.Board()) == 0
    # White to move and a queen up is good for the mover; for Black to move, bad.
    up = chess.Board("4k3/8/8/8/8/8/8/Q3K3 w - - 0 1")
    assert evaluate(up) > 800
    up.turn = chess.BLACK
    assert evaluate(up) < -800


# --------------------------------------------------------------------- UCI
def test_uci_smoke_via_python_chess():
    env = dict(os.environ)
    env["PYTHONPATH"] = str(REPO_ROOT) + os.pathsep + env.get("PYTHONPATH", "")
    engine = chess.engine.SimpleEngine.popen_uci(
        [sys.executable, "-m", "chessbot.uci"], cwd=str(REPO_ROOT), env=env
    )
    try:
        assert "chessbot" in engine.id["name"]
        board = chess.Board(MATE_IN_1)
        result = engine.play(board, chess.engine.Limit(depth=3))
        assert result.move == chess.Move.from_uci("a1a8")

        board = chess.Board()
        board.push_uci("e2e4")
        result = engine.play(board, chess.engine.Limit(nodes=2000))
        assert result.move in board.legal_moves

        info = engine.analyse(chess.Board(MATE_IN_1), chess.engine.Limit(depth=2))
        assert info["score"].white().is_mate()
    finally:
        engine.quit()


def test_uci_raw_protocol(tmp_path):
    import io

    from chessbot.uci import main

    script = "\n".join(
        [
            "uci",
            "isready",
            "ucinewgame",
            "position startpos moves e2e4 e7e5",
            "go depth 2",
            "position fen " + MATE_IN_1,
            "go nodes 500",
            "stop",
            "quit",
        ]
    )
    out = io.StringIO()
    main(io.StringIO(script + "\n"), out)
    text = out.getvalue().splitlines()
    assert "uciok" in text and "readyok" in text
    assert sum(line.startswith("bestmove ") for line in text) == 2


def test_search_module_limits_are_sane():
    assert search_module.MAX_DEPTH + 64 <= search_module.MAX_PLY
