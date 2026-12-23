# UCI front end, clock layer and build rule of the compiled core

This page documents `core/main.cpp`, `core/timeman.*` and `core/build.sh`.
(`core/README.md` belongs to another issue; fold this page into it when the
shared files are next open.)

## Build rule

`sh core/build.sh [output]` compiles every `core/*.cpp` (top directory only) into
one binary. A new engine source file, such as a future `core/nnue.cpp`, needs no
edit to the script, and a file `main.cpp` does not yet use is harmless.

* The engine's only `main` is in `core/main.cpp`.
* A program with its own `main` (a benchmark, a data tool) lives in
  `core/tools/` and has its own build script. `core/tools/` is never globbed.
* If another top-level `core/*.cpp` defines `main`, the build stops with a
  message naming the file instead of linking something unintended.

## The fair-play split

The search never reads a clock: it receives a depth and/or a node limit and
nothing else. Everything that touches time lives in `main.cpp`, the separate
layer, and in `timeman.*`, which is pure (no clock, no state). A timed `go` is
turned into a node budget before the search starts.

## Commands

| Command | Behaviour |
|---|---|
| `uci` | `id name`, `id author`, one `option` line per option, `uciok` |
| `isready` | `readyok` |
| `setoption name <name> [value <v>]` | see Options; names are case-insensitive; a bad name, value or range prints `info string error ...` and changes nothing |
| `ucinewgame` | start position; drops an unannounced `go infinite` result. The speed estimate is a property of the machine, not of the game, and is kept |
| `position startpos\|fen <6 fields> [moves ...]` | built completely before it replaces the old one. If rejected, **no position is playable**: `go` answers `info string error ...` and `bestmove 0000` until a valid `position` or `ucinewgame` |
| `go depth N`, `go nodes N` (both allowed) | exactly as in stage 1: same moves, scores and node counts; no benchmark is run, no clock is read, the `info` line has no `time`/`nps` |
| `go wtime T btime T [winc I binc I] [movestogo M]` | timed, see below. Only the side to move's clock counts |
| `go movetime T` | timed |
| `go infinite`, `go ponder` | see Stop and infinite |
| bare `go`, `go mate N`, a clock that is not the side to move's | searched with the fixed `InfiniteNodes` budget and answered at once (not held) |
| `stop` | releases a held `go infinite` move; otherwise ignored |
| `quit` | exit |
| anything else (`debug`, `register`, `ponderhit`, unknown words) | ignored. Unknown words inside `go` are ignored; `searchmoves` and `mate` are accepted and not supported |
| `eval`, `legal`, `perft D` | debug, unchanged |
| `bench` | runs the fixed benchmark and prints `bench nodes N time_ms T nps X` |
| `budget [time T] [inc I] [togo M] [nps N] [overhead O] [percent P]` or `budget movetime T ...` | prints the pure time layer's answer without searching. This is how the tests exercise it |

`depth` and `nodes` given together with a clock all apply: the search stops at
whichever is reached first (the node limit is the smaller of the explicit one
and the budget).

## The time layer (`timeman.hpp`)

`allotted_ms(clock, overhead)`:

```
usable = max(0, time_left - overhead)
moves  = movestogo if given, else 30            (clamped to 1..100)
share  = usable / moves + increment / 2
cap    = usable if moves == 1 else usable / 2
allot  = min(share, cap)
```

So the allotment never exceeds `time_left - overhead`, rises with the clock and
the increment, grows as `movestogo` shrinks, and is never negative. The node
budget is `allot_ms * nps * speed_percent / 100000`, with a floor of one node
(depth one always completes in the search). `go movetime T` uses `T - overhead`
in place of the allotment. Inputs are clamped (about 11 days, 10^10 nps), so no
GUI value overflows.

### Where the nodes-per-second figure comes from

1. The `Nps` option, if non-zero (set once, never revised).
2. Otherwise a fixed benchmark, **run once, on the first timed `go`**, never for
   `depth`/`nodes` only: five fixed positions at 50,000 nodes each, timed with
   the system clock in `main.cpp`. It prints `info string benchmark ...`. The
   time it took is subtracted from the clock before the budget is computed.
3. After each timed search the estimate is revised from the observed speed:
   halfway down at once if the machine got slower, one eighth of the way up if
   it got faster. This is what keeps it safe when other jobs start; it still
   cannot see a slowdown *during* a search.

