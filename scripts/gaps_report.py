"""Find the gaps in one player's games: counts per gap type per game, and examples.

    uv run python scripts/gaps_report.py --pgn games.pgn --player NAME
    uv run python scripts/gaps_report.py --pgn games.pgn --player NAME --nodes 100000 --examples 5
    uv run python scripts/gaps_report.py --pgn games.pgn --player NAME --engine python --nodes 4000

Every game in the PGN file in which ``NAME`` played (White or Black header, case
ignored) is scored from that player's side by chessbot/gaps/analyse.py and its
flagged moves are labelled by chessbot/gaps/classify.py (see docs/site/gaps.md).

The engine is the compiled core when it has been built (``sh core/build.sh``, or
``--core PATH`` for a binary elsewhere), with the same shipped network and
baseline options as the second play interface's game review (scripts/serve2.py);
otherwise the Python engine. ``--nodes`` is the node budget per position
(defaults: 200,000 for the core, 4,000 for the Python engine). Limits are node
counts only, so the report is the same on any machine.
"""

from __future__ import annotations

import argparse
import importlib.util
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import chess  # noqa: E402
import chess.pgn  # noqa: E402

from chessbot.gaps.analyse import analyse_game, player_color  # noqa: E402
from chessbot.gaps.classify import GAP_TYPES, classify_game  # noqa: E402
from chessbot.web2.analysis import CoreAnalyzer, PythonAnalyzer  # noqa: E402

CORE_BINARY = ROOT / "core" / "chessbot-core"
CORE_NODES = 200_000
PYTHON_NODES = 4_000


def parse_args(argv=None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--pgn", required=True, type=Path, help="PGN file with one or more games")
    parser.add_argument("--player", required=True, help="the player's name as in the White/Black headers")
    parser.add_argument("--nodes", type=int, default=None, help="node budget per position")
    parser.add_argument("--engine", choices=("auto", "core", "python"), default="auto",
                        help="auto: the compiled core if built, else the Python engine")
    parser.add_argument("--core", type=Path, default=CORE_BINARY, help="path of the compiled core")
    parser.add_argument("--examples", type=int, default=3, help="example positions shown per game")
    return parser.parse_args(argv)


def _serve2():
    """scripts/serve2.py, loaded for its CoreSetup (shipped network and baseline options)."""
    spec = importlib.util.spec_from_file_location("chessbot_serve2", ROOT / "scripts" / "serve2.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def build_analyzer(args: argparse.Namespace):
    use_core = args.engine == "core" or (args.engine == "auto" and args.core.is_file())
    if use_core:
        if not args.core.is_file():
            raise SystemExit(f"no compiled core at {args.core}; build it with: sh core/build.sh")
        setup = _serve2().core_setup()
        return CoreAnalyzer(str(args.core), args.nodes or CORE_NODES, options=setup.options, evaluation=setup.kind)
    return PythonAnalyzer(args.nodes or PYTHON_NODES)


def describe(game: chess.pgn.Game) -> str:
    h = game.headers
    return f"{h.get('White', '?')} - {h.get('Black', '?')}, {h.get('Date', '?')}, {h.get('Result', '*')}"


def main(argv=None) -> int:
    args = parse_args(argv)
    analyzer = build_analyzer(args)
    totals: Counter = Counter()
    games = 0
    print(f"Engine: {analyzer.description}")
    try:
        with open(args.pgn, encoding="utf-8") as handle:
            while (game := chess.pgn.read_game(handle)) is not None:
                color = player_color(game, args.player)
                if color is None:
                    continue
                games += 1
                analysis = analyse_game(game, color, analyzer)
                gaps = classify_game(analysis)
                counts = Counter(g.label for _, g in gaps)
                totals.update(counts)
                side = "white" if color == chess.WHITE else "black"
                print(f"\nGame {games}: {describe(game)} (as {side})")
                print(f"  moves scored: {len(analysis.moves)}, flagged: {len(gaps)}")
                print("  " + ", ".join(f"{t} {counts[t]}" for t in GAP_TYPES if counts[t]) if gaps else "  no gaps")
                worst = sorted(gaps, key=lambda pair: -pair[0].drop)[:args.examples]
                for record, gap in worst:
                    number = f"{record.move_number}{'.' if record.color == chess.WHITE else '...'}"
                    best = chess.Board(record.fen).san(chess.Move.from_uci(record.best)) if record.best else "?"
                    print(f"  - {number} {record.san} ({record.severity}, drop {record.drop:.2f}, "
                          f"best {best}): {gap.label}")
                    print(f"    FEN {record.fen}")
                    print(f"    why: {gap.reason}" + (f" Also: {', '.join(gap.also)}." if gap.also else ""))
    finally:
        analyzer.close()
    if games == 0:
        print(f"\nNo game in {args.pgn.name} has a player named {args.player!r}.")
        return 1
    print(f"\nAll {games} game(s): " + ", ".join(f"{t} {totals[t]}" for t in GAP_TYPES))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
