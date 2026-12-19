"""Keep only the sample puzzles that a chess engine confirms (a build-time check, never used when the engine plays).

    uv run python scripts/verify_puzzles.py in.csv out.csv --engine node site/engine-sf/stockfish.js

AGENTS.md lets a stronger engine label or check positions **at build time only**. The engine here is the Stockfish 19.0.2 build
shipped in ``site/engine-sf`` (see ``site/engine-sf/VERSION``), run under node with ``Hash 64``, ``Threads 1`` and a fixed
node count (``--nodes``, default 600000) so the result does not depend on the machine's speed.
A puzzle is kept only when every one of its solver moves passes (the page marks any other move "not that one"):

* the move is the engine's best move, and the second-best move is clearly worse: either it is the only mating move
  (a mate in the last move may be any mate) and no other move wins, or it scores at least +300 centipawns with the
  best alternative below +300 and at least 200 centipawns lower;
* the last solver move is checkmate (any mate counts on the page), or leaves a score of at least +300;
* every reply is the best defence: the engine's own choice, or one scoring within 30 centipawns of it (the same mate
  length when mated), so the line is not a shortcut the opponent would never take;
* a ``mateInN`` theme means a forced mate in exactly N solver moves, and ``backRankMate`` ends on the edge rank.

For fork puzzles (``--repair-forks``) the generator only knows the knight move: the reply and the follow-up are replaced
by the engine's best defence and best answer, and the puzzle is then checked like any other.
"""

from __future__ import annotations

import argparse
import csv
import sys
from concurrent.futures import ThreadPoolExecutor

import chess
import chess.engine

WIN = 300  # the solver's move must reach at least this (centipawns) unless it mates
SECOND = 200  # the best alternative must stay below this
DEFENCE_SLACK = 30


def cp(score: chess.engine.PovScore, turn: chess.Color) -> int:
    return score.pov(turn).score(mate_score=100000)


def analyse(engine, board, nodes, multipv=3):
    return engine.analyse(board, chess.engine.Limit(nodes=nodes), multipv=multipv)


def solver_ok(engine, board, move, nodes, last):
    """None when the solver's move is the clear best one, else the reason it is not."""
    after = board.copy()
    after.push(move)
    if last and after.is_checkmate():
        return None
    infos = analyse(engine, board, nodes)
    turn = board.turn
    top = infos[0]["pv"][0]
    best = infos[0]["score"].pov(turn)
    if top != move:
        played = engine.analyse(board, chess.engine.Limit(nodes=nodes), root_moves=[move])["score"].pov(turn)
        return f"not best: {move.uci()} {played} vs {top.uci()} {best}"
    others = [i for i in infos[1:] if i["pv"][0] != move]
    alt = others[0]["score"].pov(turn) if others else None
    if best.is_mate() and best.mate() > 0:
        # Any other mating move would be marked "not that one" on the page, whatever its length (a move that mates at once was accepted above).
        if alt is not None and alt.is_mate() and alt.mate() > 0:
            return f"second mate {others[0]['pv'][0].uci()} {alt}"
        if alt is not None and not alt.is_mate() and alt.score() >= WIN:
            return f"alt wins {others[0]['pv'][0].uci()} {alt}"
        return None
    if best.score(mate_score=100000) < WIN:
        return f"not winning {best}"
    if alt is not None and (alt.score(mate_score=100000) >= WIN or best.score(mate_score=100000) - alt.score(mate_score=100000) < 200):
        return f"alt {others[0]['pv'][0].uci()} {alt}"
    return None


