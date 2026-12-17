#!/bin/sh
# Builds the capture-search measurement program (no UCI front end). Usage:
#   sh core/tools/build_qs_check.sh [output path]
# CORE_EXTRA_FLAGS adds flags after the defaults, as in core/build.sh (sanitizers).
set -eu
src=$(dirname "$0")/..
# shellcheck disable=SC2086
exec "${CXX:-c++}" -std=c++17 -pthread -O3 -DNDEBUG -ffp-contract=off -Wall -Wextra -Wpedantic \
    ${CORE_EXTRA_FLAGS:-} "$src/board.cpp" "$src/evaluate.cpp" "$src/search.cpp" \
    "$src/tools/qs_check.cpp" -o "${1:-$src/tools/qs-check}"
