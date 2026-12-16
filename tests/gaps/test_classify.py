"""Tests for the gap finder's first version: chessbot/gaps/analyse.py and classify.py.

The classifier tests use hand-made positions. The engine is never run for them:
each record carries fixed scores (white's point of view, centipawns or mate) and
fixed engine lines, written here in SAN, as the analyser would have produced
them. Every board fact the classifier states is then checked by the classifier
itself on those positions. The analyser tests use a scripted analyser with
fixed scores, plus one short game with the Python engine at a small node budget.
"""

from __future__ import annotations

import io
import subprocess
import sys
from pathlib import Path

import chess
import chess.pgn
import pytest

from chessbot.gaps.analyse import (BLUNDER, GUARDED_BLUNDER, GUARDED_MISTAKE, MISTAKE, MoveRecord, analyse_game,
                                   endgame_guard, expected, expected_for, initial_seconds, player_color,
                                   player_result, severity)
from chessbot.gaps.classify import GAP_TYPES, classify_game, classify_move, shelter
from chessbot.web2.analysis import Evaluation

ROOT = Path(__file__).resolve().parents[2]
FIXTURES = Path(__file__).resolve().parent / "fixtures" / "classify"


# ------------------------------------------------------------------ helpers


def ucis(board: chess.Board, sans) -> tuple[str, ...]:
    work = board.copy(stack=False)
    out = []
    for san in sans:
        move = work.parse_san(san)
        out.append(move.uci())
        work.push(move)
    return tuple(out)


def evaluation(cp=None, mate=None, best=None, pv=()) -> Evaluation:
    return Evaluation(None if mate is not None else (cp or 0), mate, 0, 0.0, "stub", best=best, pv=tuple(pv))


def record(fen: str, san: str, best=(), reply=(), before=0, after=0, mate_before=None, mate_after=None,
           clock=None, initial=None, result="unknown") -> MoveRecord:
    """A flagged move: ``before``/``after`` are the engine's scores (white's view) around it,
    ``best`` its line from the position before (SAN), ``reply`` its line against the move."""
    board = chess.Board(fen)
    move = board.parse_san(san)
    after_board = board.copy(stack=False)
    after_board.push(move)
    best_line = ucis(board, best)
    reply_line = ucis(after_board, reply)
    ev_before = evaluation(before, mate_before, best_line[0] if best_line else None, best_line)
    ev_after = evaluation(after, mate_after, reply_line[0] if reply_line else None, reply_line)
    color = board.turn
    e_before, e_after = expected_for(ev_before, color), expected_for(ev_after, color)
    drop = max(0.0, e_before - e_after)
    return MoveRecord(ply=0, move_number=board.fullmove_number, color=color, fen=fen, move=move.uci(),
                      san=board.san(move), before=ev_before, after=ev_after, expected_before=e_before,
                      expected_after=e_after, drop=drop, severity=severity(drop, False) or "mistake",
                      endgame_guard=False, clock=clock, initial_clock=initial, result=result,
                      best_line=best_line, reply_line=reply_line)


def label(rec: MoveRecord) -> str:
    return classify_move(rec).label


# ------------------------------------------------------------------ hung piece

def test_hung_piece_moved_into_a_pawn_capture():
    rec = record("r3k3/8/p7/8/8/2N5/7P/R3K3 w - - 0 30", "Nb5", best=["Ne4", "Kd7", "h3", "Ke6"],
                 reply=["axb5", "h3", "Rxa1+", "Kd2"], before=200, after=-100)
    gap = classify_move(rec)
    assert gap.label == "hung_piece"
    assert "knight on b5" in gap.reason and "axb5" in gap.reason


def test_hung_piece_when_its_only_defender_moved():
    rec = record("4k3/2b5/8/4N3/3P4/8/7P/4K3 w - - 0 30", "d5", best=["Kd2", "Kd8", "h3", "Ke8"],
                 reply=["Bxe5", "h3", "Kd7"], before=100, after=-200)
    gap = classify_move(rec)
    assert gap.label == "hung_piece"
    assert "knight on e5" in gap.reason


def test_hung_piece_missed_free_capture():
    rec = record("3rk3/8/8/8/7n/5N2/7P/4K3 w - - 0 30", "Ke2", best=["Nxh4", "Rd4", "Nf3", "Ra4"],
                 reply=["Ng6", "h3", "Rd5"], before=-200, after=-500)
    gap = classify_move(rec)
    assert gap.label == "hung_piece"
    assert "missed a free capture" in gap.reason and "Nxh4" in gap.reason


