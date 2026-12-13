#pragma once

#include "board.hpp"

namespace core {

struct Result {
    Move move;
    int score, depth;
    std::uint64_t nodes;
};

int evaluate(const Board& board);

// Static evaluation in centipawns from the side to move's perspective. The
// search calls it for quiescence stand-pat scores and for null-move pruning.
// Implementations must be deterministic and must not change the board.
class Evaluator {
public:
    virtual ~Evaluator() = default;
    virtual int evaluate(const Board& board) const = 0;
};

// The hand-written evaluation, used whenever no evaluator is given.
const Evaluator& classic_evaluator();

struct SearchOptions {
    // Null-move pruning and late-move reductions, ported exactly from
    // chessbot/engine/search.py (Searcher(selective=True)). Off by default.
    bool selective = false;
    // Null selects classic_evaluator(). The evaluator must outlive the search.
    const Evaluator* evaluator = nullptr;
};

// History includes the root as the last element. Zero denotes an unset limit.
Result search(const Board& board, const std::vector<Key>& history, int depth, std::uint64_t nodes,
              const SearchOptions& options = SearchOptions{});

} // namespace core
