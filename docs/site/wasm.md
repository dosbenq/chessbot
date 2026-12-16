# The engine in the browser (WebAssembly)

Issue #179, stage 2. The site analyses a player's games in their own browser, so the compiled
core (`core/`) is built as WebAssembly and runs in a Web Worker. It is the same engine: the same
sources, the same defining compiler flags, the same option table and the same network, and a
test proves it chooses the same move with the same score after the same number of nodes as the
native program on 153 positions.

## Build

Install Emscripten once, anywhere outside the repository (the build script never downloads
anything):

```sh
git clone https://github.com/emscripten-core/emsdk <emsdk folder>
cd <emsdk folder> && ./emsdk install latest && ./emsdk activate latest
```

Then, from the repository root, with either `em++` on `PATH` (`source <emsdk folder>/emsdk_env.sh`)
or `EMSDK` set to the emsdk folder:

```sh
sh scripts/build_wasm.sh            # into core/wasm/dist/ (git-ignored by core/wasm/.gitignore)
sh scripts/build_wasm.sh OUT_DIR    # anywhere else
```

Without Emscripten it stops with a message and builds nothing. The output folder holds:

| File | What | Bytes | Gzipped |
|---|---|---:|---:|
| `chessbot-core.wasm` | the engine | 249,039 | 99,641 |
| `chessbot-core.js` | Emscripten's loader (`createChessbotCore()`) | 59,718 | 16,730 |
| `eval_net.cbni` | the shipped network (integer format) | 394,804 | 236,830 |
| `engine-worker.js` | the worker and its promise API (copied from `core/wasm/`) | 6,426 | 2,428 |
| `demo.html` | a page that runs one search (copied from `core/wasm/`) | 2,015 | |

About 355 KB gzipped in all. Sizes are from Emscripten 7.0.5; they move a little with the
compiler version.

`eval_net.cbni` is `chessbot/nn/weights/eval_net.npz` exported by `scripts/export_net_for_core.py
--format int`, the exporter and format the web2 launcher uses. The script runs it with
`uv run python` (set `PYTHON` to use another interpreter with numpy and python-chess, or
`SKIP_NET=1` to skip it). The network is a separate file rather than embedded so the browser can
cache it apart from the engine.

### How the build keeps the engine identical

* Sources: every `core/*.cpp` except `main.cpp`, plus `core/wasm/wasm_api.cpp`, which includes
  `core/main.cpp` with its `main` renamed. The option table, `setoption` parsing, `EvalFile`
  loading and `position` parsing are therefore the native program's own code, not a copy.
  Nothing under `core/` outside `core/wasm/` is changed.
* Flags: the defining flags of `core/build.sh` (`-std=c++17 -O3 -DNDEBUG -ffp-contract=off`),
  plus `-msimd128` (128-bit SIMD: the compiler vectorises the network's integer sums, which
  doubles the speed and cannot change an integer result) and `-fwasm-exceptions` (the search
  stops at its node limit by throwing). An 8 MB stack as on Linux, and a heap that grows for the
  `Hash` table (64 MB on the site; at most 2 GB in all).
* `cb_analyse` calls `search()` with `Engine::search_options()`, exactly what `go nodes N` does,
  and formats the `info` line with the native `print_info`. It reads no clock.

## Use from a page

```html
<script src="engine-worker.js"></script>
<script>
  const engine = new ChessbotEngine();          // starts engine-worker.js as a Worker
  const r = await engine.analyse({fen: "...", nodes: 20000});         // optional: moves: [...]
  // r = {bestmove: "e2e4", score: 25, mate: null, depth: 6, nodes: 20000,
  //      pv: ["e2e4"], info: "info depth 6 score cp 25 nodes 20000", raw: 25}
</script>
```

* The worker loads `chessbot-core.js`, `.wasm` and `eval_net.cbni` from its own folder, sets the
  web2 baseline options (`Selective QsSee Rfp Futility CheckExt LmrLog NullDynamic Hash=64 Pvs
  SeeOrder EndgameScale`, see `docs/web2.md`) and the network. `new ChessbotEngine({options,
  net})` replaces either (`net: ""` is the classic evaluation); `setOption(name, value)` changes
  one later.
* `score` is centipawns from the side to move; `mate` is moves to mate (negative: the side to move
  is mated); one of them is `null`. `raw` is the engine's internal score. A position with no legal
  move gives `bestmove: "0000"` and `nodes: 0`, as `go` does. A bad FEN or an illegal move
  rejects the promise with the engine's message.
* `pv` holds only the best move: the core does not report a longer principal variation.
* Requests are answered one at a time, in order. A search cannot be interrupted (as in the
  native core); `terminate()` stops the worker. Limits are nodes only, so the answer is the same
  on every machine.
* Workers do not run from `file://`; serve the folder over http, e.g.
  `python3 -m http.server -d core/wasm/dist` and open `/demo.html`. Serve `.wasm` as
  `application/wasm` for streaming compilation (Python's server does).

## Parity and the browser check

```sh
EMSDK=<emsdk folder> uv run pytest -q tests/test_wasm_parity.py
```

The test builds both engines from the checkout into a temporary folder and searches all 153
positions of `tests/data/engine_golden.json` (openings, middlegame playouts, sparse endgames,
checks, mates, repetitions; each a FEN and the moves to the root, so history counts) at 20,000
nodes, under Node with `core/wasm/node-run.js` and natively over UCI, and requires the same
`bestmove` line and the same `info` line (depth, score, node count) for every position. Two option
sets: the web2 baseline with the shipped network, and the defaults with the classic evaluation.
Every search starts with empty tables in both engines. It also checks error answers, and loads
`demo.html` in headless Chromium through Playwright (`core/wasm/demo-check.js`, a local http
server) and compares its search with the native one.

The test skips, saying why, when Node, a C++ compiler, Emscripten, or the Playwright package or
browser is missing.

## Speed

```sh
EMSDK=<emsdk folder> uv run python tests/test_wasm_parity.py --speed --nodes 200000 --rounds 3
```

The first 15 golden positions at 200,000 nodes each, baseline options and network. Native time
is measured around each `go` of a warm process; WebAssembly time around each call in Node. Same
machine, one run (4 cores shared with other work, load about 2.5):

| Round | Native (nodes/s) | WebAssembly in Node 22 (nodes/s) | Ratio |
|---|---:|---:|---:|
| 1 | 959,842 | 1,046,233 | 1.09 |
| 2 | 972,699 | 833,926 | 0.86 |
| 3 | 966,836 | 994,067 | 1.03 |

Native is `core/build.sh` with GCC 13 (no `-march`, so baseline x86-64 SSE2); WebAssembly is
Emscripten 7.0.5 with `-msimd128` under Node 22. The two are about equal. Without `-msimd128`
the WebAssembly build ran at about 0.4 of native. Browsers run the same WebAssembly engine as
Node (V8 in Chromium) or a comparable one; they were not measured here.
