"""The feature contract and the target contract (chessbot/nn/features.py)."""

import random
import subprocess
import sys

import chess
import numpy as np
import pytest

from chessbot.nn import features as F


def random_positions(count: int, seed: int = 0, max_plies: int = 160):
    """Positions from random games: openings, middlegames, endgames, promotions."""
    rng = random.Random(seed)
    out = []
    while len(out) < count:
        board = chess.Board()
        for _ in range(rng.randint(0, max_plies)):
            moves = list(board.legal_moves)
            if not moves or board.is_game_over():
                break
            board.push(rng.choice(moves))
        out.append(board.copy())
    return out


POSITIONS = random_positions(1500)


def test_start_position_indices():
    board = chess.Board()
    us, them = F.features(board)
    assert len(us) == len(them) == 32
    assert us == sorted(us) and them == sorted(them)
    # White to move: own pawn on a2 (square 8) is index 8, own king on e1 (4) is 5*64+4.
    assert 8 in us and 5 * 64 + 4 in us
    # Opponent's pawn on a7 (square 48) is 384 + 48; opponent king on e8 (60) is 384 + 5*64 + 60.
    assert 384 + 48 in us and 384 + 5 * 64 + 60 in us
    # From Black's point of view the board is flipped, so the same pieces get the same indices.
    assert them == us


def test_black_view_is_flipped():
    board = chess.Board()
    board.push_san("e4")  # Black to move
    us, them = F.features(board)
    # Black's own king on e8 (square 60) seen flipped is square 4: index 5*64+4.
    assert 5 * 64 + 4 in us
    # White's pawn that moved to e4 (square 28): opponent pawn, flipped 28 ^ 56 = 36 -> 384 + 36.
    assert 384 + 36 in us
    # From White's view (them): White's own pawn on e4 is plain square 28.
    assert 28 in them


def test_index_formula_matches_contract_text():
    assert F.feature_index(chess.PAWN, chess.WHITE, 0, chess.WHITE) == 0
    assert F.feature_index(chess.PAWN, chess.BLACK, 0, chess.WHITE) == 384
    assert F.feature_index(chess.KING, chess.WHITE, 63, chess.WHITE) == 5 * 64 + 63
    assert F.feature_index(chess.KING, chess.BLACK, 63, chess.WHITE) == 384 + 5 * 64 + 63
    assert F.feature_index(chess.PAWN, chess.BLACK, 63, chess.BLACK) == 63 ^ 56
    assert F.feature_index(chess.QUEEN, chess.WHITE, 3, chess.BLACK) == 384 + 4 * 64 + (3 ^ 56)


def test_fast_equals_reference():
    for board in POSITIONS:
        assert F.features(board) == F.features_reference(board), board.fen()


def test_mirror_symmetry():
    for board in POSITIONS:
        assert F.features(board) == F.features(board.mirror()), board.fen()
        assert F.features_reference(board) == F.features_reference(board.mirror()), board.fen()


def test_range_size_and_kings_over_many_positions():
    for board in POSITIONS:
        us, them = F.features(board)
        for view in (us, them):
            assert 2 <= len(view) <= F.MAX_ACTIVE
            assert len(set(view)) == len(view)
            assert view == sorted(view)
            assert 0 <= view[0] and view[-1] < F.NUM_FEATURES
            own_kings = [i for i in view if 320 <= i < 384]
            their_kings = [i for i in view if 704 <= i < 768]
            assert len(own_kings) == 1 and len(their_kings) == 1
        assert len(us) == len(them) == len(board.piece_map())


def test_only_piece_placement_and_side_to_move_matter():
    board = chess.Board("r3k2r/8/8/3pP3/8/8/8/R3K2R w KQkq d6 0 1")
    other = chess.Board("r3k2r/8/8/3pP3/8/8/8/R3K2R w - - 57 80")
    assert F.features(board) == F.features(other)


def test_pad_and_encode():
    board = chess.Board("4k3/8/8/8/8/8/8/4K3 w - - 0 1")
    us, them = F.features(board)
    assert len(us) == 2
    padded = F.pad(us)
    assert len(padded) == 32 and padded[:2] == us and set(padded[2:]) == {F.PAD}
    assert F.PAD == 768
    arr = F.encode(board)
    assert arr.shape == (2, 32) and arr.dtype == np.uint16
    assert arr[0].tolist() == F.pad(us) and arr[1].tolist() == F.pad(them)
    with pytest.raises(ValueError):
        F.pad(list(range(33)))


def test_features_module_does_not_import_torch():
    code = "import sys, chessbot.nn.features; assert 'torch' not in sys.modules"
    subprocess.run([sys.executable, "-c", code], check=True)


# ----------------------------------------------------------------------- target contract
# Pinned against the source data: the Lichess evaluation database reports every score from
# White's point of view, whoever is to move.  Evidence is in the pull request; these tests
# fix the conversion so a later change cannot flip it silently.


def test_target_white_to_move_keeps_sign():
    # Documented sample on database.lichess.org: White to move, cp 311 => good for White.
    assert F.score_to_target(311, None, white_to_move=True) == 311


def test_target_black_to_move_flips_sign():
    # First line of the file: Black to move, cp 69 (White's view) => Black is 69 worse off.
    assert F.score_to_target(69, None, white_to_move=False) == -69
    # White a queen up, Black to move: strongly negative for the side to move.
    assert F.score_to_target(900, None, white_to_move=False) == -900
    # Black a queen up, Black to move: positive for the side to move.
    assert F.score_to_target(-900, None, white_to_move=False) == 900


def test_target_clipping_and_mate():
    assert F.TARGET_CLIP == 2000
    assert F.score_to_target(8308, None, True) == 2000
    assert F.score_to_target(-8308, None, True) == -2000
    assert F.score_to_target(8308, None, False) == -2000
    # Positive mate = White mates, whoever is to move.
    assert F.score_to_target(None, 15, True) == 2000
    assert F.score_to_target(None, 15, False) == -2000
    assert F.score_to_target(None, -3, True) == -2000
    assert F.score_to_target(None, -3, False) == 2000
    assert F.score_to_target(0, None, False) == 0


def test_target_rejects_ambiguous_input():
    with pytest.raises(ValueError):
        F.score_to_target(None, None, True)
    with pytest.raises(ValueError):
        F.score_to_target(10, 2, True)
    with pytest.raises(ValueError):
        F.score_to_target(None, 0, True)
