#include "search.hpp"

#include "huge_pages.hpp"
#include "order_net.hpp"
#include "see.hpp"
#include "endgame_scale.hpp"
#include "stopwatch.hpp"
#include "timeman.hpp"

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstddef>
#include <cstdio>
#include <cstdlib>
#include <limits>
#include <memory>
#include <unordered_map>
#include <vector>

#include <pthread.h>

namespace core {

#ifdef CORE_CHECK_EVAL_STATE
std::uint64_t eval_state_checks = 0;
#endif
#ifdef CORE_ORDER_STATS
OrderStats order_stats;
bool search_stats_to_stderr = false;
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
// DeepPrune: the limits and margins of the three rules above when the option is on.
constexpr int deep_rfp_max_depth = 8;
constexpr int deep_rfp_margin_per_depth = 85;
constexpr int deep_futility_max_depth = 6;
constexpr int deep_futility_per_depth = 100;
constexpr int deep_lmp_max_depth = 8;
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

// LmrLog: the reduction of the n-th move (n from 1) at depth d is lmr_base + ln d * ln n / lmr_divisor
// (rounded down), less one for a killer, less one on the principal line and, with the bounded history
// of HistoryMalus, less (more) one per lmr_history_step of good (bad) history, then capped so the
// reduced search keeps at least one ply. Quiet moves and captures that lose material by static
// exchange are reduced; never a capture that does not lose material, a promotion, a move that gives
// check, or any move at a node in check. The first move (the first two on the principal line) is
// never reduced. A reduced probe that beats alpha is searched at full depth with the null window,
// and only then, if inside (alpha, beta), with the full window.
constexpr double lmr_base = 0.75;
constexpr double lmr_divisor = 2.25;
constexpr int lmr_history_step = 8192;
// NullDynamic: the pass is searched to depth - (null_dyn_base + depth / null_dyn_div +
// min(null_dyn_eval_max, (eval - beta) / null_dyn_eval_step)) instead of depth - 3.
constexpr int null_dyn_base = 3;
constexpr int null_dyn_div = 3;
constexpr int null_dyn_eval_step = 200;
constexpr int null_dyn_eval_max = 3;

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
// Aspiration: from this iteration on the root window is (score - delta, score + delta), delta 16 growing
// by half after each failure; once delta passes asp_open the failing bound is opened to infinity.
constexpr int asp_min_depth = 5;
constexpr int asp_delta = 16;
constexpr int asp_open = 300;
// HistPrune: depth limit and the ordering score per ply of depth below which a quiet move is skipped.
constexpr int hp_max_depth = 3;
constexpr int hp_per_depth = 2'500;
// SeePrune: depth limit and margins (a capture: per ply of depth; a quiet move: per ply of depth squared).
constexpr int sp_max_depth = 6;
constexpr int sp_capture = 100;
constexpr int sp_quiet = 16;
// Iir: nodes of at least this depth with no table move are searched one ply less.
constexpr int iir_min_depth = 4;
// Singular: depth and margin (per ply of depth) of the extension search.
constexpr int sing_min_depth = 7;
constexpr int sing_margin = 2;
// A node tries at most this many quiet moves into its malus list (HistoryMalus, ContHistory); later ones are not penalised.
constexpr int tried_max = 64;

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

// ------------------------------------------------------------------ the fixed table (Hash > 0)
// A 64-bit hash of every field of the key. The table keeps the whole hash in each entry as its
// check, so two positions share an entry only if their 64-bit hashes are equal (the table move is
// only ever compared with the legal moves of the node, so even then nothing illegal is played).
std::uint64_t key_hash64(const Key& key) {
    // One multiply per field, then a full avalanche of the result.
    std::uint64_t hash = 0x9e3779b97f4a7c15ULL;
    const auto mix = [&hash](std::uint64_t field) {
        hash = (hash ^ field) * 0xbf58476d1ce4e5b9ULL;
        hash ^= hash >> 29;
    };
    for (int piece = PAWN; piece <= KING; ++piece) {
        mix(key.pieces[piece]);
    }
    mix(key.white);
    mix(key.rights);
    mix(static_cast<std::uint64_t>(2 * (key.ep + 1) + key.turn));
    hash = (hash ^ (hash >> 32)) * 0x94d049bb133111ebULL;
    return hash ^ (hash >> 29);
}

// One entry as the search sees it: 8 bytes. depth 0 is a capture-search result, 1 and up the main search.
struct TtEntry {
    std::int16_t score;
    std::int16_t eval; // tt_no_eval when unknown
    std::uint16_t move; // from | to << 6 | promotion << 12; 0 for none
    std::int8_t depth;
    std::uint8_t bound : 2; // 0 empty, 1 exact, 2 lower, 3 upper
    std::uint8_t generation : 6; // KeepHash: the search that wrote it (counted modulo 64); 0 without KeepHash
};
static_assert(sizeof(TtEntry) == 8, "a table entry's data is 8 bytes");
// As stored: two 64-bit words, `key` = hash ^ data. A reader accepts an entry only if key ^ data
// equals the hash it is looking for, so a pair torn by two threads writing the same slot at once
// (one word from each) is rejected, except with the odds of a 64-bit hash collision. Words are read
// and written with relaxed atomic operations: no data race, and plain loads and stores on the
// machines this runs on. This is how several search threads share one table (Threads > 1).
struct TtSlot {
    std::uint64_t key;
    std::uint64_t data;
};
static_assert(sizeof(TtSlot) == 16, "a table slot is 16 bytes");
constexpr int tt_bucket_size = 4;
struct TtBucket {
    TtSlot entries[tt_bucket_size];
};
constexpr std::int16_t tt_no_eval = std::numeric_limits<std::int16_t>::min();

inline std::uint64_t tt_pack(const TtEntry& e) {
    return static_cast<std::uint64_t>(static_cast<std::uint16_t>(e.score))
        | static_cast<std::uint64_t>(static_cast<std::uint16_t>(e.eval)) << 16
        | static_cast<std::uint64_t>(e.move) << 32
        | static_cast<std::uint64_t>(static_cast<std::uint8_t>(e.depth)) << 48
        | static_cast<std::uint64_t>(e.bound) << 56
        | static_cast<std::uint64_t>(e.generation) << 58;
}
inline TtEntry tt_unpack(std::uint64_t d) {
    TtEntry e;
    e.score = static_cast<std::int16_t>(d & 0xffff);
    e.eval = static_cast<std::int16_t>((d >> 16) & 0xffff);
    e.move = static_cast<std::uint16_t>((d >> 32) & 0xffff);
    e.depth = static_cast<std::int8_t>((d >> 48) & 0xff);
    e.bound = static_cast<std::uint8_t>((d >> 56) & 3);
    e.generation = static_cast<std::uint8_t>(d >> 58);
    return e;
}
inline std::uint64_t tt_load(const std::uint64_t& word) { return __atomic_load_n(&word, __ATOMIC_RELAXED); }
inline void tt_save(std::uint64_t& word, std::uint64_t value) { __atomic_store_n(&word, value, __ATOMIC_RELAXED); }

class FixedTable {
public:
    explicit FixedTable(int megabytes) {
        const std::size_t bytes = static_cast<std::size_t>(megabytes) << 20;
        count_ = std::max<std::size_t>(1, bytes / sizeof(TtBucket));
        // calloc: the zeroed pages are mapped on first use, so an unused table costs nothing.
        buckets_.reset(static_cast<TtBucket*>(std::calloc(count_, sizeof(TtBucket))));
        if (!buckets_) {
            throw std::bad_alloc();
        }
        ask_for_huge_pages(buckets_.get(), count_ * sizeof(TtBucket));
    }

