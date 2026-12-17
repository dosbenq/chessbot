"""The JavaScript port of the gap finder (site/js/gaps/) gives the Python's answers.

Everything is scripted, so no engine runs on either side:

* ``games``: PGN games, each with a table of engine answers (position and node limit ->
  best move and score). The Python ``analyse_game``/``classify_game`` and the JavaScript
  ``analyseGames`` answer from the same table; flags, drops, labels and reasons must agree.
* ``classify``: recorded move records (hand-made positions with engine lines written in SAN,
  plus seeded random ones) classified by both.
* ``primitives``: positions taken apart by the board facts of ``chessbot.web2.explain``
  (exchanges, threats, motifs, FEN, legality verdicts) and by the JavaScript twins.

The inputs and the Python's answers are kept in ``site/js/gaps/test/fixtures/parity-cases.json``,
so the Node tests can run the same comparison without Python. This file checks the file is what
the Python gives today (regenerate it with ``uv run python tests/gaps/test_js_parity.py --write``),
then runs Node on it. The Node part is skipped, with a reason, when ``node`` is not installed.
"""

from __future__ import annotations

import io
import json
import random
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

import chess
import chess.pgn
import pytest

from chessbot.gaps import analyse as py_analyse
from chessbot.gaps import classify as py_classify
from chessbot.gaps.analyse import MoveRecord, analyse_game, expected_for, player_color, player_result, severity
from chessbot.gaps.classify import GAP_TYPES, classify_game, classify_move, shelter
from chessbot.web2.analysis import Evaluation, game_over_evaluation
from chessbot.web2.explain import exchange_gain, motif_after, settled, threats, with_turn

ROOT = Path(__file__).resolve().parents[2]
GOLDEN = ROOT / "site" / "js" / "gaps" / "test" / "fixtures" / "parity-cases.json"
RUNNER = ROOT / "site" / "js" / "gaps" / "test" / "parity-runner.mjs"
NODES = 1000
LINE_NODES = NODES // 10
DESCRIPTION = f"scripted core, {NODES:,} nodes per position"


# ------------------------------------------------------------------ move records (classify)


def ucis(board: chess.Board, sans) -> tuple[str, ...]:
    work = board.copy(stack=False)
    out = []
    for san in sans:
        move = work.parse_san(san)
        out.append(move.uci())
        work.push(move)
    return tuple(out)


def evaluation(cp=None, mate=None, best=None, pv=(), winner=None) -> Evaluation:
    return Evaluation(None if mate is not None or winner else (cp or 0), mate, 0, 0.0, "stub", winner=winner,
                      best=best, pv=tuple(pv))


def make_record(board: chess.Board, move: chess.Move, best_line, reply_line, before=0, after=0, mate_before=None,
                mate_after=None, clock=None, initial=None, result="unknown", ply=0) -> MoveRecord:
    after_board = board.copy(stack=False)
    san = board.san(move)
    after_board.push(move)
    ev_before = evaluation(before, mate_before, best_line[0] if best_line else None, best_line)
    ev_after = evaluation(after, mate_after, reply_line[0] if reply_line else None, reply_line)
    color = board.turn
    e_before, e_after = expected_for(ev_before, color), expected_for(ev_after, color)
    drop = max(0.0, e_before - e_after)
    return MoveRecord(ply=ply, move_number=board.fullmove_number, color=color, fen=board.fen(), move=move.uci(),
                      san=san, before=ev_before, after=ev_after, expected_before=e_before, expected_after=e_after,
                      drop=drop, severity=severity(drop, False) or "mistake", endgame_guard=False, clock=clock,
                      initial_clock=initial, result=result, best_line=tuple(best_line), reply_line=tuple(reply_line))


def record(fen, san, best=(), reply=(), **kw) -> MoveRecord:
    board = chess.Board(fen)
    move = board.parse_san(san)
    after_board = board.copy(stack=False)
    after_board.push(move)
    return make_record(board, move, ucis(board, best), ucis(after_board, reply), **kw)


def evaluation_json(e: Evaluation) -> dict:
    return {"cp": e.cp, "mate": e.mate, "winner": e.winner, "best": e.best, "pv": list(e.pv), "nodes": e.nodes}


def record_json(r: MoveRecord) -> dict:
    return {"ply": r.ply, "move_number": r.move_number, "color": "white" if r.color else "black", "fen": r.fen,
            "move": r.move, "san": r.san, "before": evaluation_json(r.before), "after": evaluation_json(r.after),
            "expected_before": r.expected_before, "expected_after": r.expected_after, "drop": r.drop,
            "severity": r.severity, "endgame_guard": r.endgame_guard, "clock": r.clock,
            "initial_clock": r.initial_clock, "result": r.result, "best_line": list(r.best_line),
            "reply_line": list(r.reply_line)}


