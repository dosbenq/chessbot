#!/bin/sh
# Build the quick match and tuning tool: every core/*.cpp except main.cpp plus core/tools/duel.cpp, with the fast
# search's parameters variable (CORE_TUNE).
#   sh core/tools/build_duel.sh [output]
# CXX selects the compiler, DUEL_FLAGS replaces the default optimisation flags.
set -eu
src=$(dirname "$0")/..
out=${1:-$src/tools/duel}
set --
for f in "$src"/*.cpp; do
    [ "$(basename "$f")" = main.cpp ] && continue
    set -- "$@" "$f"
done
# shellcheck disable=SC2086
exec "${CXX:-c++}" -std=c++17 -pthread -DCORE_TUNE ${DUEL_FLAGS:--O3 -DNDEBUG} -ffp-contract=off -Wall -Wextra -Wpedantic \
    "$@" "$src/tools/duel.cpp" -o "$out"
