#include "search.hpp"

#include "see.hpp"

#include <algorithm>
#include <cstddef>
#include <cstdio>
#include <cstdlib>
#include <limits>
#include <unordered_map>

namespace core {

#ifdef CORE_CHECK_EVAL_STATE
std::uint64_t eval_state_checks = 0;
#endif
#ifdef CORE_ORDER_STATS
OrderStats order_stats;
bool order_trace_on = false;
std::vector<std::string> order_trace;
#endif

namespace {

constexpr int inf = 1'000'000;
constexpr int mate = 30'000;
constexpr int max_ply = 128;
constexpr int mate_bound = mate - max_ply;
constexpr int max_depth = 64;
static_assert(max_static_score < mate_bound, "static scores must stay below the mate band");
constexpr std::size_t tt_max_entries = 500'000;
constexpr int max_qcheck_plies = 6;

// QsDelta: an upper bound on what winning a piece can add to the evaluation (the larger
// of its opening and endgame material values in evaluate.cpp, rounded up), and a margin
// for the positional terms a capture can change.
constexpr std::array<int, 7> delta_victim{0, 100, 340, 370, 520, 1030, 0};
constexpr int delta_margin = 200;

// Shallow-depth pruning (issue #109 stage 2). Every one of these applies only when the node is
// not principal (not on the chain of first moves from the root, which gets the full window and
// whose result is the reported line), the side to move is not in check, and neither bound is a
// mate score (an open bound, +-inf, is not a mate score: there is just nothing to cut against).
//
// Rfp: at depth d <= 4, if static eval - 200 * d >= beta, return that. The static evaluation
// ignores threats the remaining d plies could resolve. On the positions and mates of stage 1 (not
// those of the stage 2 report): 100 per ply (a pawn) lost 3 of 79 proved mates in two at 20,000
// nodes, 150 lost 2, 200 lost none and still cut the nodes to depth 6 by 18%. Allowing depths 5 and
// 6 (margins of 1000 and 1200) changed that node count by 0.05%, so the ceiling is 4.
constexpr int rfp_max_depth = 4;
constexpr int rfp_margin_per_depth = 200;
// Futility: at depth d <= 3, a quiet non-promoting move that does not give check is skipped
// when static eval + 50 + 150 * d <= alpha (200, 350, 500). A quiet move changes the evaluation
// by positional terms only (the capture search resolves material at the horizon); 200 at depth 1
// covers two pawns of such terms, and the margin grows by 150 per extra ply for threats it
// creates. The first move of the node, the table move and every move once the best score found
// is a mated score are never skipped, so the node always returns a searched score.
constexpr int futility_max_depth = 3;
constexpr int futility_base = 50;
constexpr int futility_per_depth = 150;
// Lmp: at depth d <= 4, after the first 3 + d * d quiet non-promoting moves (4, 7, 12, 19) the
// remaining quiet moves that do not give check are skipped. The limit is generous because the
// ordering after hash move, captures and killers is only the history table.
constexpr int lmp_max_depth = 4;
constexpr int lmp_base = 3;
// CheckExt: one extra ply at a node whose side to move is in check, while ply < 2 * (depth of
// this iteration) and ply + depth stays below ext_sum_cap. An extension adds one to ply + depth
// and every other step leaves it unchanged, so no line is longer than ext_sum_cap plies,
// whatever the checks. The node budget still ends the search (every iteration after the first
// checks it at every node); the first iteration cannot abort, and there ply < 2 caps it at two
// extensions.
constexpr int ext_sum_cap = 96;

// Selective search tuning, as in chessbot/engine/search.py.
constexpr int null_reduction = 2;
constexpr int null_min_depth = 3;
constexpr int lmr_min_depth = 3;
constexpr int lmr_first = 3;
constexpr int lmr_deep_first = 6;
constexpr int lmr_deep_min_depth = 4;

constexpr std::array<int, 7> order_value{0, 1, 3, 3, 5, 9, 100};
constexpr int tt_move_score = 10'000'000;
constexpr int capture_base = 1'000'000;
constexpr int first_killer_score = 900'000;
constexpr int second_killer_score = 800'000;
constexpr int history_cap = 700'000;
constexpr int history_limit = 1'000'000;

// Move ordering options (issue #109 stage 3). The order of the scores, best first: hash move
// 10,000,000; captures (and promotions) from 1,000,000; first killer 900,000; second killer
// 800,000; counter move 750,000; a move out of a threat 710,000 to 710,090; quiet moves by history
// (capped at 700,000); with SeeOrder, a capture that loses material, below every quiet move.
//
// CounterMove sits right after the killers: the counter move is a quiet move the position has
// already refuted once, like a killer, but keyed by the opponent's last move instead of the ply.
constexpr int counter_move_score = 750'000;
// ThreatOrder: ahead of history and behind the killers and the counter move, which have a cut-off
// to their name; 10 per unit of the moved piece's value (knight 30 ... queen 90) puts the piece with
// the most to lose first.
constexpr int threat_base_score = 710'000;
// SeeOrder: a capture with a negative static exchange value keeps its MVV-LVA order but starts at
// -1,000,000, below any quiet move's score (history and continuation history stay above -100,000).
constexpr int losing_capture_base = -1'000'000;
// The bounded history update (HistoryMalus, and the continuation history tables): a score h moves
// by bonus - h * |bonus| / hist_max, so it never leaves [-hist_max, hist_max] and a score near its
// limit gains little from another bonus (old information fades). The bonus of a cut-off at depth d
// is 16 d^2, at most 1,600 (depth 10), a tenth of hist_max: about ten cut-offs of the same move
// at depth 10, or forty at depth 5, take a score to two thirds of its limit. The malus of a quiet
// move that failed to cut is the same size and the opposite sign.
constexpr int hist_max = 16'384;
constexpr int hist_bonus_per_depth_sq = 16;
constexpr int hist_bonus_cap = 1'600;
// A node tries at most this many quiet moves into its malus list (HistoryMalus, ContHistory); later ones are not penalised.
constexpr int tried_max = 64;

// LmrTable (issue #109 stage 4). The reduction of a late quiet move at depth d (>= 3) and move index i
// (0 = the first move searched; moves at index >= 3 qualify, as for the rule it replaces) is
//     r(d, i) = floor(0.75 + ln(d) * ln(i + 1) / 2.25)
// with d and i + 1 clamped to 64, computed in integers from lmr_ln_fp (below) so that every machine gets
// the same table: with a = lmr_ln_fp[d] and b = lmr_ln_fp[i + 1] (1024 * ln), r = (768 + a * b / 2304) / 1024.
// Samples: (3, 3) 1, (4, 6) 1, (6, 10) 2, (8, 20) 3, (10, 30) 4. The shape is the usual one: a move
// late in a deep node is the least likely to matter. Then, in this order: one ply less (-1) on a node
// of the principal chain, one ply less for a move with good history (history >= 4,096), one ply more for
// bad history (history < 0, which only HistoryMalus produces), and the result is clamped to [0, d - 2] so
// the reduced child is searched at depth 1 at least. Killers, captures, promotions, checking moves and
// the first three moves are never reduced, as before.
constexpr int lmr_table_max = 64;
constexpr std::array<int, lmr_table_max + 1> lmr_ln_fp{
    0, 0, 710, 1125, 1420, 1648, 1835, 1993, 2129, 2250, 2358, 2455, 2545, 2627, 2702, 2773, 2839,
    2901, 2960, 3015, 3068, 3118, 3165, 3211, 3254, 3296, 3336, 3375, 3412, 3448, 3483, 3516, 3549,
    3580, 3611, 3641, 3670, 3698, 3725, 3751, 3777, 3803, 3827, 3851, 3875, 3898, 3921, 3943, 3964,
    3985, 4006, 4026, 4046, 4066, 4085, 4104, 4122, 4140, 4158, 4175, 4193, 4210, 4226, 4243, 4259};
constexpr int lmr_good_history = 4'096;

// Iir: depth at or above which a node without a table move is searched one ply shallower. Below 4 the
// shallower search would be depth 2 or less, where a hash move saves too little to pay for the lost ply.
constexpr int iir_min_depth = 4;

// Aspiration: iterations from this depth on search the root in (score - 30, score + 30) around the last
// completed iteration's score. A bound that fails is widened on that side by the current delta, which
// starts at 30 and grows by half each time (30, 45, 67, ...); at 1,000 the side is opened (infinite). A
// fail low also pulls the upper bound down to the middle of the window, as usual. A previous score that
// is a mate score gets the full window.
constexpr int asp_min_depth = 5;
constexpr int asp_delta = 30;
constexpr int asp_open_at = 1'000;

// A zero-initialized move has identical from and to squares.
constexpr Move no_move{};

struct KeyHash {
    std::size_t operator()(const Key& key) const {
        std::uint64_t hash = 0xcbf29ce484222325ULL;
        const auto mix = [&hash](std::uint64_t field) {
            hash = (hash ^ field) * 0x100000001b3ULL;
        };
        for (int piece = PAWN; piece <= KING; ++piece) {
            mix(key.pieces[piece]);
        }
        mix(key.white);
        mix(key.rights);
        mix(2 * (key.ep + 1) + key.turn);
        // Spread bitboard changes across the hash's high and low bits.
        return static_cast<std::size_t>(hash ^ (hash >> 32));
    }
};

enum class Bound { exact, lower, upper };

struct Entry {
    int depth;
    Bound bound;
    int score;
    Move move;
};

struct OrderedMove {
    Move move;
    int score;
    std::size_t index;
};

struct AbortSearch {};

// The move that led to a node: the piece that moved (1..6) and its target square. Piece 0 is
// "none": the root, and the node after a null move.
struct PrevMove {
    int piece = 0;
    int to = 0;
};

// What move ordering needs to know about a node besides the board.
struct OrderContext {
    PrevMove prev1, prev2; // one and two plies back (own previous move for prev2)
    Move counter;          // the counter move for prev1, or no_move
    Bits threatened = 0;   // squares of our pieces that are attacked by a cheaper piece or hang
};

// Pops the evaluator state when a move made on it goes out of scope, however it
// does (return, break or an abort of the search). Null for a stateless evaluator.
class StatePop {
public:
    explicit StatePop(EvalState* state) : state_(state) {}
    StatePop(const StatePop&) = delete;
    StatePop& operator=(const StatePop&) = delete;
    ~StatePop() {
        if (state_) state_->pop();
    }

private:
    EvalState* state_;
};

class ClassicEvaluator final : public Evaluator {
public:
    int evaluate(const Board& board) const override {
        return core::evaluate(board);
    }
};

class Search {
public:
    Search(const Board& board, const std::vector<Key>& history, std::uint64_t nodes,
           const SearchOptions& options)
        : keys_(history),
          selective_(options.selective),
          qs_see_(options.qs_see),
          qs_delta_(options.qs_delta),
          qs_delta_checks_(options.qs_delta_checks),
          rfp_(options.rfp),
          futility_(options.futility),
          lmp_(options.lmp),
          check_ext_(options.check_ext),
          history_malus_(options.history_malus),
          counter_move_(options.counter_move),
          cont_plies_(options.cont_history < 0 ? 0 : options.cont_history > 2 ? 2 : options.cont_history),
          see_order_(options.see_order),
          threat_order_(options.threat_order),
          pvs_(options.pvs),
          lmr_table_(options.lmr_table),
          iir_(options.iir),
          aspiration_(options.aspiration),
          keep_hash_move_(options.keep_hash_move),
          eval_(options.evaluator ? *options.evaluator : classic_evaluator()),
          node_limit_(nodes ? nodes : std::numeric_limits<std::uint64_t>::max()),
          state_(eval_.start(board)) {
        if (keys_.empty()) {
            keys_.push_back(board.key());
        }
        if (lmr_table_) {
            for (int depth = 0; depth <= lmr_table_max; ++depth) {
                for (int count = 0; count <= lmr_table_max; ++count) {
                    lmr_[depth * (lmr_table_max + 1) + count] =
                        static_cast<std::uint8_t>(lmr_base_reduction(depth, count));
                }
            }
        }
        need_prev_ = counter_move_ || cont_plies_ > 0;
        if (cont_plies_ > 0) {
            cont_[0].assign(2 * cont_size, 0);
            if (cont_plies_ > 1) {
                cont_[1].assign(2 * cont_size, 0);
            }
        }
    }

