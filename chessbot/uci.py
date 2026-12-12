"""A small UCI front end so the engine can be driven by any chess GUI or by
``chess.engine.SimpleEngine.popen_uci``.

Run it with ``python -m chessbot.uci``. Supported commands: ``uci``,
``isready``, ``ucinewgame``, ``position``, ``go depth N``, ``go nodes N``,
``stop`` and ``quit``.

Strength limits here follow the project's fair-play rule: they are depths or
node counts, never wall-clock time. ``go`` with no ``depth`` or ``nodes``
(including ``movetime``, ``wtime``, ``infinite``) searches to
``DEFAULT_DEPTH`` and ignores the clock. The search runs on a worker thread so
that ``stop`` can interrupt it; the answer is then the best move of the last
completed iteration.
"""

from __future__ import annotations

import sys
import threading
from typing import TextIO

import chess

from chessbot.engine.search import Searcher

DEFAULT_DEPTH = 4
ENGINE_NAME = "chessbot baseline"


class UciEngine:
    """Holds the UCI session state (current board, running search)."""

    def __init__(self, out: TextIO | None = None):
        self.out = out if out is not None else sys.stdout
        self.board = chess.Board()
        self.searcher = Searcher()
        self.thread: threading.Thread | None = None
        self._lock = threading.Lock()

    # ------------------------------------------------------------------ output
    def send(self, line: str) -> None:
        with self._lock:
            print(line, file=self.out, flush=True)

    # ---------------------------------------------------------------- commands
    def handle(self, line: str) -> bool:
        """Process one command line. Returns False when the engine should exit."""
        tokens = line.split()
        if not tokens:
            return True
        command, args = tokens[0], tokens[1:]
        if command == "stop":
            self.stop()
            return True
        if command == "quit":
            self.stop()
            return False
        # Everything else needs the previous search (if any) to be finished.
        self.wait()
        if command == "uci":
            self.send(f"id name {ENGINE_NAME}")
            self.send("id author chessbot")
            self.send("uciok")
        elif command == "isready":
            self.send("readyok")
        elif command == "ucinewgame":
            self.board = chess.Board()
        elif command == "position":
            self._position(args)
        elif command == "go":
            self._go(args)
        # Unknown commands are ignored, as the UCI protocol requires.
        return True

    def _position(self, args: list[str]) -> None:
        if args and args[0] == "startpos":
            board = chess.Board()
            rest = args[1:]
        elif args and args[0] == "fen":
            fen_parts = []
            rest = args[1:]
            while rest and rest[0] != "moves":
                fen_parts.append(rest.pop(0))
            try:
                board = chess.Board(" ".join(fen_parts))
            except ValueError:
                self.send("info string invalid fen")
                return
        else:
            return
        if rest and rest[0] == "moves":
            for text in rest[1:]:
                try:
                    board.push_uci(text)
                except ValueError:
                    self.send(f"info string illegal move {text}")
                    break
        self.board = board

    def _go(self, args: list[str]) -> None:
        depth = nodes = None
        i = 0
        while i < len(args):
            if args[i] in ("depth", "nodes") and i + 1 < len(args):
                try:
                    value = int(args[i + 1])
                except ValueError:
                    value = None
                if value is not None and value >= 1:
                    if args[i] == "depth":
                        depth = value
                    else:
                        nodes = value
                i += 2
            else:
                i += 1
        if depth is None and nodes is None:
            depth = DEFAULT_DEPTH
        board = self.board.copy()
        if board.is_game_over(claim_draw=False) or not any(board.legal_moves):
            self.send("bestmove 0000")
            return
        self.thread = threading.Thread(
            target=self._run_search, args=(board, depth, nodes), daemon=True
        )
        self.thread.start()

    def _run_search(self, board: chess.Board, depth: int | None, nodes: int | None) -> None:
        result = self.searcher.search(board, depth=depth, nodes=nodes)
        mate = result.mate_in
        score = f"mate {mate}" if mate is not None else f"cp {result.score}"
        self.send(f"info depth {result.depth} score {score} nodes {result.nodes}")
        self.send(f"bestmove {result.move.uci()}")

    def stop(self) -> None:
        if self.thread is not None and self.thread.is_alive():
            self.searcher.request_stop()
        self.wait()
        self.searcher.stop_requested = False  # a late stop must not poison the next search

    def wait(self) -> None:
        if self.thread is not None:
            self.thread.join()
            self.thread = None


def main(stdin: TextIO | None = None, stdout: TextIO | None = None) -> None:
    engine = UciEngine(stdout)
    source = stdin if stdin is not None else sys.stdin
    for line in source:
        if not engine.handle(line):
            return
    engine.wait()  # EOF: let a running search finish and print its move


if __name__ == "__main__":
    main()
