"""Tests of the oracle itself.

Before the oracle is trusted to prove anything else, it must get positions
right whose answers are beyond dispute.  Game positions are built by playing
SAN move lists on a real board (so python-chess validates every move), small
endgame positions are written as FENs whose answer is verified by hand in the
comment next to them.  A second, differently-structured solver (a plain
score-based negamax) must agree with the oracle on seeded random positions.
"""

from __future__ import annotations

import random

import chess
import pytest

from . import oracle


def play(*sans: str) -> chess.Board:
    board = chess.Board()
    for san in sans:
        board.push_san(san)  # raises if a move is illegal or ambiguous
    return board


def uci_set(moves) -> set[str]:
    return {m.uci() for m in moves}


# --- mate in 1 --------------------------------------------------------------


def test_fools_mate_black_mates_in_one():
    board = play("f3", "e5", "g4")
    assert oracle.shortest_mate(board) == (1, frozenset({chess.Move.from_uci("d8h4")}))


def test_scholars_mate_white_mates_in_one():
    board = play("e4", "e5", "Bc4", "Nc6", "Qh5", "Nf6")
    plies, moves = oracle.shortest_mate(board)
    assert plies == 1
    assert uci_set(moves) == {"h5f7"}


def test_back_rank_mate():
    # White Ra8 is mate: the black king is boxed in by its own pawns.
    board = chess.Board("6k1/5ppp/8/8/8/8/8/R3K3 w - - 0 1")
    assert oracle.shortest_mate(board) == (1, frozenset({chess.Move.from_uci("a1a8")}))


def test_every_mating_move_is_reported_not_just_one():
    # Two rooks on the first rank: Ra8# and Rb8# both mate (the king is boxed in
    # by its own pawns).  The oracle must list both, because a player that
    # plays either one has found a shortest mate.
    board = chess.Board("6k1/5ppp/8/8/8/8/8/RR2K3 w - - 0 1")
    plies, moves = oracle.shortest_mate(board)
    assert plies == 1
    assert uci_set(moves) == {"a1a8", "b1b8"}


def test_mate_in_one_for_the_side_not_to_move_is_not_a_mate_for_us():
    # Black threatens ...Qh4#, but it is White's move and White has no mate.
    board = play("f3", "e5")
    assert oracle.shortest_mate(board, 1) is None


# --- ply counting -----------------------------------------------------------


def test_mate_in_two_is_three_plies():
    # Hand check.  White Kc6, Rb1 vs black Ka8; White to move.
    #   No mate in one: Ra1+ Kb8 and Rb8+ Kxb8 both fail.
    #   1.Kc7 leaves Black exactly one legal move, ...Ka7 (b7/b8 are covered
    #   by the king).  2.Ra1# is mate (a6 and a8 are on the rook's file,
    #   b6/b7/b8 are covered by the king).
    board = chess.Board("k7/8/2K5/8/8/8/8/1R6 w - - 0 1")
    assert not oracle.mate_in(board, 1)
    assert oracle.mate_in(board, 3)
    plies, moves = oracle.shortest_mate(board)
    assert plies == 3
    assert chess.Move.from_uci("c6c7") in moves
    # And the oracle must NOT claim a mate in one move for that first move:
    assert not oracle.move_forces_mate(board, chess.Move.from_uci("c6c7"), 1)
    assert oracle.move_forces_mate(board, chess.Move.from_uci("c6c7"), 3)


def test_even_ply_budgets_do_not_add_mates():
    board = chess.Board("k7/8/2K5/8/8/8/8/1R6 w - - 0 1")
    # With 2 plies we cannot do better than with 1: our second move would be
    # ply 3.
    assert not oracle.mate_in(board, 2)
    assert oracle.mate_in(board, 4)  # "within 4" includes the 3-ply mate


def test_two_rook_ladder_is_three_plies():
    # Kh8 against Ra2, Rb1.  1.Ra7 (covers the whole seventh rank) leaves Black
    # one legal move, ...Kg8, and 2.Rb8# mates.  There is no mate in one
    # (Rb8+ Kg7, Ra8+ Kg7).
    board = chess.Board("7k/8/8/8/8/8/R7/1R2K3 w - - 0 1")
    assert oracle.shortest_mate(board, 1) is None
    plies, moves = oracle.shortest_mate(board, 5)
    assert plies == 3
    assert chess.Move.from_uci("a2a7") in moves


def test_a_forced_mate_must_work_against_every_defence():
    # White's only candidate "mate" works only if Black blunders.
    # Black K a8, pawn a7 and rook h1 vs White K c6 and R b1: if the
    # defender has a saving reply, no mate may be claimed.
    board = chess.Board("k7/8/2K5/8/8/8/8/1R5r w - - 0 1")
    # Black can capture the rook on b1 with ...Rxb1 after most first moves;
    # the oracle must not claim a forced mate in 3 plies here.
    assert not oracle.mate_in(board, 3)


# --- stalemate --------------------------------------------------------------


def test_stalemate_is_not_mate():
    # Kg6, Qf1 vs Kh8.  Qf7?? is stalemate, Qf8# is mate.
    board = chess.Board("7k/8/6K1/8/8/8/8/5Q2 w - - 0 1")
    assert oracle.stalemates_opponent(board, chess.Move.from_uci("f1f7"))
    assert not oracle.gives_checkmate(board, chess.Move.from_uci("f1f7"))
    plies, moves = oracle.shortest_mate(board)
    assert plies == 1
    assert chess.Move.from_uci("f1f8") in moves
    assert chess.Move.from_uci("f1f7") not in moves


