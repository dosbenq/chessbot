"""Play single games and whole matches between ``Player``s, fairly.

Design rules (each protects the measurement, see AGENTS.md "Fair-play rules"):

* The arena owns the real board. A player only ever sees ``board.copy()``, so
  it cannot alter the game by mutating what it was handed.
* Every returned move is checked with the library's legality test. An illegal
  move, a non-move, or an exception is a *loss for that player*, recorded under
  its own termination reason and counted in the summary - never silently
  replaced by some other move, which would hide a bug.
* Limits are depth/node counts fixed in the player's constructor. Nothing here
  reads a clock, so a slow or busy machine cannot change a result.
* Each opening is played twice per pairing, once with each colour, so neither
  side profits from a lucky or lopsided opening.
* Reproducibility: a game is a pure function of (white spec, black spec,
  opening, ply cap). Players are built fresh for every game (random players are
  seeded from the game's identity, not from how many games a worker has
  played), and results are returned in task order. The result is therefore
  identical for any worker count and on every re-run.
"""

from __future__ import annotations

import atexit
import multiprocessing
from collections import Counter
from collections.abc import Callable, Sequence
from concurrent.futures import ProcessPoolExecutor
from dataclasses import dataclass

import chess
import chess.pgn

from chessbot.player import Player

from .elo import EloEstimate, LadderRating, elo_difference, fit_ladder, paired_elo_difference
from .openings import select_openings
from .spec import build_player

DEFAULT_MAX_PLIES = 300

# Termination reasons stored on every game.
ILLEGAL_MOVE = "illegal_move"
EXCEPTION = "exception"
PLY_CAP = "ply_cap"
THREEFOLD = "threefold_repetition"
FIFTY_MOVES = "fifty_moves"
# The others come from chess.Termination names, lower-cased: checkmate,
# stalemate, insufficient_material, seventyfive_moves, fivefold_repetition.

PlayerSource = str | Callable[[], Player]


@dataclass(frozen=True)
class GameResult:
    """Outcome of one game. Immutable and picklable (sent back from workers)."""

    white: str
    black: str
    result: str  # "1-0", "0-1" or "1/2-1/2"
    termination: str
    offender: str | None  # player that was disqualified (illegal_move / exception)
    detail: str  # short note for forfeits, else ""
    opening_index: int
    opening: tuple[str, ...]  # UCI moves played before the players took over
    moves: tuple[str, ...]  # every move of the game in UCI, opening included

    def score_for(self, name: str) -> float:
        if name not in (self.white, self.black):
            raise ValueError(f"{name!r} did not play this game")
        if self.result == "1/2-1/2":
            return 0.5
        white_won = self.result == "1-0"
        return 1.0 if white_won == (name == self.white) else 0.0


def _forfeit(loser_is_white: bool) -> str:
    return "0-1" if loser_is_white else "1-0"


def _illegal_move_detail(board: chess.Board, move: object) -> str | None:
    """Validate the response before passing it to python-chess's legality check."""
    if not isinstance(move, chess.Move):
        return f"returned {type(move).__name__} instead of chess.Move"
    # Move's constructor does not validate these fields. Bad indexes can raise
    # in the legality check or while formatting the move.
    for square in (move.from_square, move.to_square):
        if type(square) is not int or not 0 <= square < len(chess.SQUARES):
            return "returned a move with an invalid square"
    if move.drop is not None:
        return "returned a drop move in standard chess"
    if move.promotion is not None and (
        type(move.promotion) is not int
        or move.promotion not in (chess.KNIGHT, chess.BISHOP, chess.ROOK, chess.QUEEN)
    ):
        return "returned a move with an invalid promotion"
    if move not in board.legal_moves:
        return f"returned illegal move {move.uci()}"
    return None


def _natural_end(board: chess.Board, max_plies: int) -> tuple[str, str] | None:
    """Return (result, termination) if the game is over, else ``None``."""
    outcome = board.outcome()  # checkmate, stalemate, insufficient material, 75-move, fivefold
    if outcome is not None:
        return outcome.result(), outcome.termination.name.lower()
    # The 75-move/fivefold rules above are automatic; the 50-move and threefold
    # rules are normally claims. A measuring instrument must end such games,
    # otherwise two engines can shuffle forever, so both count as draws here.
    if board.is_repetition(3):
        return "1/2-1/2", THREEFOLD
    if board.halfmove_clock >= 100:
        return "1/2-1/2", FIFTY_MOVES
    if len(board.move_stack) >= max_plies:
        return "1/2-1/2", PLY_CAP
    return None


