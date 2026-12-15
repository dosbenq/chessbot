"""Game referee for the second play interface. No HTTP in this module.

``GameService`` keeps any number of games at once, keyed by id, so two browser
tabs, a reload, or several players on one machine each find their own game.
Every move is checked with python-chess. With every position the service
describes each legal move completely (resulting position, rook squares for
castling, the captured square for en passant, promotion piece, check, standard
notation), so the page can draw a move in the same frame the player makes it
and never needs chess rules of its own.

The opponent is any ``Player`` (presets come from ``chessbot.web.game``). It is
asked on a worker thread, outside the service lock. A watchdog ends the game
with a clear message if it does not answer within ``answer_timeout`` seconds;
the call cannot be interrupted from Python, so it is abandoned (its answer is
ignored when it finally comes), never killed.

Pre-moves are kept on the server. When the opponent's move arrives the service
applies it and then, under the same lock, the pre-move if it is legal in the
new position, and only then publishes the new state: the two moves reach the
page together. A pre-move that is not legal any more is dropped and reported.

Every change gives the game a new ``version`` (one counter for the whole
service, so versions never repeat across games); ``wait`` lets the HTTP layer
stream changes as they happen.
"""

from __future__ import annotations

import json
import random
from collections import OrderedDict
import sys
import threading
import time
import traceback
from dataclasses import dataclass, field

import chess

from chessbot.web.game import Preset
import dataclasses

from chessbot.web2.analysis import LABELS, classify, move_loss, spell_line
from chessbot.web2.explain import FLAGGED, Voice, explain_move, summarise
from chessbot.web2.clock import MAX_BASE_MS, MAX_INC_MS, MIN_BASE_MS, PRESET_CONTROLS, GameClock, TimeControl, node_budget

MAX_PREMOVES = 10  # queued pre-moves per game
REPLY_DELAYS_MS = (0, 500, 1000)  # "Opponent replies after": the choices the page offers
PROMOTION_LETTERS = {"q": chess.QUEEN, "r": chess.ROOK, "b": chess.BISHOP, "n": chess.KNIGHT}
DEFAULT_ANSWER_TIMEOUT = 120.0
IDLE_ABANDON_SECONDS = 2 * 3600.0  # a live game nobody has looked at for this long is abandoned
FORGET_SECONDS = 3600.0  # a finished game nobody has looked at for this long is forgotten
MAX_GAMES = 200


class GameError(Exception):
    """A request the referee refuses. ``code`` is machine readable, ``status`` the HTTP status."""

    def __init__(self, code: str, message: str, status: int = 400) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status


def outcome(board: chess.Board) -> chess.Outcome | None:
    """The game's result if it has really ended; never because a draw could merely be claimed.

    The same endings as the arena and the first interface: checkmate, stalemate,
    insufficient material, fivefold and seventy-five-move automatically, plus a
    position that really occurred three times and a halfmove clock that really
    reached 100.
    """
    result = board.outcome()
    if result is not None:
        return result
    if board.is_repetition(3):
        return chess.Outcome(chess.Termination.THREEFOLD_REPETITION, None)
    if board.halfmove_clock >= 100:
        return chess.Outcome(chess.Termination.FIFTY_MOVES, None)
    return None


def color_name(color: chess.Color) -> str:
    return "white" if color == chess.WHITE else "black"


# ------------------------------------------------------------ move descriptions


def describe_move(board: chess.Board, move: chess.Move) -> dict:
    """Everything the page needs to draw ``move`` at once. ``board`` is left unchanged."""
    origin = chess.square_name(move.from_square)
    dest = chess.square_name(move.to_square)
    capture = None
    rook = None
    if board.is_en_passant(move):
        capture = chess.square_name(chess.square(chess.square_file(move.to_square), chess.square_rank(move.from_square)))
    elif board.is_capture(move):
        capture = dest
    if board.is_castling(move):
        rank = chess.square_rank(move.from_square)
        kingside = chess.square_file(move.to_square) > chess.square_file(move.from_square)
        rook = [chess.square_name(chess.square(7 if kingside else 0, rank)),
                chess.square_name(chess.square(5 if kingside else 3, rank))]
    san = board.san_and_push(move)
    try:
        fen = board.fen()
        check = board.is_check()
    finally:
        board.pop()
    return {
        "uci": move.uci(),
        "from": origin,
        "to": dest,
        "san": san,
        "promotion": chess.piece_symbol(move.promotion) if move.promotion else None,
        "capture": capture,
        "rook": rook,
        "check": check,
        "fen": fen,
    }


def premove_geometry() -> dict[str, list[list[int]]]:
    """Where each piece could go from each square on an empty board, for pre-move hints.

    Keys are piece letters as in FEN (``P`` white pawn, ``n`` black knight);
    values hold, for each square index 0..63 (a1 = 0), the target square
    indices. Pawns get their pushes and both diagonals; kings get the two
    castling targets from their home square (the page offers those only while
    the FEN still has the right). Built once with python-chess so the page holds
    no chess rules.
    """
    table: dict[str, list[list[int]]] = {}
    for color in (chess.WHITE, chess.BLACK):
        for piece_type in chess.PIECE_TYPES:
            piece = chess.Piece(piece_type, color)
            rows: list[list[int]] = []
            for square in chess.SQUARES:
                rows.append(sorted(_geometric_targets(piece, square)))
            table[piece.symbol()] = rows
    return table


def _geometric_targets(piece: chess.Piece, square: int) -> set[int]:
    color = piece.color
    if piece.piece_type == chess.PAWN:
        rank = chess.square_rank(square)
        if rank in (0, 7):
            return set()
        step = 1 if color == chess.WHITE else -1
        file = chess.square_file(square)
        targets = {chess.square(file, rank + step)}
        if rank == (1 if color == chess.WHITE else 6):
            targets.add(chess.square(file, rank + 2 * step))
        for side in (-1, 1):
            if 0 <= file + side < 8:
                targets.add(chess.square(file + side, rank + step))
        return targets
    lone = chess.Board(None)  # empty board: sliders are not blocked by anything
    lone.set_piece_at(square, piece)
    targets = set(lone.attacks(square))
    if piece.piece_type == chess.KING and square == (chess.E1 if color == chess.WHITE else chess.E8):
        targets.update({square + 2, square - 2})
    return targets


_GEOMETRY: dict[str, list[list[int]]] | None = None


def _geometry() -> dict[str, list[list[int]]]:
    global _GEOMETRY
    if _GEOMETRY is None:
        _GEOMETRY = premove_geometry()
    return _GEOMETRY


# ------------------------------------------------------------------ the game


