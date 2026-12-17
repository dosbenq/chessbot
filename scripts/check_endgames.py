"""Check the endgame lesson positions in site/data/endgames/lessons.json (#243, story CB-32).

Every position is read with python-chess and must be:

* a legal position (kings not touching, the side not to move not in check, sensible pawns);
* not already over, with the player's side to move and no castling or en passant rights;
* a sensible goal for what is on the board:
    mate     the player has material that can mate, and the opponent is not already mated;
    promote  the player has a pawn that can reach the last rank within the move limit;
    draw     the opponent has something to play for (a pawn or mating material), so that
             holding the draw means something;
* and, for a king and pawn against a king, the goal must agree with the exact result, computed
  here by a full retrograde analysis (about six seconds; skip it with --no-exact).

The lesson text is checked for shape too: stages, lessons and positions have unique ids, every
lesson has an idea, text and two to four positions, and every position has a title and a hint.

Usage:
    uv run python scripts/check_endgames.py [--no-exact] [path/to/lessons.json]

Exit status is 1 when anything is wrong; each problem is printed on its own line.
"""

from __future__ import annotations

import argparse
import json
import sys
from functools import lru_cache
from pathlib import Path

import chess

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_PATH = ROOT / "site" / "data" / "endgames" / "lessons.json"
GOALS = ("mate", "promote", "draw")
MAX_MOVES = 60
MIN_POSITIONS, MAX_POSITIONS = 2, 4


# ----------------------------------------------------------------- king and pawn against king


