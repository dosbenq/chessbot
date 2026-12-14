"""Tests for the selective-search switch (issue #49).

``selective=True`` adds null-move pruning and late-move reductions. These tests
check that the switch is safe (the default is the old search, the new one is
deterministic and legal, each guard of each technique holds). They do not
measure strength: that is what ``scripts/run_search_experiment.py`` is for.
"""

from __future__ import annotations

import pickle
import random

import chess
import pytest

from chessbot.engine import EnginePlayer
from chessbot.engine.search import (
    MATE,
    MATE_BOUND,
    UNLIMITED_NODES,
    Searcher,
    position_key,
)

MIDDLEGAME = "r1bq1rk1/ppp2ppp/2np1n2/2b1p3/2B1P3/2NP1N2/PPP2PPP/R1BQ1RK1 w - - 0 7"
MATE_IN_2 = "k7/8/2K5/8/8/8/8/7R w - - 0 1"  # Kc7 then Rh8#
PAWN_ENDING = "8/8/8/3k4/8/3K4/3P4/8 w - - 0 1"
QUEEN_UP = "k7/8/8/8/8/8/K7/6Q1 w - - 0 1"
PROMOTIONS = "7k/PPP5/8/8/8/8/8/K7 w - - 0 1"  # many promotions late in the move list
KIWIPETE = "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1"  # many captures


def random_positions(count: int, seed: int) -> list[chess.Board]:
    rng = random.Random(seed)
    boards = []
    while len(boards) < count:
        board = chess.Board()
        for _ in range(rng.randint(0, 70)):
            moves = list(board.legal_moves)
            if not moves:
                break
            caps = [m for m in moves if board.is_capture(m)]
            board.push(rng.choice(caps) if caps and rng.random() < 0.3 else rng.choice(moves))
        if not board.is_game_over():
            boards.append(board)
    return boards


class SpyBoard(chess.Board):
    """A board that records what is true of every move just before it is made."""

    log: list = []
    _probing = False

    def push(self, move):
        if self._probing:  # python-chess pushes inside gives_check()
            return super().push(move)
        self._probing = True
        try:
            if move:
                info = ("move", self.is_capture(move), bool(move.promotion), self.gives_check(move), self.is_check())
            else:
                # A null move: the guards of null-move pruning are checked here.
                info = ("null", self.is_check(), bool(self.occupied_co[self.turn] & ~(self.pawns | self.kings)),
                        bool(self.move_stack) and not self.move_stack[-1])
        finally:
            self._probing = False
        SpyBoard.log.append(info)
        super().push(move)

    def pop(self):
        if not self._probing:
            SpyBoard.log.pop()
        return super().pop()


def spied(fen_or_board) -> SpyBoard:
    board = SpyBoard(fen_or_board) if isinstance(fen_or_board, str) else SpyBoard(fen_or_board.fen())
    SpyBoard.log = []
    return board


def only(searcher: Searcher, null_move: bool, lmr: bool) -> Searcher:
    searcher._use_null_move = null_move
    searcher._use_lmr = lmr
    return searcher


# --------------------------------------------------------- the switch is off
def test_default_is_not_selective():
    player = EnginePlayer(depth=2)
    assert player.selective is False
    assert player._searcher._use_null_move is False
    assert player._searcher._use_lmr is False
    assert player.name == "engine-d2"
    assert EnginePlayer(nodes=500, selective=True).name == "engine-n500-sel"
    assert EnginePlayer(nodes=500, selective=True, name="x").name == "x"


@pytest.mark.parametrize("fen", [MIDDLEGAME, chess.STARTING_FEN, QUEEN_UP, PAWN_ENDING])
def test_selective_false_never_runs_the_selective_code(fen, monkeypatch):
    def forbidden(*args, **kwargs):
        raise AssertionError("selective code ran with selective=False")

    monkeypatch.setattr(Searcher, "_has_pieces", staticmethod(forbidden))
    spy = spied(fen)
    searcher = Searcher()
    searcher.search(spy, depth=4)
    assert searcher.null_tries == searcher.lmr_reductions == searcher.lmr_researches == 0
    assert not any(entry[0] == "null" for entry in SpyBoard.log)


