"""Round-robin ladder with jointly fitted ratings.

    uv run python scripts/run_ladder.py --players random greedy engine:depth=1 engine:depth=2 \
        engine:depth=3 --games-per-pair 100 --workers 8 --out results/baseline

Writes games.pgn, summary.json and summary.md into --out. Ratings are relative
to this ladder (anchor player = 0), never absolute.
"""

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from chessbot.arena.match import (  # noqa: E402
    DEFAULT_MAX_PLIES,
    ladder_markdown,
    ladder_summary,
    play_round_robin,
    write_pgn,
)
from chessbot.arena.spec import SpecError  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--players", nargs="+", required=True, help="player specs")
    parser.add_argument("--games-per-pair", type=int, default=100, help="even number")
    parser.add_argument("--workers", type=int, default=1, help="processes; the result does not depend on this")
    parser.add_argument("--out", required=True, help="output directory, e.g. results/<name>")
    parser.add_argument("--anchor", help="player fixed at rating 0 (default: the first player)")
    parser.add_argument("--max-plies", type=int, default=DEFAULT_MAX_PLIES, help="games longer than this are draws")
    parser.add_argument("--seed", type=int, default=0, help="chooses which openings are used")
    args = parser.parse_args()

    try:
        ladder = play_round_robin(
            args.players, args.games_per_pair, args.workers, args.max_plies, args.seed, args.anchor
        )
    except (SpecError, ValueError) as exc:
        parser.error(str(exc))
    summary = ladder_summary(ladder)
    markdown = ladder_markdown(summary)
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    write_pgn(ladder.all_games(), out / "games.pgn")
    (out / "summary.json").write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
    (out / "summary.md").write_text(markdown, encoding="utf-8")
    print(markdown)
    print(f"wrote games.pgn, summary.json and summary.md to {out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