    // KeepHash: called between searches. An entry counts as age_plies shallower for each search since it was written.
    void next_search() { generation_ = (generation_ + 1) & 63; }

    // The entry for `hash`, if there is one: copied into `out`.
    bool probe(std::uint64_t hash, TtEntry& out) const {
        const TtBucket& bucket = buckets_[index(hash)];
        for (const TtSlot& slot : bucket.entries) {
            const std::uint64_t data = tt_load(slot.data);
            if ((tt_load(slot.key) ^ data) == hash) {
                const TtEntry entry = tt_unpack(data);
                if (entry.bound != 0) {
                    out = entry;
                    return true;
                }
            }
        }
        return false;
    }

    // Replacement: the entry of the same position if there is one (see below; its move and evaluation
    // are kept when the new result has none);
    // otherwise an empty entry, otherwise the shallowest of the bucket (the first on ties).
    void store(std::uint64_t hash, int depth, Bound bound, int score, int eval, Move move) {
        TtBucket& bucket = buckets_[index(hash)];
        TtSlot* target = nullptr;
        TtEntry old{};
        for (TtSlot& slot : bucket.entries) {
            const std::uint64_t data = tt_load(slot.data);
            const TtEntry entry = tt_unpack(data);
            if (entry.bound != 0 && (tt_load(slot.key) ^ data) == hash) {
                target = &slot;
                old = entry;
                break;
            }
        }
        if (target) {
            // A capture-search result never replaces a main-search one; otherwise the old entry
            // stays only when it is deeper by more than two plies and the new result is a bound.
            if ((depth == 0 && old.depth > 0) || (bound != Bound::exact && old.depth > depth + 2)) {
                if (old.generation != generation_) { // KeepHash: still in use, so it is no longer an old entry
                    old.generation = generation_;
                    const std::uint64_t data = tt_pack(old);
                    tt_save(target->data, data);
                    tt_save(target->key, hash ^ data);
                }
                return;
            }
            if (move == Move{} && old.move) {
                move = decode(old.move);
            }
            if (eval == tt_no_eval) {
                eval = old.eval;
            }
        } else {
            int target_depth = 0;
            for (TtSlot& slot : bucket.entries) {
                const TtEntry entry = tt_unpack(tt_load(slot.data));
                if (entry.bound == 0) {
                    target = &slot;
                    break;
                }
                const int kept_depth = entry.depth - age_plies * ((generation_ - entry.generation) & 63);
                if (!target || kept_depth < target_depth) {
                    target = &slot;
                    target_depth = kept_depth;
                }
            }
        }
        TtEntry entry;
        entry.score = static_cast<std::int16_t>(score);
        entry.eval = static_cast<std::int16_t>(eval);
        entry.move = encode(move);
        entry.depth = static_cast<std::int8_t>(std::min(depth, 127));
        entry.bound = static_cast<std::uint8_t>(bound == Bound::exact ? 1 : bound == Bound::lower ? 2 : 3);
        entry.generation = generation_;
        const std::uint64_t data = tt_pack(entry);
        tt_save(target->data, data);
        tt_save(target->key, hash ^ data);
    }

    std::size_t capacity() const { return count_ * tt_bucket_size; }
    // The number of entries in use (measurement builds: a table that is never wiped stays full).
    std::size_t filled() const {
        std::size_t total = 0;
        for (std::size_t i = 0; i < count_; ++i) {
            for (const TtSlot& slot : buckets_[i].entries) {
                total += tt_unpack(tt_load(slot.data)).bound != 0;
            }
        }
        return total;
    }

    static Bound bound_of(const TtEntry& entry) {
        return entry.bound == 1 ? Bound::exact : entry.bound == 2 ? Bound::lower : Bound::upper;
    }
    static Move decode(std::uint16_t packed) {
        if (!packed) return Move{};
        return Move{packed & 63, (packed >> 6) & 63, (packed >> 12) & 7};
    }
    static std::uint16_t encode(Move move) {
        if (move == Move{}) return 0;
        return static_cast<std::uint16_t>(move.from | move.to << 6 | move.promotion << 12);
    }

private:
    struct Free {
        void operator()(TtBucket* pointer) const { std::free(pointer); }
    };
    std::unique_ptr<TtBucket[], Free> buckets_;
    std::size_t count_;
    static constexpr int age_plies = 8;
    std::uint8_t generation_ = 0;