`SpeedPercent` (default 70) plans on 70% of the measured speed because the
benchmark runs with warm positions and the first move of a game does not.

### Options

| Name | Type | Default | Meaning |
|---|---|---|---|
| `Nps` | spin 0..10^10 | 0 | nodes per second; 0 = measure |
| `MoveOverhead` | spin 0..60000 | 30 | ms kept back per move for I/O and scheduling |
| `SpeedPercent` | spin 1..100 | 70 | share of the measured speed to plan on |
| `InfiniteNodes` | spin 1..4x10^9 | 2000000 | node budget standing in for `go infinite` |
| `Selective` | check | false | null-move pruning and late-move reductions, ported exactly from `chessbot/engine/search.py` |
| `QsSee` | check | false | capture search: skip a capture whose static exchange evaluation (`core/see.hpp`) is negative; never in check |
| `QsDelta` | check | false | capture search: skip a capture (never a promotion, never in check) that cannot lift the stand-pat score to alpha with the victim's value (P 100, N 340, B 370, R 520, Q 1030) and a margin of 200 centipawns |
| `QsDeltaChecks` | check | false | with `QsDelta`: a capture that gives check is never skipped by the delta bound (issue 122); no effect without `QsDelta` |
| `Rfp` | check | false | reverse futility: at depth 1 to 4, not in check, not on the principal line, neither bound a mate score: return `static eval - 200 * depth` when that is at least beta |
| `Futility` | check | false | at depth 1 to 3, under the same conditions: skip quiet, non-promoting, non-checking moves (never the first move or the hash move) when `static eval + 50 + 150 * depth` is not above alpha |
| `Lmp` | check | false | late-move pruning: at depth 1 to 4, under the same conditions: after the first `3 + depth * depth` quiet moves (the hash move and the killers count) skip the other quiet, non-promoting, non-checking moves, except a move of a piece that the other side attacks where it stands, and never the hash move |
| `CheckExt` | check | false | search one ply deeper at a node where the side to move is in check, while `ply < 2 * (depth of the iteration)` and `ply + depth < 96`: bounded whatever the checks |
| `HistoryMalus` | check | false | move ordering: when a quiet move causes a cut-off, the quiet moves searched before it at that node lose history, and the history update is bounded (see below) |
| `CounterMove` | check | false | move ordering: the quiet move that last caused a cut-off after the opponent's previous move (its piece and target square) is ordered directly after the killers |
| `ContHistory` | check | false | move ordering: a history indexed by the previous move's piece and target and this move's piece and target (one ply back) is added to the ordering score of quiet moves |
| `SeeOrder` | check | false | move ordering: a capture whose static exchange value is negative is searched after the quiet moves (main search only) |
| `ThreatOrder` | check | false | move ordering: a quiet move of a knight, bishop, rook or queen that is attacked by a cheaper piece, or attacked and undefended, to a square where it is not in the same danger, is ordered ahead of the other quiet moves |
| `Pvs` | check | false | principal variation search (issue 89, see below): after the first move of a node, later moves are searched with the window (alpha, alpha + 1) first and again with the full window at full depth if that scores inside (alpha, beta) |
| `LmrLog` | check | false | with `Selective`: late-move reductions from a log table instead of 1 or 2 plies (see "Deeper selective search") |
| `NullDynamic` | check | false | with `Selective`: the null move's reduction grows with depth and with the margin of the static evaluation over beta |
| `Hash` | spin 0..4096 | 0 | 0: the reference transposition table (wiped when it holds 500,000 entries); above 0, a fixed table of that many MB, never wiped during a search |
| `QsTt` | check | false | with `Hash` above 0: the capture search probes and stores the table too |
| `EndgameScale` | check | false | the static evaluation (classic or network, where the search takes it) is scaled towards 0 when the side it favours cannot or can hardly win: no pawns and a small material edge, lone minor, two knights, wrong-coloured bishop with rook pawns, king and rook pawn against a king in the corner, opposite-coloured bishops (half), one pawn against a piece, and a mild pull as the halfmove clock rises; rules in `core/endgame_scale.hpp` |
| `PartialRoot` | check | false | when the node budget or the clock ends an iteration, the best root move that iteration had already proved better than the earlier ones (found by a full-window search at its depth) is the result, instead of the last completed iteration's move |
| `Aspiration` | check | false | from iteration 5 the root is searched with the window (score - 16, score + 16) around the previous iteration's score, widened by half again after each fail low or fail high; the full window after a mate score |
| `ContHistory2` | check | false | `ContHistory` with a second table keyed by the move two plies back (own previous move); on its own it turns both tables on |
| `Improving` | check | false | a node whose static evaluation is above that of two plies earlier (same side; never in check) is "improving": reverse futility then uses a margin of 200 x (depth - 1), late-move pruning (Lmp) keeps half the quiet moves at a node that is not improving, and late-move reductions (LmrLog) are one ply deeper there |
| `Iir` | check | false | internal iterative reduction (needs `Hash` > 0): a node of depth 4 or more with no table move is searched one ply less |
| `Singular` | check | false | singular extensions (needs `Hash` > 0): at depth 7 or more, with a table move whose entry is a lower or exact bound of depth - 3 or more and not a mate score, the other moves are searched to (depth - 1) / 2 with the window (s - 1, s), s = table score - 2 x depth; all failing low extends the table move by a ply, the others reaching beta ends the node with s, otherwise a table score of at least beta reduces the table move by a ply |
| `CutNode` | check | false | needs `Selective` and `LmrLog`: nodes are typed expected cut or expected all (the later moves of the root and of a principal node lead to cut nodes, the children of a cut node are all nodes and of an all node cut nodes, a reduced probe is always a cut node); a late quiet move at an expected cut node is reduced one ply more |
| `SeePrune` | check | false | at a node that is not principal and not in check, at depth 6 or less, a move after the first whose static exchange value is below -100 x depth (a capture) or -16 x depth squared (a quiet move that does not give check) is skipped; never the table move or a promotion |
| `HistPrune` | check | false | with `HistoryMalus`: at a node that is not principal and not in check, at depth 3 or less, a quiet move after the first (not the table move, a killer, the counter move or a threat escape, giving no check) whose ordering score (history plus continuation history) is below -2,500 x depth is skipped |
| `DeepPrune` | check | false | wider shallow pruning: reverse futility (Rfp) to depth 8 at 85 per ply, futility (Futility) to depth 6 at 50 + 100 per ply, late-move pruning to depth 8 (on even without `Lmp`) and the exchange pruning of `SeePrune` (on even without it) |
| `KeepHash` | check | false | **Lichess mode** (AGENTS.md): with `Hash` above 0, the fixed table is kept from one `go` to the next instead of starting empty, and entries of older searches are replaced first. `ucinewgame` and every `setoption` empty it. The result depends on the searches before it |
| `FastSearch` | check | false | the second search, written for strength (`core/fast_search.hpp`), instead of the first one; it uses `Hash` (0 means 64), `Threads`, `ClockSearch`, `KeepHash`, `EndgameScale` and `EvalFile` and ignores every other search option. A board that no game can reach (for example with a king missing, or with the side that has just moved in check) is searched by the first search instead |
| `ClockSearch` | check | false | **Lichess mode** (AGENTS.md): a timed `go` is searched against the clock instead of a node budget; see "ClockSearch" below. Never used for measurements |
| `Threads` | spin 1..16 | 1 | **Lichess mode**: search threads (Lazy SMP, see below). 1 is the deterministic single-threaded search; above 1 results depend on timing. Never used for measurements |
| `OrderFile` | string | empty | a small network that adds to the ordering score of quiet moves at plies 0 to 2; format and arithmetic in `core/order_net.hpp` |
| `EvalFile` | string | empty | an exported network (`scripts/export_net_for_core.py`); empty, or `<empty>`, means the classic evaluation |