QUIET = "6k1/5pp1/7p/8/8/8/5PPP/R5K1 w - - 0 40"
START = chess.STARTING_FEN
KNIGHT_HUNG = "r3k3/8/p7/8/8/2N5/7P/R3K3 w - - 0 30"
HANDMADE = [
    # hung piece
    (KNIGHT_HUNG, "Nb5", ["Ne4", "Kd7", "h3", "Ke6"], ["axb5", "h3", "Rxa1+", "Kd2"], dict(before=200, after=-100)),
    ("4k3/2b5/8/4N3/3P4/8/7P/4K3 w - - 0 30", "d5", ["Kd2", "Kd8", "h3", "Ke8"], ["Bxe5", "h3", "Kd7"],
     dict(before=100, after=-200)),
    ("3rk3/8/8/8/7n/5N2/7P/4K3 w - - 0 30", "Ke2", ["Nxh4", "Rd4", "Nf3", "Ra4"], ["Ng6", "h3", "Rd5"],
     dict(before=-200, after=-500)),
    ("4k3/8/8/8/8/2b5/7P/R5K1 w - - 0 30", "Ra5", ["h3", "Kd7", "Kf1", "Kc6"], ["Bxa5", "h3", "Kd7"],
     dict(before=250, after=-200)),
    ("4k3/8/8/8/8/2b5/7P/R5K1 w - - 0 30", "Rf1", ["h3", "Kd7", "Kf1", "Kc6"], ["Kd7", "h3", "Kc6"],
     dict(before=250, after=-50)),
    (KNIGHT_HUNG, "Nb5", [], [], dict(before=200, after=-100)),
    (KNIGHT_HUNG, "Nb5", ["Ne4", "Kd7", "h3", "Ke6"], ["axb5", "h3", "Rxa1+", "Kd2"], dict(before=200, after=150)),
    # missed tactic
    ("6k1/5ppp/8/7n/8/8/1b3PPP/R5K1 w - - 0 30", "Rd1", ["Ra8#"], ["Nf4", "h3"], dict(mate_before=1, after=-50)),
    ("7k/8/8/8/8/8/R7/1R4K1 w - - 0 30", "Kf2", ["Rb7", "Kg8", "Ra8#"], ["Kg8", "Ra7"], dict(mate_before=2, after=-50)),
    ("r3k3/8/8/1N6/8/8/7P/4K3 w - - 0 30", "h3", ["Nc7+", "Kd7", "Nxa8"], ["Ra1+", "Kd2"], dict(before=250, after=-200)),
    ("4k1rq/8/8/8/1n6/8/7P/R2QK3 w - - 0 30", "Qf3", ["Kf2", "Kf8", "h3"], ["Nc2+", "Kd1", "Nxa1"],
     dict(before=-100, after=-800)),
    ("7k/8/8/8/8/8/R7/1R4K1 w - - 0 30", "Kf2", ["Rb6", "Kg8", "Ra7", "Kf8", "Rb8#"], ["Kg8", "Ra7"],
     dict(mate_before=3, after=-50)),
    # king safety
    ("4r1k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 30", "Rd7", ["Kf1", "Kf8"], ["Re1#"], dict(before=0, mate_after=-1)),
    ("6k1/4qppp/8/8/8/8/5PPP/3R2K1 w - - 0 30", "f4", ["h3", "h6"], ["Qc5+", "Kh1", "Qf2"],
     dict(before=-150, after=-450)),
    ("r4rk1/ppp2ppp/8/8/8/8/PPP2PPP/R3K2R w KQ - 0 15", "Kd2", ["O-O", "Rad8"], ["Rad8+", "Kc3", "Rfe8"],
     dict(before=0, after=-250)),
    ("6k1/4qppp/8/8/8/8/5PPP/3R2K1 w - - 0 30", "h4", ["h3", "h6"], ["Qe4", "Rd8+", "Qe8"],
     dict(before=-150, after=-450)),
    # threw away a win
    (QUIET, "Ra2", ["Ra7", "Kh7"], ["Kh7", "Kf1"], dict(before=500, after=50)),
    (QUIET, "Ra2", ["Ra7", "Kh7"], ["Kh7", "Kf1"], dict(before=500, after=240, result="draw")),
    (QUIET, "Ra2", ["Ra7", "Kh7"], ["Kh7", "Kf1"], dict(mate_before=6, after=100, result="loss")),
    (QUIET, "Ra2", ["Ra7", "Kh7"], ["Kh7", "Kf1"], dict(before=290, after=0, result="loss")),
    (QUIET, "Ra2", ["Ra7", "Kh7"], ["Kh7", "Kf1"], dict(before=700, after=240, result="win")),
    # opening trouble
    (START, "f3", ["e4", "e5"], ["e5", "Nc3"], dict(before=30, after=-80)),
    ("rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2", "Qf3", ["Nf3", "Nc6"], ["Nf6", "Nc3"],
     dict(before=40, after=-80)),
    ("r1bqkb1r/pppp1ppp/2n2n2/4p3/4P3/2N2N2/PPPP1PPP/R1BQKB1R w KQkq - 0 12", "a3", ["Bb5", "a6"], ["d5", "exd5"],
     dict(before=20, after=-90)),
    ("r1bqkb1r/pppp1ppp/2n2n2/4p3/4P3/2N2N2/PPPP1PPP/R1BQKB1R w KQkq - 0 13", "a3", ["Bb5", "a6"], ["d5", "exd5"],
     dict(before=20, after=-90)),
    ("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1", "f6", ["e5", "Nf3"], ["d4", "e6"],
     dict(before=-30, after=120)),
    ("r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3", "Na3", ["Bb5", "Nf6"], ["Nf6", "Nc4"],
     dict(before=30, after=-100)),
    # time trouble
    (KNIGHT_HUNG, "Nb5", ["Ne4", "Kd7", "h3", "Ke6"], ["axb5", "h3", "Rxa1+", "Kd2"],
     dict(before=200, after=-100, clock=12.0, initial=300.0)),
    (QUIET, "Ra2", ["Ra7", "Kh7"], ["Kh7", "Kf1"], dict(before=100, after=-150, clock=59.0, initial=600.0)),
    (START, "f3", ["e4", "e5"], ["e5", "Nc3"], dict(before=30, after=-80, clock=5.0, initial=60.0)),
    (QUIET, "Ra2", ["Ra7", "Kh7"], ["Kh7", "Kf1"], dict(before=100, after=-150, clock=60.0, initial=600.0)),
    (QUIET, "Ra2", ["Ra7", "Kh7"], ["Kh7", "Kf1"], dict(before=100, after=-150, clock=12.5, initial=300.0)),
    (QUIET, "Ra2", ["Ra7", "Kh7"], ["Kh7", "Kf1"], dict(before=100, after=-150, clock=5.0, initial=None)),
    # other
    (QUIET, "Ra2", ["Ra7", "Kh7"], ["Kh7", "Kf1"], dict(before=100, after=-150)),
    # promotion, castling, en passant, mate on the board
    ("4k3/8/8/8/8/8/6p1/4K2R w - - 0 40", "Ke2", ["Rg1", "Kd7"], ["gxh1=Q", "Kd2"], dict(before=-200, after=-900)),
    ("r1bq1rk1/pppp1ppp/2n2n2/2b1p3/2B1P3/2N2N2/PPPP1PPP/R1BQK2R w KQ - 0 6", "a3", ["O-O", "d6"], ["d6", "O-O"],
     dict(before=40, after=-100)),
    ("4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 30", "Kf2", ["exd6", "Kd7"], ["Kd7", "Ke3"], dict(before=300, after=-100)),
    ("3qk3/8/8/3pP3/8/8/8/4K3 w - d6 0 30", "exd6", ["Kf2", "Qxd6"], ["Qxd6", "Kf2"], dict(before=0, after=-500)),
    ("k7/8/1K6/8/8/8/8/7R w - - 0 50", "Kb5", ["Rh8#"], ["Ka7", "Rh7+"], dict(mate_before=1, after=-50)),
    ("6k1/P6p/8/8/8/8/7P/6K1 w - - 0 50", "Kf2", ["a8=Q+", "Kg7"], ["h5", "Ke3"], dict(before=500, after=-300)),
    ("r3k2r/pppq1ppp/2n1bn2/3pp3/3PP3/2N1BN2/PPPQ1PPP/R3K2R b KQkq - 0 8", "Qd6", ["O-O-O", "O-O-O"],
     ["dxe5", "Nxe5", "Nxe5"], dict(before=0, after=-300)),
    # at the edges of the thresholds: a missed capture winning exactly HUNG_MATERIAL (2), a rook left en prise
    # for exactly 2, a win only just kept (0.72 against LOST_WIN) and one only just lost (0.68), a king move
    # that gives up castling inside the opening, and the same one on the first move past OPENING_MOVES
    ("4k3/8/8/2p5/3r4/8/1B6/4K3 w - - 0 30", "Ke2", ["Bxd4", "cxd4", "Kd2"], ["Rd1", "Ke3"],
     dict(before=100, after=-300)),
    ("4k3/8/8/1b6/8/3R4/2P5/4K3 w - - 0 30", "Ke2", ["Rd1", "Kf7"], ["Bxd3+", "cxd3"], dict(before=100, after=-250)),
    (QUIET, "Ra2", ["Ra7", "Kh7"], ["Kh7", "Kf1"], dict(before=500, after=164)),
    (QUIET, "Ra2", ["Ra7", "Kh7"], ["Kh7", "Kf1"], dict(before=500, after=140)),
    ("r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4", "Kf1", ["O-O", "Nf6"], ["Nf6", "d3"],
     dict(before=30, after=-100)),
    ("r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 13", "Kf1", ["O-O", "Nf6"], ["Nf6", "d3"],
     dict(before=30, after=-100)),
]


