"""The Elo arena: fair matches between ``Player``s and ratings with error bars."""

from .elo import EloEstimate, LadderRating, elo_difference, fit_ladder
from .match import (
    GameResult,
    LadderResult,
    MatchResult,
    play_game,
    play_match,
    play_round_robin,
)
from .openings import get_openings, select_openings
from .references import GreedyPlayer, RandomPlayer, UciPlayer
from .spec import SpecError, build_player

__all__ = [
    "EloEstimate",
    "GameResult",
    "GreedyPlayer",
    "LadderRating",
    "LadderResult",
    "MatchResult",
    "RandomPlayer",
    "SpecError",
    "UciPlayer",
    "build_player",
    "elo_difference",
    "fit_ladder",
    "get_openings",
    "play_game",
    "play_match",
    "play_round_robin",
    "select_openings",
]
