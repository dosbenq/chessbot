#!/bin/sh
# Build the self-play data generator: every core/*.cpp except main.cpp (the UCI front end)
# plus core/tools/selfplay.cpp. New engine sources are picked up without editing this list.
#   sh core/tools/build_selfplay.sh [output]
# CXX selects the compiler. SELFPLAY_FLAGS replaces the default optimisation flags, e.g.
#   SELFPLAY_FLAGS="-O1 -g -fsanitize=address,undefined -fno-sanitize-recover=all"
# -ffp-contract=off is part of the network's definition (see core/nnue.hpp), as in core/build.sh.
set -eu
src=$(dirname "$0")/..
out=${1:-$src/tools/selfplay}
set --
for f in "$src"/*.cpp; do
    [ "$(basename "$f")" = main.cpp ] && continue
    set -- "$@" "$f"
done
# shellcheck disable=SC2086
exec "${CXX:-c++}" -std=c++17 -pthread ${SELFPLAY_FLAGS:--O3 -DNDEBUG} -ffp-contract=off -Wall -Wextra -Wpedantic \
    "$@" "$src/tools/selfplay.cpp" -o "$out"