def fuzz_records(rng: random.Random, count: int) -> list[MoveRecord]:
    """Seeded random records: positions from random games, random moves, random engine lines
    (captures preferred) and random scores. Every board fact gets exercised on odd positions."""
    out = []
    while len(out) < count:
        board = chess.Board()
        for _ in range(rng.randrange(6, 70)):
            if board.is_game_over():
                break
            board.push(rng.choice(list(board.legal_moves)))
        if board.is_game_over():
            continue

        def line(start: chess.Board, plies: int) -> list[str]:
            work = start.copy(stack=False)
            moves = []
            for _ in range(plies):
                legal = list(work.legal_moves)
                if not legal:
                    break
                caps = [m for m in legal if work.is_capture(m)]
                move = rng.choice(caps) if caps and rng.random() < 0.6 else rng.choice(legal)
                moves.append(move.uci())
                work.push(move)
            return moves

        move = rng.choice(list(board.legal_moves))
        after = board.copy(stack=False)
        after.push(move)
        best = line(board, rng.choice([1, 2, 3, 4]))
        reply = line(after, rng.choice([0, 1, 2, 3, 4]))
        mate_before = rng.choice([None] * 6 + [1, 2, 3])
        mate_after = rng.choice([None] * 6 + [-1, -2, 1])
        out.append(make_record(board, move, best, reply, before=rng.randrange(-700, 700),
                               after=rng.randrange(-900, 700), mate_before=mate_before, mate_after=mate_after,
                               clock=rng.choice([None, 4.0, 40.0]), initial=rng.choice([None, 300.0]),
                               result=rng.choice(["win", "draw", "loss", "unknown"]), ply=len(board.move_stack)))
    return out


