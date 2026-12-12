"""The classical baseline engine: alpha-beta search plus a hand-written evaluation."""

from chessbot.engine.evaluate import evaluate
from chessbot.engine.player import EnginePlayer

__all__ = ["EnginePlayer", "evaluate"]
