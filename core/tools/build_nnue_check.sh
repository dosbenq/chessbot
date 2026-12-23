#!/bin/sh
# Build the standalone network check program (board and nnue sources only; no search, no main).
#   sh core/tools/build_nnue_check.sh [output]
# CXX selects the compiler. NNUE_CHECK_FLAGS replaces the default optimisation flags,
# e.g. NNUE_CHECK_FLAGS="-O1 -g -fsanitize=address,undefined -fno-sanitize-recover=all".
# -ffp-contract=off keeps the output layer free of fused multiply-add on every machine.
set -eu
src=$(dirname "$0")/..
exec "${CXX:-c++}" -std=c++17 -pthread ${NNUE_CHECK_FLAGS:--O3 -DNDEBUG} -ffp-contract=off -Wall -Wextra -Wpedantic \
    "$src/board.cpp" "$src/nnue.cpp" "$src/tools/nnue_check.cpp" \
    -o "${1:-$src/tools/nnue_check}"