# ------------------------------------------------------------------ scripted games


class Scripted:
    """The analyser the Python side runs: answers from overrides, else a default, and records every
    (position, limit) it was asked, which is the table the JavaScript side gets. It does what
    CoreAnalyzer does with the engine's answer (white's point of view, game over needs no search)."""

    def __init__(self, overrides: dict) -> None:
        self.nodes = NODES
        self.description = DESCRIPTION
        self.overrides = overrides
        self.table: dict[str, dict] = {}

    def _answer(self, board: chess.Board, nodes: int) -> dict:
        key = f"{board.fen()}|{nodes}"
        if key not in self.table:
            found = self.overrides.get(key)
            if found is None:
                legal = sorted(m.uci() for m in board.legal_moves)
                found = {"bestmove": legal[0] if legal else "0000", "score": 0, "mate": None}
            self.table[key] = found
        return self.table[key]

    def evaluate(self, board: chess.Board) -> Evaluation:
        done = game_over_evaluation(board, self.description)
        if done is not None:
            return done
        a = self._answer(board, self.nodes)
        white = 1 if board.turn == chess.WHITE else -1
        best = None if a["bestmove"] == "0000" else a["bestmove"]
        pv = tuple(a.get("pv") or ([best] if best else []))
        mate = a["mate"]
        return Evaluation(None if mate is not None else white * a["score"], None if mate is None else white * mate,
                          0, 0.0, self.description, best=pv[0] if pv else None, pv=pv)

    def next_move(self, board: chess.Board, nodes: int):
        best = self._answer(board, nodes)["bestmove"]
        return None if best == "0000" else chess.Move.from_uci(best)


def game_pgn(headers: dict, sans: list[str], comments: dict | None = None, result: str = "*") -> str:
    """PGN text for ``sans``; ``comments`` maps a ply to its comment."""
    fen = headers.get("FEN")
    board = chess.Board(fen) if fen else chess.Board()
    lines = [f'[{k} "{v}"]' for k, v in headers.items()]
    text = []
    for ply, san in enumerate(sans):
        if board.turn == chess.WHITE or ply == 0:
            text.append(f"{board.fullmove_number}{'.' if board.turn == chess.WHITE else '...'}")
        text.append(san)
        if comments and ply in comments:
            text.append("{" + comments[ply] + "}")
        board.push_san(san)
    return "\n".join(lines) + "\n\n" + " ".join(text) + " " + result + "\n"


def script_overrides(headers: dict, sans: list[str], positions: dict) -> dict:
    """Engine answers for the positions of a game. ``positions`` maps a position index to
    (score, line in SAN, full_pv): the score is in centipawns from white's point of view, or
    ("mate", n) for white mating in n (negative: black does); line[0] is the engine's move there.
    With ``full_pv`` the whole line comes in the answer; otherwise the further moves are the
    engine's answers at the line limit, position by position, as the analyser asks for them."""
    fen = headers.get("FEN")
    board = chess.Board(fen) if fen else chess.Board()
    boards = [board.copy()]
    for san in sans:
        board.push_san(san)
        boards.append(board.copy())
    out: dict = {}
    for index, (score, line, full_pv) in positions.items():
        b = boards[index]
        side = 1 if b.turn == chess.WHITE else -1
        cp, mate = (None, side * score[1]) if isinstance(score, tuple) else (side * score, None)
        uci = ucis(b, line)
        answer = {"bestmove": uci[0], "score": cp, "mate": mate}
        if full_pv:
            answer["pv"] = list(uci)
        out[f"{b.fen()}|{NODES}"] = answer
        if not full_pv:
            work = b.copy()
            for j, u in enumerate(uci):
                work.push(chess.Move.from_uci(u))
                nxt = uci[j + 1] if j + 1 < len(uci) else "0000"
                out[f"{work.fen()}|{LINE_NODES}"] = {"bestmove": nxt, "score": 0, "mate": None}
    return out