    std::size_t index(std::uint64_t hash) const {
        __extension__ typedef unsigned __int128 wide;
        return static_cast<std::size_t>((static_cast<wide>(hash) * count_) >> 64);
    }
};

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
    // `table` is the fixed table of the search (null: the reference table, or none), shared by every
    // thread of a Threads > 1 search. `stop` (null with one thread) is the flag the main thread raises
    // to end the helpers; `helper` is 0 for the main thread and 1.. for a helper (see skips_iteration).
    Search(const Board& board, const std::vector<Key>& history, std::uint64_t nodes,
           const SearchOptions& options, std::shared_ptr<FixedTable> table = nullptr,
           std::atomic<bool>* stop = nullptr, int helper = 0)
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
          lmr_log_(options.selective && options.lmr_log),
          null_dynamic_(options.null_dynamic),
          partial_root_(options.partial_root),
          aspiration_(options.aspiration),
          improving_(options.improving),
          iir_(options.iir && options.hash_mb > 0),
          singular_(options.singular && options.hash_mb > 0),
          cutnode_(options.selective && options.lmr_log && options.cut_node),
          see_prune_(options.see_prune),
          hist_prune_(options.hist_prune && options.history_malus),
          deep_prune_(options.deep_prune),
          order_net_(options.order_net),
          qs_tt_(options.hash_mb > 0 && options.qs_tt),
          eval_(options.evaluator ? *options.evaluator : classic_evaluator()),
          node_limit_(nodes ? nodes : std::numeric_limits<std::uint64_t>::max()),
          state_(eval_.start(board)) {
        fixed_ = std::move(table);
        stop_ = stop;
        helper_ = helper;
        timed_ = options.timed;
        polling_ = timed_ || stop_ != nullptr;
        limits_ = {std::max<std::int64_t>(0, options.soft_ms), std::max<std::int64_t>(0, options.hard_ms)};
        limits_.soft_ms = std::min(limits_.soft_ms, limits_.hard_ms);
        endgame_scale_ = options.endgame_scale;
        if (keys_.empty()) {
            keys_.push_back(board.key());
        }
        need_prev_ = counter_move_ || cont_plies_ > 0;
        evals_.fill(eval_none);
        if (lmr_log_) {
            for (int d = 1; d < 64; ++d) {
                for (int n = 1; n < 64; ++n) {
                    lmr_table_[d][n] = static_cast<std::int8_t>(
                        lmr_base + std::log(static_cast<double>(d)) * std::log(static_cast<double>(n)) / lmr_divisor);
                }
            }
        }
        if (cont_plies_ > 0) {
            cont_[0].assign(2 * cont_size, 0);
            if (cont_plies_ > 1) {
                cont_[1].assign(2 * cont_size, 0);
            }
        }
    }

    std::uint64_t nodes() const { return nodes_; }