Adding an option is one line in `Engine::options()` in `main.cpp` (a `string` option also needs a case in `set_option`).

### ClockSearch ("Lichess mode")

Off by default; with it off nothing above changes (the same moves, scores and node counts). It exists for
games played on a real clock, where a node budget wastes time or flags when the machine is busy. It is
never used for a measurement or for any Elo or parity number, and `go depth` / `go nodes` are unaffected.

With it on, `go wtime/btime/winc/binc [movestogo]` and `go movetime` run no benchmark and make no node
budget. The search reads a steady clock every 1,024 nodes (`FastSearch`: every 512; no other part of the core reads one
while searching) and uses two limits from `core/timeman.*`, counted from the moment `go` arrived (`limits ...` prints them):

```
avail = max(0, time_left - MoveOverhead)
soft  = avail / (movestogo or 25) + 3/4 * increment
hard  = min(5 * soft, 2/5 * avail)          soft = min(soft, hard)
movetime T: soft = hard = max(0, T - MoveOverhead)
```

Iterative deepening starts no new iteration once `soft` has passed. `soft` is x1.5 when the best move
changed in the last iteration and x0.7 when it has been the same for four iterations (never above
`hard`). At `hard` the running iteration is abandoned and the best move of the last completed iteration is
returned; the first iteration always completes. A position with one legal move is answered after the
first iteration. An explicit `nodes` or `depth` in the same `go` still applies. At most 40% of the
remaining time is ever planned, so a clock of one second or more does not flag.