def games_case() -> dict:
    """The scripted games: (pgns, username, table), and what the Python answers."""
    pgns: list[str] = []
    overrides: dict = {}

    def add(headers, sans, positions, comments=None, result="*"):
        pgns.append(game_pgn(headers, sans, comments, result))
        overrides.update(script_overrides(headers, sans, positions))

    # 1. Scholar's mate seen from black: a blunder that allows mate, a game that ends in mate,
    #    a full principal variation in one answer, and the engine's own move never flagged.
    add({"Event": "Parity", "White": "Ann", "Black": "Bob", "Result": "1-0"},
        ["e4", "e5", "Bc4", "Nc6", "Qh5", "Nf6", "Qxf7#"],
        {1: (30, ["e5", "Nf3"], False), 5: (60, ["g6", "Qf3", "Nf6", "Bxf7+"], True), 6: (("mate", 1), ["Qxf7#"], False)},
        result="1-0")
    # 2. Castling, a flagged move that is the engine's own choice, opening trouble, a black clock.
    add({"Event": "Parity", "White": "Cy", "Black": "Di", "Result": "1/2-1/2", "TimeControl": "600+5"},
        ["e4", "e5", "Nf3", "Nc6", "Bc4", "Bc5", "O-O", "Nf6", "d3", "d6", "Bg5", "h6", "Bh4", "g5", "Bg3", "Bg4"],
        {6: (20, ["O-O", "d6"], False), 7: (-500, ["Nf6", "Re1"], False), 8: (30, ["Ng5", "O-O"], False),
         9: (-120, ["d6", "c3"], False), 10: (40, ["h3", "Nd4"], False), 11: (-250, ["Nxe4", "dxe4"], False),
         3: (10, ["Nc6", "Bb5"], False)},
        comments={0: "[%clk 0:09:58.5]", 6: "[%clk 0:08:30]", 8: "[%clk 0:00:50]", 10: "[%clk 0:00:55.5]"},
        result="1/2-1/2")
    # 3. A king and pawn ending from a FEN: en passant, promotion, and the endgame guard.
    add({"Event": "Parity", "White": "Dee", "Black": "Eli", "Result": "*", "SetUp": "1",
         "FEN": "4k3/P7/8/3pP3/8/8/8/4K3 w - d6 0 40"},
        ["exd6", "Kd7", "a8=Q", "Kxd6"],
        {0: (700, ["Kd2", "Kd7"], False), 1: (200, ["Kd7", "Kd2"], False), 2: (900, ["Kd2", "Kxd6"], False),
         3: (100, ["Kxd6", "Kd2"], False)})
    # 4. Fool's mate: a game that ends in mate against the player, and a time-trouble clock.
    add({"Event": "Parity", "White": "Gus", "Black": "Hal", "Result": "0-1", "TimeControl": "60"},
        ["f3", "e5", "g4", "Qh4#"],
        {0: (0, ["e4", "e5"], False), 2: (-50, ["e4", "d5"], False), 3: (("mate", -1), ["Qh4#"], False)},
        comments={2: "[%clk 0:00:05]"}, result="0-1")
    # 5. A stalemate thrown away from a won position (a finished game after the move).
    add({"Event": "Parity", "White": "Ivy", "Black": "Jo", "Result": "1/2-1/2", "SetUp": "1",
         "FEN": "7k/8/6K1/8/8/8/8/5Q2 w - - 0 1"},
        ["Qf7"],
        {0: (("mate", 3), ["Qf5", "Kg8"], False)},
        result="1/2-1/2")
    # 6. The player is black, a name in another case, and the endgame guard: a drop of 0.2 is not
    #    flagged, a drop of 0.35 is a mistake and not a blunder.
    add({"Event": "Parity", "White": "Kim", "Black": "LEO", "Result": "1/2-1/2", "SetUp": "1",
         "FEN": "8/8/4k3/8/P7/8/1B6/4K3 b - - 0 50"},
        ["Kd5", "Kd2", "Kc4", "a5", "Kb4", "a6"],
        {0: (0, ["Kd5", "Kd2"], False), 1: (150, ["Kd2", "Kc4"], False), 2: (100, ["Kd6", "a5"], False),
         3: (900, ["a5", "Kb4"], False)},
        result="1/2-1/2")
    # 7. Drops just under and over the thresholds with rooks on (no endgame guard): 0.145 is not flagged
    #    (MISTAKE is 0.15), 0.19 is a mistake.
    add({"Event": "Parity", "White": "Pat", "Black": "Quin", "Result": "*", "SetUp": "1",
         "FEN": "4k3/pppp4/8/8/8/8/PPPP4/R3K2R w - - 0 1"},
        ["Rg1", "Kd8", "Rh1", "Kc8", "Rg1", "Kd8"],
        {0: (0, ["Rf1", "Kd8"], False), 1: (-104, ["Kd8", "Rf1"], False),
         2: (0, ["Rf1", "Kc8"], False), 3: (-140, ["Kc8", "Rf1"], False),
         4: (0, ["Rf1", "Kd8"], False), 5: (-104, ["Kd8", "Rf1"], False)})
    # 8. The endgame guard (a bishop, no rooks): 0.27 is not flagged (GUARDED_MISTAKE is 0.30), 0.35 is a
    #    mistake, 0.42 is a mistake and not a blunder (GUARDED_BLUNDER is 0.45).
    add({"Event": "Parity", "White": "Sol", "Black": "Tam", "Result": "*", "SetUp": "1",
         "FEN": "4k3/8/8/8/8/4B3/P7/4K3 w - - 0 1"},
        ["Kd2", "Kd7", "Kc3", "Kc7", "Kb3", "Kb7"],
        {0: (0, ["Ke2", "Kd7"], False), 1: (-210, ["Kd7", "Kd3"], False),
         2: (0, ["Kd3", "Kc7"], False), 3: (-424, ["Kc7", "Kb3"], False),
         4: (0, ["Kd3", "Kd7"], False), 5: (-300, ["Kb7", "Kc3"], False)})
    # 9. A game that neither player has the name in: skipped.
    add({"Event": "Parity", "White": "Zed", "Black": "Yan", "Result": "1-0"}, ["e4", "e5"], {}, result="1-0")

    return {"pgns": pgns, "overrides": overrides}