def test_hung_piece_rook_onto_a_bishop_diagonal():
    rec = record("4k3/8/8/8/8/2b5/7P/R5K1 w - - 0 30", "Ra5", best=["h3", "Kd7", "Kf1", "Kc6"],
                 reply=["Bxa5", "h3", "Kd7"], before=250, after=-200)
    gap = classify_move(rec)
    assert gap.label == "hung_piece" and "rook on a5" in gap.reason and "Bxa5" in gap.reason


def test_a_rook_lost_later_is_not_a_hung_piece():
    # The rook is not taken by the reply itself: nothing was left en prise.
    rec = record("4k3/8/8/8/8/2b5/7P/R5K1 w - - 0 30", "Rf1", best=["h3", "Kd7", "Kf1", "Kc6"],
                 reply=["Kd7", "h3", "Kc6"], before=250, after=-50)
    assert label(rec) != "hung_piece"


# ------------------------------------------------------------------ missed tactic

def test_missed_tactic_mate_in_one():
    rec = record("6k1/5ppp/8/7n/8/8/1b3PPP/R5K1 w - - 0 30", "Rd1", best=["Ra8#"],
                 reply=["Nf4", "h3"], mate_before=1, after=-50)
    gap = classify_move(rec)
    assert gap.label == "missed_tactic"
    assert "mate in one" in gap.reason and "Ra8#" in gap.reason
    assert "threw_away_win" in gap.also  # it was winning, but the concrete cause comes first


def test_missed_tactic_mate_in_two_checked_on_the_board():
    rec = record("7k/8/8/8/8/8/R7/1R4K1 w - - 0 30", "Kf2", best=["Rb7", "Kg8", "Ra8#"],
                 reply=["Kg8", "Ra7"], mate_before=2, after=-50)
    gap = classify_move(rec)
    assert gap.label == "missed_tactic"
    assert "mate in 2" in gap.reason


def test_missed_tactic_knight_fork():
    rec = record("r3k3/8/8/1N6/8/8/7P/4K3 w - - 0 30", "h3", best=["Nc7+", "Kd7", "Nxa8"],
                 reply=["Ra1+", "Kd2"], before=250, after=-200)
    gap = classify_move(rec)
    assert gap.label == "missed_tactic"
    assert "missed a fork" in gap.reason


def test_missed_tactic_allowed_a_fork():
    rec = record("4k1rq/8/8/8/1n6/8/7P/R2QK3 w - - 0 30", "Qf3", best=["Kf2", "Kf8", "h3"],
                 reply=["Nc2+", "Kd1", "Nxa1"], before=-100, after=-800)
    gap = classify_move(rec)
    assert gap.label == "missed_tactic"
    assert "allowed a fork" in gap.reason and "Nc2+" in gap.reason


def test_missed_mate_in_three_is_not_called_a_short_mate():
    # Mate in three is longer than SHORT_MATE: no tactic is claimed from it.
    rec = record("7k/8/8/8/8/8/R7/1R4K1 w - - 0 30", "Kf2", best=["Rb6", "Kg8", "Ra7", "Kf8", "Rb8#"],
                 reply=["Kg8", "Ra7"], mate_before=3, after=-50)
    assert label(rec) != "missed_tactic"


# ------------------------------------------------------------------ king safety

def test_king_safety_allowed_back_rank_mate():
    rec = record("4r1k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 30", "Rd7", best=["Kf1", "Kf8"],
                 reply=["Re1#"], before=0, mate_after=-1)
    gap = classify_move(rec)
    assert gap.label == "king_safety"
    assert "allowed mate" in gap.reason


def test_king_safety_shelter_pawn_then_check():
    rec = record("6k1/4qppp/8/8/8/8/5PPP/3R2K1 w - - 0 30", "f4", best=["h3", "h6"],
                 reply=["Qc5+", "Kh1", "Qf2"], before=-150, after=-450)
    gap = classify_move(rec)
    assert gap.label == "king_safety"
    assert "shelter" in gap.reason and "Qc5+" in gap.reason


def test_king_safety_king_walks_out():
    rec = record("r4rk1/ppp2ppp/8/8/8/8/PPP2PPP/R3K2R w KQ - 0 15", "Kd2", best=["O-O", "Rad8"],
                 reply=["Rad8+", "Kc3", "Rfe8"], before=0, after=-250)
    gap = classify_move(rec)
    assert gap.label == "king_safety"
    assert "gave up castling" in gap.reason


def test_shelter_pawn_move_without_a_hit_on_the_king_is_not_king_safety():
    rec = record("6k1/4qppp/8/8/8/8/5PPP/3R2K1 w - - 0 30", "h4", best=["h3", "h6"],
                 reply=["Qe4", "Rd8+", "Qe8"], before=-150, after=-450)
    assert label(rec) != "king_safety"