def reply_ok(engine, board, move, nodes):
    if board.legal_moves.count() == 1:
        return None
    infos = analyse(engine, board, nodes)
    turn = board.turn
    if infos[0]["pv"][0] == move:
        return None
    best = infos[0]["score"].pov(turn)
    played = engine.analyse(board, chess.engine.Limit(nodes=nodes), root_moves=[move])["score"].pov(turn)
    if played.is_mate() or best.is_mate():
        if played.score(mate_score=100000) >= best.score(mate_score=100000):
            return None
        return f"reply {move.uci()} {played} loses to best {infos[0]['pv'][0].uci()} {best}"
    if best.score() - played.score() <= DEFENCE_SLACK:
        return None
    return f"reply {move.uci()} {played} weaker than {infos[0]['pv'][0].uci()} {best}"


def repair_fork(engine, row, nodes):
    """Replace the generator's reply and follow-up by the engine's best defence and best answer."""
    b = chess.Board(row["FEN"])
    mv = row["Moves"].split()
    b.push_uci(mv[0])
    b.push_uci(mv[1])
    if not b.legal_moves:
        return
    reply = analyse(engine, b, nodes, 1)[0]["pv"][0]
    b.push(reply)
    if not b.legal_moves:
        return
    reply_best = analyse(engine, b, nodes, 1)[0]["pv"][0]
    row["Moves"] = " ".join([mv[0], mv[1], reply.uci(), reply_best.uci()])


def check(row, engine, nodes, repair_forks):
    themes = row["Themes"].split()
    if repair_forks and "fork" in themes:
        repair_fork(engine, row, nodes)
    b = chess.Board(row["FEN"])
    mv = [chess.Move.from_uci(m) for m in row["Moves"].split()]
    if len(mv) % 2 == 1 or len(mv) < 2:
        return "line does not end on a solver move"
    for i, m in enumerate(mv):
        if m not in b.legal_moves:
            return f"illegal move {i}"
        if i >= 1:
            last = i == len(mv) - 1
            why = solver_ok(engine, b, m, nodes, last) if i % 2 == 1 else reply_ok(engine, b, m, nodes)
            if why:
                return f"ply{i}: {why}"
        b.push(m)
    mate = b.is_checkmate()
    n = len(mv) // 2
    for k, name in ((1, "mateIn1"), (2, "mateIn2"), (3, "mateIn3")):
        if name in themes and not (mate and n == k):
            return f"{name} but not a mate in {k}"
    if "mate" in themes and not mate:
        return "mate theme without mate"
    if "backRankMate" in themes and not (mate and chess.square_rank(b.king(b.turn)) in (0, 7)):
        return "backRankMate without a back-rank mate"
    if not mate:
        end = analyse(engine, b, nodes, 1)[0]["score"].pov(not b.turn)
        if end.score(mate_score=100000) < WIN:
            return f"ends at {end}"
    return None


def run(args, rows):
    def work(row):
        engine = chess.engine.SimpleEngine.popen_uci(args.engine)
        try:
            engine.configure({"Hash": 64, "Threads": 1})
            row = dict(row)
            return row, check(row, engine, args.nodes, args.repair_forks)
        finally:
            engine.quit()

    with ThreadPoolExecutor(args.jobs) as pool:
        return list(pool.map(work, rows))


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("input")
    ap.add_argument("output")
    ap.add_argument("--engine", nargs="+", required=True, help="the UCI engine command")
    ap.add_argument("--nodes", type=int, default=600_000)
    ap.add_argument("--jobs", type=int, default=3)
    ap.add_argument("--repair-forks", action="store_true")
    args = ap.parse_args(argv)
    with open(args.input, newline="", encoding="utf-8") as handle:
        reader = csv.DictReader(handle)
        rows = list(reader)
        fields = reader.fieldnames
    kept, dropped = [], 0
    for row, why in run(args, rows):
        if why:
            dropped += 1
            print(f"drop {row['PuzzleId']} {row['Themes'].split()[:2]}: {why}", file=sys.stderr)
        else:
            kept.append(row)
    with open(args.output, "w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fields)
        writer.writeheader()
        writer.writerows(kept)
    print(f"kept {len(kept)} of {len(rows)} puzzles", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
