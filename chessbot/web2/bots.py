"""The bots of the second play interface: this repository's engines, driven with a
node budget that may change from move to move.

Each bot is a ``Player`` (``choose_move`` plays at the level's own budget,
``nodes``, as without a clock) with one more method, ``choose_move_nodes(board, nodes)``, which
the game service calls in a timed game with the budget the time manager
(``chessbot.web2.clock.node_budget``) worked out from the bot's clock, never more
than ``max_nodes`` (the level's cap on a clock; ``nodes`` unless set). The
engine itself is only ever given a node limit: never a clock, never a time.

* ``CoreBot``: the compiled core (``core/chessbot-core``) in a process of its
  own, with the options it is given (the launcher passes the shipped network and
  the baseline options).
* ``PythonBot``: the Python engine (``chessbot.engine.EnginePlayer``), with the
  evaluation it is given.

``speed`` is the ``EngineSpeed`` measured for that engine on this machine
(shared by every bot that runs the same engine); each move the bot plays is
reported to it.
"""

from __future__ import annotations

import time
import weakref

import chess
import chess.engine


def _quit(engine) -> None:
    try:
        engine.quit()
    except Exception:
        try:
            engine.close()
        except Exception:
            pass


class CoreBot:
    """The compiled core, ``nodes`` per move unless a timed game asks for fewer."""

    def __init__(self, binary: str, options: dict, nodes: int, name: str, speed=None,
                 max_nodes: int | None = None) -> None:
        if nodes < 1:
            raise ValueError("nodes must be at least 1")
        self.argv = [str(binary)]
        self.options = dict(options)
        self.nodes = int(nodes)
        self.max_nodes = int(max_nodes or nodes)  # the cap in a timed game
        self.name = name
        self.speed = speed
        self.last_nodes: int | None = None
        self._engine: chess.engine.SimpleEngine | None = None
        self._game = object()
        self._finalizer = None

    def __deepcopy__(self, memo):  # configuration only; never a live process
        return CoreBot(self.argv[0], self.options, self.nodes, self.name, self.speed, self.max_nodes)

    def _ensure(self) -> chess.engine.SimpleEngine:
        if self._engine is None:
            engine = chess.engine.SimpleEngine.popen_uci(self.argv, timeout=30)
            try:
                if self.options:
                    engine.configure(self.options)
                engine.ping()
            except BaseException:
                engine.close()
                raise
            self._engine = engine
            # A bot dropped without close() must not leave its engine process running.
            self._finalizer = weakref.finalize(self, _quit, engine)
        return self._engine

    def new_game(self) -> None:
        self._game = object()  # python-chess sends ucinewgame for a new game object

    def choose_move(self, board: chess.Board) -> chess.Move:
        return self.choose_move_nodes(board, self.nodes)

    def choose_move_nodes(self, board: chess.Board, nodes: int) -> chess.Move:
        nodes = max(1, min(int(nodes), self.max_nodes))
        engine = self._ensure()
        started = time.monotonic()
        try:
            result = engine.play(board, chess.engine.Limit(nodes=nodes), game=self._game, info=chess.engine.INFO_BASIC)
        except (chess.engine.EngineError, chess.engine.EngineTerminatedError):
            self.close()  # started again for the next move
            raise
        searched = int(result.info.get("nodes", nodes))
        self.last_nodes = searched
        if self.speed is not None:
            self.speed.observe(searched, (time.monotonic() - started) * 1000.0)
        return result.move

    def search_nodes(self, board: chess.Board, nodes: int) -> int:
        """Search ``board`` at ``nodes`` and report the nodes searched (for calibration)."""
        result = self._ensure().play(board, chess.engine.Limit(nodes=nodes), info=chess.engine.INFO_BASIC)
        return int(result.info.get("nodes", nodes))

    def close(self) -> None:
        if self._engine is not None:
            if getattr(self, "_finalizer", None) is not None:
                self._finalizer.detach()
            _quit(self._engine)
            self._engine = None


class PythonBot:
    """The Python engine, ``nodes`` per move unless a timed game asks for fewer."""

    def __init__(self, nodes: int, name: str, evaluate=None, speed=None, max_nodes: int | None = None) -> None:
        from chessbot.engine import EnginePlayer

        if nodes < 1:
            raise ValueError("nodes must be at least 1")
        self.nodes = int(nodes)
        self.max_nodes = int(max_nodes or nodes)  # the cap in a timed game
        self.name = name
        self.speed = speed
        self._evaluate = evaluate
        self._player = EnginePlayer(nodes=self.nodes, name=name, evaluate=evaluate)
        self.last_nodes: int | None = None

    def __deepcopy__(self, memo):
        return PythonBot(self.nodes, self.name, self._evaluate, self.speed, self.max_nodes)

    def new_game(self) -> None:
        self._player.new_game()

    def choose_move(self, board: chess.Board) -> chess.Move:
        return self.choose_move_nodes(board, self.nodes)

    def choose_move_nodes(self, board: chess.Board, nodes: int) -> chess.Move:
        self._player.nodes = max(1, min(int(nodes), self.max_nodes))
        started = time.monotonic()
        try:
            move = self._player.choose_move(board)
        finally:
            self._player.nodes = self.nodes
        self.last_nodes = self._player.last_nodes
        if self.speed is not None and self.last_nodes:
            self.speed.observe(self.last_nodes, (time.monotonic() - started) * 1000.0)
        return move

    def search_nodes(self, board: chess.Board, nodes: int) -> int:
        self._player.nodes = nodes
        try:
            self._player.choose_move(board)
        finally:
            self._player.nodes = self.nodes
        return int(self._player.last_nodes or nodes)

    def close(self) -> None:
        pass


#: Positions used to measure an engine's speed at start-up: the opening, a
#: middlegame and an endgame, so the figure is not that of one kind of position.
CALIBRATION_FENS = [
    chess.STARTING_FEN,
    "r1bq1rk1/pp2bppp/2n1pn2/3p4/2PP4/2N1PN2/PP2BPPP/R2QKB1R w KQ - 2 8",
    "8/5pk1/4p1p1/3pP2p/3P3P/5PK1/8/8 w - - 0 40",
]