def test_shelter_counts():
    board = chess.Board("6k1/5ppp/8/8/8/8/5PPP/6K1 w - - 0 30")
    assert shelter(board, chess.WHITE) == 3 and shelter(board, chess.BLACK) == 3
    board = chess.Board("6k1/5p1p/6p1/8/8/5P2/6PP/6K1 w - - 0 30")
    assert shelter(board, chess.WHITE) == 3 and shelter(board, chess.BLACK) == 3


# ------------------------------------------------------------------ threw away a win

QUIET = "6k1/5pp1/7p/8/8/8/5PPP/R5K1 w - - 0 40"


def test_threw_away_win_by_score():
    rec = record(QUIET, "Ra2", best=["Ra7", "Kh7"], reply=["Kh7", "Kf1"], before=500, after=50)
    gap = classify_move(rec)
    assert gap.label == "threw_away_win" and "0.57" in gap.reason


def test_threw_away_win_by_result():
    rec = record(QUIET, "Ra2", best=["Ra7", "Kh7"], reply=["Kh7", "Kf1"], before=500, after=240, result="draw")
    gap = classify_move(rec)
    assert gap.label == "threw_away_win" and "draw" in gap.reason


def test_threw_away_win_from_a_forced_mate_without_a_short_mate():
    rec = record(QUIET, "Ra2", best=["Ra7", "Kh7"], reply=["Kh7", "Kf1"], mate_before=6, after=100,
                 result="loss")
    assert label(rec) == "threw_away_win"


def test_not_winning_before_is_not_threw_away_win():
    rec = record(QUIET, "Ra2", best=["Ra7", "Kh7"], reply=["Kh7", "Kf1"], before=290, after=0, result="loss")
    assert rec.expected_before < 0.85
    assert label(rec) == "other"
    rec = record(QUIET, "Ra2", best=["Ra7", "Kh7"], reply=["Kh7", "Kf1"], before=700, after=240, result="win")
    assert label(rec) == "other"  # still well ahead and the game was won


# ------------------------------------------------------------------ opening trouble

START = chess.STARTING_FEN


def test_opening_trouble_first_move():
    rec = record(START, "f3", best=["e4", "e5"], reply=["e5", "Nc3"], before=30, after=-80)
    assert label(rec) == "opening_trouble"


def test_opening_trouble_early_queen():
    fen = "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2"
    rec = record(fen, "Qf3", best=["Nf3", "Nc6"], reply=["Nf6", "Nc3"], before=40, after=-80)
    gap = classify_move(rec)
    assert gap.label == "opening_trouble" and "early queen" in gap.reason


def test_opening_trouble_last_opening_move_and_not_after():
    fen12 = "r1bqkb1r/pppp1ppp/2n2n2/4p3/4P3/2N2N2/PPPP1PPP/R1BQKB1R w KQkq - 0 12"
    fen13 = fen12.replace(" 0 12", " 0 13")
    assert label(record(fen12, "a3", best=["Bb5", "a6"], reply=["d5", "exd5"], before=20, after=-90)) \
        == "opening_trouble"
    assert label(record(fen13, "a3", best=["Bb5", "a6"], reply=["d5", "exd5"], before=20, after=-90)) == "other"


def test_black_opening_move():
    fen = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1"
    rec = record(fen, "f6", best=["e5", "Nf3"], reply=["d4", "e6"], before=-30, after=120)
    assert rec.color == chess.BLACK and rec.drop > 0.15
    assert label(rec) == "opening_trouble"


# ------------------------------------------------------------------ time trouble

def test_time_trouble_beats_a_hung_piece():
    rec = record("r3k3/8/p7/8/8/2N5/7P/R3K3 w - - 0 30", "Nb5", best=["Ne4", "Kd7", "h3", "Ke6"],
                 reply=["axb5", "h3", "Rxa1+", "Kd2"], before=200, after=-100, clock=12.0, initial=300.0)
    gap = classify_move(rec)
    assert gap.label == "time_trouble" and "hung_piece" in gap.also
    assert "12s of 300s" in gap.reason


def test_time_trouble_quiet_move():
    rec = record(QUIET, "Ra2", best=["Ra7", "Kh7"], reply=["Kh7", "Kf1"], before=100, after=-150,
                 clock=59.0, initial=600.0)
    assert label(rec) == "time_trouble"