`FastSearch` keeps the same two limits, but decides for itself when `soft` has passed. After each iteration it multiplies
`soft` by a factor that is larger while the best move keeps changing, while other moves take many of the nodes and while
the score falls, and smaller when nothing is in doubt (the `time_` numbers in `core/fast_search.hpp`).

### Threads (Lazy SMP, "Lichess mode")

`Threads` 1 (the default) is the search that existed before the option: the same moves, scores and node counts.
Above 1 the search is not reproducible and is never used for a measurement or a reported number (AGENTS.md).

* The main thread runs exactly the single-threaded search and alone decides the move, score and depth. The other
  `Threads - 1` helpers search the same root; when the main thread is done (depth, node or clock limit) it raises
  a flag, the helpers stop within 1,024 nodes, and it waits for them. Helpers run on 16 MB stacks.
* The helpers share only the transposition table. It must be the fixed table: with `Hash` 0 a search with more than
  one thread uses 64 MB. Each thread has its own history, killers, counter moves, continuation history,
  repetition keys and evaluator state (the incremental accumulators of the integer network and of kb2 are
  created per thread by `Evaluator::start`; only the immutable weights are shared).
* The table is lock-free: an entry is two 64-bit words, the second the first's data XOR the position hash, read and
  written with relaxed atomics. A reader accepts an entry only when the two words fit the hash it looks for, so an
  entry torn by two writers is simply not found. With one thread the table behaves exactly as before.
* Depth variation: helper `h` skips the iterations `d` with `((d + phase) / size)` odd, with the size and phase
  tables of Stockfish's Lazy SMP (iteration 1 is never skipped), so helpers do not repeat the main thread's work.
* `go nodes N`: the limit counts the main thread's nodes; the `nodes` of the `info` line is the sum over all
  threads. `go depth N` stops when the main thread has finished depth N.
* With `ClockSearch` the main thread alone reads the clock (soft and hard limit as above) and ends the helpers.
* A timed `go` **without** `ClockSearch` (the node-budget path) is always searched on one thread: its budget is
  planned from one thread's measured speed and it stays deterministic.
* Builds that keep global counters (`CORE_ORDER_STATS`, `CORE_CHECK_EVAL_STATE`) always search on one thread.

With `FastSearch` some of this is different:

* The threads vote on the move. Each votes for its own best move, with a weight that grows with its score and depth, so
  the move, score and depth can come from a helper. A mate score counts before any vote.
* Every thread searches every depth. They drift apart by themselves, through the shared table.
* The table is another one: clusters of three 10-byte entries, recognised by 16 bits of the key. An entry can be wrong or
  torn between two writers, so a table move is checked for legality before it is played.
* The helpers stop within 512 nodes.

### Shallow pruning and the check extension (issue 109, stage 2)

`Rfp`, `Futility`, `Lmp`, `CheckExt` and `QsDeltaChecks` are off by default and independent of each
other; with all of them off the search is, node for node, the search that did not have them.