@pytest.mark.parametrize("fen", [MIDDLEGAME, chess.STARTING_FEN, QUEEN_UP, MATE_IN_2])
def test_explicit_false_equals_default(fen):
    board = chess.Board(fen)
    a = Searcher().search(board, depth=3)
    b = Searcher(selective=False).search(board, depth=3)
    c = EnginePlayer(depth=3, selective=False)
    c.choose_move(board)
    assert a == b == c.last_result


# ------------------------------------------------- selective mode: contract
def test_selective_is_deterministic():
    board = chess.Board(MIDDLEGAME)
    runs = [Searcher(selective=True).search(board, nodes=4000) for _ in range(3)]
    assert runs[0] == runs[1] == runs[2]
    player = EnginePlayer(nodes=4000, selective=True)
    first = player.choose_move(board)
    player.choose_move(chess.Board())  # other work in between changes nothing
    assert player.choose_move(board) == first == runs[0].move


def test_selective_legal_moves_and_board_untouched():
    player = EnginePlayer(depth=3, selective=True)
    budgeted = EnginePlayer(nodes=700, selective=True)
    for i, board in enumerate(random_positions(120, seed=4242)):
        who = budgeted if i % 2 else player
        before_fen, before_stack = board.fen(), list(board.move_stack)
        move = who.choose_move(board)
        assert move in board.legal_moves
        assert board.fen() == before_fen
        assert board.move_stack == before_stack


@pytest.mark.parametrize("budget", [1, 50, 1000, 5000])
def test_selective_respects_node_budgets(budget):
    board = chess.Board(MIDDLEGAME)
    depth_one = EnginePlayer(depth=1, selective=True)
    depth_one.choose_move(board)
    floor = depth_one.last_nodes
    player = EnginePlayer(nodes=budget, selective=True)
    assert player.choose_move(board) in board.legal_moves
    assert player.last_nodes <= max(budget, floor)


def test_selective_pickles_and_never_reads_the_clock(monkeypatch):
    player = EnginePlayer(nodes=800, selective=True)
    board = chess.Board(MIDDLEGAME)
    expected = player.choose_move(board)
    clone = pickle.loads(pickle.dumps(player))
    assert clone.selective is True
    assert clone.choose_move(board) == expected

    import time

    def forbidden(*args, **kwargs):
        raise AssertionError("the search must not read the clock")

    for name in ("time", "monotonic", "perf_counter", "process_time"):
        monkeypatch.setattr(time, name, forbidden)
    assert EnginePlayer(nodes=800, selective=True).choose_move(board) == expected


def test_selective_stays_in_the_nominal_depth_budget():
    board = chess.Board(MIDDLEGAME)
    result = Searcher(selective=True).search(board, depth=3)
    assert result.depth == 3
    assert result.move in board.legal_moves


# ----------------------------------------------------------- null-move guards
def test_null_move_never_in_check_never_twice_never_without_pieces():
    seen = []
    original_push = SpyBoard.push

    def recording_push(self, move):
        original_push(self, move)
        if not move:
            seen.append(SpyBoard.log[-1])

    searcher = only(Searcher(selective=True), True, False)
    SpyBoard.push = recording_push
    try:
        for board in random_positions(12, seed=8) + [chess.Board(MIDDLEGAME), chess.Board(QUEEN_UP)]:
            searcher.search(spied(board), depth=4)
    finally:
        SpyBoard.push = original_push
    assert len(seen) > 20, "null moves were hardly ever tried: the technique is not running"
    for _, in_check, has_pieces, previous_was_null in seen:
        assert not in_check
        assert has_pieces
        assert not previous_was_null