def play_game(
    white: Player,
    black: Player,
    opening: Sequence[str] = (),
    max_plies: int = DEFAULT_MAX_PLIES,
    opening_index: int = 0,
    on_move: Callable[[chess.Board, chess.Move, str], None] | None = None,
) -> GameResult:
    """Play one game from the position after ``opening`` (UCI moves).

    ``on_move(board_after, move, player_name)`` is an optional observer used by
    the interactive script; it is not part of the measurement.
    """
    board = chess.Board()
    for uci in opening:
        move = board.parse_uci(uci)
        if not move:  # python-chess also accepts null moves for analysis
            raise ValueError(f"null move {uci!r} in opening")
        board.push(move)

    players = (white, black)
    # new_game on *both* players before the first move, as the contract promises.
    # A crash here already counts against the player that crashed.
    for is_white, player in ((True, white), (False, black)):
        try:
            player.new_game()
        except Exception as exc:
            return _finish(
                white, black, _forfeit(is_white), EXCEPTION, player.name,
                f"new_game raised {type(exc).__name__}: {str(exc)[:100]}", opening_index, opening, board,
            )

    while True:
        end = _natural_end(board, max_plies)
        if end is not None:
            result, reason = end
            return _finish(white, black, result, reason, None, "", opening_index, opening, board)

        mover = players[0] if board.turn == chess.WHITE else players[1]
        loser_is_white = board.turn == chess.WHITE
        position = board.copy()  # player mutations cannot affect the arena board
        try:
            move = mover.choose_move(position)
        except Exception as exc:
            return _finish(
                white, black, _forfeit(loser_is_white), EXCEPTION, mover.name,
                f"{type(exc).__name__}: {str(exc)[:100]}", opening_index, opening, board,
            )
        # Legality is decided by the library, on the real board, for every move.
        detail = _illegal_move_detail(board, move)
        if detail is not None:
            return _finish(
                white, black, _forfeit(loser_is_white), ILLEGAL_MOVE, mover.name,
                detail, opening_index, opening, board,
            )
        board.push(move)
        if on_move is not None:
            on_move(board.copy(), move, mover.name)


def _finish(white, black, result, termination, offender, detail, opening_index, opening, board) -> GameResult:
    return GameResult(
        white=white.name,
        black=black.name,
        result=result,
        termination=termination,
        offender=offender,
        detail=detail,
        opening_index=opening_index,
        opening=tuple(opening),
        moves=tuple(m.uci() for m in board.move_stack),
    )


# --------------------------------------------------------------------------
# Running many games, possibly in several processes
# --------------------------------------------------------------------------


@dataclass(frozen=True)
class GameTask:
    """Everything needed to play one game; plain data so it can be pickled."""

    white: PlayerSource
    black: PlayerSource
    opening_index: int
    opening: tuple[str, ...]
    max_plies: int


# Players that declare ``reuse_between_games`` (external UCI engines, which are
# slow to start) are kept per process. Everything else is built fresh per game.
_REUSABLE: dict[str, Player] = {}


def _make_player(source: PlayerSource) -> Player:
    if isinstance(source, str):
        cached = _REUSABLE.get(source)
        if cached is not None:
            return cached
        player = build_player(source)
        if getattr(player, "reuse_between_games", False):
            _REUSABLE[source] = player
        return player
    return source()


def close_reusable_players() -> None:
    """Shut down kept-alive players (e.g. external engine processes)."""
    while _REUSABLE:
        _, player = _REUSABLE.popitem()
        close = getattr(player, "close", None)
        if close is not None:
            close()


atexit.register(close_reusable_players)


def _run_task(task: GameTask) -> GameResult:
    white = _make_player(task.white)
    black = _make_player(task.black)
    # Seed random players from the game's identity (not from process state).
    for colour, player, opponent in (("w", white, black), ("b", black, white)):
        for_game = getattr(player, "for_game", None)
        if for_game is not None:
            for_game(f"{player.name}|{opponent.name}|{task.opening_index}|{colour}")
    return play_game(white, black, task.opening, task.max_plies, task.opening_index)