def expected_games(pgns: list[str], overrides: dict, username: str) -> tuple[dict, dict]:
    """The Python's answer in the shape of analyseGames, and the table of engine answers it used."""
    analyzer = Scripted(overrides)
    out = {"username": username, "engine": DESCRIPTION, "nodes": NODES, "games": [], "positions": []}
    for index, text in enumerate(pgns):
        game = chess.pgn.read_game(io.StringIO(text))
        color = player_color(game, username)
        if color is None:
            continue
        analysis = analyse_game(game, color, analyzer)
        gaps = [{"record": r.public(), "gap": g.public()} for r, g in classify_game(analysis)]
        out["games"].append({
            "index": index, "headers": dict(game.headers), "color": "white" if color else "black",
            "result": player_result(game, color), "engine": analysis.engine,
            "moves": [m.public() for m in analysis.moves], "gaps": gaps,
            "scores": [{"expected_before": m.expected_before, "expected_after": m.expected_after, "drop": m.drop}
                       for m in analysis.moves]})
        moves = list(game.mainline_moves())
        for g in gaps:
            ply = g["record"]["ply"]
            out["positions"].append({"game": {"index": index}, "previous": moves[ply - 1].uci() if ply else None,
                                     "record": g["record"], "gap": g["gap"]})
    return out, analyzer.table


# ------------------------------------------------------------------ primitives


HAND_FENS = [
    START,
    "r3k2r/pppq1ppp/2n1bn2/3pp3/3PP3/2N1BN2/PPPQ1PPP/R3K2R w KQkq - 0 8",
    "r3k2r/pppq1ppp/2n1bn2/3pp3/3PP3/2N1BN2/PPPQ1PPP/R3K2R b KQkq - 0 8",
    "4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 30",
    "4k3/8/8/8/4Pp2/8/8/4K3 b - e3 0 30",
    "4k3/P6P/8/8/8/8/p6p/4K3 w - - 0 30",
    "r3k3/1P6/8/8/8/8/8/4K3 w q - 0 30",
    "8/8/8/8/8/5k2/8/5K1B w - - 0 1",
    "8/8/8/8/8/5k2/8/5KN1 w - - 0 1",
    "8/8/8/8/8/2b2k2/8/5K1B w - - 0 1",
    "8/8/8/8/8/3b1k2/8/5K1B w - - 0 1",
    "8/8/8/8/8/5k2/7p/5K1B w - - 0 1",
    "7k/5Q2/6K1/8/8/8/8/8 b - - 0 1",
    "7k/6Q1/6K1/8/8/8/8/8 b - - 0 1",
    "4k3/8/8/8/8/8/8/4K3 w - - 150 80",
    "4k3/8/8/8/8/8/8/R3K3 w Q - 150 80",
    "r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4",
    "6k1/4qppp/8/8/8/8/5PPP/3R2K1 w - - 0 30",
    "4k1rq/8/8/8/1n6/8/7P/R2QK3 w - - 0 30",
    "r3k3/8/8/1N6/8/8/7P/4K3 w - - 0 30",
    "4k3/8/8/8/8/2b5/7P/R5K1 w - - 0 30",
    "4r1k1/8/8/8/4B3/8/4K3/4R3 w - - 0 30",
    "3r4/8/3k4/8/3N4/8/3K4/3R4 w - - 0 1",
    "8/3q4/8/3P4/8/8/3K4/3R3k w - - 0 1",
    # skewers: through the king to an unguarded rook, through the king to a guarded rook (no fact),
    # a rook skewered to an unguarded knight by a bishop, a rook to a guarded knight, a queen in front
    # (it guards the piece behind, so no fact), a rook skewered to a pawn
    "3r4/8/8/3k4/8/8/8/K6R w - - 0 1",
    "3r4/2p5/8/3k4/8/8/8/K6R w - - 0 1",
    "6n1/8/8/3r4/8/8/8/KB5k w - - 0 1",
    "6n1/5p2/8/3r4/8/8/8/KB5k w - - 0 1",
    "6n1/8/8/3q4/8/8/8/KB5k w - - 0 1",
    "8/5p2/8/3r4/8/8/8/KB5k w - - 0 1",
    "3r3k/8/8/3q4/8/8/8/R5K1 w - - 0 1",
    "3rk3/8/8/8/8/8/8/Q5K1 w - - 0 1",
]