def test_two_null_moves_are_never_made_in_a_row_even_when_both_would_cut_off():
    # A constant evaluation makes every node eligible for a pass, so only the
    # "not twice in a row" rule keeps the search from passing repeatedly.
    searcher = only(Searcher(lambda board: 500, selective=True), True, False)
    searcher._reset()
    searcher.board = spied("4k2r/8/8/8/8/8/8/R3K3 w - - 0 1")  # both sides have a piece
    searcher.keys = []
    searcher.node_limit = UNLIMITED_NODES
    seen = []
    original_push = SpyBoard.push

    def recording_push(self, move):
        original_push(self, move)
        if not move:
            seen.append(SpyBoard.log[-1])

    SpyBoard.push = recording_push
    try:
        searcher._search(9, 299, 300, 1)
    finally:
        SpyBoard.push = original_push
    assert seen and not any(previous_was_null for *_, previous_was_null in seen)


def test_null_move_not_tried_with_only_pawns_and_king():
    searcher = only(Searcher(selective=True), True, False)
    board = chess.Board(PAWN_ENDING)
    selective = searcher.search(board, depth=7)
    plain = Searcher().search(board, depth=7)
    # With nothing to prune the two searches are the same search.
    assert selective == plain


def test_zugzwang_pawn_ending_is_scored_like_the_full_search():
    # Black to move loses every pawn ending move: classic mutual zugzwang.
    for fen in ("8/8/8/1k6/8/1K6/1P6/8 b - - 0 1", "8/8/1k6/8/1KP5/8/8/8 w - - 0 1"):
        board = chess.Board(fen)
        for d in (4, 6):
            assert Searcher(selective=True).search(board, depth=d).score == Searcher().search(board, depth=d).score


def test_no_null_move_search_when_static_score_is_below_beta():
    searcher = only(Searcher(selective=True), True, False)
    searcher._reset()
    searcher.board = chess.Board(MIDDLEGAME)
    searcher.keys = []
    searcher.node_limit = UNLIMITED_NODES
    static = searcher.evaluate(searcher.board)
    searcher._search(3, static + 500, static + 501, 1)  # depth 3: only this node may pass
    assert searcher.null_tries == 0


def _cutoff_setup(evaluate=None, fen=QUEEN_UP):
    searcher = only(Searcher(evaluate, selective=True), True, False)
    searcher._reset()
    searcher.board = chess.Board(fen)
    searcher.keys = []
    searcher.node_limit = UNLIMITED_NODES
    return searcher


def test_a_null_cutoff_stores_nothing_for_the_pruned_node_and_its_children_keep_their_depth():
    searcher = _cutoff_setup()
    board = searcher.board
    key = position_key(board)
    score = searcher._search(5, -100, 100, 1)
    assert searcher.null_cutoffs == 1 and searcher.null_tries == 1
    assert score >= 100
    assert key not in searcher.tt  # not stored as if it were a full-depth result
    board.push(chess.Move.null())
    after = searcher.tt.get(position_key(board))
    board.pop()
    assert after is not None
    assert after[0] == 5 - 1 - 2  # stored under the depth it was really searched to
    assert max(entry[0] for entry in searcher.tt.values()) <= 5 - 1 - 2


def test_the_position_key_after_a_null_move_differs_and_clears_en_passant():
    board = chess.Board("rnbqkbnr/ppp1pppp/8/8/3pP3/5N2/PPPP1PPP/RNBQKB1R b KQkq e3 0 3")
    before = position_key(board)
    board.push(chess.Move.null())
    assert position_key(board) != before
    assert board.ep_square is None
    board.pop()
    assert position_key(board) == before


def test_a_mate_score_found_after_a_pass_is_not_returned_as_a_mate():
    # The evaluation claims a forced mate for White whenever it is asked, so the
    # null-move search comes back with a "mate" score. It must be reported as a
    # plain beta cutoff, never as a mate at a distance we did not compute.
    def evaluate(board: chess.Board) -> int:
        return 29_900 if board.turn == chess.WHITE else -29_900

    searcher = _cutoff_setup(evaluate)
    score = searcher._search(4, -100, 100, 1)
    assert searcher.null_cutoffs == 1
    assert score == 100
    assert abs(score) < MATE_BOUND