    Result run(const Board& board, int depth) {
        const auto root_moves = board.legal_moves();
        if (root_moves.empty()) {
            return {no_move, board.in_check() ? -mate : 0, 0, 0};
        }
        Result result{root_moves.front(), 0, 0, 0};
        const int limit = depth ? std::min(depth, max_depth) : max_depth;
        for (int current = 1; current <= limit; ++current) {
            // Always finish the first pass so even an extremely small budget
            // can return a searched move.
            can_abort_ = current > 1;
            iter_depth_ = current;
            try {
                // The result is assigned only when the iteration (every re-search of an aspiration
                // window included) has finished: an abort leaves the last completed iteration.
                result = iterate(board, root_moves, current, current > 1 ? result.move : no_move,
                                 current > 1 ? result.score : 0);
            } catch (const AbortSearch&) {
                pvs_stat_abort();
                asp_stat_abort();
                break;
            }
            if (budget_spent()) {
                break;
            }
        }
        result.nodes = nodes_;
        return result;
    }

private:
    std::vector<Key> keys_;
    bool selective_;
    bool qs_see_, qs_delta_, qs_delta_checks_;
    bool rfp_, futility_, lmp_, check_ext_;
    bool history_malus_, counter_move_;
    int cont_plies_;
    bool see_order_, threat_order_;
    bool pvs_; // principal variation search (issue #89)
    bool lmr_table_, iir_, aspiration_, keep_hash_move_; // issue #109 stage 4
    std::array<std::uint8_t, (lmr_table_max + 1) * (lmr_table_max + 1)> lmr_{}; // [depth][moves searched incl. this one]
    bool need_prev_ = false; // the node's previous move is recorded (CounterMove, ContHistory)
    // The depth of the iteration being searched (CheckExt's cap on extended lines).
    int iter_depth_ = 0;
    const Evaluator& eval_;
    // Repetitions are only looked for at or after this index of keys_:
    // positions before a null move are not part of the line being searched.
    std::size_t rep_floor_ = 0;
    std::uint64_t node_limit_;
    std::uint64_t nodes_ = 0;
    // Declared after node_limit_ because the constructor initialises it last. Null for
    // a stateless evaluator (the classic one), which is then called position by position.
    std::unique_ptr<EvalState> state_;
    bool can_abort_ = false;
    std::unordered_map<Key, Entry, KeyHash> table_;
    std::array<std::array<Move, 2>, max_ply + 2> killers_{};
    std::array<std::array<int, 64 * 64>, 2> history_{};
    // Stage 3 tables, per search. prev_[p] is the move that led to the node at ply p.
    static constexpr std::size_t cont_size = 384 * 384; // (piece, target) x (piece, target)
    std::array<PrevMove, max_ply + 4> prev_{};
    std::array<std::vector<std::int16_t>, 2> cont_; // [0]: one ply back, [1]: two plies back
    std::array<std::array<std::array<Move, 64>, 7>, 2> counters_{}; // [side][prev piece][prev to]