def random_fens(rng: random.Random, count: int) -> list[str]:
    fens = []
    while len(fens) < count:
        board = chess.Board()
        for _ in range(rng.randrange(4, 90)):
            if board.is_game_over():
                break
            moves = list(board.legal_moves)
            caps = [m for m in moves if board.is_capture(m)]
            board.push(rng.choice(caps) if caps and rng.random() < 0.3 else rng.choice(moves))
        fens.append(board.fen())
    return fens


def primitives_py(fen: str) -> dict:
    board = chess.Board(fen)
    moves = sorted(board.legal_moves, key=lambda m: m.uci())
    out = {
        "fen": board.fen(), "check": board.is_check(), "over": board.is_game_over(),
        "insufficient": board.is_insufficient_material(), "mate": board.is_checkmate(),
        "stalemate": board.is_stalemate(),
        "castling": [board.has_castling_rights(chess.WHITE), board.has_castling_rights(chess.BLACK)],
        "shelter": [shelter(board, chess.WHITE), shelter(board, chess.BLACK)],
        "settled": [settled(board, chess.WHITE), settled(board, chess.BLACK)],
    }
    th = []
    for victim in (chess.WHITE, chess.BLACK):
        turned = with_turn(board, not victim)
        th.append(None if turned is None else [[s, g] for s, g in sorted(threats(turned, victim).items())])
    out["threats"] = th
    items = []
    for m in moves:
        capture = board.is_capture(m)
        after = board.copy(stack=False)
        after.push(m)
        items.append({
            "uci": m.uci(), "san": board.san(m), "capture": capture, "ep": board.is_en_passant(m),
            "castling": board.is_castling(m), "gain": exchange_gain(board.copy(stack=False), m) if capture else None,
            "facts": [f.public() for f in motif_after(board, m, "played", "k")], "after": after.fen()})
    out["moves"] = items
    return out


# ------------------------------------------------------------------ constants


ANALYSE_CONSTANTS = ("SCALE", "MISTAKE", "BLUNDER", "GUARDED_MISTAKE", "GUARDED_BLUNDER", "LINE_PLIES")
CLASSIFY_CONSTANTS = ("GAP_TYPES", "TIME_TROUBLE_SHARE", "WINNING", "LOST_WIN", "HUNG_MATERIAL", "OPENING_MOVES",
                      "SHORT_MATE", "TACTICS")


def constants_py() -> dict:
    """The thresholds the JavaScript port exports (analyse.js, classify.js), as the Python has them.
    A tuple is a list in JSON."""
    out = {name: getattr(py_analyse, name) for name in ANALYSE_CONSTANTS}
    out.update({name: getattr(py_classify, name) for name in CLASSIFY_CONSTANTS})
    return json.loads(json.dumps(out))


# ------------------------------------------------------------------ all the cases


def build_cases() -> tuple[dict, dict]:
    """(inputs for the JavaScript side, the Python's answers)."""
    rng = random.Random(207)
    records = [record(fen, san, best, reply, **kw) for fen, san, best, reply, kw in HANDMADE]
    records += fuzz_records(rng, 60)
    fens = HAND_FENS + random_fens(rng, 30)
    case = games_case()
    pgns, overrides = case["pgns"], case["overrides"]
    # Every game is read for each name below, so both colours, the skips and the case-blind match are covered.
    games_in, games_out = [], []
    for name in ("bob", "Cy", "DEE", "gus", "hal", "ivy", "leo", "pat", "SOL", "nobody"):
        expected, table = expected_games(pgns, overrides, name)
        games_in.append({"username": name, "pgns": pgns, "nodes": NODES, "description": DESCRIPTION, "table": table})
        games_out.append(expected)
    inputs = {"classify": [record_json(r) for r in records], "games": games_in, "primitives": fens}
    outputs = {"classify": [classify_move(r).public() for r in records], "games": games_out,
               "primitives": [primitives_py(f) for f in fens], "constants": constants_py()}
    return inputs, outputs


def write_golden() -> None:
    inputs, outputs = build_cases()
    GOLDEN.parent.mkdir(parents=True, exist_ok=True)
    GOLDEN.write_text(json.dumps({"inputs": inputs, "expected": outputs}, indent=1, sort_keys=True) + "\n")


# ------------------------------------------------------------------ comparison


def same(a, b, path="") -> list[str]:
    """Differences between two JSON values: floats within 1e-9, everything else exact."""
    if isinstance(a, bool) or isinstance(b, bool) or a is None or b is None:
        return [] if a == b and type(a) is type(b) else [f"{path}: {a!r} != {b!r}"]
    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        return [] if abs(a - b) <= 1e-9 else [f"{path}: {a!r} != {b!r}"]
    if isinstance(a, dict) and isinstance(b, dict):
        out = [f"{path}: keys {sorted(a)} != {sorted(b)}"] if set(a) != set(b) else []
        for k in a.keys() & b.keys():
            out += same(a[k], b[k], f"{path}.{k}")
        return out
    if isinstance(a, list) and isinstance(b, list):
        out = [f"{path}: length {len(a)} != {len(b)}"] if len(a) != len(b) else []
        for i, (x, y) in enumerate(zip(a, b)):
            out += same(x, y, f"{path}[{i}]")
        return out
    return [] if a == b else [f"{path}: {a!r} != {b!r}"]


