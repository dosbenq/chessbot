"""The shared contract between the engine and the Elo arena.

Anything that can play chess in this project is a ``Player``. The arena only
ever talks to players through this interface, so the engine, the reference
opponents and (later) the neural version are interchangeable.

Rules of the contract:
  * ``choose_move`` receives a ``chess.Board`` where the game is not over and
    must return a move that is legal in that position.
  * It must not mutate the board it is given (push/pop inside is fine as long
    as the board is restored before returning; working on ``board.copy()`` is
    also fine).
  * Strength limits (search depth or node budget) are fixed when the player is
    constructed, never wall-clock time, so results are reproducible.
  * ``new_game`` is called by the arena before every game; players with state
    (transposition tables, random generators) reset or reseed there.
  * ``name`` is a short unique label used in result tables and PGN headers.
"""

from __future__ import annotations

from typing import Protocol, runtime_checkable

import chess


@runtime_checkable
class Player(Protocol):
    name: str

    def new_game(self) -> None:
        """Reset any per-game state. Called before each game."""
        ...

    def choose_move(self, board: chess.Board) -> chess.Move:
        """Return a legal move for the side to move in ``board``."""
        ...
