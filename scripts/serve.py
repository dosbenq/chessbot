"""Start the local play interface.

    uv run python scripts/serve.py                         # built-in and engine presets
    uv run python scripts/serve.py --player builtin        # built-in presets only
    uv run python scripts/serve.py --player engine:depth=3 --player engine:depth=5

``--player`` may be repeated; each value becomes one strength preset in the page
(the first is the default). ``builtin`` offers three small built-in opponents.
Any other value is a player spec resolved by ``chessbot.arena.build_player``; if
it cannot be resolved the server refuses to start rather than substitute another
opponent. The default presets include hand-written and neural engines. The
server only listens on 127.0.0.1.
"""

import argparse
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from chessbot.web.game import PlayService, PresetError, resolve_presets  # noqa: E402
from chessbot.web.server import run  # noqa: E402

DEFAULT_PLAYERS = [
    ("builtin", None),
    ("engine:nodes=5000,eval=hce", "Engine · hand-written · 5,000 nodes"),
    ("engine:nodes=2500,eval=nn", "Engine · neural · 2,500 nodes"),
    ("engine:nodes=5000,eval=nn", "Engine · neural · 5,000 nodes"),
]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--player", action="append", metavar="SPEC",
                        help="opponent preset: builtin, builtin:<random|greedy|lookahead>, or an arena spec; repeatable (defaults to built-in and engine presets)")
    parser.add_argument("--port", type=int, default=8765, help="port on 127.0.0.1 (default 8765; 0 picks a free one)")
    parser.add_argument("--games-dir", default=str(ROOT / "games"), help="where finished games are saved (default: games/)")
    parser.add_argument("--think-delay", type=float, default=None, metavar="SECONDS",
                        help="make the opponent take at least this long per move (default: 0.5 for builtin, 0 otherwise)")
    parser.add_argument("--opponent-timeout", type=float, default=60.0, metavar="SECONDS",
                        help="stop the game if the opponent has not answered after this long (default 60; 0 never gives up). "
                             "A watchdog for the page, not a strength limit")
    parser.add_argument("--open", action="store_true", help="open the page in the default browser")
    parser.add_argument("--verbose", action="store_true", help="log every HTTP request")
    args = parser.parse_args(argv)
    try:
        specs = args.player if args.player is not None else [spec for spec, _ in DEFAULT_PLAYERS]
        presets = resolve_presets(specs, think_delay=args.think_delay)
        if args.player is None:
            labels = dict(DEFAULT_PLAYERS)
            for preset in presets:
                if labels.get(preset.id) is not None:
                    preset.label = labels[preset.id]
    except PresetError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    service = PlayService(presets, games_dir=args.games_dir, opponent_timeout=args.opponent_timeout)
    run(service, port=args.port, open_browser=args.open)
    return 0


if __name__ == "__main__":
    sys.exit(main())