* **Principal node.** Without `Pvs` the search has no null-window principal variation search, so "window wider
  than one" holds nearly everywhere and says nothing. A node is principal here when it lies on the
  chain of first moves from the root: the first root move (the previous iteration's best move) and,
  below it, each node's first move, all searched with the full window. Nothing on that chain is pruned.
  A root move searched later is not principal, so if it turns out best it was not protected while it
  was searched (there is no re-search of it).
* **No pruning in check and none against a mate bound.** `Rfp`, `Futility` and `Lmp` do nothing when
  the side to move is in check or when alpha or beta is a mate score (|score| above 29,872). An open
  bound (plus or minus 1,000,000, meaning "no bound yet") is not a mate score, but `Rfp` needs a finite
  beta and `Futility` a finite alpha. `Futility` and `Lmp` never skip the first move of a node, the
  hash move, a promotion, a capture or a move that gives check, and never once the best score found
  at the node is a mated score, so a node always returns a score that was searched.
* **The static evaluation** is taken at most once per node through the evaluator, before any move is
  made, and is shared by `Rfp`, `Futility` and the null-move test; it works with the classic evaluation
  and both network formats. With the options off it is called exactly as before.
* **`CheckExt`** adds one ply at a node in check. It is bounded in two ways: only while
  `ply < 2 * (depth of the iteration)` (so the first iteration, which cannot be aborted, extends at most
  twice) and only while `ply + depth + 1 <= 96` (an extension raises `ply + depth` by one, every other
  step leaves it unchanged, so no line is longer than 96 plies whatever the checks); and the node budget
  ends every iteration after the first as before.
* **`QsDeltaChecks`** exempts a capture that gives check from the `QsDelta` bound. The check is made only
  for a capture that the bound would skip.

### Move ordering (issue 109, stage 3)

`HistoryMalus`, `CounterMove`, `ContHistory`, `SeeOrder` and `ThreatOrder` are off by default and independent of
each other. None changes which moves a node may search, only the order (and so what null-move pruning, the late-move
reductions and the stage 2 options, which depend on the order, then do); with all of them off the search is, node for
node, the search that did not have them. They act in the main search only: the capture search orders by the same rules as before (its check evasions read the history table, which `HistoryMalus` fills differently).

The ordering score of a move at a node of the main search, best first: hash move 10,000,000; captures and
promotions from 1,000,000 (most valuable victim, least valuable attacker); first killer 900,000; second killer
800,000; counter move 750,000; a move out of a threat 710,030 to 710,090; the other quiet moves by history, at most
700,000; with `SeeOrder`, a capture that loses material by static exchange (`core/see.hpp`) from -1,000,000 (same
order among them), below every quiet move. Ties keep the generator's order.

* **`HistoryMalus`.** A quiet move that causes a cut-off at depth d gets a bonus of `16 d^2` (at most 1,600), and the
  quiet moves searched before it at that node (at most the first 64) get the same amount taken away, in the history
  of the side to move (indexed by from and to square). The update is bounded: `h += b - h * |b| / 16384`, so a score
  never leaves [-16384, 16384] and one near its limit moves little (old information fades). Without the option the
  history is as before: `d^2` added, all scores halved when one passes 1,000,000.
* **`CounterMove`.** One quiet move per (side to move, piece and target square of the previous move): the last quiet
  move that caused a cut-off after it. Not at the root, and not after a null move. It sits between the second killer
  and the history, and a killer that is also the counter move keeps the killer's score.
* **`ContHistory`.** A table indexed by (side to move, previous move's piece and target, this move's piece and target),
  16-bit scores bounded as above. A quiet move that causes a cut-off gets the bonus of `HistoryMalus` and the quiet moves tried before it the
  same malus, in these tables, whether or not `HistoryMalus` is on; its score is added to the move's history in the ordering (still
  capped at 700,000). Not at the root and not after a null move. `qs_check` also has `conthist2`, the same table
  for the move two plies back as well (a second table, measured, not offered over UCI).
* **`SeeOrder`.** Moves that do not lose material by static exchange evaluation keep their place before the killers.
  The static exchange does not model pins (see `core/see.hpp`), so a capture it calls losing may be good.
* **`ThreatOrder`.** Threatened pieces: our knights, bishops, rooks and queens that the other side attacks with a piece
  of lower value (P 100, N and B 300, R 500, Q 900), or attacks while none of ours defends them. Pawns and the king are not
  included. A quiet move of one of them is ordered `710,000 + 10 * (piece value in 1, 3, 3, 5, 9)` ahead of history, but
  behind the killers and the counter move, unless the piece lands where it is attacked by a cheaper piece, or is
  attacked and undefended (attacks counted with the piece on its new square and off its old one).

The tables are per search (a new `go` starts them empty), so the same position and limits give the same move,
score and node count. Measurement builds (`-DCORE_ORDER_STATS`, `core/tools/qs_check.cpp --order` and `--trace`)
count first-move cut-offs and print the ordering of every node; the UCI binary has none of that.

### Deeper selective search

`LmrLog`, `NullDynamic`, `Hash` and `QsTt` are off by default (`Hash` 0); with all of them off the search is,
node for node, the search that did not have them. `LmrLog` and `NullDynamic` act only with `Selective`, `QsTt`
only with `Hash` above 0.

