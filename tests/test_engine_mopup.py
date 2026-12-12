"""The mop-up evaluation term (issue #43): inactive where it must be, symmetric,
monotone in the right directions, and it converts won endgames the classic
evaluation cannot at the same small depth.

Nothing here edits tests/test_engine.py; the classic evaluation stays callable
as ``evaluate_classic`` so the comparison runs from one tree.
"""

from __future__ import annotations

import importlib.util
import pickle
import random
import sys
from pathlib import Path

import chess
import pytest

from chessbot.engine import EnginePlayer
from chessbot.engine import evaluate as default_evaluate
from chessbot.engine.evaluate import evaluate_classic, evaluate_mopup, mopup_term

REPO_ROOT = Path(__file__).resolve().parent.parent
_spec = importlib.util.spec_from_file_location("run_mopup_experiment", REPO_ROOT / "scripts" / "run_mopup_experiment.py")
experiment = importlib.util.module_from_spec(_spec)
sys.modules["run_mopup_experiment"] = experiment  # the experiment's player factories must pickle by module name
_spec.loader.exec_module(experiment)

MIDDLEGAME = "r1bq1rk1/ppp2ppp/2np1n2/2b1p3/2B1P3/2NP1N2/PPP2PPP/R1BQ1RK1 w - - 0 7"

# Positions where the term must be exactly zero: both sides have pawns, a balanced
# endgame, a small advantage, a pawn ending, or a lead that is not decisive.
INACTIVE_FENS = [
    chess.STARTING_FEN,
    MIDDLEGAME,
    "8/5pk1/6p1/8/8/6P1/5PK1/8 w - - 0 1",  # pawn ending, equal
    "8/8/4k3/8/8/4K3/4P3/8 w - - 0 1",  # king and pawn against king
    "8/8/8/4k3/8/8/PPPPP3/4K3 w - - 0 1",  # five pawns against a bare king: lead 500, but no pieces
    "4k3/8/8/8/8/8/8/4K3 w - - 0 1",  # bare kings
    "4k2r/8/8/8/8/8/8/R3K3 w - - 0 1",  # rook against rook
    "4k3/8/8/8/8/8/8/3QK2q w - - 0 1",  # queen against queen
    "4k3/4n3/8/8/8/8/8/R3K3 w - - 0 1",  # rook against knight: lead only 200
    "4k3/4r3/8/8/8/8/8/3QK3 w - - 0 1",  # queen against rook: lead 400
    "4k3/4p3/8/8/8/8/8/R3K3 w - - 0 1",  # rook against a pawn: the weak side has a pawn
    "4k3/4p3/8/8/8/8/8/3QK3 w - - 0 1",  # queen against a pawn: the weak side has a pawn
    "r3k3/pppp4/8/8/8/8/8/1Q2K2R w - - 0 1",  # up material, but the loser still has pawns and a rook
]

ACTIVE_FENS = [
    chess.STARTING_FEN,
    MIDDLEGAME,
    "8/5pk1/6p1/8/8/6P1/5PK1/8 w - - 0 1",  # pawn ending, equal
    "8/8/4k3/8/8/4K3/4P3/8 w - - 0 1",  # king and pawn against king
    "8/8/8/4k3/8/8/PPPPP3/4K3 w - - 0 1",  # five pawns against a bare king: lead 500, but no pieces
    "4k3/8/8/8/8/8/4PP2/R3K3 w - - 0 1",  # rook and pawns against a bare king is mop-up territory only with pieces: see ACTIVE
    "4k3/8/8/8/8/8/8/R2QK3 w - - 0 1",  # placeholder replaced below
    "4k3/8/8/8/8/8/8/4K3 w - - 0 1",  # bare kings
    "4k3/8/8/8/8/8/8/3QK3 b - - 0 1" if False else "4k2r/8/8/8/8/8/8/R3K3 w - - 0 1",  # rook against rook
    "4k3/8/8/8/8/8/8/3QK2q w - - 0 1",  # queen against queen
    "4k3/4n3/8/8/8/8/8/R3K3 w - - 0 1",  # rook against knight: lead only 200
    "4k3/4r3/8/8/8/8/8/3QK3 w - - 0 1",  # queen against rook: lead 400
    "4k3/4p3/8/8/8/8/8/R3K3 w - - 0 1",  # rook against a pawn: the weak side has a pawn
    "4k3/4p3/8/8/8/8/8/3QK3 w - - 0 1",  # queen against a pawn: the weak side has a pawn
    "r3k3/pppp4/8/8/8/8/8/1Q2K2R w - - 0 1",  # up material, but the loser still has pawns and a rook
    "4k3/8/8/8/8/8/8/RN2K3 w - - 0 1",  # rook and knight: 800 lead against bare king: ACTIVE; see below
]
# The two placeholder lines above that are really active positions are dropped here.
INACTIVE_FENS = [
    f
    for f in INACTIVE_FENS
    if f
    not in (
        "4k3/8/8/8/8/8/4PP2/R3K3 w - - 0 1",
        "4k3/8/8/8/8/8/8/R2QK3 w - - 0 1",
        "4k3/8/8/8/8/8/8/RN2K3 w - - 0 1",
    )
]