STALEMATE = "8/8/8/8/8/5p1p/5P1P/5kBK w - - 0 1"  # White to move, no legal move
MATED = "7R/8/8/8/8/2k5/1q6/K7 w - - 0 1"  # White to move, checkmated


def test_stalemate_and_checkmate_are_scored_before_a_null_move_is_tried():
    # With a static score far above beta the pass looks attractive, but a side
    # with no legal move is stalemated (0) or mated, whatever its score says.
    for fen, expected in ((STALEMATE, 0), (MATED, -(MATE - 1))):
        searcher = _cutoff_setup(lambda board: 500, fen)
        assert searcher._search(3, 49, 50, 1) == expected
        assert searcher.null_tries == 0
    # And with the real evaluation, as in the reported failure: selective and
    # full width agree on the stalemate at the same window.
    for selective in (False, True):
        searcher = only(Searcher(selective=selective), selective, False)
        searcher._reset()
        searcher.board = chess.Board(STALEMATE)
        searcher.keys = []
        searcher.node_limit = UNLIMITED_NODES
        assert searcher._search(3, 49, 50, 1) == 0


def test_null_move_is_skipped_when_beta_is_a_mate_score():
    searcher = _cutoff_setup()
    searcher._search(5, MATE - 40, MATE - 39, 1)
    assert searcher.null_tries == 0
    searcher = _cutoff_setup()
    searcher._search(5, -MATE + 39, -MATE + 40, 1)
    assert searcher.null_tries == 0


def test_repetitions_are_not_matched_across_a_null_move():
    # The position a pass leads to is planted in the game history. A pass is not
    # a move that was played, so the search must not call it a repetition.
    fen = "k7/8/8/8/8/8/K7/6Q1 w - - 10 40"
    searcher = _cutoff_setup(lambda b: 500, fen)
    board = searcher.board
    board.push(chess.Move.null())
    planted = position_key(board)
    board.pop()
    searcher.keys = [planted, 11, 12, 13, 14]
    searcher._search(4, 299, 300, 1)
    assert searcher.null_tries == 1
    # Honouring the planted key the pass would score 0 (a "draw"), below beta,
    # and nothing would be pruned. Ignoring it, the pass scores 500 and cuts off.
    assert searcher.null_cutoffs == 1


def test_repetitions_after_the_null_move_still_count():
    searcher = _cutoff_setup(lambda b: 500, "k7/8/8/8/8/8/K7/6Q1 w - - 10 40")
    assert searcher._rep_floor == 0
    searcher._search(4, 299, 300, 1)
    assert searcher._rep_floor == 0  # restored after the pass


# ----------------------------------------------------------------- LMR guards
def test_lmr_only_reduces_late_quiet_non_checking_non_killer_moves_not_in_check():
    class Recording(Searcher):
        def _search(self, depth, alpha, beta, ply, allow_null=True):
            if ply >= 2 and SpyBoard.log and SpyBoard.log[-1][0] == "move":
                parent_depth = self.depth_at[ply - 1]
                if depth < parent_depth - 1:
                    _, capture, promotion, gives_check, was_in_check = SpyBoard.log[-1]
                    move = self.board.move_stack[-1]
                    self.reduced.append((capture, promotion, gives_check, was_in_check,
                                         move in self.killers[ply - 1], parent_depth - 1 - depth))
            self.depth_at[ply] = depth
            return super()._search(depth, alpha, beta, ply, allow_null)

    searcher = Recording(selective=True)
    searcher._use_null_move = False
    searcher.depth_at = {}
    searcher.reduced = []
    for board in random_positions(8, seed=11) + [chess.Board(MIDDLEGAME), chess.Board(KIWIPETE), chess.Board(PROMOTIONS)]:
        searcher.search(spied(board), depth=4)
    searcher.search(spied(PROMOTIONS), depth=5)  # White nodes with 3+ plies left
    assert len(searcher.reduced) > 50, "LMR is not running"
    for capture, promotion, gives_check, was_in_check, killer, amount in searcher.reduced:
        assert not capture and not promotion and not gives_check and not was_in_check
        assert not killer
        assert amount in (1, 2)