def test_a_stalemating_move_never_counts_as_part_of_a_forced_mate():
    # Qf7 stalemates (see above).  "Every reply loses" would hold vacuously
    # for a defender with no replies; the oracle must not fall for that.
    board = chess.Board("7k/8/6K1/8/8/8/8/5Q2 w - - 0 1")
    stale = chess.Move.from_uci("f1f7")
    assert oracle.stalemates_opponent(board, stale)
    for plies in (1, 3, 5):
        assert not oracle.move_forces_mate(board, stale, plies)


def test_mate_sets_never_contain_a_stalemating_move():
    board = chess.Board("k7/8/1K6/8/8/8/8/7Q w - - 0 1")
    lengths = oracle.mate_lengths(board, 3)
    stalemating = [m for m in board.legal_moves if oracle.stalemates_opponent(board, m)]
    assert stalemating, "this position was chosen because some moves stalemate"
    for move in stalemating:
        assert move not in lengths


# --- no mate ----------------------------------------------------------------


@pytest.mark.parametrize(
    "fen",
    [
        chess.STARTING_FEN,
        "4k3/8/8/8/8/8/8/4K3 w - - 0 1",  # bare kings
        "4k3/8/8/8/8/8/8/3NK3 w - - 0 1",  # king and knight cannot mate
        "4k3/8/8/8/8/8/8/3BK3 w - - 0 1",  # king and bishop cannot mate
    ],
)
def test_no_mate_positions(fen):
    assert oracle.shortest_mate(chess.Board(fen), 3) is None


# --- other yes/no facts ------------------------------------------------------


def test_allows_mate_in_one_back_rank():
    # White's Ra1 guards the first rank against ...Rb1#.  Moving it away (Ra2)
    # or onto b1 (Rxb1 would be ...Rxb1#) allows mate; giving the king air does not.
    board = chess.Board("1r4k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1")
    assert oracle.allows_mate_in_one(board, chess.Move.from_uci("a1a2"))
    assert oracle.allows_mate_in_one(board, chess.Move.from_uci("a1b1"))
    assert not oracle.allows_mate_in_one(board, chess.Move.from_uci("h2h3"))
    assert not oracle.allows_mate_in_one(board, chess.Move.from_uci("g1f1"))


def test_allows_mate_in_one_helpmate():
    # After 1.f3 e5 2.g4 White's last move already allowed ...Qh4#; going back
    # one move, 2.g4 is the helpmating move and 2.e4 is not.
    board = play("f3", "e5")
    assert oracle.allows_mate_in_one(board, chess.Move.from_uci("g2g4"))
    assert not oracle.allows_mate_in_one(board, chess.Move.from_uci("e2e4"))


def test_a_mating_move_does_not_allow_mate():
    board = play("f3", "e5", "g4")
    assert not oracle.allows_mate_in_one(board, chess.Move.from_uci("d8h4"))


def test_oracle_does_not_disturb_its_input():
    board = play("e4", "e5", "Bc4", "Nc6", "Qh5", "Nf6")
    before = (board.fen(), list(board.move_stack))
    oracle.shortest_mate(board, 3)
    oracle.mate_lengths(board, 3)
    oracle.moves_avoiding_mate_in_one(board)
    assert (board.fen(), list(board.move_stack)) == before


# --- independent second solver ------------------------------------------------

MATE = 1000


def _negamax(board: chess.Board, depth: int) -> int:
    """Second, differently structured solver: score = MATE - plies for a mate
    delivered by the side to move, the negative of that if it is mated, 0 for
    anything else.  Fully exhaustive (no early exit at all)."""
    if board.is_checkmate():
        return -MATE
    if depth == 0 or not any(board.legal_moves):
        return 0
    best = -MATE - 1
    for move in list(board.legal_moves):
        board.push(move)
        score = -_negamax(board, depth - 1)
        board.pop()
        if score > 0:
            score -= 1
        elif score < 0:
            score += 1
        best = max(best, score)
    return best


def _sparse_random_board(rng: random.Random) -> chess.Board | None:
    board = chess.Board(None)
    squares = rng.sample(range(64), 6)
    board.set_piece_at(squares[0], chess.Piece(chess.KING, chess.WHITE))
    board.set_piece_at(squares[1], chess.Piece(chess.KING, chess.BLACK))
    for sq in squares[2:]:
        kind = rng.choice([chess.QUEEN, chess.ROOK, chess.ROOK, chess.BISHOP, chess.KNIGHT, chess.PAWN])
        if kind == chess.PAWN and chess.square_rank(sq) in (0, 7):
            continue
        board.set_piece_at(sq, chess.Piece(kind, rng.choice([chess.WHITE, chess.BLACK])))
    board.turn = rng.choice([chess.WHITE, chess.BLACK])
    board.set_castling_fen("-")
    return board if board.is_valid() else None


def test_agrees_with_an_independent_negamax_on_random_positions():
    rng = random.Random(2203)
    checked = with_mate = 0
    while checked < 120:
        board = _sparse_random_board(rng)
        if board is None or not any(board.legal_moves):
            continue
        checked += 1
        score = _negamax(board.copy(), 3)
        found = oracle.shortest_mate(board, 3)
        if score > 0:
            with_mate += 1
            assert found is not None and found[0] == MATE - score, board.fen()
        else:
            assert found is None, board.fen()
    # The sample must actually contain mates or the comparison proves nothing.
    assert with_mate >= 3, with_mate