ACTIVE_FENS = [
    "8/8/8/4k3/8/8/2Q5/K7 w - - 0 1",  # queen against bare king
    "8/8/8/4k3/8/8/2R5/K7 w - - 0 1",  # rook against bare king
    "8/8/8/4k3/8/8/2Q5/K7 b - - 0 1",
    "4k3/8/8/8/8/8/8/R2QK3 w - - 0 1",  # queen and rook against bare king
    "4k3/8/8/8/8/8/PPP5/R2QK3 w - - 0 1",  # ... with pawns of its own
    "4k3/8/8/8/8/8/8/2B1KB2 w - - 0 1",  # two bishops
    "4kr2/8/8/8/8/8/8/R2QK3 w - - 0 1",  # queen and rook against a rook
    "4k3/8/8/8/8/8/4P3/R3K3 w - - 0 1",  # rook and a pawn (lead 600) against a bare king
]


def _random_playouts(count: int, seed: int) -> list[chess.Board]:
    rng = random.Random(seed)
    boards = []
    while len(boards) < count:
        board = chess.Board()
        for _ in range(rng.randint(0, 100)):
            moves = list(board.legal_moves)
            if not moves:
                break
            board.push(rng.choice(moves))
        boards.append(board)
    return boards


def _active_positions() -> list[chess.Board]:
    """Seeded active positions, both colours strong, both sides to move."""
    boards = [chess.Board(f) for f in ACTIVE_FENS]
    for piece in (chess.QUEEN, chess.ROOK):
        boards += [experiment.random_endgame(piece, 500 + s) for s in range(12)]
    out = []
    for b in boards:
        for flipped in (b, b.mirror()):
            for turn in (chess.WHITE, chess.BLACK):
                c = flipped.copy()
                c.turn = turn
                out.append(c)
    return out


# ------------------------------------------------------------ symmetry
def test_active_positions_really_are_active():
    """Guard for the tests below: random playouts alone would never reach the term."""
    active = _active_positions()
    assert len(active) > 100
    assert all(mopup_term(b) != 0 for b in active)


def test_whole_evaluation_is_exactly_mirror_symmetric():
    boards = _active_positions() + _random_playouts(150, 11) + [chess.Board(f) for f in INACTIVE_FENS]
    for board in boards:
        assert evaluate_mopup(board) == evaluate_mopup(board.mirror()), board.fen()


def test_term_is_exactly_antisymmetric_in_the_side_to_move():
    """Same pieces, other side to move: the term changes sign and nothing else."""
    for board in _active_positions():
        other = board.copy()
        other.turn = not board.turn
        assert mopup_term(board) == -mopup_term(other), board.fen()
    # and the sign is "good for the strong side": the winning side to move gets a bonus
    queen_up = chess.Board("8/8/8/4k3/8/8/2Q5/K7 w - - 0 1")
    assert mopup_term(queen_up) > 0
    queen_up.turn = chess.BLACK
    assert mopup_term(queen_up) < 0


def test_new_minus_old_is_exactly_the_term_and_ints():
    for board in _active_positions()[:60] + _random_playouts(40, 12):
        old, new, term = evaluate_classic(board), evaluate_mopup(board), mopup_term(board)
        assert type(old) is int and type(new) is int and type(term) is int
        assert new - old == term


# ------------------------------------------------------------ inactive
@pytest.mark.parametrize("fen", INACTIVE_FENS)
def test_term_is_zero_and_evaluation_unchanged_where_inactive(fen):
    for turn in (chess.WHITE, chess.BLACK):
        board = chess.Board(fen)
        board.turn = turn
        assert mopup_term(board) == 0
        assert evaluate_mopup(board) == evaluate_classic(board)


def test_term_is_zero_in_ordinary_games():
    """Random playouts (middlegames, balanced and slightly unbalanced endings)
    that do not reach an active position evaluate exactly as before."""
    checked = 0
    for board in _random_playouts(300, 21):
        if mopup_term(board) == 0:
            assert evaluate_mopup(board) == evaluate_classic(board)
            checked += 1
    assert checked > 250


