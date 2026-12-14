"""The bot loop and the challenge policy.

What the bot does: answer challenges by a fixed policy, play accepted games with one engine
process each, and nothing else. It never sends a challenge, a chat message or a draw offer.
It sends exactly the move the engine returned; if the engine fails or returns something that
is not a legal move, the game is resigned and the reason is logged (never a substitute move).
"""

from __future__ import annotations

import logging
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass, field

import chess

START_FENS = (None, "startpos", chess.STARTING_FEN)

from chessbot.lichess.client import Client, HttpError, LichessError, Stream, StreamDropped
from chessbot.lichess.engine import EngineError

log = logging.getLogger("chessbot.lichess")

IGNORE = "ignore"  # not a decision to answer: our own challenge, or one already handled
ACCEPT = "accept"
DEFAULT_SPEEDS = ("bullet", "blitz", "rapid")
BACKOFF_START_S, BACKOFF_MAX_S = 1.0, 60.0
STABLE_STREAM_S = 60.0  # a stream that stayed up this long resets the back-off
DELIVER_BUDGET_S = 30.0  # how long one attempt to deliver a move keeps trying
RESERVATION_S = 30.0  # an accepted challenge that never becomes a game frees its slot after this


@dataclass
class Policy:
    """Which challenges are accepted. Everything else is declined with a polite reason."""

    speeds: tuple[str, ...] = DEFAULT_SPEEDS
    accept_rated: bool = True
    accept_casual: bool = True
    accept_bots: bool = True
    accept_humans: bool = True
    max_games: int = 1

    def decide(self, challenge: dict, my_id: str, busy: int, stopping: bool = False) -> str:
        """``ACCEPT``, ``IGNORE`` or a Lichess decline reason."""
        challenger = challenge.get("challenger") or {}
        if (challenger.get("id") or "").lower() == my_id.lower() or challenge.get("direction") == "out":
            return IGNORE
        if challenge.get("status") not in (None, "created"):
            return IGNORE
        if (challenge.get("variant") or {}).get("key") != "standard" or challenge.get("initialFen") not in START_FENS:
            return "standard" if (challenge.get("variant") or {}).get("key") == "fromPosition" else "variant"
        tc = challenge.get("timeControl") or {}
        if tc.get("type") != "clock":
            return "timeControl"
        speed = challenge.get("speed")
        if speed not in self.speeds:
            if speed == "ultraBullet":
                return "tooFast"
            if speed == "classical":
                return "tooSlow"
            return "timeControl"
        rated = bool(challenge.get("rated"))
        if rated and not self.accept_rated:
            return "casual"
        if not rated and not self.accept_casual:
            return "rated"
        is_bot = (challenger.get("title") or "") == "BOT"
        if is_bot and not self.accept_bots:
            return "noBot"
        if not is_bot and not self.accept_humans:
            return "onlyBot"
        if stopping or busy >= self.max_games:
            return "later"
        return ACCEPT


class EngineLike:  # the shape the bot needs; CoreProcess and test doubles both fit
    def start(self) -> None: ...
    def best_move(self, moves, wtime, btime, winc, binc) -> str: ...
    def stop(self) -> None: ...


@dataclass
class _Game:
    game_id: str
    thread: threading.Thread | None = None
    stream: Stream | None = None
    engine: EngineLike | None = None
    finished: bool = False