    // The node budget is read here and nowhere else.
    bool budget_spent() const {
        return nodes_ >= node_limit_;
    }

    // The static evaluation of `board`, the position the search is at now.
    int static_eval(const Board& board) {
        return state_ ? state_->evaluate(board) : eval_.evaluate(board);
    }

    // The board after `move`, with the evaluator state advanced to it. The caller
    // owns a StatePop for the move, constructed right after this call returns.
    Board make(const Board& board, Move move) {
        if (!state_) {
            return board.after(move);
        }
        PieceChanges changes;
        Board child = board.after(move, &changes);
        state_->push(child, changes);
        return child;
    }

    // Debug builds: the evaluator state is at this ply and equals a full recomputation.
    void check_state([[maybe_unused]] const Board& board, [[maybe_unused]] int ply) {
#ifdef CORE_CHECK_EVAL_STATE
        if (!state_) {
            return;
        }
        ++eval_state_checks;
        if (state_->depth() != ply || !state_->consistent(board)) {
            std::fprintf(stderr, "evaluator state differs from a full refresh at ply %d (depth %d)\n",
                         ply, state_->depth());
            std::abort();
        }
#endif
    }

    void visit_node() {
        if (can_abort_ && budget_spent()) {
            throw AbortSearch{};
        }
        ++nodes_;
    }

    static int history_index(Move move) {
        return move.from * 64 + move.to;
    }

    // The cheapest piece type (by static exchange value) among `pieces`, a non-empty set.
    static int cheapest_value(const Board& board, Bits pieces) {
        int piece = PAWN;
        while (!(pieces & board.pieces[piece])) ++piece;
        return see_value[piece];
    }

    // ThreatOrder: the squares of our knights, bishops, rooks and queens that the other side attacks
    // with a cheaper piece, or attacks while nothing of ours defends them. Pawns cannot step back and
    // the king's threats are checks (every move is then an evasion), so neither is included.
    static Bits threatened_pieces(const Board& board) {
        using namespace see_detail;
        const bool us = board.turn;
        const Bits all = board.all();
        Bits found = 0;
        Bits pieces = board.occupied[us] & ~(board.pieces[PAWN] | board.pieces[KING]);
        while (pieces) {
            const int square = __builtin_ctzll(pieces);
            pieces &= pieces - 1;
            const Bits attackers = attackers_to(board, square, all);
            const Bits enemy = attackers & board.occupied[!us];
            if (enemy && (cheapest_value(board, enemy) < see_value[board.piece_at(square)]
                          || !(attackers & board.occupied[us]))) {
                found |= bit(square);
            }
        }
        return found;
    }