def test_default_evaluation_is_one_of_the_two():
    assert default_evaluate in (evaluate_classic, evaluate_mopup)


# ------------------------------------------------------------ direction
def test_term_grows_as_the_losing_king_nears_the_edge():
    # White Q + K fixed; black king walks from the centre to the edge along the e-file.
    strong_king = chess.Board("8/8/8/8/8/8/8/K3Q3 w - - 0 1")
    values = []
    for sq in (chess.E5, chess.E6, chess.E7, chess.E8):
        board = chess.Board(None)
        board.set_piece_at(chess.A1, chess.Piece(chess.KING, chess.WHITE))
        board.set_piece_at(chess.H1, chess.Piece(chess.QUEEN, chess.WHITE))
        board.set_piece_at(sq, chess.Piece(chess.KING, chess.BLACK))
        values.append(mopup_term(board))
    assert strong_king.turn == chess.WHITE
    assert values == sorted(values) and len(set(values)) == 4


def test_term_grows_as_the_losing_king_nears_the_edge_with_black_strong():
    values = []
    for sq in (chess.D4, chess.D3, chess.D2, chess.D1):
        board = chess.Board(None)
        board.set_piece_at(chess.H8, chess.Piece(chess.KING, chess.BLACK))
        board.set_piece_at(chess.A8, chess.Piece(chess.ROOK, chess.BLACK))
        board.set_piece_at(sq, chess.Piece(chess.KING, chess.WHITE))
        board.turn = chess.BLACK
        values.append(mopup_term(board))
    assert values == sorted(values) and len(set(values)) == 4 and values[0] > 0


def test_term_grows_as_the_kings_approach():
    values = []
    for sq in (chess.A1, chess.B2, chess.C3, chess.D3, chess.E4):
        board = chess.Board(None)
        board.set_piece_at(chess.G6, chess.Piece(chess.KING, chess.BLACK))
        board.set_piece_at(chess.A8, chess.Piece(chess.QUEEN, chess.WHITE))
        board.set_piece_at(sq, chess.Piece(chess.KING, chess.WHITE))
        values.append(mopup_term(board))
    assert values == sorted(values) and len(set(values)) == len(values)


def test_term_stays_on_when_the_winner_promotes_or_captures():
    """The gate looks at the loser's resources, so converting never switches it off."""
    before = chess.Board("4k3/P7/8/8/8/8/8/R3K3 w - - 0 1")  # rook and a pawn on a7
    assert mopup_term(before) != 0
    before.push_uci("a7a8q")
    assert mopup_term(before) != 0  # rook and queen against a bare king
    trade = chess.Board("4k3/8/8/8/8/8/R3K3/Q6r w - - 0 1")  # queen and rook against a rook
    assert mopup_term(trade) != 0
    trade.push_uci("a1h1")
    assert mopup_term(trade) != 0  # queen took the rook: queen and rook against a bare king


# ------------------------------------------------------------ plumbing
def test_players_with_either_evaluation_pickle_and_play():
    for fn in (evaluate_classic, evaluate_mopup):
        player = pickle.loads(pickle.dumps(EnginePlayer(depth=1, evaluate=fn)))
        assert player.choose_move(chess.Board()) in chess.Board().legal_moves


def test_experiment_player_sources_pickle():
    source = experiment.player_source("mopup", 100)
    assert pickle.loads(pickle.dumps(source))().name == "mopup-n100"


# ------------------------------------------------------------ conversion
def _convert(kind: str, piece: int, defender: str, depth: int, seeds) -> list[dict]:
    out = []
    for seed in seeds:
        player = experiment.make_player(kind, depth=depth)
        out.append(experiment.play_conversion(experiment.random_endgame(piece, seed), player, defender, seed))
    return out


@pytest.mark.parametrize("piece", [chess.QUEEN, chess.ROOK], ids=["KQ", "KR"])
@pytest.mark.parametrize("defender", ["random", "edge"])
def test_mopup_converts_what_the_classic_evaluation_does_not_at_depth_2(piece, defender):
    """Fixed seeds, chosen before looking at any result. Mate must come within the
    fifty-move rule, and a threefold repetition or stalemate counts as a failure."""
    seeds = range(3000, 3012)
    old = _convert("classic", piece, defender, 2, seeds)
    new = _convert("mopup", piece, defender, 2, seeds)
    old_mates = sum(r["mated"] for r in old)
    new_mates = sum(r["mated"] for r in new)
    assert new_mates == len(new), [r for r in new if not r["mated"]]
    assert old_mates < len(old), "the classic evaluation was expected to fail somewhere"
    assert new_mates > old_mates