def run_games(tasks: Sequence[GameTask], workers: int = 1) -> list[GameResult]:
    """Play ``tasks`` and return results in task order.

    Order is what makes the output independent of ``workers``: ``Executor.map``
    yields results in submission order no matter which process finished first.
    The ``spawn`` start method is used everywhere so workers begin from a clean
    interpreter on every platform.
    """
    if workers < 1:
        raise ValueError("workers must be at least 1")
    if workers == 1 or len(tasks) <= 1:
        try:
            return [_run_task(t) for t in tasks]
        finally:
            close_reusable_players()
    pool_size = min(workers, len(tasks))
    chunk = max(1, len(tasks) // (pool_size * 8))
    ctx = multiprocessing.get_context("spawn")
    with ProcessPoolExecutor(max_workers=pool_size, mp_context=ctx) as pool:
        return list(pool.map(_run_task, tasks, chunksize=chunk))


def _name_of(source: PlayerSource) -> str:
    player = _make_player(source) if isinstance(source, str) else source()
    return player.name


def _check_games(games: int) -> int:
    """Number of openings needed for ``games`` games (two per opening)."""
    if games < 2 or games % 2:
        raise ValueError("games must be an even number >= 2 (each opening is played with both colours)")
    return games // 2


def _pair_tasks(a: PlayerSource, b: PlayerSource, openings, max_plies: int) -> list[GameTask]:
    tasks = []
    for index, opening in enumerate(openings):
        tasks.append(GameTask(a, b, index, opening, max_plies))  # a is White
        tasks.append(GameTask(b, a, index, opening, max_plies))  # a is Black
    return tasks


# --------------------------------------------------------------------------
# Results and summaries
# --------------------------------------------------------------------------


def tally(games: Sequence[GameResult], name: str) -> tuple[int, int, int]:
    """(wins, draws, losses) of ``name`` over ``games``."""
    wins = draws = losses = 0
    for g in games:
        s = g.score_for(name)
        if s == 1.0:
            wins += 1
        elif s == 0.5:
            draws += 1
        else:
            losses += 1
    return wins, draws, losses


def count_forfeits(games: Sequence[GameResult], name: str) -> dict[str, int]:
    return {
        "illegal_moves": sum(1 for g in games if g.offender == name and g.termination == ILLEGAL_MOVE),
        "exceptions": sum(1 for g in games if g.offender == name and g.termination == EXCEPTION),
    }


def match_elo(games: Sequence[GameResult], name: str) -> EloEstimate:
    """Head-to-head Elo of ``name`` using each opening as the independent unit.

    Games are grouped by ``opening_index`` so the two colour-reversed games of
    an opening form one bounded score in ``{0, 1/4, 1/2, 3/4, 1}`` instead of
    counting correlated games as independent.
    """
    wins = draws = losses = 0
    by_opening: dict[int, list[float]] = {}
    for g in games:
        s = g.score_for(name)
        if s == 1.0:
            wins += 1
        elif s == 0.5:
            draws += 1
        else:
            losses += 1
        by_opening.setdefault(g.opening_index, []).append(s)
    if by_opening:
        counts = {len(scores) for scores in by_opening.values()}
        if len(counts) > 1:
            raise ValueError(f"unbalanced games per opening for {name!r}: {sorted(counts)}")
    pair_scores = [sum(scores) / len(scores) for _, scores in sorted(by_opening.items())]
    return paired_elo_difference(pair_scores, wins=wins, draws=draws, losses=losses)


@dataclass(frozen=True)
class MatchResult:
    a: str
    b: str
    games: tuple[GameResult, ...]
    max_plies: int

    def record(self) -> tuple[int, int, int]:
        """(wins, draws, losses) of player ``a``."""
        return tally(self.games, self.a)

    def elo(self) -> EloEstimate:
        """Elo of ``a`` over ``b`` with a 95% interval (relative to this match only)."""
        return match_elo(self.games, self.a)


def play_match(
    a: PlayerSource,
    b: PlayerSource,
    games: int = 100,
    workers: int = 1,
    max_plies: int = DEFAULT_MAX_PLIES,
    seed: int = 0,
) -> MatchResult:
    """Head-to-head: ``games`` games, every opening once with each colour.

    ``a`` and ``b`` are player specs (strings, work with any ``workers``) or
    zero-argument factories (only picklable top-level callables work with more
    than one worker). ``seed`` only chooses *which* openings are used.
    """
    name_a, name_b = _name_of(a), _name_of(b)
    if name_a == name_b:
        raise ValueError(f"both players are called {name_a!r}; give them distinct names")
    openings = select_openings(_check_games(games), seed)
    results = run_games(_pair_tasks(a, b, openings, max_plies), workers)
    return MatchResult(name_a, name_b, tuple(results), max_plies)


@dataclass(frozen=True)
class LadderResult:
    names: tuple[str, ...]
    anchor: str
    games_per_pair: int
    max_plies: int
    pairs: tuple[tuple[str, str, tuple[GameResult, ...]], ...]

    def all_games(self) -> list[GameResult]:
        return [g for _, _, games in self.pairs for g in games]

    def ratings(self) -> list[LadderRating]:
        """Joint fit of every player, anchored at ``self.anchor`` = 0."""
        results = {(a, b): tally(games, a) for a, b, games in self.pairs}
        return fit_ladder(results, self.anchor, self.names)


def play_round_robin(
    specs: Sequence[PlayerSource],
    games_per_pair: int = 100,
    workers: int = 1,
    max_plies: int = DEFAULT_MAX_PLIES,
    seed: int = 0,
    anchor: str | None = None,
) -> LadderResult:
    """Every player against every other; all games run in one worker pool."""
    names = [_name_of(s) for s in specs]
    if len(set(names)) != len(names):
        raise ValueError(f"player names must be unique, got {names}")
    if len(specs) < 2:
        raise ValueError("a ladder needs at least two players")
    anchor = names[0] if anchor is None else anchor
    if anchor not in names:
        raise ValueError(f"anchor {anchor!r} is not one of {names}")
    openings = select_openings(_check_games(games_per_pair), seed)
    tasks: list[GameTask] = []
    for i in range(len(specs)):
        for j in range(i + 1, len(specs)):
            tasks.extend(_pair_tasks(specs[i], specs[j], openings, max_plies))
    results = run_games(tasks, workers)
    per_pair = games_per_pair
    pairs = []
    cursor = 0
    for i in range(len(specs)):
        for j in range(i + 1, len(specs)):
            pairs.append((names[i], names[j], tuple(results[cursor : cursor + per_pair])))
            cursor += per_pair
    return LadderResult(tuple(names), anchor, games_per_pair, max_plies, tuple(pairs))


def _terminations(games: Sequence[GameResult]) -> dict[str, int]:
    return dict(sorted(Counter(g.termination for g in games).items()))


def match_summary(match: MatchResult) -> dict:
    est = match.elo()
    w, d, l = match.record()
    return {
        "note": "Elo is relative to this match only, not an absolute rating.",
        "a": match.a,
        "b": match.b,
        "games": len(match.games),
        "max_plies": match.max_plies,
        "a_wins": w,
        "draws": d,
        "a_losses": l,
        "elo_a_minus_b": est.to_dict(),
        "forfeits": {n: count_forfeits(match.games, n) for n in (match.a, match.b)},
        "terminations": _terminations(match.games),
    }


def ladder_summary(ladder: LadderResult) -> dict:
    games = ladder.all_games()
    players = []
    for r in ladder.ratings():
        mine = [g for g in games if r.name in (g.white, g.black)]
        w, d, l = tally(mine, r.name)
        entry = r.to_dict()
        entry.update({"wins": w, "draws": d, "losses": l, **count_forfeits(mine, r.name)})
        players.append(entry)
    pairs = []
    for a, b, pair_games in ladder.pairs:
        entry = match_elo(pair_games, a).to_dict()
        entry.update({"a": a, "b": b})
        pairs.append(entry)
    return {
        "note": "Ratings are relative to this ladder only (anchor = 0); not Lichess or FIDE ratings.",
        "anchor": ladder.anchor,
        "games_per_pair": ladder.games_per_pair,
        "max_plies": ladder.max_plies,
        "total_games": len(games),
        "players": players,
        "pairs": pairs,
        "terminations": _terminations(games),
    }


def ladder_markdown(summary: dict) -> str:
    """Render ``ladder_summary`` output as a Markdown report."""
    lines = [
        "# Ladder summary",
        "",
        f"Ratings are relative to this ladder only; anchor `{summary['anchor']}` = 0. "
        "They are not Lichess or FIDE ratings.",
        f"{summary['games_per_pair']} games per pair, {summary['total_games']} games in total, "
        f"ply cap {summary['max_plies']}. Intervals are 95%: about 100 games between two players "
        "gives roughly +-70 Elo, and the width shrinks only with the square root of the game count.",
        "",
        "| Player | Rating | 95% interval | Score | W/D/L | Games | Illegal moves | Exceptions |",
        "|---|---|---|---|---|---|---|---|",
    ]
    for p in summary["players"]:
        rating = _fmt_rating(p)
        if p["low"] is None or p["high"] is None:
            interval = "n/a"
        elif p["low"] == p["high"]:
            interval = "anchor"
        else:
            interval = f"[{p['low']:+.0f}, {p['high']:+.0f}]"
        lines.append(
            f"| {p['name']} | {rating} | {interval} | {p['score'] * 100:.1f}% | "
            f"{p['wins']}/{p['draws']}/{p['losses']} | {p['games']} | {p['illegal_moves']} | {p['exceptions']} |"
        )
    lines += ["", "## Head to head (Elo of first over second, by opening pair)", "",
              "| Pair | Elo | 95% interval | W/D/L | Openings |", "|---|---|---|---|---|"]
    for p in summary["pairs"]:
        openings = p.get("openings", "n/a")
        lines.append(
            f"| {p['a']} vs {p['b']} | {_fmt_rating(p)} | {_fmt_interval(p)} | "
            f"{p['wins']}/{p['draws']}/{p['losses']} | {openings} |"
        )
    lines += ["", "## How games ended", ""]
    lines += [f"- {k}: {v}" for k, v in summary["terminations"].items()]
    lines += ["", "A `>` or `<` marks a bound, not a measurement. For head-to-head rows the number is the 95% limit "
              "(with the unmeasured tail shown as open; intervals use opening pairs as the independent unit). For a "
              "ladder rating it means the player has no finite rating relative to the anchor (it swept, or was swept "
              "by, the anchor's group); the number is only a capped stand-in and there is no interval.", ""]
    return "\n".join(lines)


def match_markdown(summary: dict) -> str:
    e = summary["elo_a_minus_b"]
    shown = _fmt_rating(e)
    openings = e.get("openings")
    unit_note = f" ({openings} openings)" if openings is not None else ""
    lines = [
        f"{summary['a']} vs {summary['b']}: {summary['games']} games{unit_note}",
        f"  {summary['a']}: +{summary['a_wins']} ={summary['draws']} -{summary['a_losses']}  "
        f"(score {e['score'] * 100:.1f}%)",
        f"  Elo({summary['a']} - {summary['b']}) = {shown}   95% interval {_fmt_interval(e)}",
        "  (relative to this match only; not an absolute rating. Intervals use opening pairs as the independent unit;"
        " read the interval, not the point value.)",
        "  forfeits: " + ", ".join(
            f"{n}: {f['illegal_moves']} illegal, {f['exceptions']} exceptions" for n, f in summary["forfeits"].items()
        ),
        "  endings: " + ", ".join(f"{k} {v}" for k, v in summary["terminations"].items()),
    ]
    return "\n".join(lines)


def _fmt_interval(entry: dict) -> str:
    """Format an interval dict, showing unmeasured ends as open."""
    lo, hi = entry["low"], entry["high"]
    if lo is None and hi is None:
        return "(-inf, +inf)"
    left = "(" if lo is None else "["
    right = ")" if hi is None else "]"
    lo_s = "-inf" if lo is None else f"{lo:+.0f}"
    hi_s = "+inf" if hi is None else f"{hi:+.0f}"
    return f"{left}{lo_s}, {hi_s}{right}"


def _fmt_rating(entry: dict) -> str:
    """Format a player/pair entry; bounds read ``> x`` / ``< x`` instead of a point value.

    Pair entries (key ``elo``) show their honest 95% limit; ladder entries
    (key ``rating``) show the capped stand-in value.
    """
    bound = entry["bound"]
    if bound == "?":
        return "undetermined"
    if "elo" in entry:
        if bound == ">":
            return f"> {entry['low']:+.0f}"
        if bound == "<":
            return f"< {entry['high']:+.0f}"
        return f"{entry['elo']:+.0f}"
    if bound in (">", "<"):
        return f"{bound} {entry['rating']:+.0f}"
    return f"{entry['rating']:+.0f}"


# --------------------------------------------------------------------------
# PGN
# --------------------------------------------------------------------------


def game_to_pgn(game: GameResult, round_number: int = 1) -> chess.pgn.Game:
    """Convert to a PGN game. Date is fixed so the file is byte-reproducible."""
    pgn = chess.pgn.Game()
    pgn.headers["Event"] = "chessbot arena"
    pgn.headers["Site"] = "?"
    pgn.headers["Date"] = "????.??.??"
    pgn.headers["Round"] = str(round_number)
    pgn.headers["White"] = game.white
    pgn.headers["Black"] = game.black
    pgn.headers["Result"] = game.result
    pgn.headers["Termination"] = game.termination
    pgn.headers["OpeningIndex"] = str(game.opening_index)
    pgn.headers["OpeningPlies"] = str(len(game.opening))
    if game.offender:
        pgn.headers["Offender"] = game.offender
    node = pgn
    for uci in game.moves:
        node = node.add_variation(chess.Move.from_uci(uci))
    if game.detail:
        node.comment = game.detail
    return pgn


def write_pgn(games: Sequence[GameResult], path) -> None:
    """Write games to ``path`` in the order given."""
    with open(path, "w", encoding="utf-8") as handle:
        for number, game in enumerate(games, start=1):
            print(game_to_pgn(game, number), file=handle, end="\n\n")