    // Is the square a quiet move of `piece` lands on free of the danger that made it a threat
    // escape: not attacked by a cheaper piece, and not attacked while undefended? Attacks are
    // counted with the piece off its old square and on the new one.
    static bool destination_safe(const Board& board, Move move, int piece) {
        using namespace see_detail;
        const bool us = board.turn;
        const Bits occupied = (board.all() & ~bit(move.from)) | bit(move.to);
        const Bits attackers = attackers_to(board, move.to, occupied);
        const Bits enemy = attackers & board.occupied[!us];
        if (!enemy) {
            return true;
        }
        return cheapest_value(board, enemy) >= see_value[piece] && (attackers & board.occupied[us]) != 0;
    }

    static int cont_index(bool turn, const PrevMove& prev, int piece, int to) {
        return static_cast<int>(turn ? cont_size : 0)
               + ((((prev.piece - 1) * 64 + prev.to) * 6 + (piece - 1)) * 64 + to);
    }

    // One bounded update (see hist_max): `delta` is a bonus or, negative, a malus.
    template <typename T>
    static void bounded_update(T& score, int delta) {
        const int value = score;
        score = static_cast<T>(value + delta - value * std::abs(delta) / hist_max);
    }

    void update_cont(const Board& board, int piece, int to, int ply, int delta) {
        const PrevMove& one = prev_[ply];
        if (one.piece) {
            bounded_update(cont_[0][cont_index(board.turn, one, piece, to)], delta);
        }
        if (cont_plies_ > 1 && ply >= 1 && prev_[ply - 1].piece) {
            bounded_update(cont_[1][cont_index(board.turn, prev_[ply - 1], piece, to)], delta);
        }
    }

#ifdef CORE_ORDER_STATS
    std::vector<Move> line_; // the moves from the root to the node being searched (a pass is no_move)
    static void pvs_stat_scout() { ++order_stats.pvs_scouts; }
    static void pvs_stat_research() { ++order_stats.pvs_researches; ++order_stats.pvs_open_researches; }
    static void pvs_stat_research_done() { --order_stats.pvs_open_researches; }
    static void pvs_stat_abort() {
        order_stats.pvs_aborts_in_research += order_stats.pvs_open_researches != 0;
        order_stats.pvs_open_researches = 0;
    }
    static void asp_stat_fail(bool low) { ++(low ? order_stats.asp_fail_lows : order_stats.asp_fail_highs); order_stats.asp_open = 1; }
    static void asp_stat_done() { order_stats.asp_open = 0; }
    static void asp_stat_abort() { order_stats.asp_aborts_in_research += order_stats.asp_open; order_stats.asp_open = 0; }
    static void lmr_stat_probe() { ++order_stats.lmr_probes_beating_alpha; }
    static void lmr_stat_research() { ++order_stats.lmr_researches; }
    static void keep_stat() { ++order_stats.keep_hash_kept; }
    static void iir_stat() { ++order_stats.iir_reductions; }
    void line_push(Move move) { line_.push_back(move); }
    void line_pop() { line_.pop_back(); }
    void trace_enter(int ply, int depth, const std::vector<OrderedMove>& list) const {
        if (!order_trace_on) return;
        std::string text = "E " + std::to_string(ply) + ' ' + std::to_string(depth) + ' '
            + std::to_string(prev_[ply].piece) + ' ' + std::to_string(prev_[ply].to) + " [";
        for (Move move : line_) text += (move == no_move ? std::string("0000") : move.uci()) + ' ';
        text += "] ";
        for (const OrderedMove& ordered : list) {
            text += ordered.move.uci() + ':' + std::to_string(ordered.score) + ' ';
        }
        order_trace.push_back(text);
    }
    void trace_exit(int ply, bool cut, Move move) const {
        if (!order_trace_on) return;
        order_trace.push_back("X " + std::to_string(ply) + ' ' + (cut ? move.uci() : std::string("-")));
    }
#else
    static void pvs_stat_scout() {}
    static void pvs_stat_research() {}
    static void pvs_stat_research_done() {}
    static void pvs_stat_abort() {}
    static void asp_stat_fail(bool) {}
    static void asp_stat_done() {}
    static void asp_stat_abort() {}
    static void lmr_stat_probe() {}
    static void lmr_stat_research() {}
    static void keep_stat() {}
    static void iir_stat() {}
    static void line_push(Move) {}
    static void line_pop() {}
    static void trace_enter(int, int, const std::vector<OrderedMove>&) {}
    static void trace_exit(int, bool, Move) {}
#endif

    OrderContext order_context(const Board& board, int ply) const {
        OrderContext context;
        if (ply < 0) {
            return context;
        }
        if (need_prev_) {
            context.prev1 = prev_[ply];
            if (ply >= 1) {
                context.prev2 = prev_[ply - 1];
            }
            if (counter_move_ && context.prev1.piece) {
                context.counter = counters_[board.turn][context.prev1.piece][context.prev1.to];
            }
        }
        if (threat_order_) {
            context.threatened = threatened_pieces(board);
        }
        return context;
    }

    int move_score(const Board& board, Move move, Move tt_move, int ply, const OrderContext& context) const {
        if (move == tt_move) {
            return tt_move_score;
        }
        if (board.is_capture(move)) {
            // An en passant capture lands on an empty square.
            const int target = board.piece_at(move.to);
            const int victim = target == EMPTY ? PAWN : target;
            const int attacker = board.piece_at(move.from);
            const int by_value = 100 * order_value[victim] - order_value[attacker]
                + 100 * order_value[move.promotion];
            if (see_order_ && ply >= 0 && see(board, move) < 0) {
                return losing_capture_base + by_value;
            }
            return capture_base + by_value;
        }
        if (move.promotion) {
            return capture_base + 100 * order_value[move.promotion];
        }
        if (ply >= 0) {
            if (move == killers_[ply][0]) {
                return first_killer_score;
            }
            if (move == killers_[ply][1]) {
                return second_killer_score;
            }
            if (counter_move_ && move == context.counter) {
                return counter_move_score;
            }
            if (context.threatened & bit(move.from)) {
                const int piece = board.piece_at(move.from);
                if (destination_safe(board, move, piece)) {
                    return threat_base_score + 10 * order_value[piece];
                }
            }
        }
        int score = history_[board.turn][history_index(move)];
        if (cont_plies_ > 0 && ply >= 0) {
            const int piece = board.piece_at(move.from);
            if (context.prev1.piece) {
                score += cont_[0][cont_index(board.turn, context.prev1, piece, move.to)];
            }
            if (cont_plies_ > 1 && context.prev2.piece) {
                score += cont_[1][cont_index(board.turn, context.prev2, piece, move.to)];
            }
        }
        return std::min(score, history_cap);
    }