* **`LmrLog`.** The n-th move (from 1) at depth d is reduced by `0.75 + ln d * ln n / 2.25` plies (rounded
  down), one less for a killer, one less on the principal line and, with `HistoryMalus`, one less (more) per
  8,192 of good (bad) history; then capped so the reduced search keeps at least one ply. Quiet moves and
  captures that lose material by static exchange are reduced; never another capture, a promotion, a move that
  gives check, a move at a node in check, the first move of a node or the first two on the principal line.
  A reduced null-window probe that beats alpha is searched again at full depth with the null window, and only
  then, if it lands inside (alpha, beta), with the full window.
* **`NullDynamic`.** The pass is searched to `depth - (3 + depth / 3 + min(3, (eval - beta) / 200))` instead
  of `depth - 3`. The rest is as before: depth at least 3, not in check, not after a pass, beta not a mate
  score, static evaluation at least beta, and the side to move has a piece other than pawns and king.
* **`Hash`.** Buckets of four 16-byte entries (a 64-bit hash of the key as its check, score, static
  evaluation, move, depth, bound). Replacement: the entry of the same position (kept if a capture-search result
  would replace a main-search one, or if it is more than two plies deeper and the new result is a bound),
  otherwise an empty entry, otherwise the shallowest. The table is allocated empty at every `go`, so the same
  position and limits give the same move, score and node count. Unlike the reference table, two positions
  share an entry when their 64-bit hashes are equal; the table move is only compared with the node's legal
  moves, so nothing illegal can be played. A stored static evaluation is reused instead of evaluating again.
* **`QsTt`.** The capture search looks the position up (any entry may end the node, as its bound allows),
  reuses a stored evaluation for standing pat, tries the table move first, and stores its result at depth 0.

Measured on eight middlegame positions with the shipped integer network and the other baseline options, the
fixed table alone ran about 10% faster than the reference table, and `QsTt` cost about 17% of the speed for
about half a ply at a fixed node count, so the Lichess baseline leaves `QsTt` off. Measurement builds (`-DCORE_ORDER_STATS`) count table probes and hits,
reductions and their re-searches, null moves and their cut-offs; `qs_check --ttstats` prints the table's use,
and a UCI binary built that way prints its counters to standard error after every search.

### The network and selective search

`EvalFile` takes either kind of network file; the file's first four bytes choose the evaluator.
`CBNN` is the exact network (`core/nnue.hpp`, written by `scripts/export_net_for_core.py`), `CBNI` the
integer network (`core/nnue_int.hpp`, written by `scripts/export_net_for_core.py --format int`): 16-bit
first layer, activations clipped to 0..128, 16-bit output weights, integer arithmetic only, NEON on
arm64 with an identical portable fallback, and the first layer updated lazily (a move records its piece
changes; the accumulator is brought up to date when a position is first evaluated). The integer network
is a different function from the float network (the weights are quantised once, at export); its value is
what the header defines, and `chessbot/nn/core_reference.py` (`CoreIntNetworkEvaluator`) is bit-equal to it.

A third kind, `CBK2` (the "kb2" network, `docs/kb2-network.md`, `core/nnue_kb2.*`): 8 king buckets with
mirroring, 1,024 SCReLU units per view, 8 output heads by piece count. The loader checks header, size,
weight bounds and the FNV-1a checksum and refuses a damaged file with the reason. Its value is defined by
`chessbot/nn/kb2_reference.py` and equal to it for the portable, NEON and AVX2 kernels (AVX2 is chosen at
run time on x86). A king move that changes the king's bucket or mirror side refreshes the mover's view
through a per-(colour, bucket, mirror) accumulator cache that applies only the difference of piece sets.

The adapter between the search and the networks (the clamp, the per-move state, and the choice of loader by
the first four bytes) is `core/network_evaluator.hpp` and `.cpp`, shared by `main.cpp` and
`core/tools/selfplay.cpp`, so the self-play tool takes either kind of network file too.

With `EvalFile`, `Selective`, `QsSee` and `QsDelta` unset the engine is, byte for byte, the engine that had neither
(`results/core-wired-v1/baseline.json`). Setting `EvalFile` reads the weights at once, in the option
handler; a search never touches the file, and a file that cannot be loaded (missing, truncated,
checksum, unknown contract, hidden size other than 64, 128 or 256) prints `info string error ...`
and leaves the previous evaluator in place. A new `EvalFile` or `Selective` value makes the next
timed `go` measure the speed again (the benchmark runs the options in force).