def run_node(inputs: dict) -> dict:
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "cases.json"
        path.write_text(json.dumps(inputs))
        done = subprocess.run(["node", str(RUNNER), str(path)], capture_output=True, text=True, timeout=600)
    assert done.returncode == 0, done.stderr[-3000:]
    return json.loads(done.stdout)


# ------------------------------------------------------------------ tests


@pytest.fixture(scope="module")
def cases():
    return build_cases()


def test_the_fixture_is_what_the_python_gives_today(cases):
    """The Node tests compare against this file; it must not drift from the Python reference."""
    inputs, outputs = cases
    golden = json.loads(GOLDEN.read_text())
    assert not same(golden["inputs"], json.loads(json.dumps(inputs))), \
        "inputs changed: run uv run python tests/gaps/test_js_parity.py --write"
    diffs = same(golden["expected"], json.loads(json.dumps(outputs)))
    assert not diffs, "the Python reference changed, so the JavaScript port may need to follow " \
        "(docs/site/gaps-js.md); then run uv run python tests/gaps/test_js_parity.py --write\n" + "\n".join(diffs[:10])


def test_the_scripted_records_cover_every_case(cases):
    inputs, outputs = cases
    labels = {g["label"] for g in outputs["classify"]}
    assert labels == set(GAP_TYPES)
    assert len(inputs["classify"]) >= 40
    flagged = [m for g in outputs["games"] for game in g["games"] for m in game["moves"]]
    assert any(m["endgame_guard"] for m in flagged) and any(m["severity"] is None and m["drop"] > 0.15 for m in flagged)
    kinds = {f["kind"] for g in outputs["classify"] for f in g["facts"]}
    assert {"allows_mate", "loses_material", "allows_promotion", "castles", "wins_material", "mates"} <= kinds
    sans = {m["san"] for g in outputs["games"] for game in g["games"] for m in game["moves"]}
    assert {"O-O", "exd6", "a8=Q", "Qh4#", "Qf7"} & sans
    assert any(m["move"] == "e5d6" for g in outputs["games"] for game in g["games"] for m in game["moves"])  # en passant
    assert any(m["move"].endswith("q") for g in outputs["games"] for game in g["games"] for m in game["moves"])
    assert any(game["result"] == "draw" for g in outputs["games"] for game in g["games"])
    assert any(p["ep"] for f in outputs["primitives"] for p in f["moves"])
    assert any(p["castling"] for f in outputs["primitives"] for p in f["moves"])
    # the edges of the thresholds are pinned by cases on both sides of each one
    drops = [(m["drop"], m["endgame_guard"], m["severity"]) for g in outputs["games"] for game in g["games"]
             for m in game["moves"]]
    assert any(0.14 < d < 0.15 and not guard and sev is None for d, guard, sev in drops)  # MISTAKE
    assert any(0.25 < d < 0.30 and guard and sev is None for d, guard, sev in drops)  # GUARDED_MISTAKE
    assert any(0.40 < d < 0.45 and guard and sev == "mistake" for d, guard, sev in drops)  # GUARDED_BLUNDER
    gaps = {(g["label"], g["reason"].split(" ", 1)[1]) for g in outputs["classify"]}
    assert any(label == "hung_piece" and "wins 2 pawns" in reason for label, reason in gaps)  # HUNG_MATERIAL
    assert any(label == "opening_trouble" and "gives up castling" in reason for label, reason in gaps)
    assert any(label == "other" and "cost 0.23" in reason for label, reason in gaps)  # a win just kept: LOST_WIN
    skewers = [f for p in outputs["primitives"] for m in p["moves"] for f in m["facts"] if f["kind"] == "skewer"]
    assert {(f["front"], f["behind"]) for f in skewers if f["piece"] == "rook"} \
        >= {("d5", "d8")}
    assert any(f["piece"] == "bishop" and f["front"] == "d5" for f in skewers)  # a rook in front
    mates = [m for g in outputs["games"] for game in g["games"] for m in game["moves"]
             if m["fen"] and m["expected_after"] in (0.0, 1.0)]
    assert mates


@pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")
def test_javascript_gives_the_same_answers(cases):
    inputs, outputs = cases
    got = run_node(inputs)
    for g in got["games"]:
        assert g.pop("unasked") == 0  # every answer in the table was asked for: the JS asked what the Python asked
    for part in ("classify", "primitives", "games", "constants"):
        diffs = same(outputs[part], got[part], part)
        assert not diffs, "\n".join(diffs[:15])


if __name__ == "__main__":
    if "--write" in sys.argv:
        write_golden()
        print(f"wrote {GOLDEN.relative_to(ROOT)}")
    else:
        print(__doc__)
