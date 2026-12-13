#pragma once

#include "board.hpp"

namespace core {

struct Result {
    Move move;
    int score, depth;
    std::uint64_t nodes;
};

int evaluate(const Board& board);
// History includes the root as the last element. Zero denotes an unset limit.
Result search(const Board& board, const std::vector<Key>& history, int depth, std::uint64_t nodes);

} // namespace core