    std::vector<OrderedMove> order_moves(const Board& board, const std::vector<Move>& moves,
                                         Move tt_move, int ply) const {
        const OrderContext context = order_context(board, ply);
        std::vector<OrderedMove> ordered;
        ordered.reserve(moves.size());
        for (Move move : moves) {
            ordered.push_back({move, move_score(board, move, tt_move, ply, context), ordered.size()});
        }
        std::sort(ordered.begin(), ordered.end(), [](const OrderedMove& a, const OrderedMove& b) {
            // The generator supplies the reference's tie-break order. Freeze
            // history scores before searching any children.
            return a.score != b.score ? a.score > b.score : a.index < b.index;
        });
        return ordered;
    }

    // A quiet move caused a cut-off at `ply`. `tried` are the quiet moves (from * 64 + to) searched
    // before it at this node, kept only when HistoryMalus asks for them.
    void reward_quiet(const Board& board, Move move, int depth, int ply, const std::uint16_t* tried,
                      int tried_count) {
        const bool color = board.turn;
        auto& killers = killers_[ply];
        if (killers[0] != move) {
            killers[1] = killers[0];
            killers[0] = move;
        }
        const int piece = board.piece_at(move.from);
        if (counter_move_ && prev_[ply].piece) {
            counters_[color][prev_[ply].piece][prev_[ply].to] = move;
        }
        auto& history = history_[color];
        const int bonus = std::min(hist_bonus_per_depth_sq * depth * depth, hist_bonus_cap);
        if (history_malus_) {
            bounded_update(history[history_index(move)], bonus);
            for (int k = 0; k < tried_count; ++k) {
                bounded_update(history[tried[k]], -bonus);
            }
        } else {
            int& score = history[history_index(move)];
            score += depth * depth;
            if (score > history_limit) {
                for (int& value : history) {
                    value >>= 1;
                }
            }
        }
        // The continuation tables are bounded and take a malus whenever they are on (a bounded
        // table that only ever gains would saturate instead of fading).
        if (cont_plies_ > 0) {
            update_cont(board, piece, move.to, ply, bonus);
            for (int k = 0; k < tried_count; ++k) {
                update_cont(board, board.piece_at(tried[k] / 64), tried[k] % 64, ply, -bonus);
            }
        }
    }

    // One iteration of the root. Without Aspiration, or before its first depth, the window is open. With
    // it, the root is searched in a window around the last score; a result at or below its lower bound
    // (fail low: every move failed, the best score is only an upper bound) or at or above its upper bound
    // (fail high: the best move is only a lower bound) is not accepted, the side that failed is widened
    // and the root is searched again, with the move that failed high tried first. The loop ends because
    // each failure widens the window and a side at 1,000 or more is opened for good.
    Result iterate(const Board& board, const std::vector<Move>& moves, int depth, Move pv_move, int previous) {
        if (!aspiration_ || depth < asp_min_depth || previous >= mate_bound || previous <= -mate_bound) {
            return search_root(board, moves, depth, pv_move, -inf, inf);
        }
        int delta = asp_delta;
        int low = previous - delta;
        int high = previous + delta;
        for (;;) {
            const Result result = search_root(board, moves, depth, pv_move, low, high);
            if (result.score <= low && low > -inf) {
                asp_stat_fail(true);
                if (high < inf) {
                    high = (low + high) / 2;
                }
                low = delta >= asp_open_at || result.score - delta <= -mate_bound ? -inf : std::min(low, result.score) - delta;
            } else if (result.score >= high && high < inf) {
                asp_stat_fail(false);
                high = delta >= asp_open_at || result.score + delta >= mate_bound ? inf : std::max(high, result.score) + delta;
                pv_move = result.move;
            } else {
                asp_stat_done();
                return result;
            }
            delta += delta / 2;
        }
    }

    // The root searched in the window (window_low, window_high): `alpha` of a move is the larger of the
    // window's lower bound and the best score so far; a score at or above window_high ends the loop.
    Result search_root(const Board& board, const std::vector<Move>& moves, int depth, Move pv_move,
                       int window_low, int window_high) {
        int best_score = -inf;
        Move best_move = no_move;
        bool first = true;
        const auto ordered_list = order_moves(board, moves, pv_move, 0);
        trace_enter(0, depth, ordered_list);
        for (const OrderedMove& ordered : ordered_list) {
            const Move move = ordered.move;
            if (need_prev_) {
                prev_[1] = {board.piece_at(move.from), move.to};
            }
            const Board child = make(board, move);
            const StatePop pop(state_.get());
            // The first root move is the principal line (the previous iteration's best move).
            line_push(move);
            int score;
            const int root_alpha = std::max(window_low, best_score);
            if (pvs_ && !first) {
                // Pvs at the root: the window of a move after the first is (best, best + 1) from the
                // root's side; a score above best is searched again with the full window (beta is
                // open at the root, so "inside the window" is just "above best").
                score = -negamax(child, depth - 1, -root_alpha - 1, -root_alpha, 1, true, false);
                pvs_stat_scout();
                if (score > root_alpha) {
                    pvs_stat_research();
                    score = -negamax(child, depth - 1, -window_high, -root_alpha, 1, true, false);
                    pvs_stat_research_done();
                }
            } else {
                score = -negamax(child, depth - 1, -window_high, -root_alpha, 1, true, first);
            }
            line_pop();
            first = false;
            if (score > best_score) {
                best_score = score;
                best_move = move;
                if (best_score >= window_high) {
                    break; // fail high: the caller widens the window (an open window never gets here)
                }
            }
        }
        trace_exit(0, false, no_move);
        return {best_move, best_score, depth, nodes_};
    }

