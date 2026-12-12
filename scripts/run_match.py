"""Head-to-head match between two player specs.

    uv run python scripts/run_match.py --a greedy --b random --games 200 --workers 4

Specs: random, greedy, engine:depth=3, engine:nodes=20000, uci:<command>@depth=8
Optionally write the games (PGN) and a JSON summary with --out DIR.
"""

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from chessbot.arena.match import (  # noqa: E402
    DEFAULT_MAX_PLIES,
    match_markdown,
    match_summary,
    play_match,
    write_pgn,
)
from chessbot.arena.spec import SpecError  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--a", required=True, help="player spec A")
    parser.add_argument("--b", required=True, help="player spec B")
    parser.add_argument("--games", type=int, default=100, help="even number; each opening is played with both colours")
    parser.add_argument("--workers", type=int, default=1, help="processes; the result does not depend on this")
    parser.add_argument("--max-plies", type=int, default=DEFAULT_MAX_PLIES, help="games longer than this are draws")
    parser.add_argument("--seed", type=int, default=0, help="chooses which openings are used")
    parser.add_argument("--out", help="directory for games.pgn and summary.json (optional)")
    args = parser.parse_args()

    try:
        match = play_match(args.a, args.b, args.games, args.workers, args.max_plies, args.seed)
    except (SpecError, ValueError) as exc:
        parser.error(str(exc))
    summary = match_summary(match)
    print(match_markdown(summary))
    if args.out:
        out = Path(args.out)
        out.mkdir(parents=True, exist_ok=True)
        write_pgn(match.games, out / "games.pgn")
        (out / "summary.json").write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
        print(f"wrote {out / 'games.pgn'} and {out / 'summary.json'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
