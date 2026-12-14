"""Game session logic for the play interface. No HTTP in this module.

``PlayService`` is the referee. It owns one game at a time, checks every move
with python-chess, asks the opponent (a ``Player``) for its reply on a worker
thread, and describes the position to the browser together with every legal
move so the browser needs no chess rules of its own.

The opponents live here too: the built-in movers that make the interface usable
before the engine exists, and ``resolve_presets``, which turns ``--player`` values
into presets (arena specs go through ``chessbot.arena.build_player``, imported
lazily; a spec that cannot be resolved is an error, never a silent substitute).

Every change bumps ``version``; ``wait_for_change`` lets the HTTP layer
long-poll on it. All mutation happens under one lock; the opponent is called
outside that lock so the service stays responsive while it thinks.

A call into the opponent cannot be interrupted from Python, so a call that
takes too long (``opponent_timeout``), or that a take back, resignation or new
game has made pointless, is abandoned rather than killed: the game stops or
moves on, and the preset gets a copy of the player with a fresh lock, so the
forgotten call cannot delay the next reply (see ``Preset.forget_running_call``).
"""

from __future__ import annotations

import copy
import json
import os
import random
import sys
import threading
import time
import traceback
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path

import chess
import chess.pgn

from chessbot.player import Player

GAMES_FILE = "games.pgn"
CURRENT_FILE = "current.json"
EVENT = "chessbot play interface"


# ---------------------------------------------------------------- opponents
PIECE_VALUES = {
    chess.PAWN: 100,
    chess.KNIGHT: 320,
    chess.BISHOP: 330,
    chess.ROOK: 500,
    chess.QUEEN: 900,
    chess.KING: 0,
}


class PresetError(ValueError):
    """A player spec could not be turned into a working opponent."""


def _material(board: chess.Board, color: chess.Color) -> int:
    total = 0
    for piece_type, value in PIECE_VALUES.items():
        total += value * len(board.pieces(piece_type, color))
        total -= value * len(board.pieces(piece_type, not color))
    return total


class _SeededPlayer:
    name: str

    def __init__(self, seed: int | None, name: str) -> None:
        self.name = name
        self._seed = seed
        self._rng = random.Random(seed)

    def new_game(self) -> None:
        self._rng = random.Random(self._seed)


class BuiltinRandom(_SeededPlayer):
    """Plays a uniformly random legal move."""

    def __init__(self, seed: int | None = None, name: str = "builtin:random") -> None:
        super().__init__(seed, name)

    def choose_move(self, board: chess.Board) -> chess.Move:
        return self._rng.choice(list(board.legal_moves))


class BuiltinGreedy(_SeededPlayer):
    """Takes the most valuable capture it can see; otherwise moves at random."""

    def __init__(self, seed: int | None = None, name: str = "builtin:greedy") -> None:
        super().__init__(seed, name)

    def choose_move(self, board: chess.Board) -> chess.Move:
        best_score = None
        best: list[chess.Move] = []
        for move in board.legal_moves:
            gain = 0
            if board.is_capture(move):
                victim = board.piece_at(move.to_square)
                gain = PIECE_VALUES[victim.piece_type] if victim else PIECE_VALUES[chess.PAWN]
            if move.promotion:
                gain += PIECE_VALUES[move.promotion] - PIECE_VALUES[chess.PAWN]
            if best_score is None or gain > best_score:
                best_score, best = gain, [move]
            elif gain == best_score:
                best.append(move)
        return self._rng.choice(best)