The network's value is whatever `core/nnue.hpp` defines, clamped to +-29871 (`max_static_score` in
`search.hpp`), so a static evaluation never reads as a mate (the search treats scores above 29872 as
mates, and the `info` line prints them as such). The network is told about every move the search
makes and unmakes, null moves included, through `EvalState`; its first layer is updated from the
piece-change list, never refreshed during a search. The Python engine with
`chessbot/nn/core_reference.py` as its evaluator returns the same move, score, depth and node count
(`results/core-wired-v1/parity.json`).

Build flags for tests and measurements (`CORE_EXTRA_FLAGS="..." sh core/build.sh out`):

* `-DCORE_CHECK_EVAL_STATE`: every node compares the accumulator with a full refresh, and the state's
  depth with the ply, and aborts on a difference. After each `go` it prints `info string state checks N`.
* `-DCORE_NETWORK_REFRESH`: every network evaluation is a full refresh (what a stateless seam would do).
  It applies to the exact network only.
* integer network, no effect on any answer: `-DCORE_NNUE_NO_NEON` (portable code instead of NEON),
  `-DCORE_NNUE_EAGER` (piece changes applied at every move instead of at the first evaluation),
  `-DCORE_NNUE_NO_PREFETCH` (no request for the weight rows at every move),
  `-DCORE_NNUE_COUNTERS` (prints counts of moves, evaluations and accumulators computed when the process
  exits). With `-DCORE_CHECK_EVAL_STATE` the integer network's pending changes are applied to a copy at
  every node and compared with a full refresh, and every evaluation compares the real accumulator with one.
* sanitizers: `CORE_EXTRA_FLAGS="-O1 -g -fsanitize=address,undefined -fno-sanitize-recover=all"`.

## Stop and `go infinite`: the limitation

`core/search.*` cannot be interrupted and the front end is single threaded, so a
search that has started always runs to its limit before the next input line is
read. Therefore:

* `go infinite` and `go ponder` search with the fixed budget `InfiniteNodes`,
  print their `info` line at once, and **withhold `bestmove` until `stop`** (so a GUI that waits for `stop` sees one `bestmove`). If the
  GUI sends `stop` while the search is still running, it is read when the search
  ends and answered immediately.
* A new `position`, `go` or `ucinewgame` discards a withheld move.
* The first timed `go` of a process runs the benchmark (a fraction of a second,
  longer on a loaded machine), already counted off the clock. On a very small clock
  that first move can still flag; send `setoption name Nps value <n>` (the
  `bench` command prints a figure) to skip the benchmark.
* `stop` during a timed or depth/node search does nothing (the move was already
  sent); a `stop` with nothing waiting prints nothing.
* The engine does not ponder and does not advertise `Ponder`.
* The time spent is only as accurate as the node budget: a machine that slows
  down inside one search can overrun it. `MoveOverhead` and `SpeedPercent` are
  the margin; the 50-game table in `results/core-uci-v1/` shows how well it
  held under load.

### Principal variation search (issue 89)

`Pvs` is off by default and independent of every other option; with it off the search is, node for node, the
search that did not have it. It acts at the root and at every node of the main search (not in the capture search).

* The first move searched at a node gets the node's window. Each later move is first searched with the null window
  (alpha, alpha + 1) at full depth; if that scores above alpha and below beta it is searched again with (alpha, beta),
  also at full depth. A score of beta or more is a cut-off as before and a score of alpha or less is a fail low.
  At the root beta is open, so every scout that beats the best score so far is searched again. A node that already has a
  null window (beta = alpha + 1) scouts nothing.
* **Late-move reductions.** The reduced null-window probe (alpha, alpha + 1) stays the first search of a reduced move; if it beats alpha the move is
  searched at full depth with the null window and only a score inside (alpha, beta) is searched with the full window.
  Without `Pvs` a probe that beats alpha goes straight to the full window.
* **What it keeps.** The tie rule (only a strictly higher score replaces the best move), transposition-table
  bounds and mate distances, draw handling, the principal line (the chain of first moves) and the result of the last
  completed iteration when the node budget ends the search in the middle of a scout or a re-search.
* The measurement build (`-DCORE_ORDER_STATS`, `qs_check --order`) counts the scouts and the re-searches.