    Result run(const Board& board, int depth) {
        const auto root_moves = board.legal_moves();
        if (root_moves.empty()) {
            return {no_move, board.in_check() ? -mate : 0, 0, 0};
        }
        Result result{root_moves.front(), 0, 0, 0};
        const int limit = depth ? std::min(depth, max_depth) : max_depth;
        for (int current = 1; current <= limit; ++current) {
            if (stop_ && current > 1) {
                if (stop_->load(std::memory_order_relaxed)) {
                    break;
                }
                if (skips_iteration(current)) {
                    continue;
                }
            }
            // Always finish the first pass so even an extremely small budget
            // can return a searched move.
            can_abort_ = current > 1;
            iter_depth_ = current;
            partial_valid_ = false;
            try {
                result = search_iteration(board, root_moves, current, current > 1 ? result : Result{no_move, 0, 0, 0});
            } catch (const AbortSearch&) {
                pvs_stat_abort();
                if (partial_root_ && partial_valid_) {
                    result.move = partial_move_;
                    result.score = partial_score_;
                }
                break;
            }
            if (budget_spent()) {
                break;
            }
            if (timed_ && !another_iteration(result.move, root_moves.size())) {
                break;
            }
        }
        result.nodes = nodes_;
#ifdef CORE_ORDER_STATS
        order_stats.tt_capacity = fixed_ ? fixed_->capacity() : 0;
        order_stats.tt_filled = fixed_ ? fixed_->filled() : 0;
#endif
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
    bool lmr_log_, null_dynamic_;
    bool partial_root_, aspiration_; // root upgrades (see SearchOptions)
    bool improving_, iir_, singular_;
    bool cutnode_, see_prune_;
    bool hist_prune_;
    bool deep_prune_;
    const OrderNet* order_net_;
    std::array<bool, max_ply + 4> cut_{}; // CutNode: the node at each ply is searched as an expected cut node
    std::array<Move, max_ply + 4> excluded_{}; // Singular: the move left out of the verification search running at each ply
    static constexpr int eval_none = 32'000; // evals_ entry of a node in check (and of unset plies)
    std::array<int, max_ply + 4> evals_;     // static evaluation of the node at each ply (Improving)
    bool qs_tt_;
    // PartialRoot: the best move of the iteration under way that is proved better than the earlier ones.
    bool partial_valid_ = false;
    Move partial_move_ = no_move;
    int partial_score_ = 0;
    std::shared_ptr<FixedTable> fixed_; // Hash > 0 (or Threads > 1); shared by the threads of one search
    std::array<std::array<std::int8_t, 64>, 64> lmr_table_{}; // [depth][move number], LmrLog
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
    // Move lists by ply, reused from node to node. The capture search passes max_ply only by check evasions (at most
    // max_qcheck_plies in a row) and then stands pat, so the margin of 16 is never reached.
    std::array<std::vector<Move>, max_ply + 16> moves_;
    std::array<std::vector<OrderedMove>, max_ply + 16> ordered_;
    std::array<std::array<Move, 2>, max_ply + 2> killers_{};
    std::array<std::array<int, 64 * 64>, 2> history_{};
    // Stage 3 tables, per search. prev_[p] is the move that led to the node at ply p.
    static constexpr std::size_t cont_size = 384 * 384; // (piece, target) x (piece, target)
    std::array<PrevMove, max_ply + 4> prev_{};
    std::array<std::vector<std::int16_t>, 2> cont_; // [0]: one ply back, [1]: two plies back
    std::array<std::array<std::array<Move, 64>, 7>, 2> counters_{}; // [side][prev piece][prev to]

    // ClockSearch (SearchOptions::timed). The clock is read in poll() and another_iteration()
    // and nowhere else; with the option off neither reads it.
    bool timed_ = false;
    std::atomic<bool>* stop_ = nullptr; // Threads > 1: raised by the main thread to end the helpers
    int helper_ = 0;                    // 0: the main thread (or the only one), 1..: a helper
    bool polling_ = false;              // timed_ or a stop flag: visit_node calls poll() every 1,024 nodes
    TimeLimits limits_;
    Stopwatch watch_;
    Move last_best_ = no_move;
    int stable_ = -1; // iterations in a row with the same best move; -1 before the second one

    std::int64_t elapsed_ms() const { return watch_.elapsed_ms(); }
    // Called every 1,024 nodes when there is a clock or a stop flag: abandon the running iteration
    // at the hard limit or when the main thread has finished. The first iteration is never
    // abandoned (can_abort_), so a move always comes back.
    void poll() const {
        if (!can_abort_) {
            return;
        }
        if (stop_ && stop_->load(std::memory_order_relaxed)) {
            throw AbortSearch{};
        }
        if (timed_ && elapsed_ms() >= limits_.hard_ms) {
            throw AbortSearch{};
        }
    }

    // Lazy SMP depth variation (Threads > 1): helper `h` leaves out some iterations, so that the
    // helpers are not all at the depth of the main thread and fill the shared table with other work.
    // The pattern is the one of Stockfish's skip-block tables: helper h skips the iterations d with
    // ((d + phase[h]) / size[h]) odd, with the sizes and phases cycling over 20 helpers. Iteration 1
    // is never skipped. Helpers only; the main thread searches every depth.
    bool skips_iteration(int current) const {
        if (helper_ == 0) {
            return false;
        }
        static constexpr int skip_size[20] = {1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 3, 3, 4, 4, 4, 4, 4, 4, 4, 4};
        static constexpr int skip_phase[20] = {0, 1, 0, 1, 2, 3, 0, 1, 2, 3, 4, 5, 0, 1, 2, 3, 4, 5, 6, 7};
        const int k = (helper_ - 1) % 20;
        return ((current + skip_phase[k]) / skip_size[k]) % 2 != 0;
    }
    // After a completed iteration: start another? Not past the soft limit, and not when the
    // position has one legal move (a forced move needs no thought).
    bool another_iteration(Move best, std::size_t legal_moves) {
        if (legal_moves <= 1) {
            return false;
        }
        stable_ = last_best_ == no_move ? -1 : best == last_best_ ? std::max(stable_, 0) + 1 : 0;
        last_best_ = best;
        return elapsed_ms() < adjusted_soft_ms(limits_, stable_);
    }

    // The node budget is read here and nowhere else.
    bool budget_spent() const {
        return nodes_ >= node_limit_;
    }

    // The static evaluation of `board`, the position the search is at now.
    int static_eval(const Board& board) {
        const int v = state_ ? state_->evaluate(board) : eval_.evaluate(board);
        return endgame_scale_ ? endgame_scale(board, v) : v;
    }
    bool endgame_scale_ = false; // EndgameScale (core/endgame_scale.hpp), set by the constructor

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
        if (polling_ && (nodes_ & 1023) == 0) {
            poll();
        }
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
#define CORE_STAT(field) (++order_stats.field)
    std::vector<Move> line_; // the moves from the root to the node being searched (a pass is no_move)
    static void pvs_stat_scout() { ++order_stats.pvs_scouts; }
    static void pvs_stat_research() { ++order_stats.pvs_researches; ++order_stats.pvs_open_researches; }
    static void pvs_stat_research_done() { --order_stats.pvs_open_researches; }
    static void pvs_stat_abort() {
        order_stats.pvs_aborts_in_research += order_stats.pvs_open_researches != 0;
        order_stats.pvs_open_researches = 0;
    }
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
#define CORE_STAT(field) ((void)0)
    static void pvs_stat_scout() {}
    static void pvs_stat_research() {}
    static void pvs_stat_research_done() {}
    static void pvs_stat_abort() {}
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

    // The moves of a node with their scores, in generator order, in the buffer of `slot` (the node's ply; `ply` is -1
    // in the capture search). The caller takes them in search order with next_move. Scores are frozen here, before
    // any child is searched.
    std::vector<OrderedMove>& score_moves(const Board& board, const std::vector<Move>& moves, Move tt_move, int ply,
                                          int slot) {
        const OrderContext context = order_context(board, ply);
        std::vector<OrderedMove>& ordered = ordered_[slot];
        ordered.clear();
        for (Move move : moves) {
            ordered.push_back({move, move_score(board, move, tt_move, ply, context), ordered.size()});
        }
        if (order_net_ && ply >= 0 && ply <= OrderNet::last_ply && ordered.size() > 1) {
            const OrderNet::Hidden h = order_net_->encode(board);
            for (OrderedMove& entry : ordered) {
                if (entry.score <= history_cap && !board.is_capture(entry.move) && !entry.move.promotion) {
                    entry.score = std::min(history_cap, entry.score + order_net_->bonus(board, entry.move, h));
                }
            }
        }
        return ordered;
    }

    // The generator supplies the reference's tie-break order, so the search order is total.
    static bool searched_before(const OrderedMove& a, const OrderedMove& b) {
        return a.score != b.score ? a.score > b.score : a.index < b.index;
    }
    static void sort_moves(std::vector<OrderedMove>& list) { std::sort(list.begin(), list.end(), searched_before); }
    // Brings the move at `position` of the search order into place, given that the earlier ones are. Most nodes end
    // after their first move or two, so the first moves are selected one at a time and the rest is sorted at once.
    static const OrderedMove& next_move(std::vector<OrderedMove>& list, std::size_t position) {
        constexpr std::size_t selected = 2;
        if (position < selected) {
            std::iter_swap(list.begin() + static_cast<std::ptrdiff_t>(position),
                           std::min_element(list.begin() + static_cast<std::ptrdiff_t>(position), list.end(), searched_before));
        } else if (position == selected) {
            std::sort(list.begin() + static_cast<std::ptrdiff_t>(position), list.end(), searched_before);
        }
        return list[position];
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

    // One iteration. Without Aspiration, or before iteration 5, or when the last score is a mate
    // score: the full window. Otherwise a window around the last score, widened after each failure
    // until the score is inside it (the first completed iteration's score is `previous.score`).
    Result search_iteration(const Board& board, const std::vector<Move>& moves, int depth, const Result& previous) {
        if (!aspiration_ || depth < asp_min_depth || std::abs(previous.score) >= mate_bound) {
            return search_root(board, moves, depth, previous.move);
        }
        int delta = asp_delta;
        int alpha = previous.score - delta, beta = previous.score + delta;
        Move pv_move = previous.move;
        for (;;) {
            const Result result = search_root(board, moves, depth, pv_move, alpha, beta);
            if (result.score <= alpha && alpha > -inf) {
                delta += delta / 2;
                beta = (alpha + beta) / 2;
                alpha = delta > asp_open ? -inf : result.score - delta;
            } else if (result.score >= beta && beta < inf) {
                delta += delta / 2;
                beta = delta > asp_open ? inf : result.score + delta;
                pv_move = result.move;
            } else {
                return result;
            }
        }
    }

    Result search_root(const Board& board, const std::vector<Move>& moves, int depth, Move pv_move,
                       int alpha0 = -inf, int beta0 = inf) {
        int best_score = -inf;
        Move best_move = no_move;
        bool first = true;
        auto& ordered_list = score_moves(board, moves, pv_move, 0, 0);
        sort_moves(ordered_list);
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
            const int alpha = std::max(alpha0, best_score);
            cut_[1] = !first;
            int score;
            if (pvs_ && !first) {
                // Pvs at the root: the window of a move after the first is (best, best + 1) from the
                // root's side; a score above best is searched again with the full window (beta is
                // open at the root, so "inside the window" is just "above best").
                score = -negamax(child, depth - 1, -alpha - 1, -alpha, 1, true, false);
                pvs_stat_scout();
                if (score > alpha) {
                    pvs_stat_research();
                    score = -negamax(child, depth - 1, -beta0, -alpha, 1, true, false);
                    pvs_stat_research_done();
                }
            } else {
                score = -negamax(child, depth - 1, -beta0, -alpha, 1, true, first);
            }
            line_pop();
            first = false;
            if (score > alpha && partial_root_) {
                partial_valid_ = true;
                partial_move_ = move;
                partial_score_ = score;
            }
            if (score > best_score) {
                best_score = score;
                best_move = move;
            }
            if (score >= beta0) {
                break;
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
        CORE_STAT(main_nodes);
        check_state(board, ply);
        const Move excluded = singular_ ? excluded_[ply] : no_move;
        const bool cut = cutnode_ && cut_[ply];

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
        const bool checked = board.in_check();
        if (check_ext_ && ply < 2 * iter_depth_ && ply + depth + 1 <= ext_sum_cap && checked) {
            ++depth;
        }
        if (depth <= 0) {
            return quiesce(board, alpha, beta, ply, 0, true);
        }
        if (board.halfmove < 4) {
            key = board.key();
        }

        Move tt_move = no_move;
        std::uint64_t hash = 0;
        int tt_eval = tt_no_eval;
        bool tt_found = false; // Singular: the entry of the position (fixed table only)
        int tt_depth = 0, tt_value = 0;
        Bound tt_bound = Bound::upper;
        if (fixed_) {
            hash = key_hash64(key);
            CORE_STAT(tt_probes);
            if (TtEntry entry; fixed_->probe(hash, entry)) {
                CORE_STAT(tt_hits);
                tt_move = FixedTable::decode(entry.move);
                tt_eval = entry.eval;
                int score = entry.score;
                if (score > mate_bound) {
                    score -= ply;
                } else if (score < -mate_bound) {
                    score += ply;
                }
                const Bound bound = FixedTable::bound_of(entry);
                tt_found = true;
                tt_depth = entry.depth;
                tt_value = score;
                tt_bound = bound;
                if (entry.depth >= depth && excluded == no_move) {
                    if (bound == Bound::exact || (bound == Bound::lower && score >= beta)
                        || (bound == Bound::upper && score <= alpha)) {
                        return score;
                    }
                }
            }
        } else if (const auto found = (CORE_STAT(tt_probes), table_.find(key)); found != table_.end()) {
            CORE_STAT(tt_hits);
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

        if (iir_ && depth >= iir_min_depth && tt_move == no_move) {
            --depth;
        }

        // The moves are generated only after the two rules that can end the node without one (reverse futility
        // and the null move). Neither acts in check, so they only have to rule out stalemate.
        const bool in_check = selective_ && checked;
        // The static evaluation of this node, taken at most once and before any move is made
        // (the evaluator state is at this node only until then).
        bool have_eval = false;
        int eval = 0;
        const auto node_eval = [&]() {
            if (!have_eval) {
                eval = tt_eval != tt_no_eval ? tt_eval : static_eval(board);
                have_eval = true;
            }
            return eval;
        };
        // Improving: the static evaluation is above that of two plies earlier (same side to move).
        bool improving = false;
        if (improving_) {
            if (checked) {
                evals_[ply] = eval_none;
            } else {
                evals_[ply] = node_eval();
                improving = ply >= 2 && evals_[ply - 2] != eval_none && evals_[ply] > evals_[ply - 2];
            }
        }
        // Shallow pruning: not on the principal line, not in check, no mate-score bounds.
        const bool prunable = (rfp_ || futility_ || lmp_ || deep_prune_) && !pv && !checked
            && not_mate_bound(alpha) && not_mate_bound(beta);
        if (rfp_ && prunable && excluded == no_move && depth <= (deep_prune_ ? deep_rfp_max_depth : rfp_max_depth) && -mate_bound < beta && beta < mate_bound) {
            const int margin = (deep_prune_ ? deep_rfp_margin_per_depth : rfp_margin_per_depth) * (depth - (improving ? 1 : 0));
            if (node_eval() - margin >= beta) {
                return board.has_legal_move() ? eval - margin : 0;
            }
        }
        if (selective_ && allow_null && excluded == no_move && depth >= null_min_depth && !in_check
            && -mate_bound < beta && beta < mate_bound && has_pieces(board)
            && node_eval() >= beta) {
            if (!board.has_legal_move()) {
                return 0;
            }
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
            int null_depth = depth - 1 - null_reduction;
            if (null_dynamic_) {
                null_depth = depth - (null_dyn_base + depth / null_dyn_div
                                      + std::min(null_dyn_eval_max, (eval - beta) / null_dyn_eval_step));
            }
            CORE_STAT(null_tries);
            cut_[ply + 1] = !cut;
            const int score = -negamax(passed, null_depth, -beta, -beta + 1,
                                       ply + 1, false);
            line_pop();
            rep_floor_ = saved_floor;
            keys_.pop_back();
            if (score >= beta) {
                CORE_STAT(null_cuts);
                // A mate found after a pass is not claimed at this distance.
                // Nothing is stored for a node cut off by the null move.
                return score > mate_bound ? beta : score;
            }
        }

        std::vector<Move>& moves = moves_[ply];
        board.legal_moves(moves);
        if (moves.empty()) {
            return checked ? -(mate - ply) : 0;
        }

        // Singular extension (see SearchOptions::singular): the verification search is a node of this
        // very position, so it runs before this node's key goes on the repetition stack.
        int singular_ext = 0;
        if (singular_ && excluded == no_move && depth >= sing_min_depth && tt_found && tt_move != no_move
            && tt_depth >= depth - 3 && tt_bound != Bound::upper && std::abs(tt_value) < mate_bound
            && ply < 2 * iter_depth_ && ply + depth + 1 <= ext_sum_cap
            && std::find(moves.begin(), moves.end(), tt_move) != moves.end()) {
            const int singular_beta = tt_value - sing_margin * depth;
            excluded_[ply] = tt_move;
            const int verified = negamax(board, (depth - 1) / 2, singular_beta - 1, singular_beta, ply, false, false);
            excluded_[ply] = no_move;
            if (verified < singular_beta) {
                singular_ext = 1;
            } else if (singular_beta >= beta) {
                return singular_beta;
            } else if (tt_value >= beta) {
                singular_ext = -1;
            }
            // The verification search was a node of this ply and position: `moves` holds the same list again.
        }

        const int original_alpha = alpha;
        int best_score = -inf;
        Move best_move = no_move;
        keys_.push_back(key);
        const bool use_lmr = selective_ && depth >= lmr_min_depth && !in_check;
        std::size_t index = 0;
        const bool futile = futility_ && prunable && depth <= (deep_prune_ ? deep_futility_max_depth : futility_max_depth)
            && -mate_bound < alpha && alpha < mate_bound
            && node_eval() + futility_base + (deep_prune_ ? deep_futility_per_depth : futility_per_depth) * depth <= alpha;
        const bool late = (lmp_ || deep_prune_) && prunable && depth <= (deep_prune_ ? deep_lmp_max_depth : lmp_max_depth);
        const bool hist_prunable = hist_prune_ && !pv && depth <= hp_max_depth && !checked
            && not_mate_bound(alpha) && not_mate_bound(beta);
        const bool see_prunable = (see_prune_ || deep_prune_) && !pv && depth <= sp_max_depth && !checked
            && not_mate_bound(alpha) && not_mate_bound(beta);
        const int quiet_limit = (lmp_base + depth * depth) / (improving_ && !improving ? 2 : 1);
        int quiet_seen = 0;
        std::array<std::uint16_t, tried_max> tried; // HistoryMalus: quiet moves searched, no cut-off yet
        int tried_count = 0;
        auto& ordered_list = score_moves(board, moves, tt_move, ply, ply);
#ifdef CORE_ORDER_STATS
        if (order_trace_on) {
            sort_moves(ordered_list); // the trace shows the whole order
        }
#endif
        trace_enter(ply, depth, ordered_list);
        for (std::size_t position = 0; position < ordered_list.size(); ++position) {
            const OrderedMove ordered = next_move(ordered_list, position);
            const Move move = ordered.move;
            if (move == excluded) {
                ++index;
                continue;
            }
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
            if (hist_prunable && quiet && !move.promotion && index > 0 && move != tt_move && best_score > -mate_bound
                && ordered.score > -100'000 && ordered.score <= history_cap && ordered.score < -hp_per_depth * depth
                && !quiet_move_gives_check(board, move)) {
                // HistPrune: only a plain history score (a killer, counter move or threat escape scores above it).
                ++index;
                continue;
            }
            if (see_prunable && index > 0 && move != tt_move && !move.promotion && best_score > -mate_bound) {
                // SeePrune: a move that loses material by static exchange beyond the margin of its depth.
                const int limit = quiet ? -sp_quiet * depth * depth : -sp_capture * depth;
                if (see(board, move) < limit && !(quiet && quiet_move_gives_check(board, move))) {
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
            if (lmr_log_) {
                if (use_lmr && index >= (pv ? 2u : 1u) && !move.promotion
                    && (quiet || see(board, move) < 0) && !child.in_check()) {
                    int r = lmr_table_[std::min(depth, 63)][std::min<std::size_t>(index + 1, 63)];
                    if (quiet) {
                        if (move == killers_[ply][0] || move == killers_[ply][1]) {
                            --r;
                        }
                        if (history_malus_) {
                            r -= history_[board.turn][history_index(move)] / lmr_history_step;
                        }
                    }
                    if (quiet && improving_ && !improving) {
                        ++r;
                    }
                    if (quiet && cut) {
                        ++r;
                    }
                    if (pv) {
                        --r;
                    }
                    reduction = std::clamp(r, 0, depth - 2);
                }
            } else if (use_lmr && index >= lmr_first && quiet && !move.promotion
                && move != killers_[ply][0] && move != killers_[ply][1] && !child.in_check()) {
                reduction = depth >= lmr_deep_min_depth && index >= lmr_deep_first ? 2 : 1;
            }
            const bool child_pv = pv && index == 0;
            const bool cut_child = !child_pv && !cut;
            cut_[ply + 1] = cut_child;
            const int child_depth = depth - 1 + (move == tt_move ? singular_ext : 0);
            // Pvs: a move after the first searched at a node whose window is wider than one gets a
            // null-window scout first. In a null-window node the search already is one, so there is
            // nothing to scout and nothing to search again.
            const bool scout = pvs_ && index > 0 && beta - alpha > 1;
            ++index;
            int score;
            line_push(move);
            if (reduction) {
                // Reduced probe with a null window; look again at full depth if it beats alpha.
                CORE_STAT(lmr_reduced);
                cut_[ply + 1] = true;
                score = -negamax(child, child_depth - reduction, -alpha - 1, -alpha, ply + 1);
                cut_[ply + 1] = cut_child;
                if (score > alpha) {
                    CORE_STAT(lmr_researched);
                    if (scout || (lmr_log_ && beta - alpha > 1)) {
                        // Pvs: the order is reduced null window, full-depth null window, full window.
                        score = -negamax(child, child_depth, -alpha - 1, -alpha, ply + 1);
                        pvs_stat_scout();
                        if (score > alpha && score < beta) {
                            pvs_stat_research();
                            score = -negamax(child, child_depth, -beta, -alpha, ply + 1);
                            pvs_stat_research_done();
                        }
                    } else {
                        score = -negamax(child, child_depth, -beta, -alpha, ply + 1);
                    }
                }
            } else if (scout) {
                score = -negamax(child, child_depth, -alpha - 1, -alpha, ply + 1);
                pvs_stat_scout();
                if (score > alpha && score < beta) {
                    pvs_stat_research();
                    score = -negamax(child, child_depth, -beta, -alpha, ply + 1);
                    pvs_stat_research_done();
                }
            } else {
                score = -negamax(child, child_depth, -beta, -alpha, ply + 1, true, child_pv);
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

        if (fixed_) {
            Bound bound = Bound::exact;
            if (best_score <= original_alpha) {
                bound = Bound::upper;
                best_move = no_move;
            } else if (best_score >= beta) {
                bound = Bound::lower;
            }
            int stored = best_score;
            if (stored > mate_bound) {
                stored += ply;
            } else if (stored < -mate_bound) {
                stored -= ply;
            }
            if (excluded == no_move) {
                fixed_->store(hash, depth, bound, stored, have_eval ? eval : tt_no_eval, best_move);
            }
            return best_score;
        }
        const auto old = table_.find(key);
        if (old == table_.end() || depth >= old->second.depth) {
            Bound bound = Bound::exact;
            if (best_score <= original_alpha) {
                bound = Bound::upper;
                best_move = no_move;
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

    // A mate score relative to the root (`ply` from it) as the table keeps it: relative to the node.
    static int to_table(int score, int ply) {
        return score > mate_bound ? score + ply : score < -mate_bound ? score - ply : score;
    }
    static int from_table(int score, int ply) {
        return score > mate_bound ? score - ply : score < -mate_bound ? score + ply : score;
    }

    int quiesce(const Board& board, int alpha, int beta, int ply, int checks, bool horizon) {
        check_state(board, ply);
        CORE_STAT(q_nodes);
        const bool in_check = board.in_check();
        // QsTt: any entry for the position (a capture-search result is depth 0) may end the node.
        std::uint64_t hash = 0;
        Move tt_move = no_move;
        int tt_eval = tt_no_eval;
        const int original_alpha = alpha;
        if (qs_tt_) {
            hash = key_hash64(board.key());
            CORE_STAT(tt_probes);
            if (TtEntry entry; fixed_->probe(hash, entry)) {
                CORE_STAT(tt_hits);
                tt_move = FixedTable::decode(entry.move);
                tt_eval = entry.eval;
                const int score = from_table(entry.score, ply);
                const Bound bound = FixedTable::bound_of(entry);
                if (bound == Bound::exact || (bound == Bound::lower && score >= beta)
                    || (bound == Bound::upper && score <= alpha)) {
                    return score;
                }
            }
        }
        std::vector<Move>& moves = moves_[ply];
        int best_score;
        int stand_eval = tt_no_eval;
        if (in_check && checks < max_qcheck_plies) {
            // Standing pat is unavailable in check, so search every evasion.
            board.legal_moves(moves);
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
            best_score = tt_eval != tt_no_eval ? tt_eval : static_eval(board);
            stand_eval = best_score;
            if (ply >= max_ply) {
                return best_score;
            }
            if (best_score >= beta) {
                if (qs_tt_) {
                    fixed_->store(hash, 0, Bound::lower, to_table(best_score, ply), stand_eval, no_move);
                }
                return best_score;
            }
            alpha = std::max(alpha, best_score);
            board.tactical_moves(moves);
            checks = 0;
        }

        // Only the stand-pat branch prunes: never while in check (evasions or not).
        const bool prune = (qs_see_ || qs_delta_) && !in_check;
        const int stand_pat = best_score;
        Move best_move = no_move;
        auto& ordered_list = score_moves(board, moves, tt_move, -1, ply);
        for (std::size_t position = 0; position < ordered_list.size(); ++position) {
            const OrderedMove ordered = next_move(ordered_list, position);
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
                best_move = move;
                if (score > alpha) {
                    alpha = score;
                    if (alpha >= beta) {
                        break;
                    }
                }
            }
        }
        if (qs_tt_) {
            const Bound bound = best_score >= beta ? Bound::lower
                : best_score > original_alpha ? Bound::exact : Bound::upper;
            fixed_->store(hash, 0, bound, to_table(best_score, ply), stand_eval,
                          bound == Bound::upper ? no_move : best_move);
        }
        return best_score;
    }
};

} // namespace

struct SearchMemory::Impl {
    std::shared_ptr<FixedTable> table;
    int megabytes = 0;
};
SearchMemory::SearchMemory() : impl(std::make_unique<Impl>()) {}
SearchMemory::~SearchMemory() = default;
void SearchMemory::clear() { impl->table.reset(); }

namespace {

constexpr int max_threads = 64;
constexpr int smp_default_hash_mb = 64;

struct HelperJob {
    Search* search;
    const Board* board;
    int depth;
};

extern "C" void* run_helper(void* arg) {
    const HelperJob* job = static_cast<const HelperJob*>(arg);
    try {
        job->search->run(*job->board, job->depth);
    } catch (...) {
        // A helper that fails (out of memory) simply stops helping; the main thread decides the move.
    }
    return nullptr;
}

// One search, on one thread or (SearchOptions::threads > 1) Lazy SMP. The main thread searches exactly as
// the single thread does, with a shared table; helpers search the same root with their own history,
// killers, evaluator state and keys, differing in the iterations they skip, and share nothing else but
// the table. The main thread alone decides the move, the score and the depth; when it is done it raises
// the stop flag and waits for the helpers. The node count returned is the sum over all threads.
Result search_impl(const Board& board, const std::vector<Key>& history, int depth, std::uint64_t nodes,
                   SearchOptions options) {
    int threads = std::clamp(options.threads, 1, max_threads);
#if defined(CORE_ORDER_STATS) || defined(CORE_CHECK_EVAL_STATE)
    threads = 1; // these builds keep global, non-atomic counters
#endif
    if (threads > 1 && options.hash_mb <= 0) {
        options.hash_mb = smp_default_hash_mb; // helpers can only cooperate through a fixed table
    }
    std::shared_ptr<FixedTable> table;
    if (options.hash_mb > 0 && options.memory) {
        SearchMemory::Impl& kept = *options.memory->impl;
        if (!kept.table || kept.megabytes != options.hash_mb) {
            kept.table.reset(); // free the old table before the new one is allocated
            kept.table = std::make_shared<FixedTable>(options.hash_mb);
            kept.megabytes = options.hash_mb;
        } else {
            kept.table->next_search();
        }
        table = kept.table;
    } else if (options.hash_mb > 0) {
        table = std::make_shared<FixedTable>(options.hash_mb);
    }
    if (threads == 1) {
        return Search(board, history, nodes, options, std::move(table)).run(board, depth);
    }

    std::atomic<bool> stop{false};
    Search main_search(board, history, nodes, options, table, &stop, 0);
    SearchOptions helper_options = options;
    helper_options.timed = false; // only the main thread reads the clock
    std::vector<std::unique_ptr<Search>> helpers;
    std::vector<HelperJob> jobs;
    for (int i = 1; i < threads; ++i) {
        helpers.push_back(std::make_unique<Search>(board, history, 0, helper_options, table, &stop, i));
        jobs.push_back({helpers.back().get(), &board, depth});
    }
    std::vector<pthread_t> handles;
    std::vector<bool> started(jobs.size(), false);
    handles.resize(jobs.size());
    pthread_attr_t attr;
    pthread_attr_init(&attr);
    pthread_attr_setstacksize(&attr, std::size_t{16} << 20); // the default of a secondary thread is small
    for (std::size_t i = 0; i < jobs.size(); ++i) {
        started[i] = pthread_create(&handles[i], &attr, run_helper, &jobs[i]) == 0;
    }
    pthread_attr_destroy(&attr);

    const auto join_helpers = [&]() {
        stop.store(true, std::memory_order_relaxed);
        for (std::size_t i = 0; i < jobs.size(); ++i) {
            if (started[i]) {
                pthread_join(handles[i], nullptr);
            }
        }
    };
    Result result;
    try {
        result = main_search.run(board, depth);
    } catch (...) {
        join_helpers(); // the helpers refer to this frame
        throw;
    }
    join_helpers();
    for (const auto& helper : helpers) {
        result.nodes += helper->nodes();
    }
    return result;
}

} // namespace

const Evaluator& classic_evaluator() {
    static const ClassicEvaluator classic;
    return classic;
}

Result search(const Board& board, const std::vector<Key>& history, int depth, std::uint64_t nodes,
              const SearchOptions& options) {
#ifdef CORE_ORDER_STATS
    // Measurement builds: with search_stats_to_stderr set (the UCI binary built with
    // CORE_EXTRA_FLAGS=-DCORE_ORDER_STATS sets it), each search prints its own counters to standard error.
    const OrderStats before = order_stats;
    const Result result = search_impl(board, history, depth, nodes, options);
    if (search_stats_to_stderr) {
        const OrderStats& a = order_stats;
        std::fprintf(stderr,
                     "stats depth %d nodes %llu main %llu q %llu cutnodes %llu firstcuts %llu ttprobes %llu "
                     "tthits %llu lmr %llu lmrre %llu nulltries %llu nullcuts %llu\n",
                     result.depth, static_cast<unsigned long long>(result.nodes),
                     static_cast<unsigned long long>(a.main_nodes - before.main_nodes),
                     static_cast<unsigned long long>(a.q_nodes - before.q_nodes),
                     static_cast<unsigned long long>(a.cutoff_nodes - before.cutoff_nodes),
                     static_cast<unsigned long long>(a.first_move_cuts - before.first_move_cuts),
                     static_cast<unsigned long long>(a.tt_probes - before.tt_probes),
                     static_cast<unsigned long long>(a.tt_hits - before.tt_hits),
                     static_cast<unsigned long long>(a.lmr_reduced - before.lmr_reduced),
                     static_cast<unsigned long long>(a.lmr_researched - before.lmr_researched),
                     static_cast<unsigned long long>(a.null_tries - before.null_tries),
                     static_cast<unsigned long long>(a.null_cuts - before.null_cuts));
    }
    return result;
#else
    return search_impl(board, history, depth, nodes, options);
#endif
}

} // namespace core