class BuiltinLookahead(_SeededPlayer):
    """Two-ply material search: takes mate in one, avoids hanging pieces."""

    def __init__(self, seed: int | None = None, name: str = "builtin:lookahead") -> None:
        super().__init__(seed, name)

    def choose_move(self, board: chess.Board) -> chess.Move:
        me = board.turn
        board = board.copy()
        best_score = None
        best: list[chess.Move] = []
        for move in list(board.legal_moves):
            board.push(move)
            if board.is_checkmate():
                score = 100_000
            elif board.is_game_over(claim_draw=True):
                score = 0
            else:
                worst = None  # the opponent picks the reply that is best for them
                for reply in list(board.legal_moves):
                    board.push(reply)
                    value = -100_000 if board.is_checkmate() else _material(board, me)
                    board.pop()
                    if worst is None or value < worst:
                        worst = value
                score = worst if worst is not None else 0
            board.pop()
            if best_score is None or score > best_score:
                best_score, best = score, [move]
            elif score == best_score:
                best.append(move)
        return self._rng.choice(best)


class Delayed:
    """Wraps a player so it takes at least ``seconds`` to answer (for a realistic feel and for testing premoves)."""

    def __init__(self, inner: Player, seconds: float) -> None:
        self.inner = inner
        self.seconds = seconds
        self.name = inner.name

    def new_game(self) -> None:
        self.inner.new_game()

    def choose_move(self, board: chess.Board) -> chess.Move:
        started = time.monotonic()
        move = self.inner.choose_move(board)
        remaining = self.seconds - (time.monotonic() - started)
        if remaining > 0:
            time.sleep(remaining)
        return move


BUILTINS = {
    "random": (BuiltinRandom, "Builtin: random mover"),
    "greedy": (BuiltinGreedy, "Builtin: captures when it can"),
    "lookahead": (BuiltinLookahead, "Builtin: two-ply lookahead"),
}


@dataclass
class Preset:
    """One selectable opponent. ``lock`` serialises calls into the player."""

    id: str
    label: str
    spec: str
    player: Player
    lock: threading.Lock = field(default_factory=threading.Lock)

    def __post_init__(self) -> None:
        # An idle copy taken now, before any game uses the player. Replacements are made
        # from it, never from a player that may be in the middle of a search (copying
        # that fails or gives a torn copy once its tables are large).
        self.template: Player | None
        try:
            self.template = copy.deepcopy(self.player)
        except Exception:
            self.template = None

    def forget_running_call(self) -> None:
        """Stop a call that will never be waited for from blocking later ones.

        The call itself keeps running on its thread. New calls get a fresh copy of
        the idle template and a new lock, so they do not share a search with it. A
        player that could not be copied keeps its lock instead (two searches must
        never run in one player): the next game then waits for the old call, and the
        watchdog reports it if that takes too long.
        """
        if self.template is None:
            return
        try:
            player = copy.deepcopy(self.template)
        except Exception:
            return
        self.player = player
        self.lock = threading.Lock()

    def public(self) -> dict:
        return {"id": self.id, "label": self.label, "spec": self.spec}


def _resolve_arena_spec(spec: str) -> Player:
    try:
        from chessbot.arena import build_player  # lazy: the arena may not be merged yet
    except ImportError as exc:
        raise PresetError(
            f"cannot resolve player spec {spec!r}: chessbot.arena is not available ({exc}). "
            "Use --player builtin until the arena and engine are merged."
        ) from exc
    try:
        player = build_player(spec)
    except Exception as exc:  # SpecError, or anything an engine constructor raises
        raise PresetError(f"cannot build player {spec!r}: {exc}") from exc
    if not callable(getattr(player, "choose_move", None)):
        raise PresetError(f"player spec {spec!r} did not produce a Player")
    return player


def resolve_presets(specs: list[str], think_delay: float | None = None) -> list[Preset]:
    """Turn ``--player`` values into presets. Raises ``PresetError`` on any failure.

    ``think_delay`` makes every opponent take at least that many seconds per move.
    By default the built-in opponents wait half a second, so the page behaves like
    it does with a real engine; arena players are not delayed.
    """
    presets: list[Preset] = []
    seen: set[str] = set()

    def add(preset: Preset) -> None:
        if preset.id not in seen:
            seen.add(preset.id)
            presets.append(preset)

    if not specs:
        raise PresetError("no opponent given; use --player builtin or --player <spec>")
    for spec in (s.strip() for s in specs):
        if spec == "builtin":
            for key, (cls, label) in BUILTINS.items():
                add(Preset(f"builtin:{key}", label, f"builtin:{key}", _delayed(cls(), think_delay, 0.5)))
        elif spec.startswith("builtin:"):
            key = spec.split(":", 1)[1]
            if key not in BUILTINS:
                raise PresetError(f"unknown builtin opponent {spec!r}; choose from {', '.join(BUILTINS)}")
            cls, label = BUILTINS[key]
            add(Preset(spec, label, spec, _delayed(cls(), think_delay, 0.5)))
        else:
            add(Preset(spec, spec, spec, _delayed(_resolve_arena_spec(spec), think_delay, 0.0)))
    return presets