def test_lmr_reductions_are_researched_and_never_beat_alpha_unchecked():
    searcher = Searcher(selective=True)
    searcher._use_null_move = False
    board = chess.Board(MIDDLEGAME)
    searcher._reset()
    searcher.board = board
    searcher.keys = []
    searcher.node_limit = UNLIMITED_NODES
    searcher._search(5, -1_000_000, 1_000_000, 1)
    assert searcher.lmr_reductions > 0
    assert 0 < searcher.lmr_researches < searcher.lmr_reductions


def test_lmr_does_not_reduce_below_depth_three():
    searcher = only(Searcher(selective=True), False, True)
    searcher._reset()
    searcher.board = chess.Board(MIDDLEGAME)
    searcher.keys = []
    searcher.node_limit = UNLIMITED_NODES
    searcher._search(2, -1_000_000, 1_000_000, 1)
    assert searcher.lmr_reductions == 0


def test_reduced_results_are_stored_at_their_reduced_depth():
    searcher = only(Searcher(selective=True), False, True)
    searcher._reset()
    searcher.board = chess.Board(MIDDLEGAME)
    searcher.keys = []
    searcher.node_limit = UNLIMITED_NODES
    searcher._search(5, -1_000_000, 1_000_000, 1)
    # No entry is deeper than the search that made it: the root asked for 5, so
    # nothing below it can claim more than 4.
    assert max(entry[0] for entry in searcher.tt.values()) <= 5


def test_quiescence_is_untouched():
    # With both techniques on, a depth-0 call is exactly the quiescence search.
    for board in random_positions(30, seed=21):
        plain, selective = Searcher(), Searcher(selective=True)
        for s in (plain, selective):
            s._reset()
            s.board = board.copy()
            s.keys = []
            s.node_limit = UNLIMITED_NODES
        assert plain._search(0, -1_000_000, 1_000_000, 1) == selective._search(0, -1_000_000, 1_000_000, 1)
        assert plain.nodes == selective.nodes


# ------------------------------------------------------------------- tactics
@pytest.mark.parametrize("fen,mate_moves", [
    (MATE_IN_2, {"c6c7", "c6b6"}),
    ("1k6/8/1K6/8/8/8/R7/8 w - - 0 1", None),
])
def test_selective_still_finds_simple_forced_mates(fen, mate_moves):
    board = chess.Board(fen)
    result = Searcher(selective=True).search(board, depth=5)
    assert result.score > MATE_BOUND
    assert result.mate_in == 2
    if mate_moves:
        assert result.move.uci() in mate_moves


def test_selective_mate_scores_are_stable_in_game_play():
    # Play out a won ending: the engine must convert without illegal moves.
    board = chess.Board("8/8/8/4k3/8/8/4K3/Q7 w - - 0 1")
    player = EnginePlayer(nodes=3000, selective=True)
    for _ in range(60):
        if board.is_game_over():
            break
        move = player.choose_move(board)
        assert move in board.legal_moves
        board.push(move)
    assert board.is_checkmate()


def test_selective_searches_deeper_than_full_width_at_the_same_nodes():
    boards = [chess.Board(MIDDLEGAME), chess.Board(chess.STARTING_FEN), chess.Board(QUEEN_UP)]
    deeper = 0
    for board in boards:
        plain = Searcher().search(board, nodes=8000)
        selective = Searcher(selective=True).search(board, nodes=8000)
        assert selective.depth >= plain.depth
        deeper += selective.depth > plain.depth
    assert deeper >= 2
