"""Run the engine conformance suite against any player spec and print a table.

    uv run python scripts/run_conformance.py --player engine:depth=3
    uv run python scripts/run_conformance.py --player engine:depth=5 --scale full
    uv run python scripts/run_conformance.py --player random --depth 3

``--player`` accepts anything ``chessbot.arena.build_player`` accepts, plus the
suite's own self-test players: ``reference:depth=N`` (exhaustive oracle search,
must pass everything) and ``broken:<name>`` (a deliberate defect; see
``tests/engine_conformance/players.py``).

The claimed search depth N is ``depth=N`` from the spec, else ``--depth``
(default 3).  A player is held only to what N plies of full-width search can
prove; nothing here judges evaluation quality.  Informational endgame success
rates are printed at the end and never affect the exit code.

Exit status: 0 if every pass/fail category passes, 1 if any fails, 2 if the
player cannot be built (for example the engine does not exist yet).
"""

from __future__ import annotations

import argparse
import re
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import chess  # noqa: E402

from chessbot.arena import SpecError, build_player  # noqa: E402
from tests.engine_conformance import checks  # noqa: E402
from tests.engine_conformance.players import BROKEN, ReferencePlayer  # noqa: E402


def make_factory(spec: str, depth: int):
    kind, _, rest = spec.partition(":")
    if kind == "reference":
        return lambda: ReferencePlayer(depth)
    if kind == "broken":
        if rest not in BROKEN:
            raise SpecError(f"unknown broken player {rest!r}; choose from {', '.join(sorted(BROKEN))}")
        cls = BROKEN[rest][0]
        return lambda: cls(depth)
    build_player(spec)  # fail early, with the arena's own message
    return lambda: build_player(spec)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--player", required=True, help="player spec, e.g. engine:depth=3")
    parser.add_argument("--depth", type=int, help="claimed search depth when the spec has no depth=N (default 3)")
    parser.add_argument("--scale", choices=["default", "full"], default="default",
                        help="default: an evenly spread sample; full: every stored position")
    parser.add_argument("--informational", type=int, default=6, metavar="GAMES",
                        help="games per endgame for the informational K+Q/K+R table (0 to skip)")
    parser.add_argument("--explain", action="store_true", help="print which bug each category is designed to catch")
    parser.add_argument("--failures", type=int, default=3, help="failing cases to print per category")
    args = parser.parse_args()

    match = re.search(r"depth=(\d+)", args.player)
    depth = int(match.group(1)) if match else (args.depth or 3)
    try:
        factory = make_factory(args.player, depth)
    except SpecError as exc:
        print(f"cannot run: {exc}", file=sys.stderr)
        return 2

    nodes_factory = (lambda: build_player("engine:nodes=1")) if args.player.startswith("engine:") else None
    rows = checks.build_rows(depth, args.scale, nodes_factory)
    print(f"player {args.player}   claimed depth {depth}   scale {args.scale}\n")
    print(f"{'category':28} {'passed':>9}  result   time")
    results = []
    for row in rows:
        started = time.time()
        result = checks.run_row(row, factory, max_failures=args.failures)
        results.append((row, result))
        print(f"{row.name:28} {result.passed:>4}/{result.total:<4}  {'PASS' if result.ok else 'FAIL':6} {time.time() - started:6.1f}s",
              flush=True)

    if args.explain:
        print("\nWhat each category is designed to catch:")
        for row in rows:
            print(f"  {row.name}: {row.catches}")

    failing = [(row, res) for row, res in results if not res.ok]
    for row, res in failing:
        print(f"\n--- {row.name}: {row.catches}")
        for line in res.failures:
            print(f"    {line}")
    skipped = [] if nodes_factory else ["contract_nodes_1 (needs an engine spec)"]
    if skipped:
        print("\nnot applicable: " + ", ".join(skipped))
    print(f"\n{'ALL CATEGORIES PASS' if not failing else str(len(failing)) + ' CATEGORIES FAIL'}"
          f" ({sum(r.passed for _, r in results)}/{sum(r.total for _, r in results)} cases)")

    if args.informational > 0 and not args.player.startswith(("reference", "broken")):
        print("\nInformational (never fails): mating success from seeded random positions, 50-move rule, "
              "bare-king defender that captures if it can")
        print(f"{'ending':12} {'mated':>9} {'mean plies':>11}")
        for kind in (chess.QUEEN, chess.ROOK):
            stat = checks.endgame_success(factory, kind, args.informational)
            mean = f"{stat.mean_plies:.1f}" if stat.mated else "-"
            print(f"{stat.label:12} {stat.mated:>4}/{stat.games:<4} {mean:>11}", flush=True)
    return 1 if failing else 0


if __name__ == "__main__":
    sys.exit(main())