    bool repeated(const Key& key, int clock) const {
        // A position cannot recur sooner than four plies. Pawns and captures
        // reset the clock, so history before that boundary cannot contribute.
        const std::size_t size = keys_.size();
        if (size <= 3) {
            return false;
        }
        const std::size_t reversible = static_cast<std::size_t>(clock);
        const std::size_t first = std::max(size > reversible ? size - reversible : 0, rep_floor_);
        for (std::size_t i = first; i < size - 3; ++i) {
            if (keys_[i] == key) {
                return true;
            }
        }
        return false;
    }

    static bool has_pieces(const Board& board) {
        // The zugzwang guard of null-move pruning: with only pawns and a king,
        // passing may be the best move.
        return (board.occupied[board.turn] & ~(board.pieces[PAWN] | board.pieces[KING])) != 0;
    }

    // Does this quiet (not a capture), non-promoting move give check? Answered from the board
    // before the move: a direct check by the piece on its target square, or a discovered check by
    // a slider of ours that the piece uncovers. A king move (castling included) is made to find
    // out, since only a king move can combine a rook's check with the king's own step.
    static bool quiet_move_gives_check(const Board& board, Move move) {
        const int mover = board.piece_at(move.from);
        if (mover == KING) {
            return board.after(move).in_check();
        }
        using namespace see_detail;
        const bool us = board.turn;
        const Bits king_bit = board.pieces[KING] & board.occupied[!us];
        const int king = __builtin_ctzll(king_bit);
        const Bits occupied = (board.all() & ~bit(move.from)) | bit(move.to);
        switch (mover) {
        case PAWN:
            if (tables.pawn[us][move.to] & king_bit) return true;
            break;
        case KNIGHT:
            if (tables.knight[move.to] & king_bit) return true;
            break;
        case BISHOP:
            if (tables.bishop(move.to, occupied) & king_bit) return true;
            break;
        case ROOK:
            if (tables.rook(move.to, occupied) & king_bit) return true;
            break;
        default: // QUEEN
            if ((tables.rook(move.to, occupied) | tables.bishop(move.to, occupied)) & king_bit) return true;
            break;
        }
        const Bits ours = board.occupied[us] & ~bit(move.from);
        return ((tables.rook(king, occupied) & (board.pieces[ROOK] | board.pieces[QUEEN]) & ours)
                | (tables.bishop(king, occupied) & (board.pieces[BISHOP] | board.pieces[QUEEN]) & ours)) != 0;
    }

    // Is the piece that `move` moves attacked by the other side where it stands? Late-move pruning
    // spares such a move: the quiet moves are ordered only by history, which never sees a threat,
    // so the retreat of an attacked piece is often beyond the limit (issue #128).
    static bool moves_an_attacked_piece(const Board& board, Move move) {
        return (see_detail::attackers_to(board, move.from, board.all()) & board.occupied[!board.turn]) != 0;
    }

    // A bound the pruning rules may rely on: a plain score or an open bound (+-inf), not a mate score.
    static bool not_mate_bound(int bound) {
        return bound >= inf || bound <= -inf || (-mate_bound < bound && bound < mate_bound);
    }