def _delayed(player: Player, requested: float | None, default: float) -> Player:
    seconds = default if requested is None else requested
    return Delayed(player, seconds) if seconds > 0 else player


# ------------------------------------------------------------------- game


def _outcome(board: chess.Board) -> chess.Outcome | None:
    """The game's result if it has actually ended; never because a draw *could* be claimed.

    Same endings as the arena: checkmate, stalemate, insufficient material, fivefold
    and seventy-five-move automatically, plus a position that has really occurred
    three times and a halfmove clock that has really reached 100.
    """
    outcome = board.outcome()
    if outcome is not None:
        return outcome
    if board.is_repetition(3):
        return chess.Outcome(chess.Termination.THREEFOLD_REPETITION, None)
    if board.halfmove_clock >= 100:
        return chess.Outcome(chess.Termination.FIFTY_MOVES, None)
    return None


class PlayError(Exception):
    """A request the referee refuses. ``code`` is machine readable, ``status`` the HTTP status."""

    def __init__(self, code: str, message: str, status: int = 400) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status


def color_name(color: chess.Color) -> str:
    return "white" if color == chess.WHITE else "black"


@dataclass
class _Game:
    id: str
    preset: Preset
    human: chess.Color
    board: chess.Board = field(default_factory=chess.Board)
    sans: list[str] = field(default_factory=list)
    positions: list[str] = field(default_factory=lambda: [chess.STARTING_FEN])
    resigned: bool = False
    abandoned: bool = False  # replaced by a new game before it ended
    error: str | None = None
    saved: bool = False
    thinking: bool = False
    epoch: int = 0  # bumped whenever a running think must be forgotten
    premove: chess.Move | None = None
    event_seq: int = 0
    event: dict | None = None
    player_started: bool = False
    date: str = ""

    def push(self, move: chess.Move) -> None:
        self.sans.append(self.board.san(move))
        self.board.push(move)
        self.positions.append(self.board.fen())

    def pop(self) -> chess.Move:
        move = self.board.pop()
        self.sans.pop()
        self.positions.pop()
        return move


def _squares_map(moves) -> tuple[dict[str, list[str]], list[str]]:
    targets: dict[str, set[str]] = {}
    promotions: set[str] = set()
    for move in moves:
        origin = chess.square_name(move.from_square)
        dest = chess.square_name(move.to_square)
        targets.setdefault(origin, set()).add(dest)
        if move.promotion:
            promotions.add(origin + dest)
    return {k: sorted(v) for k, v in sorted(targets.items())}, sorted(promotions)


