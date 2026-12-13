#!/bin/sh
# Build the engine from every core/*.cpp (no list to keep up to date).
# Rule: the engine's only `main` is core/main.cpp. Programs with their own
# `main` live under core/tools/ (built by their own scripts, never swept in
# here, because only the top directory of core/ is globbed). A second `main`
# among the engine sources would fail to link or, worse, be picked silently,
# so it stops the build with a message instead. See core/docs/uci.md.
set -eu
src=$(dirname "$0")
out=${1:-$src/chessbot-core}

for f in "$src"/*.cpp; do
    [ -e "$f" ] || { echo "build.sh: no .cpp files in $src" >&2; exit 1; }
    [ "$(basename "$f")" = main.cpp ] && continue
    if grep -Eq '^[[:space:]]*(int|auto)[[:space:]]+main[[:space:]]*\(' "$f"; then
        echo "build.sh: $f defines main(); only core/main.cpp may. Move it to core/tools/." >&2
        exit 1
    fi
done
[ -f "$src/main.cpp" ] || { echo "build.sh: $src/main.cpp is missing" >&2; exit 1; }

# The sorted glob puts the sources in a fixed order; main.cpp is just one of them.
exec "${CXX:-c++}" -std=c++17 -O3 -DNDEBUG -Wall -Wextra -Wpedantic \
    "$src"/*.cpp -o "$out"