@lru_cache(maxsize=1)
def kpk_table() -> dict[int, bool]:
    """Exact result of king and pawn against king, White having the pawn: key -> White wins.

    A position is keyed by (white king, black king, pawn, side to move) and "wins" means the pawn
    can be forced through to a queen that is not lost at once. Plain retrograde analysis: White to
    move wins when some move reaches a won position; Black to move loses when he has a move and
    every move reaches a won position (no moves is stalemate, a draw; capturing the pawn draws).
    """

    def adjacent(a: int, b: int) -> bool:
        return a != b and max(abs(a % 8 - b % 8), abs(a // 8 - b // 8)) <= 1

    kings = [
        [s + d for d in (-9, -8, -7, -1, 1, 7, 8, 9) if 0 <= s + d < 64 and abs((s + d) % 8 - s % 8) <= 1]
        for s in range(64)
    ]

    def pawn_attacks(p: int) -> list[int]:
        out = []
        if p % 8 > 0:
            out.append(p + 7)
        if p % 8 < 7:
            out.append(p + 9)
        return out

    def key(wk: int, bk: int, p: int, turn: int) -> int:
        return ((wk * 64 + bk) * 64 + p) * 2 + turn

    def queen_wins(wk: int, bk: int, q: int) -> bool:
        """White has just promoted on q and Black is to move: is it won (not captured, not stalemate)?"""
        if adjacent(bk, q) and not adjacent(wk, q):
            return False

        def attacked(sq: int) -> bool:
            dx, dy = sq % 8 - q % 8, sq // 8 - q // 8
            if sq == q or not (dx == 0 or dy == 0 or abs(dx) == abs(dy)):
                return False
            sx, sy = (dx > 0) - (dx < 0), (dy > 0) - (dy < 0)
            x, y = q % 8 + sx, q // 8 + sy
            while (x, y) != (sq % 8, sq // 8):
                if y * 8 + x == wk:
                    return False
                x, y = x + sx, y + sy
            return True

        moves = [m for m in kings[bk] if not adjacent(m, wk) and (m == q or not attacked(m))]
        return bool(moves) or attacked(bk)

    graph: dict[int, tuple[int, list[int | None], bool]] = {}
    for p in range(8, 56):
        for wk in range(64):
            for bk in range(64):
                if wk in (bk, p) or bk == p or adjacent(wk, bk):
                    continue
                for turn in (0, 1):
                    if turn == 0 and bk in pawn_attacks(p):
                        continue
                    succ: list[int | None] = []
                    wins_now = False
                    if turn == 0:
                        succ += [key(m, bk, p, 1) for m in kings[wk] if m != p and not adjacent(m, bk)]
                        np_ = p + 8
                        if np_ not in (wk, bk):
                            if np_ // 8 == 7:
                                wins_now = queen_wins(wk, bk, np_)
                            else:
                                succ.append(key(wk, bk, np_, 1))
                                if p // 8 == 1 and p + 16 not in (wk, bk):
                                    succ.append(key(wk, bk, p + 16, 1))
                    else:
                        for m in kings[bk]:
                            if adjacent(m, wk):
                                continue
                            if m == p:
                                if not adjacent(wk, p):
                                    succ.append(None)  # the pawn is taken: a draw
                                continue
                            if m not in pawn_attacks(p):
                                succ.append(key(wk, m, p, 0))
                    graph[key(wk, bk, p, turn)] = (turn, succ, wins_now)

    won = {k: turn == 0 and now for k, (turn, _, now) in graph.items()}
    changed = True
    while changed:
        changed = False
        for k, (turn, succ, _) in graph.items():
            if won[k]:
                continue
            if turn == 0:
                hit = any(s is not None and won.get(s, False) for s in succ)
            else:
                hit = bool(succ) and all(s is not None and won.get(s, False) for s in succ)
            if hit:
                won[k] = changed = True
    return won


def kpk_result(board: chess.Board) -> bool | None:
    """True when the side with the pawn wins, False when it is a draw, None when not king and pawn v king."""
    pieces = board.piece_map()
    pawns = [s for s, p in pieces.items() if p.piece_type == chess.PAWN]
    if len(pieces) != 3 or len(pawns) != 1:
        return None
    pawn = pawns[0]
    owner = pieces[pawn].color
    flip = (lambda s: s) if owner == chess.WHITE else (lambda s: s ^ 56)
    wk, bk = board.king(owner), board.king(not owner)
    if wk is None or bk is None:
        return None
    turn = 0 if board.turn == owner else 1
    return kpk_table().get(((flip(wk) * 64 + flip(bk)) * 64 + flip(pawn)) * 2 + turn, False)


# ----------------------------------------------------------------- one position


def has_pawn_that_can_promote(board: chess.Board, color: chess.Color, moves: int) -> bool:
    for sq in board.pieces(chess.PAWN, color):
        rank = chess.square_rank(sq)
        to_go = (7 - rank) if color == chess.WHITE else rank
        if to_go <= moves:
            return True
    return False


def mating_material(board: chess.Board, color: chess.Color) -> bool:
    return not board.has_insufficient_material(color)


def check_position(pos: dict, exact: bool = True) -> list[str]:
    """Problems with one position, as short sentences (empty when it is fine)."""
    pid = pos.get("id", "?")
    problems: list[str] = []

    def bad(text: str) -> None:
        problems.append(f"{pid}: {text}")

    for field in ("id", "title", "fen", "goal", "moves", "hint"):
        if field not in pos:
            bad(f"missing {field!r}")
    if problems:
        return problems
    for field in ("title", "hint"):
        if not isinstance(pos[field], str) or not pos[field].strip():
            bad(f"{field} is empty")
    goal, moves = pos["goal"], pos["moves"]
    if goal not in GOALS:
        bad(f"unknown goal {goal!r}")
    if not isinstance(moves, int) or isinstance(moves, bool) or not 1 <= moves <= MAX_MOVES:
        bad(f"moves must be a whole number from 1 to {MAX_MOVES}")
    try:
        board = chess.Board(pos["fen"])
    except ValueError as e:
        bad(f"not a FEN: {e}")
        return problems
    if len(pos["fen"].split()) != 6:
        bad("the FEN must have all six fields")
    status = board.status()
    if status != chess.STATUS_VALID:
        names = [s.name.lower().replace("_", " ") for s in chess.Status if s != chess.STATUS_VALID and status & s]
        bad("not a legal position: " + ", ".join(names))
        return problems
    if board.castling_rights or board.ep_square is not None:
        bad("castling or en passant rights are set")
    if board.is_game_over(claim_draw=False):
        bad("the game is already over")
        return problems
    if not any(board.legal_moves):
        bad("the side to move has no legal move")
        return problems

    me, them = board.turn, not board.turn
    if goal == "mate":
        if not mating_material(board, me):
            bad("the side to move cannot mate with this material")
    elif goal == "promote":
        if not has_pawn_that_can_promote(board, me, moves if isinstance(moves, int) else MAX_MOVES):
            bad("the side to move has no pawn that can promote within the move limit")
        if has_pawn_that_can_promote(board, them, 1) and goal == "promote" and board.pieces(chess.PAWN, them):
            pass  # a race is allowed: the opponent may have a far-advanced pawn too
    elif goal == "draw":
        if not (board.pieces(chess.PAWN, them) or mating_material(board, them)):
            bad("the opponent cannot win, so there is nothing to hold")
        if board.has_insufficient_material(them) and not board.pieces(chess.PAWN, them):
            bad("the opponent has no pawn and no mating material")

    if exact:
        result = kpk_result(board)
        if result is not None:
            pawn_owner = next(p.color for p in board.piece_map().values() if p.piece_type == chess.PAWN)
            if goal == "promote" and (pawn_owner != me or not result):
                bad("king and pawn against king: the exact result says the pawn does not win here")
            if goal == "draw" and (pawn_owner != them or result):
                bad("king and pawn against king: the exact result says the draw is not there")
            if goal == "mate":
                bad("a king and pawn ending is not judged by mate")
    return problems


# ----------------------------------------------------------------- the whole file


def check_all(data: dict, exact: bool = True) -> list[str]:
    problems: list[str] = []
    if data.get("version") != 1:
        problems.append("version must be 1")
    stages = data.get("stages")
    if not isinstance(stages, list) or not stages:
        return problems + ["no stages"]
    seen: set[str] = set()

    def unique(kind: str, ident: object) -> bool:
        if not isinstance(ident, str) or not ident:
            problems.append(f"a {kind} has no id")
            return False
        if ident in seen:
            problems.append(f"duplicate id {ident!r}")
            return False
        seen.add(ident)
        return True

    if len(stages) != 5:
        problems.append(f"the course has five stages, found {len(stages)}")
    for stage in stages:
        unique("stage", stage.get("id"))
        for field in ("title", "blurb"):
            if not str(stage.get(field, "")).strip():
                problems.append(f"stage {stage.get('id')}: {field} is empty")
        lessons = stage.get("lessons")
        if not isinstance(lessons, list) or not lessons:
            problems.append(f"stage {stage.get('id')}: no lessons")
            continue
        for lesson in lessons:
            lid = lesson.get("id")
            unique("lesson", lid)
            for field in ("title", "idea"):
                if not str(lesson.get(field, "")).strip():
                    problems.append(f"lesson {lid}: {field} is empty")
            text = lesson.get("text")
            if not isinstance(text, list) or not text or not all(isinstance(t, str) and t.strip() for t in text):
                problems.append(f"lesson {lid}: text must be a list of paragraphs")
            minutes = lesson.get("minutes")
            if not isinstance(minutes, int) or isinstance(minutes, bool) or not 1 <= minutes <= 60:
                problems.append(f"lesson {lid}: minutes must be a whole number from 1 to 60")
            positions = lesson.get("positions")
            if not isinstance(positions, list) or not MIN_POSITIONS <= len(positions) <= MAX_POSITIONS:
                problems.append(f"lesson {lid}: needs {MIN_POSITIONS} to {MAX_POSITIONS} positions")
                continue
            for pos in positions:
                if unique("position", pos.get("id")):
                    problems += check_position(pos, exact=exact)
    return problems


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("path", nargs="?", type=Path, default=DEFAULT_PATH)
    parser.add_argument("--no-exact", action="store_true", help="skip the exact king-and-pawn check")
    args = parser.parse_args(argv)
    data = json.loads(args.path.read_text(encoding="utf-8"))
    problems = check_all(data, exact=not args.no_exact)
    for p in problems:
        print(p)
    count = sum(len(lesson["positions"]) for s in data.get("stages", []) for lesson in s.get("lessons", []))
    if problems:
        print(f"{len(problems)} problem(s)")
        return 1
    print(f"ok: {len(data['stages'])} stages, {count} positions")
    return 0


if __name__ == "__main__":
    sys.exit(main())
