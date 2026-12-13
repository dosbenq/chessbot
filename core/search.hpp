#pragma once

#include <memory>

#include "board.hpp"

namespace core {

struct Result {
    Move move;
    int score, depth;
    std::uint64_t nodes;
};

int evaluate(const Board& board);

// The largest magnitude a *static* evaluation may report to the search. It is
// strictly inside the non-mate range: the search treats |score| > 30000 - 128
// (mate minus the maximum ply, see search.cpp) as a forced mate, and main.cpp
// prints it as one. A network can output more than that (see issue #92), so an
// evaluator that is not bounded by construction must clamp to this value;
// chessbot/nn/core_reference.py does the same for the Python reference.
constexpr int max_static_score = 29'871;

// The evaluator's state along one line of play, for an evaluator that updates
// itself move by move instead of looking at each position afresh. The search owns
// one per search (Evaluator::start) and keeps it in step with the board it is
// looking at: push() when it makes a move (a null move included), pop() when it
// returns from that move, in strict last-in first-out order. Between a push and its
// pop, evaluate() describes the board that push was given.
class EvalState {
public:
    virtual ~EvalState() = default;
    // `after` is the board after one move; `changes` is what Board::after(move, &changes)
    // reported for it. A null move (pass) is pushed with the side to move flipped on
    // `after` and an empty change list.
    virtual void push(const Board& after, const PieceChanges& changes) = 0;
    virtual void pop() = 0;
    virtual int evaluate(const Board& board) = 0;
    // Number of pushes not yet popped: the ply of the current node.
    virtual int depth() const = 0;
    // Debug builds only (CORE_CHECK_EVAL_STATE): does the incremental state equal a
    // full recomputation from `board`?
    virtual bool consistent(const Board&) const { return true; }
};

// Static evaluation in centipawns from the side to move's perspective. The
// search calls it for quiescence stand-pat scores and for null-move pruning.
// Implementations must be deterministic and must not change the board.
class Evaluator {
public:
    virtual ~Evaluator() = default;
    virtual int evaluate(const Board& board) const = 0;
    // An evaluator that needs to be told about every move returns a state for the
    // search starting at `root` (the state's depth is 0 there); the search then asks
    // the state, never evaluate(), and keeps it in step. The default is stateless:
    // null, and evaluate() is called for each position.
    virtual std::unique_ptr<EvalState> start(const Board&) const { return nullptr; }
};

// The hand-written evaluation, used whenever no evaluator is given.
const Evaluator& classic_evaluator();

struct SearchOptions {
    // Null-move pruning and late-move reductions, ported exactly from
    // chessbot/engine/search.py (Searcher(selective=True)). Off by default.
    bool selective = false;
    // Capture search (quiescence) pruning, issue #109 stage 1. Both off by default; with
    // both off the search is exactly what it was before they existed.
    // qs_see: skip a capture whose static exchange evaluation (core/see.hpp) is negative.
    bool qs_see = false;
    // qs_delta: skip a capture (not a promotion) that cannot lift the stand-pat score to
    // alpha even with the victim's full value and a margin of 200 centipawns.
    bool qs_delta = false;
    // qs_delta_checks (needs qs_delta): never delta-prune a capture that gives check.
    bool qs_delta_checks = false;
    // Shallow-depth pruning and the check extension, issue #109 stage 2. All off by default;
    // with all off the search is exactly what it was before they existed. None of them acts
    // in check, on the principal line (the chain of first moves from the root), or when a
    // bound is a mate score; see the comments in search.cpp for margins and limits.
    // rfp: reverse futility: at depth <= 4 return static eval - 200 * depth when that is >= beta.
    bool rfp = false;
    // futility: at depth <= 3 skip quiet moves when static eval + 50 + 150 * depth <= alpha.
    bool futility = false;
    // lmp: at depth <= 4 stop searching quiet moves after the first 3 + depth * depth of them.
    bool lmp = false;
    // check_ext: search one ply deeper where the side to move is in check.
    bool check_ext = false;
    // Null selects classic_evaluator(). The evaluator must outlive the search.
    const Evaluator* evaluator = nullptr;
};

#ifdef CORE_CHECK_EVAL_STATE
// Debug builds: how many times the search compared an evaluator state with a full
// recomputation. Every node is compared (a node that goes straight into quiescence
// is compared twice), so this is at least the number of nodes searched with a stateful
// evaluator: a test that the check really ran.
extern std::uint64_t eval_state_checks;
#endif

// History includes the root as the last element. Zero denotes an unset limit.
Result search(const Board& board, const std::vector<Key>& history, int depth, std::uint64_t nodes,
              const SearchOptions& options = SearchOptions{});

} // namespace core
