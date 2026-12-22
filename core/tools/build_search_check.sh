#!/bin/sh
# Builds the standalone search check program (no UCI front end). Usage:
#   sh core/tools/build_search_check.sh [output path]
set -eu
src=$(dirname "$0")/..
exec "${CXX:-c++}" -std=c++17 -pthread -O3 -DNDEBUG -Wall -Wextra -Wpedantic \
    "$src/board.cpp" "$src/evaluate.cpp" "$src/search.cpp" "$src/tools/search_check.cpp" \
    -o "${1:-$src/tools/search-check}"
