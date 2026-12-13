#!/bin/sh
set -eu
src=$(dirname "$0")
exec "${CXX:-c++}" -std=c++17 -O3 -DNDEBUG -Wall -Wextra -Wpedantic \
    "$src/board.cpp" "$src/evaluate.cpp" "$src/search.cpp" "$src/main.cpp" \
    -o "${1:-$src/chessbot-core}"
