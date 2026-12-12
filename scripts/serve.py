"""Start the local play interface.

    uv run python scripts/serve.py --player builtin
    uv run python scripts/serve.py --player engine:depth=3 --player engine:depth=5

``--player`` may be repeated; each value becomes one strength preset in the page
(the first is the default). ``builtin`` offers three small built-in opponents.
Any other value is a player spec resolved by ``chessbot.arena.build_player``; if
it cannot be resolved the server refuses to start rather than substitute another
opponent. The server only listens on 127.0.0.1.
"""

import argparse
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from chessbot.web.game import PlayService  # noqa: E402
from chessbot.web.opponents import PresetError, resolve_presets  # noqa: E402
from chessbot.web.server import run  # noqa: E402


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--player", action="append", required=True, metavar="SPEC",
                        help="opponent preset: builtin, builtin:<random|greedy|lookahead>, or an arena spec; repeatable")
    parser.add_argument("--port", type=int, default=8765, help="port on 127.0.0.1 (default 8765; 0 picks a free one)")
    parser.add_argument("--games-dir", default=str(ROOT / "games"), help="where finished games are saved (default: games/)")
    parser.add_argument("--think-delay", type=float, default=None, metavar="SECONDS",
                        help="make the opponent take at least this long per move (default: 0.5 for builtin, 0 otherwise)")
    parser.add_argument("--open", action="store_true", help="open the page in the default browser")
    parser.add_argument("--verbose", action="store_true", help="log every HTTP request")
    args = parser.parse_args(argv)
    try:
        presets = resolve_presets(args.player, think_delay=args.think_delay)
    except PresetError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    service = PlayService(presets, games_dir=args.games_dir)
    run(service, port=args.port, open_browser=args.open)
    return 0


if __name__ == "__main__":
    sys.exit(main())