    // `pv`: this node is on the principal line, the chain of first moves from the root (each
    // searched with the full window). Without Pvs this search has no null-window principal
    // variation search, so "beta - alpha > 1" would hold almost everywhere and say nothing; the
    // chain is the line the iteration reports, and nothing on it is pruned. With Pvs it is still
    // the chain of first moves: a move searched later (scout or full-window re-search) is not on it.
    //
    // Pvs (issue #89). The first move searched at a node (index 0) gets the node's window. Each later
    // move gets (alpha, alpha + 1) first, with the same depth and the same flags as before, unless the
    // node's own window is already that wide (beta = alpha + 1: nothing to scout). A scout that scores
    // above alpha and below beta is searched again with (alpha, beta) at full depth; one that scores
    // beta or more is a cut-off; one that scores alpha or less changes nothing, as a full-window search
    // that fails low would not. A late-move reduction keeps its reduced null-window probe first; a
    // probe that beats alpha is then searched at full depth with the null window (the scout), and
    // only that result, if inside (alpha, beta), is searched with the full window. Without Pvs the
    // probe goes straight to the full window, as before. Table probes and stores, mate distances,
    // draw checks and the tie rule (a move replaces the best only with a strictly higher score) are
    // untouched. The abort of a search inside a scout or a re-search is the abort of any node: the
    // iteration is dropped and the last completed one is reported.
    int negamax(const Board& board, int depth, int alpha, int beta, int ply, bool allow_null = true,
                bool pv = false) {
        visit_node();
        check_state(board, ply);

        // Path-dependent draws are checked before either the table or the
        // evaluation. Mate still takes priority over the fifty-move rule.
        Key key;
        if (board.halfmove >= 4) {
            key = board.key();
            if (repeated(key, board.halfmove)) {
                return 0;
            }
            if (board.halfmove >= 100) {
                return board.in_check() && !board.has_legal_move() ? -(mate - ply) : 0;
            }
        }
        if (!(board.pieces[PAWN] | board.pieces[ROOK] | board.pieces[QUEEN])
            && __builtin_popcountll(board.all()) <= 3) {
            return 0;
        }
        if (check_ext_ && ply < 2 * iter_depth_ && ply + depth + 1 <= ext_sum_cap && board.in_check()) {
            ++depth;
        }
        if (depth <= 0) {
            return quiesce(board, alpha, beta, ply, 0, true);
        }
        if (board.halfmove < 4) {
            key = board.key();
        }

        Move tt_move = no_move;
        if (const auto found = table_.find(key); found != table_.end()) {
            const Entry& entry = found->second;
            tt_move = entry.move;
            if (entry.depth >= depth) {
                // Stored mate distances are relative to the table position.
                int score = entry.score;
                if (score > mate_bound) {
                    score -= ply;
                } else if (score < -mate_bound) {
                    score += ply;
                }
                if (entry.bound == Bound::exact
                    || (entry.bound == Bound::lower && score >= beta)
                    || (entry.bound == Bound::upper && score <= alpha)) {
                    return score;
                }
            }
        }

        const auto moves = board.legal_moves();
        if (moves.empty()) {
            return board.in_check() ? -(mate - ply) : 0;
        }

        // Checkmate and stalemate are scored above, before any pass is tried.
        const bool in_check = selective_ && board.in_check();
        // The static evaluation of this node, taken at most once and before any move is made
        // (the evaluator state is at this node only until then).
        bool have_eval = false;
        int eval = 0;
        const auto node_eval = [&]() {
            if (!have_eval) {
                eval = static_eval(board);
                have_eval = true;
            }
            return eval;
        };
        // Shallow pruning: not on the principal line, not in check, no mate-score bounds.
        const bool prunable = (rfp_ || futility_ || lmp_) && !pv && !board.in_check()
            && not_mate_bound(alpha) && not_mate_bound(beta);
        if (rfp_ && prunable && depth <= rfp_max_depth && -mate_bound < beta && beta < mate_bound) {
            const int margin = rfp_margin_per_depth * depth;
            if (node_eval() - margin >= beta) {
                return eval - margin;
            }
        }
        if (selective_ && allow_null && depth >= null_min_depth && !in_check
            && -mate_bound < beta && beta < mate_bound && has_pieces(board)
            && node_eval() >= beta) {
            keys_.push_back(key);
            const std::size_t saved_floor = rep_floor_;
            rep_floor_ = keys_.size(); // a pass is not part of any repetition
            // As in the reference, a pass advances the fifty-move counter.
            Board passed = board;
            passed.turn = !passed.turn;
            passed.ep = -1;
            ++passed.halfmove;
            // A pass changes no piece: an empty change list, the other side to move.
            if (state_) {
                state_->push(passed, PieceChanges{});
            }
            const StatePop pop(state_.get());
            if (need_prev_) {
                prev_[ply + 1] = PrevMove{};
            }
            line_push(no_move);
            const int score = -negamax(passed, depth - 1 - null_reduction, -beta, -beta + 1,
                                       ply + 1, false);
            line_pop();
            rep_floor_ = saved_floor;
            keys_.pop_back();
            if (score >= beta) {
                // A mate found after a pass is not claimed at this distance.
                // Nothing is stored for a node cut off by the null move.
                return score > mate_bound ? beta : score;
            }
        }

        // Iir: no table move for this position (none stored, or the entry's search kept none): search one
        // ply shallower. After the null-move and reverse-futility decisions above, which see the full
        // depth; the shallower depth is what the reductions and pruning below, the child searches and the
        // table entry stored at the end use.
        if (iir_ && tt_move == no_move && depth >= iir_min_depth && !board.in_check()) {
            --depth;
            iir_stat();
        }
        const int original_alpha = alpha;
        int best_score = -inf;
        Move best_move = no_move;
        keys_.push_back(key);
        const bool use_lmr = selective_ && depth >= lmr_min_depth && !in_check;
        std::size_t index = 0;
        const bool futile = futility_ && prunable && depth <= futility_max_depth
            && -mate_bound < alpha && alpha < mate_bound
            && node_eval() + futility_base + futility_per_depth * depth <= alpha;
        const bool late = lmp_ && prunable && depth <= lmp_max_depth;
        const int quiet_limit = lmp_base + depth * depth;
        int quiet_seen = 0;
        std::array<std::uint16_t, tried_max> tried; // HistoryMalus: quiet moves searched, no cut-off yet
        int tried_count = 0;
        const auto ordered_list = order_moves(board, moves, tt_move, ply);
        trace_enter(ply, depth, ordered_list);
        for ([[maybe_unused]] std::size_t position = 0; position < ordered_list.size(); ++position) {
            const OrderedMove& ordered = ordered_list[position];
            const Move move = ordered.move;
            const bool quiet = !board.is_capture(move);
            if ((futile || late) && quiet && !move.promotion) {
                ++quiet_seen;
                // Never the first move of the node (so best_score is a searched score), never
                // the table move, never once a mated score is the best found, never a check.
                // Decided before the move is made, so a skipped move costs neither a board nor
                // an evaluator update.
                if (index > 0 && move != tt_move && best_score > -mate_bound
                    && (futile || (quiet_seen > quiet_limit && !moves_an_attacked_piece(board, move)))
                    && !quiet_move_gives_check(board, move)) {
                    ++index;
                    continue;
                }
            }
            if (need_prev_) {
                prev_[ply + 1] = {board.piece_at(move.from), move.to};
            }
            const Board child = make(board, move);
            const StatePop pop(state_.get()); // covers the reduced probe and the re-search
            int reduction = 0;
            if (use_lmr && index >= lmr_first && quiet && !move.promotion
                && move != killers_[ply][0] && move != killers_[ply][1] && !child.in_check()) {
                if (lmr_table_) {
                    // `index` is the number of moves ahead of this one; the table is by moves searched.
                    reduction = lmr_[std::min(depth, lmr_table_max) * (lmr_table_max + 1)
                                     + std::min(static_cast<int>(index) + 1, lmr_table_max)];
                    reduction -= pv;
                    const int history = history_[board.turn][history_index(move)];
                    reduction += history < 0;
                    reduction -= history >= lmr_good_history;
                    reduction = std::clamp(reduction, 0, depth - 2);
                } else {
                    reduction = depth >= lmr_deep_min_depth && index >= lmr_deep_first ? 2 : 1;
                }
            }
            const bool child_pv = pv && index == 0;
            // Pvs: a move after the first searched at a node whose window is wider than one gets a
            // null-window scout first. In a null-window node the search already is one, so there is
            // nothing to scout and nothing to search again.
            const bool scout = pvs_ && index > 0 && beta - alpha > 1;
            ++index;
            int score;
            line_push(move);
            if (reduction) {
                // Reduced probe with a null window; look again at full depth if it beats alpha.
                score = -negamax(child, depth - 1 - reduction, -alpha - 1, -alpha, ply + 1);
                if (score > alpha) {
                    lmr_stat_probe();
                    lmr_stat_research();
                    if (scout) {
                        // Pvs: the order is reduced null window, full-depth null window, full window.
                        score = -negamax(child, depth - 1, -alpha - 1, -alpha, ply + 1);
                        pvs_stat_scout();
                        if (score > alpha && score < beta) {
                            pvs_stat_research();
                            score = -negamax(child, depth - 1, -beta, -alpha, ply + 1);
                            pvs_stat_research_done();
                        }
                    } else {
                        score = -negamax(child, depth - 1, -beta, -alpha, ply + 1);
                    }
                }
            } else if (scout) {
                score = -negamax(child, depth - 1, -alpha - 1, -alpha, ply + 1);
                pvs_stat_scout();
                if (score > alpha && score < beta) {
                    pvs_stat_research();
                    score = -negamax(child, depth - 1, -beta, -alpha, ply + 1);
                    pvs_stat_research_done();
                }
            } else {
                score = -negamax(child, depth - 1, -beta, -alpha, ply + 1, true, child_pv);
            }
            line_pop();
            if (score > best_score) {
                best_score = score;
                best_move = move;
                if (score > alpha) {
                    alpha = score;
                    if (alpha >= beta) {
                        if (quiet && !move.promotion) {
                            reward_quiet(board, move, depth, ply, tried.data(), tried_count);
                        }
#ifdef CORE_ORDER_STATS
                        ++order_stats.cutoff_nodes;
                        order_stats.first_move_cuts += position == 0;
                        order_stats.cut_index_sum += position;
#endif
                        break;
                    }
                }
            }
            if ((history_malus_ || cont_plies_ > 0) && quiet && !move.promotion && tried_count < tried_max) {
                tried[tried_count++] = static_cast<std::uint16_t>(history_index(move));
            }
        }
        keys_.pop_back();
        trace_exit(ply, alpha >= beta, best_move);

        const auto old = table_.find(key);
        if (old == table_.end() || depth >= old->second.depth) {
            Bound bound = Bound::exact;
            if (best_score <= original_alpha) {
                bound = Bound::upper;
                // KeepHashMove: the entry being replaced is for this very position (the table is keyed
                // by the full position, not a hash that can collide), so its move is a legal move here.
                // The new depth, bound and score are stored as always; only the move is kept.
                best_move = keep_hash_move_ && old != table_.end() ? old->second.move : no_move;
                if (best_move != no_move) {
                    keep_stat();
                }
            } else if (best_score >= beta) {
                bound = Bound::lower;
            }
            int stored = best_score;
            if (stored > mate_bound) {
                stored += ply;
            } else if (stored < -mate_bound) {
                stored -= ply;
            }
            if (table_.size() >= tt_max_entries) {
                table_.clear();
            }
            table_.insert_or_assign(key, Entry{depth, bound, stored, best_move});
        }
        return best_score;
    }

