#!/bin/sh
# Build the compiled core as WebAssembly (issue #179, stage 2). See docs/site/wasm.md.
#
#   sh scripts/build_wasm.sh [OUT_DIR]        (default core/wasm/dist, git-ignored)
#
# Writes OUT_DIR/chessbot-core.js and .wasm (the engine), OUT_DIR/eval_net.cbni (the shipped
# network, chessbot/nn/weights/eval_net.npz in the core's integer format, made by the same
# exporter the web2 launcher uses) and copies engine-worker.js and demo.html next to them.
#
# Needs Emscripten: `em++` on PATH, or EMSDK pointing at an activated emsdk checkout. This
# script never downloads anything. The network export runs `uv run python` (set PYTHON to
# use another interpreter that has numpy and python-chess); SKIP_NET=1 skips it.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
core="$root/core"
out=${1:-$core/wasm/dist}

if ! command -v em++ >/dev/null 2>&1; then
    # An activated emsdk keeps em++ in upstream/emscripten and its settings in .emscripten.
    if [ -n "${EMSDK:-}" ] && [ -x "$EMSDK/upstream/emscripten/em++" ]; then
        PATH="$EMSDK/upstream/emscripten:$PATH"
        [ -z "${EM_CONFIG:-}" ] && [ -f "$EMSDK/.emscripten" ] && EM_CONFIG="$EMSDK/.emscripten"
        export PATH EM_CONFIG
    fi
fi
if ! command -v em++ >/dev/null 2>&1; then
    echo "build_wasm.sh: em++ (Emscripten) not found. Install and activate Emscripten (emsdk), then put em++ on" >&2
    echo "PATH (source <emsdk>/emsdk_env.sh) or set EMSDK to the emsdk folder. Nothing was built." >&2
    exit 1
fi

# Same source rule as core/build.sh: every core/*.cpp except the native entry main.cpp, which
# core/wasm/wasm_api.cpp compiles itself (with `main` renamed) so the option table is shared.
sources=""
for f in "$core"/*.cpp; do
    [ "$(basename "$f")" = main.cpp ] && continue
    sources="$sources $f"
done
mkdir -p "$out"

# The defining flags of core/build.sh (-std=c++17 -O3 -DNDEBUG -ffp-contract=off) and then
# what WebAssembly needs:
#   -msimd128            128-bit SIMD (every current browser and Node 16+): the compiler
#                        vectorises the network's integer sums, about twice the speed. Integer
#                        arithmetic, so the results are the same (the parity test checks).
#   -fwasm-exceptions    the search stops at its node limit by throwing; native exceptions keep
#                        that fast (Emscripten's default would abort on any throw).
#   STACK_SIZE=8MB       the native default stack; the search recurses (Emscripten's is 64 KB).
#   ALLOW_MEMORY_GROWTH  the Hash option allocates its table per search (64 MB for the site).
#   MAXIMUM_MEMORY=2GB   so Hash above about 1900 is refused by allocation, never wraps.
#   MODULARIZE           one factory, createChessbotCore(), usable from a worker and from Node.
#   FORCE_FILESYSTEM     the network is written into the in-memory filesystem and given to
#                        EvalFile, exactly as the native engine reads a file.
# shellcheck disable=SC2086
em++ -std=c++17 -O3 -DNDEBUG -ffp-contract=off -Wall -Wextra -Wpedantic \
    -msimd128 -fwasm-exceptions \
    ${CORE_WASM_EXTRA_FLAGS:-} \
    $sources "$core/wasm/wasm_api.cpp" \
    -sSTACK_SIZE=8MB -sINITIAL_MEMORY=32MB -sALLOW_MEMORY_GROWTH=1 -sMAXIMUM_MEMORY=2GB \
    -sMODULARIZE=1 -sEXPORT_NAME=createChessbotCore -sENVIRONMENT=web,worker,node \
    -sFORCE_FILESYSTEM=1 \
    -sEXPORTED_FUNCTIONS=_cb_setoption,_cb_analyse \
    -sEXPORTED_RUNTIME_METHODS=ccall,cwrap,FS \
    -o "$out/chessbot-core.js"

cp "$core/wasm/engine-worker.js" "$core/wasm/demo.html" "$out/"

if [ "${SKIP_NET:-0}" != 1 ]; then
    # shellcheck disable=SC2086
    (cd "$root" && ${PYTHON:-uv run python} scripts/export_net_for_core.py "$out/eval_net.cbni" --format int)
fi

echo "build_wasm.sh: built into $out"
ls -l "$out"
