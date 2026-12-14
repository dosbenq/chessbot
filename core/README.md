# chessbot-core

Stage 1 ports the classical Python engine to a standalone C++17 program.
Build from the repository root with a C++17 compiler on the path.

```sh
sh core/build.sh
```

The default executable is `core/chessbot-core`. Set `CXX` to select the compiler,
or give the build script a path as its first argument to change the output file.

Use `uci:core/chessbot-core@depth=3` or `uci:core/chessbot-core@nodes=5000`
in the Python arena. The engine has no runtime dependency on Python. We chose
an original move generator to preserve the reference generation order and keep
the build self-contained. The Python implementation remains the test oracle.

## What the port preserves

Each search starts with empty transposition, history and killer tables. Replaying
the moves in a UCI position reconstructs the reversible history. Keys compare
all piece bitboards, White occupancy, eligible castling rooks, side to move
and the en passant target only when a capture is legal. Hash collisions never
make two different keys equal.

Equal move-ordering scores preserve the generation order of python-chess
1.11.2. Sources and targets scan from high squares to low. Outside check the
groups are non-pawns, castling, pawn captures, single pushes, double pushes,
and en passant. King evasions come first in check. Promotions are ordered
queen, rook, bishop, knight. Search keeps the first move on tied scores.
There is no intentional difference in tie-breaking. As in Python, depth one
always completes, even for a one-node budget.

The classical search is the default. Two options (see `core/docs/uci.md`) switch on the rest of
the engine: `Selective` (null-move pruning and late-move reductions) and `EvalFile` (a network
exported by `scripts/export_net_for_core.py`, evaluated incrementally from the moves the search
makes). `chessbot/nn/core_reference.py` is the Python reference of the network's arithmetic;
`scripts/run_core_wired.py` proves the two engines identical, search for search.

The process responds to `uci`, `isready`, `ucinewgame`, `position startpos`,
`position fen` (six fields), optional `moves`, `go depth N`, `go nodes N` and
`quit`. Both limits may be given together. Search is synchronous. Clock play
and interruption during search are outside stage 1. Debug commands are
`eval` (centipawns from the side to move), `legal` (moves in generation order)
and `perft D` (leaf count).

## Reproducing the checks

Run from the repository root after building. The tests compile their own
temporary binary. They skip when the selected compiler is missing.

```sh
uv run pytest -q
CXX=chessbot-no-such-compiler uv run pytest -q
uv run python scripts/run_conformance.py --player 'uci:core/chessbot-core@depth=3' --scale full
uv run python scripts/run_core_experiment.py reference --workers 5
uv run python scripts/run_core_experiment.py parity
uv run python scripts/run_core_experiment.py equal-5k --workers 6
uv run python scripts/run_core_experiment.py equal-20k --workers 6
uv run python scripts/run_core_experiment.py speed
uv run python scripts/run_core_experiment.py scaled --workers 6
```

The reference step writes a local, ignored `core/reference.jsonl`. Refresh it
after any Python search change. The parity step checks each of 300 seeded
positions at each depth from 1 through 5. It requires identical scores **and**
moves, and records any node-count differences. The roots comprise 40 opening
positions and 260 legal playouts with varied material. They start from FEN.
The test suite separately exercises histories that change a repetition score.

Run the speed step alone on an idle machine. It interleaves 20,000-node
searches over 15 roots in `--rounds` rounds (default three), alternating engine
order. The report gives the median, minimum and maximum ratio and marks the
figure provisional when they differ by more than 15% of the median. Each match
report also counts the opening pairs whose two colour games have identical moves. The C++
measurement includes the UCI round trip with a warm process. The scaled match
uses 5,000 Python nodes and 5,000 times the median throughput ratio for C++,
rounded to the nearest node. This is an estimate of equal thinking time.
Neither engine reads a clock to choose a move.

The equal-thinking-time result in `results/core-baseline-v1/scaled.json` is
**provisional**: it used a ratio of about 35 measured on a loaded machine. The
reviewer measured about 104 at a load of about 5 (see the review on PR 62), so
that match gave the compiled side roughly a third of its true equal-time budget
and its +663 Elo shows the sign of the gain, not an equal-time figure.

A rejected `position` command leaves the engine with no position: `go` answers
`info string error ...` and `bestmove 0000` until a valid `position` (or
`ucinewgame`) arrives. The parity step exits with an error on any node-count
difference.

Reports go to `results/core-baseline-v1/`. Each match uses all 128 openings
with both colours and reports C++ relative to Python. Each pair supplies one
mean score for an approximate 95% Student t interval. If every opening gives
the same score, a conservative bounded-score interval avoids reporting zero
uncertainty. The paired calculation assumes independent opening observations.
The arena's own interval is included separately for comparison.
