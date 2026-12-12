"""Play a chess game in the terminal against any player spec.

    uv run python scripts/play.py --opponent greedy --color white

Type a move in SAN (Nf3, exd5, O-O) or UCI (g1f3), or `resign`.
The game goes through the same arena code (legality checks, draw rules) as
measured matches.
"""

import argparse
import sys
from pathlib import Path

import chess

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from chessbot.arena.match import DEFAULT_MAX_PLIES, EXCEPTION, play_game  # noqa: E402
from chessbot.arena.spec import SpecError, build_player  # noqa: E402


class Resigned(Exception):
    """Raised by the human player to leave the game."""


class HumanPlayer:
    name = "human"

    def new_game(self) -> None:
        pass

    def choose_move(self, board: chess.Board) -> chess.Move:
        print()
        print(board)
        while True:
            try:
                text = input("Your move (SAN/UCI, 'resign'): ").strip()
            except EOFError:
                raise Resigned from None
            if text.lower() in ("resign", "quit", "exit"):
                raise Resigned
            for parse in (board.parse_san, board.parse_uci):
                try:
                    return parse(text)
                except ValueError:
                    continue
            print(f"  {text!r} is not a legal move here. Legal: {', '.join(board.san(m) for m in board.legal_moves)}")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--opponent", default="greedy", help="player spec (default: greedy)")
    parser.add_argument("--color", choices=["white", "black"], default="white", help="your colour")
    parser.add_argument("--max-plies", type=int, default=DEFAULT_MAX_PLIES)
    args = parser.parse_args()
    try:
        opponent = build_player(args.opponent)
    except SpecError as exc:
        parser.error(str(exc))

    human = HumanPlayer()
    if opponent.name == human.name:
        human.name = "you"
    shown = chess.Board()

    def announce(board_after: chess.Board, move: chess.Move, who: str) -> None:
        if who != human.name:
            print(f"{who} plays {shown.san(move)}")
        shown.push(move)

    white, black = (human, opponent) if args.color == "white" else (opponent, human)
    result = play_game(white, black, max_plies=args.max_plies, on_move=announce)
    print()
    print(shown)
    if result.termination == EXCEPTION and result.offender == human.name and "Resigned" in result.detail:
        print("You resigned.")
    else:
        print(f"Result: {result.result} ({result.termination})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