class Bot:
    def __init__(
        self,
        client: Client,
        engine_factory: Callable[[], EngineLike],
        policy: Policy | None = None,
        *,
        sleep: Callable[[float], None] = time.sleep,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.client = client
        self.engine_factory = engine_factory
        self.policy = policy or Policy()
        self._sleep, self._clock = sleep, clock
        self.my_id = ""
        self._lock = threading.RLock()
        self._games: dict[str, _Game] = {}
        self._reserved: dict[str, float] = {}  # accepted, game not started yet: they count as busy (for a while)
        self._event_stream: Stream | None = None
        self._stopping = False  # first Ctrl+C: no new games, finish the current ones
        self._forced = False  # second Ctrl+C: resign and leave
        self._done = threading.Event()
        self.games_played = 0

    # -- shutdown ------------------------------------------------------------------------
    def request_stop(self) -> None:
        """Graceful: stop accepting, let running games finish, then return from ``run``."""
        with self._lock:
            if not self._stopping:
                log.info("stopping: no new games; finishing the current game")
            self._stopping = True
            self._check_idle()
            if self._reserved:  # an accepted challenge may never become a game: look again once it expires
                timer = threading.Timer(RESERVATION_S + 1, self._check_idle)
                timer.daemon = True
                timer.start()

    def force_stop(self) -> None:
        """Hard: resign every running game and return from ``run`` as soon as possible."""
        with self._lock:
            self._stopping = self._forced = True
            games = list(self._games.values())
        log.warning("second interrupt: resigning the running game(s) and exiting")
        for game in games:
            if game.stream is not None:
                game.stream.close()
            if game.engine is not None:
                game.engine.stop()
        self._close_event_stream()

    def _purge_reservations(self) -> None:
        with self._lock:
            now = self._clock()
            for cid in [c for c, t in self._reserved.items() if now - t > RESERVATION_S]:
                del self._reserved[cid]

    def _check_idle(self) -> None:
        with self._lock:
            self._purge_reservations()
            if self._stopping and not self._games and not self._reserved:
                self._close_event_stream()

    def _close_event_stream(self) -> None:
        with self._lock:
            stream = self._event_stream
        if stream is not None:
            stream.close()

    @property
    def stopping(self) -> bool:
        return self._stopping

    # -- the main loop -------------------------------------------------------------------
    def run(self) -> None:
        """Serve until stopped. Returns after the last game ended (graceful) or at once (forced)."""
        account = self.client.account()
        if account.get("title") != "BOT":
            raise LichessError("this account is not a bot account; run the 'check' and 'upgrade' commands first")
        self.my_id = str(account.get("id") or account.get("username") or "").lower()
        if not self.my_id:
            raise LichessError("the account answer has no id")
        log.info("connected as a bot account; waiting for challenges")
        backoff = BACKOFF_START_S
        try:
            while not self._finished():
                try:
                    stream = self.client.event_stream()
                except HttpError as exc:
                    if exc.status in (401, 403):
                        raise LichessError("Lichess refused the token (HTTP %d); check its scope and that it is valid" % exc.status) from None
                    log.warning("event stream refused: %s", exc)
                    self._pause(backoff)
                    backoff = min(backoff * 2, BACKOFF_MAX_S)
                    continue
                except StreamDropped as exc:
                    log.warning("event stream could not be opened: %s", exc)
                    self._pause(backoff)
                    backoff = min(backoff * 2, BACKOFF_MAX_S)
                    continue
                with self._lock:
                    self._event_stream = stream
                opened = self._clock()
                if self._stopping and not self._games and not self._reserved:
                    stream.close()
                try:
                    for event in stream:
                        self._on_event(event)
                        if self._finished():
                            break
                except StreamDropped as exc:
                    if not self._finished():
                        log.warning("event stream dropped (%s); reconnecting", exc)
                finally:
                    stream.close()
                    with self._lock:
                        self._event_stream = None
                if self._finished():
                    break
                # Only a stream that stayed up a while earns a fresh start: two bridges on one
                # token close each other's stream and would otherwise reconnect every second.
                backoff = BACKOFF_START_S if self._clock() - opened >= STABLE_STREAM_S else min(backoff * 2, BACKOFF_MAX_S)
                self._pause(backoff)
        finally:
            self._join_games()

    def _finished(self) -> bool:
        with self._lock:
            self._purge_reservations()
            return self._forced or (self._stopping and not self._games and not self._reserved)

    def _pause(self, seconds: float) -> None:
        end = self._clock() + seconds
        while not self._finished() and self._clock() < end:
            self._sleep(min(0.5, max(0.0, end - self._clock())))

    def _join_games(self) -> None:
        with self._lock:
            threads = [g.thread for g in self._games.values() if g.thread]
        for thread in threads:
            thread.join(timeout=30)

    # -- events --------------------------------------------------------------------------
    def _on_event(self, event: dict) -> None:
        kind = event.get("type")
        if kind == "challenge":
            self._on_challenge(event.get("challenge") or {})
        elif kind == "gameStart":
            game = event.get("game") or {}
            game_id = game.get("gameId") or game.get("id")
            if game_id:
                self._start_game(str(game_id))
        # gameFinish, challengeCanceled, challengeDeclined: nothing to do

    def _on_challenge(self, challenge: dict) -> None:
        cid = str(challenge.get("id") or "")
        if not cid:
            return
        with self._lock:
            self._purge_reservations()
            busy = len(self._games) + len(self._reserved)
            verdict = self.policy.decide(challenge, self.my_id, busy, self._stopping)
            if verdict == ACCEPT:
                self._reserved[cid] = self._clock()  # reserved before the request, so a second challenge sees it
        if verdict == IGNORE:
            return
        try:
            if verdict == ACCEPT:
                log.info("accepting challenge %s", cid)
                self.client.accept(cid)
            else:
                log.info("declining challenge %s (%s)", cid, verdict)
                self.client.decline(cid, verdict)
        except (HttpError, StreamDropped) as exc:
            log.warning("challenge %s: %s", cid, exc)
            if verdict == ACCEPT:
                with self._lock:
                    self._reserved.pop(cid, None)

    def _start_game(self, game_id: str) -> None:
        with self._lock:
            self._reserved.pop(game_id, None)
            if game_id in self._games:
                return  # the event stream replayed a game we already play
            game = _Game(game_id)
            game.thread = threading.Thread(target=self._play, args=(game,), name=f"game-{game_id}", daemon=True)
            self._games[game_id] = game
        game.thread.start()

    # -- one game ------------------------------------------------------------------------
    def _play(self, game: _Game) -> None:
        runner = _GameRunner(self, game)
        try:
            runner.run()
        except Exception as exc:  # a bug must not leave a game unplayed silently
            log.error("game %s: unexpected %s; resigning", game.game_id, type(exc).__name__)
            runner.resign("internal error")
        finally:
            if game.engine is not None:
                game.engine.stop()
            with self._lock:
                self._games.pop(game.game_id, None)
                self.games_played += 1
                self._check_idle()
            log.info("game %s over", game.game_id)


class _GameRunner:
    def __init__(self, bot: Bot, game: _Game) -> None:
        self.bot, self.game = bot, game
        self.client = bot.client
        self.color: bool | None = None
        self.sent: dict[int, str] = {}  # ply -> the engine's move for it (computed once, never searched twice)
        self.delivered: set[int] = set()  # plies whose move Lichess has answered
        self.draw_declined_at = -1
        self.resigned = False
        self.over = False

    def resign(self, why: str) -> None:
        if self.resigned or self.over:
            return
        self.resigned = True
        log.error("game %s: resigning (%s)", self.game.game_id, why)
        try:
            self.client.resign(self.game.game_id)
        except (HttpError, StreamDropped) as exc:
            log.error("game %s: the resignation failed: %s", self.game.game_id, exc)

    def run(self) -> None:
        backoff = BACKOFF_START_S
        while not self.over and not self.resigned:
            if self.bot._forced:
                self.resign("shutdown requested twice")
                return
            try:
                stream = self.client.game_stream(self.game.game_id)
            except HttpError as exc:
                if exc.status == 404:
                    log.warning("game %s not found; leaving it", self.game.game_id)
                    return
                log.warning("game %s: stream refused: %s", self.game.game_id, exc)
                self.bot._sleep(backoff)
                backoff = min(backoff * 2, BACKOFF_MAX_S)
                continue
            except StreamDropped as exc:
                log.warning("game %s: %s", self.game.game_id, exc)
                self.bot._sleep(backoff)
                backoff = min(backoff * 2, BACKOFF_MAX_S)
                continue
            self.game.stream = stream
            opened = self.bot._clock()
            try:
                for event in stream:
                    self.on_event(event)
                    if self.over or self.resigned:
                        break
            except StreamDropped as exc:
                if not self.bot._forced:
                    log.warning("game %s: stream dropped (%s); reconnecting", self.game.game_id, exc)
            finally:
                stream.close()
            if self.over or self.resigned or self.bot._forced:
                break
            backoff = BACKOFF_START_S if self.bot._clock() - opened >= STABLE_STREAM_S else min(backoff * 2, BACKOFF_MAX_S)
            self.bot._sleep(backoff)
        if self.bot._forced and not self.over and not self.resigned:
            self.resign("shutdown requested twice")

    def on_event(self, event: dict) -> None:
        kind = event.get("type")
        if kind == "gameFull":
            variant = (event.get("variant") or {}).get("key")
            if variant != "standard" or event.get("initialFen") not in START_FENS:
                self.resign("not a standard game from the start position")
                return
            me = self.bot.my_id
            if str((event.get("white") or {}).get("id") or "").lower() == me:
                self.color = chess.WHITE
            elif str((event.get("black") or {}).get("id") or "").lower() == me:
                self.color = chess.BLACK
            else:
                self.resign("this account is neither player")
                return
            if self.game.engine is None:
                engine = self.bot.engine_factory()
                try:
                    engine.start()
                except EngineError as exc:
                    log.error("game %s: engine failed to start: %s", self.game.game_id, exc)
                    self.resign("engine did not start")
                    return
                self.game.engine = engine
                if self.bot._forced:  # a second Ctrl+C arrived while the engine started
                    self.resign("shutdown requested twice")
                    return
            self.on_state(event.get("state") or {})
        elif kind == "gameState":
            self.on_state(event)
        # chatLine, opponentGone: ignored; the bot never chats

    def on_state(self, state: dict) -> None:
        status = state.get("status", "started")
        if status not in ("created", "started"):
            self.over = True
            log.info("game %s ended: %s", self.game.game_id, status)
            return
        if self.color is None:
            return
        board = chess.Board()
        canonical: list[str] = []
        for text in str(state.get("moves") or "").split():
            try:
                move = board.parse_uci(text)  # also reads castling written king-to-rook
            except ValueError:
                self.resign("the game contains a move that is not legal")
                return
            canonical.append(move.uci())
            board.push(move)
        ply = len(canonical)
        opp_offer = state.get("bdraw" if self.color == chess.WHITE else "wdraw")
        if opp_offer and self.draw_declined_at != ply:
            self.draw_declined_at = ply
            try:
                self.client.decline_draw(self.game.game_id)
            except (HttpError, StreamDropped) as exc:
                log.warning("game %s: could not decline the draw offer: %s", self.game.game_id, exc)
        if board.turn != self.color or board.is_game_over():
            return
        if self.bot._forced:
            self.resign("shutdown requested twice")
            return
        if ply in self.sent:  # already searched: only an undelivered move is sent again, never searched again
            if ply not in self.delivered:
                self.deliver(ply, self.sent[ply])
            return
        engine = self.game.engine
        try:
            text = engine.best_move(
                canonical,
                int(state.get("wtime", 0) or 0), int(state.get("btime", 0) or 0),
                int(state.get("winc", 0) or 0), int(state.get("binc", 0) or 0),
            )
        except EngineError as exc:
            if self.bot._forced:
                self.resign("shutdown requested twice")
            else:
                log.error("game %s: engine failure: %s", self.game.game_id, exc)
                self.resign("engine failure")
            return
        try:
            move = board.parse_uci(text)
        except ValueError:
            move = None
        if move is None or move not in board.legal_moves:
            log.error("game %s: the engine returned %r, which is not a legal move", self.game.game_id, text[:12])
            self.resign("engine returned no legal move")
            return
        self.sent[ply] = text
        self.deliver(ply, text)

    def deliver(self, ply: int, text: str) -> None:
        """Send the engine's move until Lichess answers it (success, or a refusal that retrying
        cannot fix). Network trouble, 5xx and 429 are retried with a growing pause."""
        bot = self.bot
        delay, deadline = 0.2, bot._clock() + DELIVER_BUDGET_S
        while not bot._forced:
            try:
                self.client.move(self.game.game_id, text)
                self.delivered.add(ply)
                return
            except HttpError as exc:
                if exc.status < 500 and exc.status != 429:
                    log.warning("game %s: move %s refused: %s", self.game.game_id, text, exc)
                    self.delivered.add(ply)  # a refusal is final (the game is probably over)
                    return
                log.warning("game %s: sending the move failed: %s", self.game.game_id, exc)
            except StreamDropped as exc:
                log.warning("game %s: sending the move failed: %s", self.game.game_id, exc)
            if bot._clock() >= deadline:
                log.error("game %s: the move could not be delivered; it is sent again with the next update", self.game.game_id)
                return
            bot._sleep(delay)
            delay = min(delay * 2, 2.0)