class PlayService:
    def __init__(
        self,
        presets: list[Preset],
        games_dir: Path | str | None = None,
        rng: random.Random | None = None,
        opponent_timeout: float | None = 60.0,
    ) -> None:
        if not presets:
            raise ValueError("PlayService needs at least one preset")
        self.presets = {p.id: p for p in presets}
        for preset in presets:
            if preset.template is None:
                print(
                    f"warning: opponent {preset.label!r} cannot be copied; after a timeout or take back "
                    "its next game waits for the abandoned search to finish.",
                    file=sys.stderr,
                )
        self.default_preset = presets[0].id
        self.games_dir = Path(games_dir) if games_dir is not None else None
        self._rng = rng or random.Random()
        self.opponent_timeout = opponent_timeout if opponent_timeout and opponent_timeout > 0 else None
        self._lock = threading.RLock()
        self._cond = threading.Condition(self._lock)
        self._version = 1
        self._server_id = f"{random.getrandbits(48):012x}"  # lets the browser notice a restart
        self._game: _Game | None = None
        self._game_counter = 0
        self._workers: list[threading.Thread] = []
        self._restore()

    # ------------------------------------------------------------------ queries

    def config(self) -> dict:
        return {
            "presets": [p.public() for p in self.presets.values()],
            "default_preset": self.default_preset,
            "colors": ["white", "black", "random"],
        }

    def state(self) -> dict:
        with self._lock:
            return self._snapshot()

    def wait_for_change(self, since: int, timeout: float) -> dict:
        """Block until the version exceeds ``since`` (or ``timeout``), then return the state."""
        with self._cond:
            self._cond.wait_for(lambda: self._version > since, timeout=timeout)
            return self._snapshot()

    def wait_idle(self, timeout: float = 10.0) -> bool:
        """Test helper: wait until the opponent is not thinking."""
        with self._cond:
            return self._cond.wait_for(lambda: not (self._game and self._game.thinking), timeout=timeout)

    def score(self, preset_id: str) -> dict:
        preset = self._preset(preset_id)
        wins = draws = losses = 0
        path = self._pgn_path()
        if path is not None and path.exists():
            with path.open(encoding="utf-8") as handle:
                while True:
                    headers = chess.pgn.read_headers(handle)
                    if headers is None:
                        break
                    if headers.get("Opponent") != preset.spec:
                        continue
                    result = headers.get("Result")
                    human_white = headers.get("HumanColor") == "white"
                    if result == "1/2-1/2":
                        draws += 1
                    elif result in ("1-0", "0-1"):
                        human_won = (result == "1-0") == human_white
                        wins += human_won
                        losses += not human_won
        return {
            "preset": preset.id,
            "label": preset.label,
            "wins": wins,
            "draws": draws,
            "losses": losses,
            "games": wins + draws + losses,
        }

    # ----------------------------------------------------------------- commands

    def new_game(self, color: str = "random", preset_id: str | None = None) -> dict:
        preset = self._preset(preset_id or self.default_preset)
        if color not in ("white", "black", "random"):
            raise PlayError("bad_request", f"color must be white, black or random, not {color!r}")
        if color == "random":
            color = self._rng.choice(["white", "black"])
        with self._lock:
            if self._game is not None:
                self._leave(self._game)
            self._game_counter += 1
            game = _Game(
                id=f"g{self._game_counter}-{self._rng.getrandbits(32):08x}",
                preset=preset,
                human=chess.WHITE if color == "white" else chess.BLACK,
                date=datetime.now(timezone.utc).strftime("%Y.%m.%d"),
            )
            self._game = game
            self._after_change(game)
            return self._snapshot()

    def move(self, uci: str, ply: int | None = None) -> dict:
        with self._lock:
            game = self._require_game()
            self._require_live(game)
            if game.thinking or game.board.turn != game.human:
                raise PlayError("not_your_turn", "It is not your turn.", 409)
            self._check_ply(game, ply)
            move = self._parse_move(uci)
            legal, promotions = _squares_map(game.board.legal_moves)
            if move.promotion is None and (uci[:4] in promotions):
                raise PlayError("promotion_required", "Choose a piece to promote to.")
            if move not in game.board.legal_moves:
                raise PlayError("illegal_move", f"{uci} is not a legal move here.", 422)
            game.premove = None
            game.push(move)
            self._after_change(game)
            return self._snapshot()

    def premove(self, uci: str | None, ply: int | None = None) -> dict:
        with self._lock:
            game = self._require_game()
            self._require_live(game)
            if uci is None:
                game.premove = None
                self._bump(game)
                return self._snapshot()
            if not game.thinking:
                raise PlayError("not_premove_time", "The position changed; it is your move now.", 409)
            self._check_ply(game, ply)
            move = self._parse_move(uci)
            targets, promotions = _squares_map(self._pseudo_moves(game))
            if move.promotion is None and uci[:4] in promotions:
                move = chess.Move(move.from_square, move.to_square, chess.QUEEN)  # premoves promote to a queen
            if move.to_square not in {chess.parse_square(s) for s in targets.get(uci[:2], [])}:
                raise PlayError("illegal_premove", f"{uci} cannot be premoved.", 422)
            game.premove = move
            self._bump(game)
            return self._snapshot()

    def takeback(self) -> dict:
        with self._lock:
            game = self._require_game()
            if game.resigned or (_outcome(game.board) is not None):
                raise PlayError("game_over", "The game is over; start a rematch instead.", 409)
            human_plies = len(game.board.move_stack) - (0 if game.human == chess.WHITE else 1)
            if human_plies < 1:
                raise PlayError("nothing_to_take_back", "You have not moved yet.", 409)
            self._forget_think(game)  # discards a reply that is being computed
            game.premove = None
            game.error = None
            while True:
                game.pop()
                if game.board.turn == game.human:  # the popped ply was ours
                    break
            self._after_change(game)
            return self._snapshot()

    def resign(self) -> dict:
        with self._lock:
            game = self._require_game()
            self._require_live(game)
            self._forget_think(game)
            game.premove = None
            game.resigned = True
            self._finish(game)
            self._after_change(game)
            return self._snapshot()

    # ---------------------------------------------------------------- internals

    def _forget_think(self, game: _Game) -> None:
        """Discard the reply being computed, and free the opponent from that call."""
        game.epoch += 1
        if game.thinking:
            game.thinking = False
            game.preset.forget_running_call()
            game.player_started = False  # a fresh copy needs its new_game()

    def _leave(self, game: _Game) -> None:
        """The player starts another game: an unfinished one in which they moved is a loss."""
        self._forget_think(game)
        if not self._is_over(game):
            game.abandoned = True
            self._finish(game)

    @staticmethod
    def _human_moved(game: _Game) -> bool:
        return len(game.board.move_stack) - (0 if game.human == chess.WHITE else 1) >= 1

    def _preset(self, preset_id: str) -> Preset:
        preset = self.presets.get(preset_id)
        if preset is None:
            raise PlayError("unknown_preset", f"unknown opponent preset {preset_id!r}")
        return preset

    def _require_game(self) -> _Game:
        if self._game is None:
            raise PlayError("no_game", "There is no game in progress.", 409)
        return self._game

    def _require_live(self, game: _Game) -> None:
        if self._is_over(game):
            raise PlayError("game_over", "The game is over.", 409)

    def _check_ply(self, game: _Game, ply: int | None) -> None:
        if ply is not None and ply != len(game.board.move_stack):
            raise PlayError("stale_position", "The position changed; please try again.", 409)

    @staticmethod
    def _parse_move(uci) -> chess.Move:
        if not isinstance(uci, str) or not (4 <= len(uci) <= 5):
            raise PlayError("bad_request", "move must be a UCI string such as e2e4 or e7e8q")
        try:
            return chess.Move.from_uci(uci)
        except ValueError:
            raise PlayError("bad_request", f"{uci!r} is not a valid move") from None

    @staticmethod
    def _pseudo_moves(game: _Game) -> list[chess.Move]:
        """Moves the human could premove: what each piece can do by geometry alone.

        Blockers and checks are ignored on purpose (the position will have changed
        by the time the premove is played), so a rook may premove through its own
        pawn, a piece may premove onto a square its own piece holds (a recapture),
        and a pawn may premove a capture onto an empty square. Real legality is
        checked when the premove is played.
        """
        board = game.board
        color = game.human
        moves: list[chess.Move] = []
        for square, piece in board.piece_map().items():
            if piece.color != color:
                continue
            dests: set[int] = set()
            if piece.piece_type == chess.PAWN:
                step = 1 if color == chess.WHITE else -1
                rank = chess.square_rank(square)
                file = chess.square_file(square)
                dests.add(chess.square(file, rank + step))
                if rank == (1 if color == chess.WHITE else 6):
                    dests.add(chess.square(file, rank + 2 * step))
                for side in (-1, 1):
                    if 0 <= file + side < 8:
                        dests.add(chess.square(file + side, rank + step))
            else:
                lone = chess.Board(None)  # empty board: sliders are not blocked by anything
                lone.set_piece_at(square, piece)
                dests.update(lone.attacks(square))
                if piece.piece_type == chess.KING:
                    home = chess.E1 if color == chess.WHITE else chess.E8
                    if square == home:
                        if board.has_kingside_castling_rights(color):
                            dests.add(home + 2)
                        if board.has_queenside_castling_rights(color):
                            dests.add(home - 2)
            promo_rank = 7 if color == chess.WHITE else 0
            for dest in sorted(dests):
                if piece.piece_type == chess.PAWN and chess.square_rank(dest) == promo_rank:
                    moves.append(chess.Move(square, dest, chess.QUEEN))
                else:
                    moves.append(chess.Move(square, dest))
        return moves

    @staticmethod
    def _is_over(game: _Game) -> bool:
        return game.resigned or game.abandoned or game.error is not None or _outcome(game.board) is not None

    def _bump(self, game: _Game | None = None) -> None:
        self._version += 1
        self._persist()
        self._cond.notify_all()

    def _after_change(self, game: _Game) -> None:
        """Called after the position changed: finish the game or start the opponent."""
        if _outcome(game.board) is not None:
            self._finish(game)
        elif not self._is_over(game) and game.board.turn != game.human and not game.thinking:
            self._start_thinking(game)
        self._bump(game)

    def _start_thinking(self, game: _Game) -> None:
        game.thinking = True
        game.epoch += 1
        epoch = game.epoch
        board = game.board.copy()
        preset = game.preset
        call = (preset.lock, preset.player)  # what this call uses, even if the preset is later replaced
        timer = None
        if self.opponent_timeout is not None:
            timer = threading.Timer(self.opponent_timeout, self._timed_out, args=(game, epoch))
            timer.daemon = True
            timer.start()
        thread = threading.Thread(target=self._think, args=(game, epoch, board, call, timer), daemon=True, name="opponent")
        self._workers = [t for t in self._workers if t.is_alive()] + [thread]
        thread.start()

    def _current(self, game: _Game, epoch: int) -> bool:
        return self._game is game and game.epoch == epoch and game.thinking

    def _timed_out(self, game: _Game, epoch: int) -> None:
        """The opponent has not answered in time: stop the game like an opponent error."""
        with self._lock:
            if not self._current(game, epoch):
                return
            game.thinking = False
            game.epoch += 1
            game.preset.forget_running_call()
            game.player_started = False
            game.premove = None
            seconds = f"{self.opponent_timeout:g}"
            game.error = f"The opponent ({game.preset.label}) did not answer within {seconds} seconds."
            self._bump(game)

    def _think(self, game: _Game, epoch: int, board: chess.Board, call, timer) -> None:
        preset = game.preset
        lock, player = call
        move = None
        failure = None
        try:
            with lock:
                with self._lock:
                    if not self._current(game, epoch):
                        return  # forgotten while waiting for the player
                    start = not game.player_started
                    game.player_started = True
                if start:
                    player.new_game()
                move = player.choose_move(board)
        except Exception as exc:  # the opponent is untrusted code
            traceback.print_exc(file=sys.stderr)
            failure = f"The opponent ({preset.label}) crashed: {type(exc).__name__}: {exc}."
        if timer is not None:
            timer.cancel()
        with self._lock:
            if not self._current(game, epoch):
                return
            game.thinking = False
            if failure is None and not (isinstance(move, chess.Move) and game.board.is_legal(move)):
                failure = f"The opponent ({preset.label}) returned an illegal move: {move!r}."
            if failure is not None:
                game.error = failure
                game.premove = None
                self._bump(game)
                return
            game.push(move)
            if _outcome(game.board) is None and game.premove is not None:
                premove, game.premove = game.premove, None
                if game.board.is_legal(premove):
                    game.push(premove)
                    self._event(game, "premove_played", premove)
                else:
                    self._event(game, "premove_discarded", premove)
            game.premove = None
            self._after_change(game)

    @staticmethod
    def _event(game: _Game, kind: str, move: chess.Move) -> None:
        game.event_seq += 1
        game.event = {"seq": game.event_seq, "kind": kind, "uci": move.uci()}

    # ------------------------------------------------------------ result + files

    def _result(self, game: _Game) -> tuple[str, str, str]:
        """Return (result, reason, text) for a finished game."""
        opponent = game.preset.label
        if (game.resigned or game.abandoned) and not self._human_moved(game):
            return "*", "abandoned", "Game abandoned before your first move. It was not scored."
        if game.abandoned:
            return ("0-1" if game.human == chess.WHITE else "1-0", "abandoned", f"Game abandoned. It counts as a loss against {opponent}.")
        if game.resigned:
            return ("0-1" if game.human == chess.WHITE else "1-0", "resignation", f"You resigned. {opponent} wins.")
        outcome = _outcome(game.board)
        assert outcome is not None
        term = outcome.termination
        if outcome.winner is not None:
            who = "You win" if outcome.winner == game.human else f"{opponent} wins"
            return outcome.result(), "checkmate", f"Checkmate. {who}."
        reasons = {
            chess.Termination.STALEMATE: ("stalemate", "Draw by stalemate: the side to move has no legal move but is not in check."),
            chess.Termination.INSUFFICIENT_MATERIAL: ("insufficient_material", "Draw: neither side has enough material to checkmate."),
            chess.Termination.THREEFOLD_REPETITION: ("repetition", "Draw by repetition: the same position occurred three times."),
            chess.Termination.FIVEFOLD_REPETITION: ("repetition", "Draw by repetition: the same position occurred five times."),
            chess.Termination.FIFTY_MOVES: ("fifty_move_rule", "Draw by the fifty-move rule: fifty moves without a capture or pawn move."),
            chess.Termination.SEVENTYFIVE_MOVES: ("fifty_move_rule", "Draw by the seventy-five-move rule."),
        }
        reason, text = reasons.get(term, ("draw", "Draw."))
        return "1/2-1/2", reason, text

    def _pgn_text(self, game: _Game) -> str:
        pgn = chess.pgn.Game.from_board(game.board)
        names = ("You", game.preset.spec) if game.human == chess.WHITE else (game.preset.spec, "You")
        pgn.headers["Event"] = EVENT
        pgn.headers["Site"] = "localhost"
        pgn.headers["Date"] = game.date
        pgn.headers["Round"] = "-"
        pgn.headers["White"], pgn.headers["Black"] = names
        pgn.headers["Opponent"] = game.preset.spec
        pgn.headers["HumanColor"] = color_name(game.human)
        if self._is_over(game) and game.error is None:
            result, reason, _ = self._result(game)
            pgn.headers["Result"] = result
            pgn.headers["Termination"] = reason
        else:
            pgn.headers["Result"] = "*"
        exporter = chess.pgn.StringExporter(headers=True, variations=False, comments=False)
        return pgn.accept(exporter)

    def _pgn_path(self) -> Path | None:
        return self.games_dir / GAMES_FILE if self.games_dir is not None else None

    def _finish(self, game: _Game) -> None:
        """Append a finished game to ``games/games.pgn`` exactly once."""
        if game.saved or game.error is not None:
            return
        game.saved = True
        if (game.resigned or game.abandoned) and not self._human_moved(game):
            return  # abandoned before making a move: not saved, not scored
        path = self._pgn_path()
        if path is None:
            return
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            with path.open("a", encoding="utf-8") as handle:
                handle.write(self._pgn_text(game) + "\n\n")
        except OSError as exc:
            game.saved = False
            print(f"warning: could not save the game: {exc}", file=sys.stderr)

    def _persist(self) -> None:
        if self.games_dir is None or self._game is None:
            return
        game = self._game
        data = {
            "id": game.id,
            "preset": game.preset.id,
            "human": color_name(game.human),
            "moves": [m.uci() for m in game.board.move_stack],
            "resigned": game.resigned,
            "error": game.error,
            "saved": game.saved,
            "date": game.date,
        }
        try:
            self.games_dir.mkdir(parents=True, exist_ok=True)
            tmp = self.games_dir / (CURRENT_FILE + ".tmp")
            tmp.write_text(json.dumps(data), encoding="utf-8")
            os.replace(tmp, self.games_dir / CURRENT_FILE)
        except OSError as exc:
            print(f"warning: could not save the game in progress: {exc}", file=sys.stderr)

    def _restore(self) -> None:
        """Resume the game in progress after a server restart."""
        if self.games_dir is None:
            return
        path = self.games_dir / CURRENT_FILE
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            preset = self.presets[data["preset"]]
            game = _Game(
                id=str(data["id"]),
                preset=preset,
                human=chess.WHITE if data["human"] == "white" else chess.BLACK,
                resigned=bool(data.get("resigned")),
                error=data.get("error"),
                saved=bool(data.get("saved")),
                date=data.get("date", ""),
            )
            for uci in data["moves"]:
                game.push(chess.Move.from_uci(uci))
        except (OSError, ValueError, KeyError, TypeError, AssertionError):
            return  # no usable game in progress; start fresh
        self._game = game
        with self._lock:
            if not self._is_over(game) and game.board.turn != game.human:
                self._start_thinking(game)

    # --------------------------------------------------------------- snapshot

    def _snapshot(self) -> dict:
        game = self._game
        if game is None:
            return {"server": self._server_id, "version": self._version, "game": None}
        board = game.board
        over = self._is_over(game)
        human_turn = board.turn == game.human
        legal: dict = {}
        promotions: list = []
        premove_targets: dict = {}
        premove_promotions: list = []
        if not over and human_turn and not game.thinking:
            legal, promotions = _squares_map(board.legal_moves)
        elif not over and game.thinking:
            premove_targets, premove_promotions = _squares_map(self._pseudo_moves(game))
        if game.error is not None:
            status = {
                "over": True, "result": "*", "winner": None, "reason": "opponent_error",
                "text": game.error + " The game has stopped; you can take back your last move or start a new game.",
            }
        elif over:
            result, reason, text = self._result(game)
            winner = None
            if result in ("1-0", "0-1"):
                human_won = (result == "1-0") == (game.human == chess.WHITE)
                winner = "human" if human_won else "bot"
            status = {"over": True, "result": result, "winner": winner, "reason": reason, "text": text}
        else:
            status = {"over": False, "result": "*", "winner": None, "reason": None, "text": ""}
        king = board.king(board.turn)
        return {
            "server": self._server_id,
            "version": self._version,
            "game": {
                "id": game.id,
                "preset": game.preset.id,
                "opponent": game.preset.label,
                "human": color_name(game.human),
                "ply": len(board.move_stack),
                "fen": board.fen(),
                "turn": color_name(board.turn),
                "your_turn": human_turn and not over and not game.thinking,
                "thinking": game.thinking,
                "legal": legal,
                "promotions": promotions,
                "premove_targets": premove_targets,
                "premove_promotions": premove_promotions,
                "premove": game.premove.uci() if game.premove else None,
                "event": game.event,
                "last_move": board.move_stack[-1].uci() if board.move_stack else None,
                "check": chess.square_name(king) if board.is_check() and king is not None else None,
                "moves": [{"uci": m.uci(), "san": s} for m, s in zip(board.move_stack, game.sans)],
                "positions": list(game.positions),
                "status": status,
                "can_takeback": (not over or game.error is not None) and self._human_moved(game),
                "pgn": self._pgn_text(game),
            },
        }