def test_time_trouble_in_the_opening():
    rec = record(START, "f3", best=["e4", "e5"], reply=["e5", "Nc3"], before=30, after=-80, clock=5.0, initial=60.0)
    gap = classify_move(rec)
    assert gap.label == "time_trouble" and gap.also == ("opening_trouble",)


def test_no_time_trouble_at_ten_percent_or_without_a_clock():
    base = dict(best=["Ra7", "Kh7"], reply=["Kh7", "Kf1"], before=100, after=-150)
    assert label(record(QUIET, "Ra2", clock=60.0, initial=600.0, **base)) == "other"
    assert label(record(QUIET, "Ra2", clock=5.0, initial=None, **base)) == "other"
    assert label(record(QUIET, "Ra2", clock=None, initial=600.0, **base)) == "other"


# ------------------------------------------------------------------ other

def test_other_when_nothing_is_verified():
    rec = record(QUIET, "Ra2", best=["Ra7", "Kh7"], reply=["Kh7", "Kf1"], before=100, after=-150)
    gap = classify_move(rec)
    assert gap.label == "other" and gap.also == ()
    assert "no gap was verified" in gap.reason


def test_other_without_engine_lines():
    rec = record("r3k3/8/p7/8/8/2N5/7P/R3K3 w - - 0 30", "Nb5", before=200, after=-100)
    assert label(rec) == "other"  # the piece is en prise, but no engine line shows it being taken


def test_other_when_the_score_does_not_back_the_loss():
    # The reply takes the knight, but the engine's score after the move does not show the loss:
    # the material is not claimed lost.
    rec = record("r3k3/8/p7/8/8/2N5/7P/R3K3 w - - 0 30", "Nb5", best=["Ne4", "Kd7", "h3", "Ke6"],
                 reply=["axb5", "h3", "Rxa1+", "Kd2"], before=200, after=150)
    assert label(rec) == "other"


def test_every_label_is_a_known_type():
    assert GAP_TYPES[-1] == "other" and len(set(GAP_TYPES)) == 7


# ------------------------------------------------------------------ the analyser


def test_expected_score_curve():
    assert expected(0) == pytest.approx(0.5)
    assert expected(400) == pytest.approx(10 / 11)
    assert expected(-400) == pytest.approx(1 / 11)
    assert expected_for(evaluation(mate=3), chess.WHITE) == 1.0
    assert expected_for(evaluation(mate=3), chess.BLACK) == 0.0
    assert expected_for(evaluation(cp=400), chess.BLACK) == pytest.approx(1 / 11)
    assert expected_for(Evaluation(None, None, 0, 0.0, "x", winner="black"), chess.BLACK) == 1.0


def test_thresholds_and_the_endgame_guard():
    assert severity(MISTAKE - 0.001, False) is None
    assert severity(MISTAKE, False) == "mistake"
    assert severity(BLUNDER, False) == "blunder"
    assert severity(BLUNDER, True) == "mistake"  # GUARDED_MISTAKE == BLUNDER
    assert severity(GUARDED_MISTAKE - 0.001, True) is None
    assert severity(GUARDED_BLUNDER, True) == "blunder"
    assert endgame_guard(chess.Board("8/8/4k3/8/P7/8/1B6/4K3 w - - 0 50"))  # rook's pawn, one bishop
    assert endgame_guard(chess.Board("8/5pk1/8/8/8/8/5PK1/8 w - - 0 50"))
    assert not endgame_guard(chess.Board("8/5pk1/8/8/8/8/5PK1/R7 w - - 0 50"))  # a rook
    assert not endgame_guard(chess.Board("8/5pk1/8/8/8/8/2BB1PK1/8 w - - 0 50"))  # two minors


def test_time_control_and_players():
    assert initial_seconds("600+5") == 600 and initial_seconds("180") == 180
    assert initial_seconds("1/86400") is None and initial_seconds("-") is None and initial_seconds(None) is None
    game = chess.pgn.read_game(io.StringIO('[White "Ann"]\n[Black "Bo"]\n[Result "0-1"]\n\n1. e4 e5 0-1\n'))
    assert player_color(game, "ann") == chess.WHITE and player_color(game, "BO") == chess.BLACK
    assert player_color(game, "Cy") is None
    assert player_result(game, chess.WHITE) == "loss" and player_result(game, chess.BLACK) == "win"


