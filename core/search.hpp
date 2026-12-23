#pragma once

#include <cstdint>
#include <memory>

#include "board.hpp"

namespace core {

struct Result {
    Move move;
    int score, depth;
    std::uint64_t nodes;
};

class OrderNet; // core/order_net.hpp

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
    // The size of this evaluator's scores: what it gives where the evaluators the fast search was first tuned with give
    // 100. The fast search divides by it, so that its margins mean the same with every evaluator.
    virtual int unit() const { return 100; }
};

// The hand-written evaluation, used whenever no evaluator is given.
const Evaluator& classic_evaluator();

// KeepHash ("Lichess mode", see AGENTS.md): the fixed table (Hash > 0) of earlier searches, kept for the next
// one. The owner clears it at a new game and whenever an option that changes scores changes; it must not be
// used by two searches at once.
class SearchMemory {
public:
    SearchMemory();
    ~SearchMemory();
    SearchMemory(const SearchMemory&) = delete;
    SearchMemory& operator=(const SearchMemory&) = delete;
    void clear();

    struct Impl; // defined in search.cpp
    std::unique_ptr<Impl> impl;
};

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
    // Deeper selective search. All off by default; with all off (and hash_mb 0) the search is exactly
    // what it was before they existed. See the comments in search.cpp for the formulas.
    // lmr_log (needs selective): late-move reductions from a log(depth) * log(move number) table,
    // adjusted by killers, history and the principal line, with a full-depth null-window search
    // before any full-window re-search. Replaces the 1-or-2-ply rule of selective.
    bool lmr_log = false;
    // null_dynamic (needs selective): the null move's reduction grows with depth and with how far the
    // static evaluation is above beta, instead of the fixed 2 plies.
    bool null_dynamic = false;
    // hash_mb: 0 keeps the unbounded-key table of the reference (wiped when it holds 500,000 entries).
    // Above 0, a fixed table of that many megabytes (buckets of four 16-byte entries, depth-preferred
    // replacement, never wiped during a search, verified by a 64-bit hash of the key). Still empty at
    // the start of every search, so the same position and limits give the same result.
    int hash_mb = 0;
    // qs_tt (needs hash_mb > 0): the capture search probes and stores the fixed table too.
    bool qs_tt = false;
    // EndgameScale: the static evaluation is scaled towards 0 where the side it favours cannot or
    // can hardly win (core/endgame_scale.hpp). Off by default; with it off nothing changes.
    bool endgame_scale = false;
    // ClockSearch ("Lichess mode", see AGENTS.md): the only place where the search reads a clock.
    // Off by default; with it off the search is exactly what it was before it existed. When on, a
    // steady clock is read every 1,024 nodes: the iteration that is running is abandoned at hard_ms
    // after the search starts (the result is the best move of the last completed iteration; the
    // first iteration always completes), and no iteration is started once soft_ms (adjusted by how
    // stable the best move has been, see timeman.hpp) has passed. A node or depth limit still applies.
    bool timed = false;
    std::int64_t soft_ms = 0, hard_ms = 0;
    // Lazy SMP ("Lichess mode", see AGENTS.md): the number of search threads. 1 (the default) is exactly the
    // single-threaded search. Above 1 the search is not deterministic: the helper threads share one fixed
    // table (Hash; 64 MB when Hash is 0) with the main thread, which alone chooses the move, and the
    // result depends on timing. A node limit applies to the main thread; Result::nodes counts all threads.
    int threads = 1;
    // Root search upgrades (search-upgrades branch). All off by default; with all off the search is exactly
    // what it was before they existed.
    // partial_root: when the node budget (or the clock) ends an iteration, the best move the unfinished
    // iteration had already proved better than the first root move (its score above the window, found
    // by a full-window search at the iteration's depth) is the result, instead of the last completed
    // iteration's move.
    bool partial_root = false;
    // aspiration: from iteration 5 the root is searched with the window (score - 16, score + 16) around
    // the previous iteration's score, widened by half again after each fail low or fail high.
    bool aspiration = false;
    // improving: a node is "improving" when its static evaluation is higher than that of the same side two plies
    // earlier (never when in check or when that node was in check). Reverse futility uses (depth - 1) * 200 as
    // its margin at an improving node, late-move pruning keeps half the quiet moves at a node that is not
    // improving, and late-move reductions (LmrLog) are one ply deeper there.
    bool improving = false;
    // iir (needs hash_mb > 0): internal iterative reduction: a node of depth 4 or more with no table move
    // (no entry, or an entry without a move) is searched one ply less.
    bool iir = false;
    // singular (needs hash_mb > 0): singular extensions. At a node of depth 7 or more whose table entry holds
    // a move, a lower or exact bound at depth - 3 or more and a score that is not a mate, every other move
    // is searched to (depth - 1) / 2 with the window (s - 1, s), s = table score - 2 * depth. If all fail low
    // the table move is searched one ply deeper; if the other moves reach beta, the node returns s (a
    // multi-cut); otherwise, when the table score itself is at least beta, the table move is searched one
    // ply less. Not at the root, and not inside such a verification search.
    bool singular = false;
    // cut_node (needs lmr_log): nodes are typed as in Stockfish: the root's later moves, and the later moves of a
    // principal node, lead to expected cut nodes; the children of a cut node are expected all nodes and the
    // children of an all node cut nodes (the reduced probe of a late move is always searched as a cut
    // node). A late quiet move at an expected cut node is reduced one ply more.
    bool cut_node = false;
    // see_prune: at a node that is not principal and not in check, at depth 6 or less, a move after the
    // first whose static exchange value is below -100 * depth (a capture) or -16 * depth^2 (a quiet move that
    // does not give check) is skipped; never the table move, a promotion, or when the best score is a mated one.
    bool see_prune = false;
    // hist_prune (acts only with history_malus, which lets a history go negative): at a node that is not
    // principal and not in check, at depth 3 or less, a quiet move after the first, not the table move, a
    // killer, the counter move or a threat escape, that gives no check and whose ordering score (history,
    // plus the continuation history) is below -2,500 * depth is skipped.
    bool hist_prune = false;
    // deep_prune: the shallow pruning rules reach further, with smaller margins: reverse futility to depth 8 at 85 per
    // ply (rfp, needs Rfp), futility to depth 6 at 50 + 100 per ply (needs Futility), late-move pruning to depth 8
    // (even without Lmp) and the static exchange pruning of SeePrune (even without SeePrune).
    bool deep_prune = false;
    // KeepHash ("Lichess mode"): when set and hash_mb > 0, the search uses this memory's table instead of an empty one,
    // so its result depends on the searches before it. Entries of older searches are replaced first. Null: off.
    SearchMemory* memory = nullptr;
    // OrderFile: a network that adds to the ordering score of quiet moves at plies 0 to 2 (core/order_net.hpp). It must
    // outlive the search. Null: off.
    const OrderNet* order_net = nullptr;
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
    // Search statistics (measurement only): main-search nodes, capture-search nodes, table probes
    // and hits (an entry for the position was found), late-move reductions and those whose reduced
    // probe beat alpha (searched again), null moves tried and those that cut.
    std::uint64_t main_nodes = 0;
    std::uint64_t q_nodes = 0;
    std::uint64_t tt_probes = 0;
    std::uint64_t tt_hits = 0;
    std::uint64_t lmr_reduced = 0;
    std::uint64_t lmr_researched = 0;
    std::uint64_t null_tries = 0;
    std::uint64_t null_cuts = 0;
    // The fixed table (Hash > 0) at the end of the last search: entries, and entries in use.
    std::uint64_t tt_capacity = 0;
    std::uint64_t tt_filled = 0;
};
extern OrderStats order_stats;
// When set, every search prints its counters to standard error (the measurement UCI binary sets it).
extern bool search_stats_to_stderr;
// With order_trace_on, every main-search node that orders its moves appends "E ply depth prev_piece
// prev_to [line] move:score ..." (the line is the moves from the root, a pass as 0000, the
// moves in the order they are searched with their ordering scores) and, when it ends, "X ply cut"
// (the move that raised alpha to beta, or "-"). Tests replay the stream against a model of the ordering.
extern bool order_trace_on;
extern std::vector<std::string> order_trace;
#endif

// History includes the root as the last element. Zero denotes an unset limit.
Result search(const Board& board, const std::vector<Key>& history, int depth, std::uint64_t nodes,
              const SearchOptions& options = SearchOptions{});

} // namespace core