@dataclass
class Game:
    id: str
    preset: Preset
    human: chess.Color
    board: chess.Board = field(default_factory=chess.Board)
    sans: list[str] = field(default_factory=list)
    fens: list[str] = field(default_factory=list)  # position after each move
    version: int = 0
    thinking: bool = False
    epoch: int = 0  # bumped whenever a running think must be forgotten
    think_started: float = 0.0
    think_ms: float | None = None  # how long the opponent took for its last answer
    premoves: list[chess.Move] = field(default_factory=list)  # the queue, played in order
    reply_delay_ms: int = 0  # how long the opponent's computed reply is held back (see _think)
    ended: str | None = None  # resign, abandoned, opponent_error, opponent_timeout, opponent_illegal
    ended_text: str = ""
    notice: dict | None = None
    notice_seq: int = 0
    touched: float = field(default_factory=time.monotonic)
    watchers: int = 0
    legal_cache: tuple[str, list[dict]] | None = None
    json_cache: tuple[int, bytes] | None = None
    analysis: bool = False  # the page shows the evaluation bar for this game
    review: "Review | None" = None  # the engine's review, once the game is over and asked for
    view_ply: int | None = None  # the earlier position the page is showing, if any
    clock: GameClock | None = None  # None: no clock
    flagged: chess.Color | None = None  # the side that ran out of time
    flag_timer: threading.Timer | None = None
    think_nodes: int | None = None  # the node budget the bot was given for its last move in a timed game

    def push(self, move: chess.Move) -> None:
        self.sans.append(self.board.san(move))
        self.board.push(move)
        self.fens.append(self.board.fen())

    def pop(self) -> chess.Move:
        self.sans.pop()
        self.fens.pop()
        return self.board.pop()

    @property
    def human_moves(self) -> int:
        return len(self.board.move_stack) - (0 if self.human == chess.WHITE else 1)

    @property
    def over(self) -> bool:
        return self.ended is not None or outcome(self.board) is not None

    @property
    def stopped_by_opponent(self) -> bool:
        return self.ended in ("opponent_error", "opponent_timeout", "opponent_illegal")


@dataclass
class Review:
    """The engine's review of a finished game: one evaluation per position, filled in order."""

    boards: list
    evals: list
    state: str = "running"  # running, done, cancelled, failed
    done: int = 0
    error: str | None = None
    cancel: threading.Event = field(default_factory=threading.Event)
    thread: threading.Thread | None = None
    cache: tuple | None = None
    phase: str = "positions"  # positions, then explaining (the second pass), then done
    explanations: dict = field(default_factory=dict)  # move index -> explanation (public dict)
    summary_text: dict | None = None  # the whole game in plain language
    lines: dict = field(default_factory=dict)  # move index -> (engine's preferred line, its line after the move)


