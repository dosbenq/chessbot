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
    // Move ordering, issue #109 stage 3. All off by default; with all off the search is exactly
    // what it was before they existed. None changes which moves are searched, only their order
    // (and so what the pruning and reductions that depend on the order do); see search.cpp.
    // history_malus: a quiet move that causes a cut-off lowers the history of the quiet moves
    // searched before it at the node, and history uses a bounded update (old information fades).
    bool history_malus = false;
    // counter_move: the quiet move that last refuted the opponent's previous move (its piece and
    // target square) is ordered directly after the killers.
    bool counter_move = false;
    // cont_history: a history of (previous move's piece and target, this move's piece and target)
    // is added to the ordering score of quiet moves. 0 off, 1 one ply back, 2 one and two plies back.
    int cont_history = 0;
    // see_order: captures that lose material by static exchange evaluation are searched after the
    // quiet moves instead of before the killers.
    bool see_order = false;
    // threat_order: a quiet move of a piece attacked by a cheaper piece, or attacked and undefended,
    // to a square where it is not in the same danger, is ordered ahead of the other quiet moves.
    bool threat_order = false;
    // Principal variation search, issue #89. Off by default; with it off the search is exactly what
    // it was before it existed. After the first move searched at a node, each later move is first
    // searched with the null window (alpha, alpha + 1) and, when that scores inside (alpha, beta),
    // searched again with the full window at full depth; at the root and at internal nodes. A late-move
    // reduction keeps its reduced null-window probe first; see the comments in search.cpp.
    bool pvs = false;
    // Reductions and windows, issue #109 stage 4. All off by default; with all off the search is exactly
    // what it was before they existed. Formulas and constants: search.cpp and core/docs/uci.md.
    // lmr_table: late-move reductions (with `selective`) from a table that grows with depth and move
    // number, one ply less on a principal node or for a move with good history, one more for bad history.
    bool lmr_table = false;
    // iir: internal iterative reduction: a node of depth >= 4 not in check whose table entry has no move
    // is searched one ply shallower.
    bool iir = false;
    // aspiration: from iteration 5 on the root is searched in a window around the last score,
    // widened when the score falls outside; an abort still returns the last completed iteration.
    bool aspiration = false;
    // keep_hash_move: a node that stores an upper bound keeps the table move already stored for that position.
    bool keep_hash_move = false;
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

#ifdef CORE_ORDER_STATS
// Measurement builds only (core/tools/qs_check.cpp --order): move ordering quality over the
// searches since the last reset. A cut-off node is a main-search node that ended with a move
// raising alpha to beta. Not part of the UCI binary.
struct OrderStats {
    std::uint64_t cutoff_nodes = 0;  // nodes with a cut-off by a move
    std::uint64_t first_move_cuts = 0; // ... where the first move in the order was that move
    std::uint64_t cut_index_sum = 0; // sum over cut-off nodes of the index of the cutting move (0 = first)
    // Pvs (issue #89): null-window searches at full depth made by the option (after the first move of a
    // node whose window is wider than one), and how many of them scored inside the window and were
    // searched again with the full window. A reduced probe that is searched again at full depth with
    // the same null window counts as a scout too.
    std::uint64_t pvs_scouts = 0;
    std::uint64_t pvs_researches = 0;
    // Searches that ended by the node budget while a full-window re-search was open (counted at the
    // catch in run(); the open count is the number of re-searches entered and not yet left).
    std::uint64_t pvs_aborts_in_research = 0;
    std::uint64_t pvs_open_researches = 0;
    // Aspiration (issue #109 stage 4): root searches that failed low or high and were repeated with a wider
    // window; searches that ended by the node budget while such a repeat was open (the root had already failed
    // once in that iteration), and the flag for it (not reset between searches by the tool, but by order_stats = {}).
    std::uint64_t asp_fail_lows = 0;
    std::uint64_t asp_fail_highs = 0;
    std::uint64_t asp_aborts_in_research = 0;
    std::uint64_t asp_open = 0;
    // LmrTable: reduced probes (null window) that scored above alpha, and the full-depth searches made after them.
    std::uint64_t lmr_probes_beating_alpha = 0;
    std::uint64_t lmr_researches = 0;
    // KeepHashMove: upper-bound stores that kept a table move that was already there; Iir: nodes searched shallower.
    std::uint64_t keep_hash_kept = 0;
    std::uint64_t iir_reductions = 0;
};
extern OrderStats order_stats;
// With order_trace_on, every main-search node that orders its moves appends "E ply depth prev_piece
// prev_to [line] move:score ..." (the line is the moves from the root, a pass as 0000, the
// moves in the order they are searched with their ordering scores) and, when it ends, "X ply cut"
// (the move that raised alpha to beta, or "-"). Tests replay the stream against a model of the ordering.
extern bool order_trace_on;
extern std::vector<std::string> order_trace;
#endif

// The base late-move reduction of LmrTable (before the history, principal-node and depth clamps) for a node
// of `depth` and a move that is the `count`-th searched (1 = the first); both are clamped to 64. Public so
// that a test can compare the integer table with the formula in floating point.
int lmr_base_reduction(int depth, int count);

// History includes the root as the last element. Zero denotes an unset limit.
Result search(const Board& board, const std::vector<Key>& history, int depth, std::uint64_t nodes,
              const SearchOptions& options = SearchOptions{});

} // namespace core