class Scripted:
    """An analyser with fixed scores per position (by FEN, white's view) and a fixed reply."""

    def __init__(self, scores: dict[str, tuple], nodes: int = 1000) -> None:
        self.scores = scores
        self.nodes = nodes
        self.description = "scripted"
        self.evaluated: list[str] = []

    def evaluate(self, board: chess.Board) -> Evaluation:
        key = board.epd()
        self.evaluated.append(key)
        cp, mate, best = self.scores.get(key, (0, None, None))
        if best is None:
            best = next(iter(board.legal_moves)).uci() if not board.is_game_over() else None
        return Evaluation(None if mate is not None else cp, mate, self.nodes, 0.0, "scripted", best=best,
                          pv=(best,) if best else ())

    def next_move(self, board: chess.Board, nodes: int):
        return next(iter(board.legal_moves), None)


def _game(text: str) -> chess.pgn.Game:
    return chess.pgn.read_game(io.StringIO(text))


def test_analyse_flags_by_drop_and_reads_the_clock():
    game = _game('[White "Ann"]\n[Black "Bo"]\n[Result "0-1"]\n[TimeControl "300+0"]\n\n'
                 '1. e4 {[%clk 0:04:59]} e5 {[%clk 0:04:58]} 2. Qh5 {[%clk 0:00:20]} Nc6 {[%clk 0:04:50]} 0-1\n')
    board = chess.Board()
    fens = []
    for san in ["e4", "e5", "Qh5", "Nc6"]:
        fens.append(board.epd())
        board.push_san(san)
    fens.append(board.epd())
    scores = {fens[0]: (30, None, "e2e4"), fens[1]: (30, None, None), fens[2]: (40, None, "g1f3"),
              fens[3]: (-100, None, None), fens[4]: (-110, None, None)}
    analyzer = Scripted(scores)
    analysis = analyse_game(game, chess.WHITE, analyzer)
    assert [m.san for m in analysis.moves] == ["e4", "Qh5"]
    first, second = analysis.moves
    assert first.severity is None  # the engine's own move
    assert second.severity == "mistake" and second.drop == pytest.approx(expected(40) - expected(-100))
    assert second.clock == 20.0 and second.initial_clock == 300.0 and second.result == "loss"
    assert second.best_line[0] == "g1f3" and len(second.best_line) == 4  # spelt out by next_move
    assert len(second.reply_line) == 4
    assert analysis.flagged == [second]
    assert len(set(analyzer.evaluated)) == len(analyzer.evaluated)  # each position scored once
    gaps = classify_game(analysis)
    assert [g.label for _, g in gaps] == ["time_trouble"]


def test_analyse_endgame_guard_needs_a_larger_drop():
    game = _game('[White "Ann"]\n[Black "Bo"]\n[FEN "8/8/4k3/8/P7/8/1B6/4K3 w - - 0 50"]\n[SetUp "1"]\n'
                 '[Result "1/2-1/2"]\n\n50. Kd2 Kd5 1/2-1/2\n')
    board = chess.Board("8/8/4k3/8/P7/8/1B6/4K3 w - - 0 50")
    before = board.epd()
    board.push_san("Kd2")
    after = board.epd()
    analyzer = Scripted({before: (500, None, "a4a5"), after: (100, None, None)})
    record = analyse_game(game, chess.WHITE, analyzer).moves[0]
    assert record.endgame_guard
    assert record.drop == pytest.approx(expected(500) - expected(100))  # about 0.38
    assert record.severity == "mistake"  # a blunder outside the guard
    assert severity(record.drop, False) == "blunder"


def test_analyse_with_the_python_engine():
    """Black's 3...Nf6 allows Qxf7 mate: flagged as a blunder and labelled from the board."""
    from chessbot.web2.analysis import PythonAnalyzer

    game = chess.pgn.read_game(open(FIXTURES / "scholars_mate.pgn"))
    color = player_color(game, "Second Player")
    analysis = analyse_game(game, color, PythonAnalyzer(300))
    flagged = {m.san: m for m in analysis.flagged}
    assert "Nf6" in flagged and flagged["Nf6"].severity == "blunder"
    assert flagged["Nf6"].reply_line[0] == "h5f7"
    gap = classify_move(flagged["Nf6"])
    assert gap.label == "king_safety" and "Qxf7#" in gap.reason


def test_report_script_runs_on_a_pgn():
    out = subprocess.run([sys.executable, str(ROOT / "scripts" / "gaps_report.py"), "--pgn",
                          str(FIXTURES / "scholars_mate.pgn"), "--player", "Second Player", "--engine", "python",
                          "--nodes", "300"], capture_output=True, text=True, cwd=ROOT, timeout=300)
    assert out.returncode == 0, out.stderr
    assert "king_safety" in out.stdout and "Nf6" in out.stdout
    assert "r1bqkb1r" in out.stdout or "r1bqkbnr" in out.stdout  # an example position as FEN