    int quiesce(const Board& board, int alpha, int beta, int ply, int checks, bool horizon) {
        check_state(board, ply);
        const bool in_check = board.in_check();
        std::vector<Move> moves;
        int best_score;
        if (in_check && checks < max_qcheck_plies) {
            // Standing pat is unavailable in check, so search every evasion.
            moves = board.legal_moves();
            if (moves.empty()) {
                return -(mate - ply);
            }
            best_score = -inf;
            ++checks;
        } else {
            // The reference checks for stalemate at the nominal horizon and
            // immediately after evasions. A capture resets the evasion count.
            if (!in_check && (horizon || checks > 0) && !board.has_legal_move()) {
                return 0;
            }
            best_score = static_eval(board);
            if (ply >= max_ply || best_score >= beta) {
                return best_score;
            }
            alpha = std::max(alpha, best_score);
            moves = board.tactical_moves();
            checks = 0;
        }

        // Only the stand-pat branch prunes: never while in check (evasions or not).
        const bool prune = (qs_see_ || qs_delta_) && !in_check;
        const int stand_pat = best_score;
        for (const OrderedMove& ordered : order_moves(board, moves, no_move, -1)) {
            const Move move = ordered.move;
            if (prune && board.is_capture(move)) {
                // A pruned move costs no node.
                if (qs_delta_ && !move.promotion) {
                    const int target = board.piece_at(move.to);
                    if (stand_pat + delta_victim[target == EMPTY ? PAWN : target] + delta_margin <= alpha
                        && !(qs_delta_checks_ && board.after(move).in_check())) {
                        continue;
                    }
                }
                if (qs_see_ && see(board, move) < 0) {
                    continue;
                }
            }
            visit_node();
            const Board child = make(board, move);
            const StatePop pop(state_.get());
            const int score = -quiesce(child, -beta, -alpha, ply + 1, checks, false);
            if (score > best_score) {
                best_score = score;
                if (score > alpha) {
                    alpha = score;
                    if (alpha >= beta) {
                        break;
                    }
                }
            }
        }
        return best_score;
    }
};

} // namespace

int lmr_base_reduction(int depth, int count) {
    depth = std::clamp(depth, 0, lmr_table_max);
    count = std::clamp(count, 0, lmr_table_max);
    return (768 + lmr_ln_fp[depth] * lmr_ln_fp[count] / 2304) / 1024;
}

const Evaluator& classic_evaluator() {
    static const ClassicEvaluator classic;
    return classic;
}

Result search(const Board& board, const std::vector<Key>& history, int depth, std::uint64_t nodes,
              const SearchOptions& options) {
    return Search(board, history, nodes, options).run(board, depth);
}

} // namespace core