class GameService:
    def __init__(
        self,
        presets: list[Preset],
        answer_timeout: float = DEFAULT_ANSWER_TIMEOUT,
        rng: random.Random | None = None,
        max_games: int = MAX_GAMES,
        analyzer=None,
        reviewer=None,
        now=time.monotonic,
        wall=time.time,
        timers: bool = True,
        bots: dict[str, dict] | None = None,
        aliases: dict[str, str] | None = None,
    ) -> None:
        if not presets:
            raise ValueError("GameService needs at least one preset")
        if answer_timeout <= 0:
            raise ValueError("answer_timeout must be positive")
        self.presets = {p.id: p for p in presets}
        # What the page shows about each opponent (name, level, strength, description,
        # details; see chessbot/web2/levels.py), and old opponent ids mapped to current ones.
        self.bots = {k: dict(v) for k, v in (bots or {}).items() if k in self.presets}
        self.aliases = {k: v for k, v in (aliases or {}).items() if v in self.presets}
        self.default_preset = presets[0].id
        self.answer_timeout = float(answer_timeout)
        self.max_games = max_games
        self._rng = rng or random.Random()
        self._lock = threading.RLock()
        self._cond = threading.Condition(self._lock)
        self._version = 0
        self._counter = 0
        self._games: dict[str, Game] = {}
        self._last_game_of: dict[str, str] = {}  # preset id -> game id it last played (for new_game)
        # One lock per opponent, owned here: calls into a player never overlap.
        self._player_locks = {p.id: threading.Lock() for p in presets}
        self.server_id = f"{random.getrandbits(48):012x}"  # lets the page notice a restart
        # Evaluation bar. ``analyzer`` is the server's own analysis player (never an
        # opponent's player object). One worker thread evaluates positions with it,
        # outside every lock the game path uses; ``_eval_cond`` guards only the queue.
        self.analyzer = analyzer
        self._eval_cache: OrderedDict[str, object] = OrderedDict()  # FEN -> Evaluation
        self._eval_cond = threading.Condition(threading.Lock())
        self._eval_wanted: OrderedDict[tuple[str, str], tuple[str, chess.Board]] = OrderedDict()
        self._eval_busy = False
        self._eval_thread: threading.Thread | None = None
        self._closed = False
        self.eval_dropped = 0  # results for positions that were no longer on screen (for tests)
        # Game review: ``reviewer`` is another instance of the same analysis player,
        # with its own (larger) node budget. Each review runs in its own thread;
        # ``_review_engine`` lets one review use the engine at a time.
        self.reviewer = reviewer
        self._review_engine = threading.Lock()
        # Clocks: ``now`` (monotonic seconds) times the games, ``wall`` (epoch seconds) stamps the
        # states sent to the page. With ``timers`` off (tests with a fake clock) a fallen flag is
        # found by check_clocks() or the next request instead of by a timer.
        self._now = now
        self._wall = wall
        self._timers = timers

    # ------------------------------------------------------------------ queries

    def config(self) -> dict:
        return {
            "server": self.server_id,
            "presets": [{"id": p.id, "label": p.label, **self.bots.get(p.id, {})} for p in self.presets.values()],
            "aliases": self.aliases,
            "default_preset": self.default_preset,
            "colors": ["white", "black", "random"],
            "answer_timeout": self.answer_timeout,
            "premove_geometry": _geometry(),
            "premove_max": MAX_PREMOVES,
            "reply_delays_ms": list(REPLY_DELAYS_MS),
            "analysis": self.analyzer.description if self.analyzer is not None else None,
            "review": self.reviewer.description if self.reviewer is not None else None,
            "time_controls": [c.public() for c in PRESET_CONTROLS],
            "custom_time": {"min_base_ms": MIN_BASE_MS, "max_base_ms": MAX_BASE_MS, "max_inc_ms": MAX_INC_MS},
        }

    def state(self, game_id: str) -> dict:
        with self._lock:
            game = self._get(game_id)
            self._check_flag(game)
            return self._snapshot(game)

    def state_json(self, game_id: str) -> tuple[int, bytes]:
        """The current state, serialised once per version and shared by every reader."""
        with self._lock:
            game = self._get(game_id)
            game.touched = time.monotonic()
            self._check_flag(game)
            return game.version, self._json(game)

    def wait(self, game_id: str, since: int, timeout: float) -> tuple[int, bytes] | None:
        """Block until the game's version exceeds ``since`` or ``timeout`` passes.

        Returns ``(version, json)``; the version equals ``since`` on a timeout.
        Returns ``None`` if the game no longer exists.
        """
        with self._cond:
            self._cond.wait_for(
                lambda: game_id not in self._games or self._games[game_id].version > since, timeout=timeout
            )
            game = self._games.get(game_id)
            if game is None:
                return None
            game.touched = time.monotonic()
            return game.version, self._json(game)

    def watch(self, game_id: str, delta: int) -> None:
        """Count open event streams on a game (an unwatched, untouched game can be abandoned)."""
        with self._lock:
            game = self._games.get(game_id)
            if game is not None:
                game.watchers = max(0, game.watchers + delta)
                game.touched = time.monotonic()

    def wait_eval_idle(self, timeout: float = 10.0) -> bool:
        """Test helper: wait until no evaluation is queued or running."""
        with self._eval_cond:
            return self._eval_cond.wait_for(lambda: not self._eval_wanted and not self._eval_busy, timeout=timeout)

    def close(self) -> None:
        """Stop the analysis worker, the analysis engines and the opponents' engines (when the server stops)."""
        with self._eval_cond:
            self._closed = True
            self._eval_wanted.clear()
            self._eval_cond.notify_all()
        with self._lock:
            reviews = [g.review for g in self._games.values() if g.review is not None]
            for game in self._games.values():
                self._cancel_review(game)
        thread = self._eval_thread
        if thread is not None:
            thread.join(timeout=30)
        for review in reviews:
            if review.thread is not None:
                review.thread.join(timeout=30)
        for engine in (self.analyzer, self.reviewer):
            if engine is not None:
                engine.close()
        for preset in self.presets.values():  # the opponents' engine processes (the ladder's bots)
            player = getattr(preset.player, "inner", preset.player)
            close = getattr(player, "close", None)
            if callable(close):
                try:
                    close()
                except Exception:
                    traceback.print_exc(file=sys.stderr)

    def wait_idle(self, game_id: str, timeout: float = 10.0) -> bool:
        """Test helper: wait until the opponent is not thinking."""
        with self._cond:
            return self._cond.wait_for(lambda: not self._games[game_id].thinking, timeout=timeout)

    # ----------------------------------------------------------------- commands

    def new_game(self, color: str = "random", preset_id: str | None = None, replaces: str | None = None,
                 analysis: bool = False, time_control: TimeControl | None = None,
                 reply_delay_ms=None) -> dict:
        preset = self._preset(preset_id or self.default_preset)
        if color not in ("white", "black", "random"):
            raise GameError("bad_request", f"color must be white, black or random, not {color!r}")
        if color == "random":
            color = self._rng.choice(["white", "black"])
        with self._lock:
            old = self._games.get(replaces) if replaces else None
            if old is not None and not old.over:
                self._abandon(old, "You started a new game, so this one was abandoned. Abandoned games have no result.")
            if old is not None:
                self._cancel_review(old)  # a replaced game is not reviewed any further
            self._sweep()
            self._counter += 1
            game = Game(
                id=f"g{self._counter}-{self._rng.getrandbits(40):010x}",
                preset=preset,
                human=chess.WHITE if color == "white" else chess.BLACK,
                analysis=bool(analysis) and self.analyzer is not None,
                clock=GameClock(time_control) if time_control is not None else None,
            )
            self._set_delay(game, reply_delay_ms)
            self._games[game.id] = game
            self._after_change(game)
            return self._snapshot(game)

    def move(self, game_id: str, uci, ply: int | None = None, reply_delay_ms=None) -> dict:
        with self._lock:
            game = self._get(game_id)
            self._set_delay(game, reply_delay_ms)
            now = self._now()
            self._check_flag(game, now)
            self._require_live(game)
            if game.thinking or game.board.turn != game.human:
                raise GameError("not_your_turn", "It is not your turn.", 409)
            self._check_ply(game, ply)
            move = self._legal_move(game, uci)
            game.premoves.clear()
            if self._timed_push(game, move, now):
                self._after_change(game)
            return self._snapshot(game)

    def premove(self, game_id: str, uci, ply: int | None = None, qlen: int | None = None,
                clear: str = "all", reply_delay_ms=None) -> dict:
        """Append a pre-move to the queue, or (with ``uci=None``) clear it: all of it, or with
        ``clear="last"`` only the newest entry.

        ``ply`` is the ply count of the position the player saw when entering the pre-move and
        ``qlen`` the length of the queue they saw. A request made against anything else is rejected
        as stale (409), so a late request can never land in the wrong place in the queue. The one
        exception: with an empty queue, if the opponent has already answered when the request
        arrives, the pre-move is played at once if it is legal and dropped with a notice if not,
        exactly what would have happened had the request come a moment earlier.
        """
        with self._lock:
            game = self._get(game_id)
            now = self._now()
            self._check_flag(game, now)
            self._set_delay(game, reply_delay_ms)
            if uci is None:
                if clear not in ("all", "last"):
                    raise GameError("bad_request", "clear must be 'all' or 'last'.")
                if clear == "last":
                    if qlen is not None and qlen != len(game.premoves):
                        raise GameError("stale_position", "The queue changed; nothing was removed.", 409)
                    if game.premoves:
                        game.premoves.pop()
                        self._bump(game)
                elif game.premoves:
                    game.premoves.clear()
                    self._bump(game)
                return self._snapshot(game)
            self._require_live(game)
            move = self._parse(uci)
            current = len(game.board.move_stack)
            if ply is None:
                ply = current
            if qlen is None:
                qlen = len(game.premoves)
            if game.thinking and ply == current and qlen == len(game.premoves):
                if len(game.premoves) >= MAX_PREMOVES:
                    raise GameError("queue_full", f"At most {MAX_PREMOVES} pre-moves can be queued.", 409)
                self._check_geometry(game, move)
                if move.promotion is None and self._promotes_planned(game, move):
                    move = chess.Move(move.from_square, move.to_square, chess.QUEEN)
                game.premoves.append(move)
                self._bump(game)
                return self._snapshot(game)
            if (not game.thinking and game.board.turn == game.human and current == ply + 1
                    and qlen == 0 and not game.premoves):
                # The opponent answered while the request was on its way.
                if move.promotion is None and self._promotes(game, move):
                    move = chess.Move(move.from_square, move.to_square, chess.QUEEN)
                if game.board.is_legal(move):
                    if self._timed_push(game, move, now):
                        self._notify(game, "premove_played", move)
                        self._after_change(game)
                else:
                    self._notify(game, "premove_cancelled", move)
                    self._bump(game)
                return self._snapshot(game)
            raise GameError("stale_position", "The position changed; the pre-move was not kept.", 409)

    @staticmethod
    def _set_delay(game: Game, value) -> None:
        if value is None:
            return
        if isinstance(value, bool) or value not in REPLY_DELAYS_MS:
            raise GameError("bad_request", f"reply_delay_ms must be one of {list(REPLY_DELAYS_MS)}.")
        game.reply_delay_ms = int(value)

    def takeback(self, game_id: str) -> dict:
        with self._lock:
            game = self._get(game_id)
            self._check_flag(game)
            if game.over and not game.stopped_by_opponent:
                raise GameError("game_over", "The game is over; start a new game instead.", 409)
            if game.human_moves < 1:
                raise GameError("nothing_to_take_back", "You have not moved yet.", 409)
            game.epoch += 1  # forget a reply that is being computed
            game.thinking = False
            game.premoves.clear()
            self._drop_review(game)  # the moves change: a review of them no longer applies
            game.ended = None
            game.ended_text = ""
            while True:
                game.pop()
                if game.board.turn == game.human:  # the popped ply was ours
                    break
            self._after_change(game)
            return self._snapshot(game)

    def set_analysis(self, game_id: str, on: bool, view_ply: int | None = None) -> dict:
        """Turn the evaluation bar on or off for a game, and say which position is on screen.

        ``view_ply`` is the earlier position the page shows (None: the live one).
        With the bar off nothing is evaluated for this game, and anything still
        queued for it is dropped.
        """
        with self._lock:
            game = self._get(game_id)
            if view_ply is not None and not (0 <= view_ply <= len(game.board.move_stack)):
                raise GameError("bad_request", "ply is outside the game.")
            game.analysis = bool(on) and self.analyzer is not None
            game.view_ply = view_ply if game.analysis else None
            if not game.analysis:
                self._forget_eval(game.id)
            self._bump(game)
            return self._snapshot(game)

    def start_review(self, game_id: str) -> dict:
        """Have the engine review a finished game: every position once, in order, pushed as it goes.

        A game in progress cannot be reviewed. Asking again returns the same review.
        """
        with self._lock:
            game = self._get(game_id)
            if self.reviewer is None:
                raise GameError("no_review", "This server has no engine for reviews.", 409)
            if not game.over:
                raise GameError("game_in_progress", "A game can be reviewed once it is over.", 409)
            if game.stopped_by_opponent:
                # Stopped by the opponent, it can still be taken back and resumed: not over for good.
                raise GameError("game_resumable", "This game can still be resumed with a take back, so it "
                                "cannot be reviewed. Finish it, or start a new game.", 409)
            if game.review is not None and game.review.state in ("running", "done"):
                return self._snapshot(game)
            boards = []
            board = chess.Board()
            boards.append(board.copy())
            for move in game.board.move_stack:
                board.push(move)
                boards.append(board.copy())
            review = Review(boards=boards, evals=[None] * len(boards))
            game.review = review
            review.thread = threading.Thread(target=self._review_worker, args=(game, review), daemon=True,
                                             name="web2-review")
            review.thread.start()
            self._bump(game)
            return self._snapshot(game)

    def _cancel_review(self, game: Game) -> None:
        review = game.review
        if review is not None and review.state == "running":
            review.cancel.set()
            review.state = "cancelled"

    def _drop_review(self, game: Game) -> None:
        """The game's moves are changing: stop any review of it and forget it."""
        self._cancel_review(game)
        if game.review is not None:
            game.review.cancel.set()
            game.review = None

    def _review_worker(self, game: Game, review: "Review") -> None:
        """Evaluate each position of the game; stop between positions if cancelled."""
        for i, board in enumerate(review.boards):
            if review.cancel.is_set():
                return
            with self._review_engine:  # one review at a time uses the engine; no game lock held
                if review.cancel.is_set():
                    return
                try:
                    result = self.reviewer.evaluate(board)
                    played = game.board.move_stack[i] if i < len(game.board.move_stack) else None
                    if (result.best and played is not None and board.turn == game.human
                            and result.best != played.uci()):
                        # For the player's moves the engine did not choose, spell out its line.
                        nodes = max(1, getattr(self.reviewer, "nodes", 10_000) // 10)
                        result = dataclasses.replace(result, pv=spell_line(self.reviewer, board, result.best, 3, nodes))
                except Exception as exc:  # a failing engine ends the review, never the game
                    traceback.print_exc(file=sys.stderr)
                    with self._lock:
                        review.state = "failed"
                        review.error = f"{type(exc).__name__}: {exc}"
                        if self._games.get(game.id) is game:
                            self._bump(game)
                    return
            with self._lock:
                if review.cancel.is_set() or self._games.get(game.id) is not game or game.review is not review:
                    return
                review.evals[i] = result
                review.done = i + 1
                if review.done == len(review.boards):
                    review.phase = "explaining"
                self._bump(game)  # progress pushed on the event stream
        self._explain_worker(game, review)

    def _explain_worker(self, game: Game, review: "Review") -> None:
        """The second pass: for each flagged move (and each of the human's best moves), the
        engine's line after the move and, for the bot's moves, its preferred line; then the
        plain-language explanations (chessbot/web2/explain.py). The evaluations themselves
        are not touched. The engine is asked at a tenth of the review budget per move, one
        review at a time, with no game lock held."""
        nodes = max(1, getattr(self.reviewer, "nodes", 10_000) // 10)
        moves = list(game.board.move_stack)
        human = game.human
        work = []
        for i, move in enumerate(moves):
            before, after = review.evals[i], review.evals[i + 1]
            if before is None or after is None:
                continue
            board = review.boards[i]
            label = classify(move_loss(before, after, board.turn == chess.WHITE), played_best=before.best == move.uci())
            if label in FLAGGED or (label == "best" and board.turn == human):
                work.append((i, move, label))
        lines: dict[int, tuple] = {}
        for i, move, label in work:
            if review.cancel.is_set():
                return
            before, after = review.evals[i], review.evals[i + 1]
            board, after_board = review.boards[i], review.boards[i + 1]
            with self._review_engine:
                if review.cancel.is_set():
                    return
                try:
                    best_line = tuple(before.pv) if len(before.pv) > 1 else ()
                    if label in FLAGGED and before.best and before.best != move.uci() and not best_line:
                        best_line = spell_line(self.reviewer, board, before.best, 3, nodes)
                    reply_line = ()
                    if after.best and not after_board.is_game_over():
                        reply_line = spell_line(self.reviewer, after_board, after.best, 3, nodes)
                except Exception:  # without a line the explanation says less; the review goes on
                    traceback.print_exc(file=sys.stderr)
                    best_line, reply_line = (), ()
            lines[i] = (tuple(best_line), tuple(reply_line))
        explanations: dict[int, dict] = {}
        for i, move, label in work:
            best_line, reply_line = lines.get(i, ((), ()))
            board = review.boards[i]
            try:
                result = explain_move(board, move, label, review.evals[i], review.evals[i + 1], best_line, reply_line,
                                      Voice(board.turn == human, game.preset.label), seed=game.id)
            except Exception:  # an explanation that cannot be built is left out, never guessed
                traceback.print_exc(file=sys.stderr)
                result = None
            if result is not None:
                explanations[i] = result.public()
        with self._lock:
            if review.cancel.is_set() or self._games.get(game.id) is not game or game.review is not review:
                return
            review.explanations = explanations
            review.lines = lines  # kept so the explanations can be checked against the same lines
            review.phase = "done"
            review.state = "done"
            review.cache = None
            public = self._review_public(game)
            review.summary_text = summarise(public["moves"], color_name(human), game.preset.label) if public else None
            review.cache = None
            self._bump(game)

    def _review_public(self, game: Game) -> dict | None:
        review = game.review
        if review is None:
            return None
        if len(review.boards) != len(game.board.move_stack) + 1 or review.boards[-1].fen() != game.board.fen():
            self._drop_review(game)  # it describes other moves than the game's: discard, never index
            return None
        if review.cache is not None and review.cache[0] == (review.done, review.state, review.summary_text is not None):
            return review.cache[1]
        evals = review.evals
        moves = []
        tally = {color: {"counts": {label: 0 for label in LABELS}, "loss": 0.0, "moves": 0}
                 for color in ("white", "black")}
        board = chess.Board()
        for i, move in enumerate(game.board.move_stack):
            color = color_name(board.turn)
            entry: dict = {"ply": i + 1, "uci": move.uci(), "san": board.san(move), "color": color}
            before, after = evals[i], evals[i + 1]
            if before is not None and after is not None:
                loss = move_loss(before, after, board.turn == chess.WHITE)
                label = classify(loss, played_best=before.best == move.uci())
                entry.update(loss=round(loss, 4), label=label)
                tally[color]["counts"][label] += 1
                tally[color]["loss"] += loss
                tally[color]["moves"] += 1
            if before is not None and before.best and before.best != move.uci():
                line, pv_board = [], board.copy()
                for uci in before.pv[:6]:
                    try:
                        pv_move = chess.Move.from_uci(uci)
                    except ValueError:
                        break
                    if pv_move not in pv_board.legal_moves:
                        break
                    line.append(pv_board.san(pv_move))
                    pv_board.push(pv_move)
                entry.update(best=before.best, line=line)
            if i in review.explanations:
                entry["explain"] = review.explanations[i]
            moves.append(entry)
            board.push(move)
        summary = {
            color: {"counts": t["counts"], "average_loss": round(t["loss"] / t["moves"], 4) if t["moves"] else None}
            for color, t in tally.items()
        }
        public = {
            "state": review.state,
            "done": review.done,
            "total": len(review.boards),
            "error": review.error,
            "engine": self.reviewer.description if self.reviewer is not None else None,
            "positions": [e.public() if e is not None else None for e in evals],
            "moves": moves,
            "summary": summary,
            "phase": review.phase,
            "summary_text": review.summary_text,
        }
        review.cache = ((review.done, review.state, review.summary_text is not None), public)
        return public

    def resign(self, game_id: str) -> dict:
        with self._lock:
            game = self._get(game_id)
            self._check_flag(game)
            self._require_live(game)
            if game.human_moves < 1:
                self._abandon(game, "You left before making a move, so the game was abandoned. It has no result.")
            else:
                self._stop(game, "resign", "")
            return self._snapshot(game)

    # ---------------------------------------------------------------- internals

    def _preset(self, preset_id: str) -> Preset:
        preset = self.presets.get(preset_id) or self.presets.get(self.aliases.get(preset_id, ""))
        if preset is None:
            raise GameError("unknown_preset", f"Unknown opponent {preset_id!r}.")
        return preset

    def _get(self, game_id) -> Game:
        game = self._games.get(game_id) if isinstance(game_id, str) else None
        if game is None:
            raise GameError("no_game", "This game is no longer on the server (it may have restarted). Start a new game.", 404)
        return game

    @staticmethod
    def _require_live(game: Game) -> None:
        if game.over:
            raise GameError("game_over", "The game is over.", 409)

    @staticmethod
    def _check_ply(game: Game, ply: int | None) -> None:
        if ply is not None and ply != len(game.board.move_stack):
            raise GameError("stale_position", "The position changed; please try again.", 409)

    @staticmethod
    def _parse(uci) -> chess.Move:
        if not isinstance(uci, str) or not (4 <= len(uci) <= 5):
            raise GameError("bad_request", "A move must be a UCI string such as e2e4 or e7e8q.")
        try:
            move = chess.Move.from_uci(uci)
        except ValueError:
            raise GameError("bad_request", f"{uci!r} is not a valid move.") from None
        if move.promotion is not None and move.promotion not in PROMOTION_LETTERS.values():
            raise GameError("bad_request", f"{uci!r} promotes to a piece that is not allowed.")
        if move.drop is not None or move.from_square == move.to_square:
            raise GameError("bad_request", f"{uci!r} is not a move.")
        return move

    def _legal_move(self, game: Game, uci) -> chess.Move:
        move = self._parse(uci)
        if move.promotion is None and self._promotes(game, move) and game.board.is_legal(
            chess.Move(move.from_square, move.to_square, chess.QUEEN)
        ):
            raise GameError("promotion_required", "Choose a piece to promote to.")
        if not game.board.is_legal(move):
            raise GameError("illegal_move", f"{uci} is not a legal move here.", 422)
        return move

    @staticmethod
    def _promotes(game: Game, move: chess.Move) -> bool:
        piece = game.board.piece_at(move.from_square)
        last = 7 if game.human == chess.WHITE else 0
        return (
            piece is not None
            and piece.piece_type == chess.PAWN
            and piece.color == game.human
            and chess.square_rank(move.to_square) == last
        )

    @staticmethod
    def _planned(game: Game) -> dict[int, chess.Piece]:
        """The pieces as they will stand once the queued pre-moves have been played (only moves
        and castling rooks are followed; legality is for the server's turn-by-turn check)."""
        pieces = dict(game.board.piece_map())
        for queued in game.premoves:
            piece = pieces.pop(queued.from_square, None)
            if piece is None:
                continue
            if piece.piece_type == chess.KING and abs(queued.to_square - queued.from_square) == 2:
                rank = chess.square_rank(queued.from_square)
                kingside = queued.to_square > queued.from_square
                rook = pieces.pop(chess.square(7 if kingside else 0, rank), None)
                if rook is not None:
                    pieces[chess.square(5 if kingside else 3, rank)] = rook
            if queued.promotion is not None:
                piece = chess.Piece(queued.promotion, piece.color)
            pieces[queued.to_square] = piece
        return pieces

    def _promotes_planned(self, game: Game, move: chess.Move) -> bool:
        piece = self._planned(game).get(move.from_square)
        last = 7 if game.human == chess.WHITE else 0
        return (piece is not None and piece.piece_type == chess.PAWN and piece.color == game.human
                and chess.square_rank(move.to_square) == last)

    def _check_geometry(self, game: Game, move: chess.Move) -> None:
        pieces = self._planned(game)
        piece = pieces.get(move.from_square)
        if piece is None or piece.color != game.human:
            raise GameError("illegal_premove", "Pre-move a piece of your own.", 422)
        if move.to_square not in _geometry()[piece.symbol()][move.from_square]:
            raise GameError("illegal_premove", f"{move.uci()} cannot be pre-moved.", 422)
        target = pieces.get(move.to_square)
        if target is not None and target.color == game.human:
            raise GameError("illegal_premove", "That square is held by your own piece.", 422)
        if piece.piece_type == chess.KING and abs(move.to_square - move.from_square) == 2:
            kingside = move.to_square > move.from_square
            has_right = (game.board.has_kingside_castling_rights if kingside else game.board.has_queenside_castling_rights)
            if not has_right(game.human):
                raise GameError("illegal_premove", "You can no longer castle on that side.", 422)
        if move.promotion is not None and not self._promotes_planned(game, move):
            raise GameError("illegal_premove", f"{move.uci()} is not a promotion.", 422)

    def _bump(self, game: Game) -> None:
        self._version += 1
        game.version = self._version
        game.touched = time.monotonic()
        self._cond.notify_all()
        self._want_eval(game)

    # ----------------------------------------------------------- evaluation bar

    @staticmethod
    def _view_board(game: Game) -> chess.Board | None:
        if game.view_ply is None or game.view_ply > len(game.board.move_stack):
            return None
        board = game.board.copy()
        while len(board.move_stack) > game.view_ply:
            board.pop()
        return board

    def _want_eval(self, game: Game) -> None:
        """Queue the positions on screen that have no evaluation yet (called under the game lock)."""
        if self.analyzer is None or not game.analysis or self._games.get(game.id) is not game:
            return
        wanted = [("live", game.board)]
        view = self._view_board(game)
        if view is not None:
            wanted.append(("view", view))
        with self._eval_cond:
            if self._closed:
                return
            for kind, board in wanted:
                fen = board.fen()
                if fen in self._eval_cache:
                    continue
                key = (game.id, kind)
                self._eval_wanted.pop(key, None)  # a newer position replaces an older request
                self._eval_wanted[key] = (fen, board.copy())
            if self._eval_wanted and self._eval_thread is None:
                self._eval_thread = threading.Thread(target=self._eval_worker, daemon=True, name="web2-analysis")
                self._eval_thread.start()
            self._eval_cond.notify_all()

    def _forget_eval(self, game_id: str) -> None:
        with self._eval_cond:
            for key in [k for k in self._eval_wanted if k[0] == game_id]:
                del self._eval_wanted[key]
            self._eval_cond.notify_all()

    def _eval_worker(self) -> None:
        """Evaluate queued positions one at a time, holding no game lock while the engine runs."""
        while True:
            with self._eval_cond:
                self._eval_cond.wait_for(lambda: self._eval_wanted or self._closed)
                if self._closed:
                    return
                (game_id, _kind), (fen, board) = self._eval_wanted.popitem(last=False)
                self._eval_busy = True
            result = None
            try:
                result = self.analyzer.evaluate(board)
            except Exception:  # an analysis failure must never touch the game
                traceback.print_exc(file=sys.stderr)
            with self._lock:
                if result is not None:
                    self._eval_cache[fen] = result
                    while len(self._eval_cache) > 5000:
                        self._eval_cache.popitem(last=False)
                game = self._games.get(game_id)
                view = self._view_board(game) if game is not None else None
                on_screen = game is not None and game.analysis and (
                    game.board.fen() == fen or (view is not None and view.fen() == fen))
                if on_screen and result is not None:
                    self._bump(game)  # pushed on the event stream with the new value
                else:
                    self.eval_dropped += 1  # the position is gone: nothing is delivered
            with self._eval_cond:
                self._eval_busy = False
                self._eval_cond.notify_all()

    def _eval_public(self, board: chess.Board) -> dict | None:
        result = self._eval_cache.get(board.fen())
        return result.public() if result is not None else None

    @staticmethod
    def _notify(game: Game, kind: str, move: chess.Move, dropped: int | None = None) -> None:
        game.notice_seq += 1
        game.notice = {"seq": game.notice_seq, "kind": kind, "uci": move.uci()}
        if dropped is not None:
            game.notice["dropped"] = dropped  # this move and the ones queued after it

    def _after_change(self, game: Game) -> None:
        """Called after the position changed: run the right clock, start the opponent if it is its turn."""
        self._clock_sync(game)
        if not game.over and game.board.turn != game.human and not game.thinking:
            self._start_thinking(game)
        self._bump(game)

    # ------------------------------------------------------------------ clocks

    def _timed_push(self, game: Game, move: chess.Move, now: float) -> bool:
        """Play ``move`` for the side to move, charging its clock (see chessbot/web2/clock.py).

        Returns False, and ends the game on time, if the move came after that side's time ran out.
        """
        clock = game.clock
        mover = game.board.turn
        if clock is not None and not clock.moved(mover, now):
            self._flag(game, mover, now)
            return False
        game.push(move)
        if clock is not None and outcome(game.board) is None:
            clock.start(game.board.turn, now)
        return True

    def _clock_sync(self, game: Game) -> None:
        """After any change: the side to move's clock runs (from its first timed move on), or none
        once the game is over; and a timer is set for the moment its flag would fall."""
        clock = game.clock
        if clock is None:
            return
        now = self._now()
        if game.over or not game.board.move_stack:
            clock.stop(now)
        elif clock.running != game.board.turn:
            clock.stop(now)
            clock.start(game.board.turn, now)
        self._schedule_flag(game, now)

    def _schedule_flag(self, game: Game, now: float) -> None:
        if game.flag_timer is not None:
            game.flag_timer.cancel()
            game.flag_timer = None
        wait = game.clock.ms_until_flag(now) if game.clock is not None else None
        if wait is None or not self._timers:
            return
        timer = threading.Timer(wait / 1000.0 + 0.002, self._flag_timer_fired, args=(game,))
        timer.daemon = True
        game.flag_timer = timer
        timer.start()

    def _flag_timer_fired(self, game: Game) -> None:
        with self._lock:
            if self._games.get(game.id) is not game or game.over or game.clock is None:
                return
            if not self._check_flag(game):
                self._schedule_flag(game, self._now())  # woke a moment early: wait again

    def _check_flag(self, game: Game, now: float | None = None) -> bool:
        """End the game if the running side's time has run out. True if it did."""
        if game.clock is None or game.over:
            return False
        now = self._now() if now is None else now
        side = game.clock.flagged(now)
        if side is None:
            return False
        self._flag(game, side, now)
        return True

    def check_clocks(self) -> None:
        """Look for fallen flags in every game now (what the timers do; used by tests)."""
        with self._lock:
            now = self._now()
            for game in list(self._games.values()):
                self._check_flag(game, now)

    def _flag(self, game: Game, side: chess.Color, now: float) -> None:
        game.clock.stop(now)
        game.clock.left_ms[side] = 0.0
        game.flagged = side
        self._stop(game, "time", "")

    def _bot_budget(self, game: Game) -> int | None:
        """The node budget for the bot's move in a timed game; None without a clock or for a
        player that cannot take one (it then plays at its own fixed limit)."""
        player = game.preset.player
        clock = game.clock
        if clock is None or getattr(player, "speed", None) is None or not hasattr(player, "choose_move_nodes"):
            return None
        bot = not game.human
        cap = getattr(player, "max_nodes", None) or player.nodes
        return node_budget(clock.left(bot, self._now()), clock.control.inc_ms, player.speed, cap)

    def _stop(self, game: Game, kind: str, text: str) -> None:
        if game.clock is not None:
            game.clock.stop(self._now())
            if game.flag_timer is not None:
                game.flag_timer.cancel()
                game.flag_timer = None
        game.epoch += 1
        game.thinking = False
        game.premoves.clear()
        game.ended = kind
        game.ended_text = text
        self._bump(game)

    def _abandon(self, game: Game, text: str) -> None:
        self._stop(game, "abandoned", text)

    def _sweep(self) -> None:
        """Abandon long-unwatched live games and forget old finished ones (bounded memory)."""
        now = time.monotonic()
        for game in list(self._games.values()):
            idle = now - game.touched
            if game.watchers == 0 and not game.over and idle > IDLE_ABANDON_SECONDS:
                self._abandon(game, "Nobody looked at this game for a long time, so it was abandoned. It has no result.")
                game.touched = now - idle  # keep counting toward forgetting
            elif game.watchers == 0 and game.over and idle > FORGET_SECONDS:
                del self._games[game.id]
                self._forget_eval(game.id)
                self._cancel_review(game)
        if len(self._games) >= self.max_games:
            finished = sorted((g for g in self._games.values() if g.over and g.watchers == 0), key=lambda g: g.touched)
            for game in finished[: len(self._games) - self.max_games + 1]:
                del self._games[game.id]
                self._forget_eval(game.id)
                self._cancel_review(game)
        if len(self._games) >= self.max_games:
            oldest = min(self._games.values(), key=lambda g: g.touched)
            oldest.epoch += 1
            del self._games[oldest.id]
            self._forget_eval(oldest.id)
            self._cancel_review(oldest)
        self._cond.notify_all()

    # ------------------------------------------------------------- the opponent

    def _start_thinking(self, game: Game) -> None:
        game.thinking = True
        game.epoch += 1
        game.think_started = time.monotonic()
        epoch = game.epoch
        board = game.board.copy()
        watchdog = threading.Timer(self.answer_timeout, self._timed_out, args=(game, epoch))
        watchdog.daemon = True
        worker = threading.Thread(target=self._think, args=(game, epoch, board, watchdog), daemon=True,
                                  name="web2-opponent")
        worker.start()
        watchdog.start()

    def _current(self, game: Game, epoch: int) -> bool:
        return self._games.get(game.id) is game and game.epoch == epoch and game.thinking

    def _timed_out(self, game: Game, epoch: int) -> None:
        with self._lock:
            if not self._current(game, epoch):
                return
            self._stop(
                game,
                "opponent_timeout",
                f"The opponent ({game.preset.label}) did not answer within {self.answer_timeout:g} seconds.",
            )

    def _think(self, game: Game, epoch: int, board: chess.Board, watchdog: threading.Timer) -> None:
        preset = game.preset
        lock = self._player_locks[preset.id]
        move = None
        failure = None
        deadline = game.think_started + self.answer_timeout
        if not lock.acquire(timeout=max(0.0, deadline - time.monotonic())):
            return  # the watchdog reports it; a previous call on this opponent is still running
        try:
            with self._lock:
                if not self._current(game, epoch):
                    return  # forgotten while waiting for the opponent
                fresh = self._last_game_of.get(preset.id) != game.id
                self._last_game_of[preset.id] = game.id
                # In a timed game the budget is worked out now, after any wait for the engine,
                # from the time the bot has left at this moment.
                nodes = self._bot_budget(game)
                game.think_nodes = nodes
            if fresh:
                preset.player.new_game()
            if nodes is not None:
                move = preset.player.choose_move_nodes(board, nodes)
            else:
                move = preset.player.choose_move(board)
        except Exception as exc:  # the opponent is untrusted code
            traceback.print_exc(file=sys.stderr)
            failure = f"The opponent ({preset.label}) failed: {type(exc).__name__}: {exc}."
        finally:
            lock.release()
            watchdog.cancel()  # answered (or failed): no timer left sleeping
        with self._lock:
            if not self._current(game, epoch):
                return
            game.think_ms = round((time.monotonic() - game.think_started) * 1000, 1)
            if failure is not None:
                self._stop(game, "opponent_error", failure)
                return
            if not (isinstance(move, chess.Move) and game.board.is_legal(move)):
                self._stop(game, "opponent_illegal", f"The opponent ({preset.label}) returned an illegal move: {move!r}.")
                return
            if game.reply_delay_ms > 0:
                # Hold the finished reply back. The opponent is still "thinking" as far as the page
                # and the clocks go, so its clock keeps running and the player's stays stopped.
                timer = threading.Timer(game.reply_delay_ms / 1000.0, self._deliver, args=(game, epoch, move))
                timer.daemon = True
                timer.start()
                return
            self._deliver(game, epoch, move)

    def _deliver(self, game: Game, epoch: int, move: chess.Move) -> None:
        """Apply the opponent's finished reply, then play the queued pre-moves one after another:
        each is played at once if legal (costing no time) and the opponent answers it in turn; the
        first illegal one is dropped together with everything queued after it."""
        with self._lock:
            if not self._current(game, epoch):
                return  # forgotten (take back, new game, resign, flag) while the reply was held
            game.thinking = False
            now = self._now()
            if not self._timed_push(game, move, now):
                return  # the bot's own time ran out first: it lost on time
            if game.premoves:
                if outcome(game.board) is not None:
                    game.premoves.clear()
                else:
                    premove = game.premoves.pop(0)
                    if game.board.is_legal(premove):
                        # A pre-move costs no time: it is played the instant the reply arrives.
                        if not self._timed_push(game, premove, now):
                            return
                        self._notify(game, "premove_played", premove)
                        if outcome(game.board) is not None:
                            game.premoves.clear()
                    else:
                        self._notify(game, "premove_cancelled", premove, dropped=1 + len(game.premoves))
                        game.premoves.clear()
            self._after_change(game)

    # ----------------------------------------------------------------- snapshot

    def _legal(self, game: Game) -> list[dict]:
        key = game.board.fen()
        if game.legal_cache is None or game.legal_cache[0] != key:
            board = game.board.copy(stack=False)
            game.legal_cache = (key, [describe_move(board, m) for m in game.board.legal_moves])
        return game.legal_cache[1]

    def _status(self, game: Game) -> dict:
        label = game.preset.label
        if game.ended == "abandoned":
            return {"over": True, "result": "*", "winner": None, "reason": "abandoned",
                    "title": "Game abandoned", "text": game.ended_text}
        if game.stopped_by_opponent:
            return {"over": True, "result": "*", "winner": None, "reason": game.ended,
                    "title": "The opponent stopped",
                    "text": game.ended_text + (" The game has stopped: take back your last move to try again, or start a new game."
                                               if game.human_moves >= 1 else " The game has stopped: start a new game.")}
        if game.ended == "time":
            return self._time_status(game, label)
        if game.ended == "resign":
            return {"over": True, "result": "0-1" if game.human == chess.WHITE else "1-0", "winner": "bot",
                    "reason": "resignation", "title": f"{label} wins", "text": "You resigned."}
        result = outcome(game.board)
        if result is None:
            return {"over": False, "result": "*", "winner": None, "reason": None, "title": "", "text": ""}
        if result.winner is not None:
            human_won = result.winner == game.human
            return {"over": True, "result": result.result(), "winner": "human" if human_won else "bot",
                    "reason": "checkmate", "title": "You win" if human_won else f"{label} wins",
                    "text": "Checkmate."}
        reasons = {
            chess.Termination.STALEMATE: ("stalemate", "Stalemate: the side to move has no legal move and is not in check."),
            chess.Termination.INSUFFICIENT_MATERIAL: ("insufficient_material", "Neither side has enough material to checkmate."),
            chess.Termination.THREEFOLD_REPETITION: ("repetition", "The same position occurred three times."),
            chess.Termination.FIVEFOLD_REPETITION: ("repetition", "The same position occurred five times."),
            chess.Termination.FIFTY_MOVES: ("fifty_move_rule", "Fifty moves by each side without a capture or a pawn move."),
            chess.Termination.SEVENTYFIVE_MOVES: ("fifty_move_rule", "Seventy-five moves by each side without a capture or a pawn move."),
        }
        reason, text = reasons.get(result.termination, ("draw", "Draw."))
        return {"over": True, "result": "1/2-1/2", "winner": None, "reason": reason, "title": "Draw", "text": text}

    @staticmethod
    def _time_status(game: Game, label: str) -> dict:
        loser = game.flagged
        winner = not loser
        you_lost = loser == game.human
        who = "You" if you_lost else label
        if game.board.has_insufficient_material(winner):
            other = label if you_lost else "you"
            has = "has" if you_lost else "have"
            return {"over": True, "result": "1/2-1/2", "winner": None, "reason": "timeout_vs_insufficient",
                    "title": "Draw", "text": f"{who} ran out of time, but {other} {has} too little material "
                                             "to checkmate, so the game is drawn."}
        return {"over": True, "result": "1-0" if winner == chess.WHITE else "0-1",
                "winner": "bot" if you_lost else "human", "reason": "timeout",
                "title": f"{label} wins on time" if you_lost else "You win on time",
                "text": f"{who} ran out of time."}

    def _snapshot(self, game: Game) -> dict:
        board = game.board
        over = game.over
        your_turn = not over and not game.thinking and board.turn == game.human
        king = board.king(board.turn)
        last = board.move_stack[-1] if board.move_stack else None
        made_at = round(self._wall() * 1000, 1)
        return {
            "server": self.server_id,
            "version": game.version,
            "made_at": made_at,
            "game": {
                "id": game.id,
                "preset": game.preset.id,
                "opponent": game.preset.label,
                "bot": self.bots.get(game.preset.id),
                "human": color_name(game.human),
                "ply": len(board.move_stack),
                "fen": board.fen(),
                "turn": color_name(board.turn),
                "your_turn": your_turn,
                "thinking": game.thinking,
                "think_ms": game.think_ms,
                "think_nodes": game.think_nodes,
                "clock": game.clock.public(self._now(), made_at) if game.clock is not None else None,
                "legal": self._legal(game) if your_turn else [],
                "premoves": [m.uci() for m in game.premoves],
                "premove": game.premoves[0].uci() if game.premoves else None,
                "premove_max": MAX_PREMOVES,
                "reply_delay_ms": game.reply_delay_ms,
                "notice": game.notice,
                "last": [chess.square_name(last.from_square), chess.square_name(last.to_square)] if last else None,
                "check": chess.square_name(king) if king is not None and board.is_check() else None,
                "history": [
                    {"uci": m.uci(), "san": s, "fen": f}
                    for m, s, f in zip(board.move_stack, game.sans, game.fens)
                ],
                "status": self._status(game),
                "can_takeback": (not over or game.stopped_by_opponent) and game.human_moves >= 1,
                "analysis": game.analysis,
                # The engine's opinion of the moves is shown only after the game is over.
                "review": self._review_public(game) if over else None,
                "eval": self._eval_public(board) if game.analysis else None,
                "eval_view": (
                    {"ply": game.view_ply, "eval": self._eval_public(self._view_board(game))}
                    if game.analysis and self._view_board(game) is not None else None
                ),
            },
        }

    def _json(self, game: Game) -> bytes:
        if game.json_cache is None or game.json_cache[0] != game.version:
            game.json_cache = (game.version, json.dumps(self._snapshot(game), separators=(",", ":")).encode("utf-8"))
        return game.json_cache[1]
