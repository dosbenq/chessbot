#include "fast_search.hpp"

#include "endgame_scale.hpp"
#include "fast_position.hpp"
#include "huge_pages.hpp"
#include "stopwatch.hpp"
#include "timeman.hpp"

#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <limits>
#include <new>

#include <pthread.h>

namespace core::fast {
namespace {

constexpr int mate = 30'000;
constexpr int max_ply = 128;
constexpr int mate_bound = mate - max_ply; // beyond it a score is a forced mate
constexpr int infinite = 31'000;
constexpr int no_score = 32'000; // "unknown"; fits 16 bits
constexpr int max_depth = 100;
constexpr int default_hash_mb = 64;
constexpr int max_threads = 64;

constexpr bool is_mate(int score) { return score >= mate_bound || score <= -mate_bound; }

// ------------------------------------------------------------------------------------------ transposition table

enum Bound : std::uint8_t { none = 0, upper = 1, lower = 2, exact = 3 };

struct TableEntry {
    Code move = no_code;
    int score = no_score;
    int eval = no_score; // the evaluator's own value, before any correction
    int depth = 0;
    Bound bound = none;
    bool pv = false;
};

// Clusters of three 10-byte entries, half a cache line each. An entry is recognised by 16 bits of the key; the search
// treats what it finds as a hint that may be wrong (a table move is checked for legality before it is played). Fields
// are read and written with relaxed atomic operations, so threads may share the table without a data race; an entry
// torn between two writers is a wrong hint like any other.
class Table {
public:
    explicit Table(int megabytes) : megabytes_(megabytes) {
        count_ = (static_cast<std::size_t>(megabytes) << 20) / sizeof(Cluster);
        raw_ = std::calloc(count_ + 1, sizeof(Cluster)); // zeroed pages are mapped on first use
        if (!raw_) throw std::bad_alloc();
        ask_for_huge_pages(raw_, (count_ + 1) * sizeof(Cluster));
        const auto address = reinterpret_cast<std::uintptr_t>(raw_);
        clusters_ = reinterpret_cast<Cluster*>((address + 31) & ~std::uintptr_t{31});
    }
    ~Table() { std::free(raw_); }
    Table(const Table&) = delete;
    Table& operator=(const Table&) = delete;

    int megabytes() const { return megabytes_; }
    void next_search() { age_ = (age_ + 1) & age_mask; }
    void prefetch(std::uint64_t key) const { __builtin_prefetch(&clusters_[index(key)]); }

    // Copies the entry of `key` into `out`. False if there is none.
    bool probe(std::uint64_t key, TableEntry& out) const {
        const Cluster& cluster = clusters_[index(key)];
        const auto tag = static_cast<std::uint16_t>(key);
        for (const Slot& slot : cluster.slots) {
            const std::uint16_t info = load(slot.info);
            if (load(slot.tag) != tag || !info) continue;
            out.move = load(slot.move);
            out.score = static_cast<std::int16_t>(load(slot.score));
            out.eval = static_cast<std::int16_t>(load(slot.eval));
            out.depth = (info & 0xff) - depth_offset;
            out.bound = static_cast<Bound>((info >> 8) & 3);
            out.pv = (info >> 10) & 1;
            return true;
        }
        return false;
    }

    void store(std::uint64_t key, Code move, int score, int eval, int depth, Bound bound, bool pv) {
        Cluster& cluster = clusters_[index(key)];
        const auto tag = static_cast<std::uint16_t>(key);
        Slot* target = nullptr;
        int worst = std::numeric_limits<int>::max();
        for (Slot& slot : cluster.slots) {
            const std::uint16_t info = load(slot.info);
            if (!info || load(slot.tag) == tag) {
                target = &slot;
                break;
            }
            const int value = (info & 0xff) - 8 * ((age_ - (info >> 11)) & age_mask);
            if (value < worst) {
                worst = value;
                target = &slot;
            }
        }
        const std::uint16_t info = load(target->info);
        const bool same = info && load(target->tag) == tag;
        if (move || !same) save(target->move, move);
        if (bound == exact || !same || depth + depth_offset + 4 + 2 * pv > (info & 0xff) || (info >> 11) != age_) {
            save(target->tag, tag);
            save(target->score, static_cast<std::uint16_t>(score));
            save(target->eval, static_cast<std::uint16_t>(eval));
            save(target->info, static_cast<std::uint16_t>((depth + depth_offset) | bound << 8 | pv << 10 | age_ << 11));
        }
    }

private:
    static constexpr int depth_offset = 8; // stored depths are positive, so an unused entry is all zero
    static constexpr int age_mask = 31;
    struct Slot {
        std::uint16_t tag, move, score, eval, info; // info: depth 8 bits, bound 2, pv 1, age 5
    };
    struct Cluster {
        Slot slots[3];
        std::uint16_t unused;
    };
    static_assert(sizeof(Cluster) == 32);

    static std::uint16_t load(const std::uint16_t& word) { return __atomic_load_n(&word, __ATOMIC_RELAXED); }
    static void save(std::uint16_t& word, std::uint16_t value) { __atomic_store_n(&word, value, __ATOMIC_RELAXED); }
    std::size_t index(std::uint64_t key) const {
        __extension__ using wide = unsigned __int128;
        return static_cast<std::size_t>((static_cast<wide>(key) * count_) >> 64);
    }

    int megabytes_;
    std::size_t count_ = 0;
    void* raw_ = nullptr;
    Cluster* clusters_ = nullptr;
    int age_ = 0;
};

// Mate scores are stored relative to the position, not to the root.
int to_table(int score, int ply) { return score >= mate_bound ? score + ply : score <= -mate_bound ? score - ply : score; }
int from_table(int score, int ply) {
    if (score == no_score) return score;
    return score >= mate_bound ? score - ply : score <= -mate_bound ? score + ply : score;
}

// --------------------------------------------------------------------------------------------- what is learned

// Every table entry moves toward +-history_limit by a share of the distance left, so old results fade.
constexpr int history_limit = 16'384;
inline void learn(std::int16_t& entry, int bonus) {
    entry = static_cast<std::int16_t>(entry + bonus - entry * std::abs(bonus) / history_limit);
}

constexpr std::size_t piece_square = static_cast<std::size_t>(piece_codes) * 64;
constexpr int pawn_slots = 1024, correction_slots = 16'384, low_plies = 4;
using MoveHistory = std::array<std::int16_t, piece_square>; // [moving piece][target]

// The moves of one piece side by side, so that scoring them touches few cache lines.
inline std::size_t butterfly(Code m) { return static_cast<std::size_t>(from_of(m) << 6 | to_of(m)); }
inline std::size_t slot_of(int code, int to) { return static_cast<std::size_t>(code) * 64 + static_cast<std::size_t>(to); }

struct Learned {
    // Quiet moves by side, by whether the piece leaves and enters an attacked square, by from and to.
    std::array<std::array<std::int16_t, 4096>, 8> quiet;
    // Quiet moves near the root, by ply.
    std::array<std::array<std::int16_t, 4096>, low_plies> near_root;
    // Quiet moves by pawn structure.
    std::array<MoveHistory, pawn_slots> pawns;
    // Captures by moving piece, target and captured type.
    std::array<std::array<std::int16_t, 8>, piece_square> noisy;
    // Moves by an earlier move of the line: [the earlier move was noisy][its piece and target].
    std::array<std::array<MoveHistory, piece_square>, 2> after;
    // How far the static evaluation has been off, by side to move and part of the position.
    using Correction = std::array<std::array<std::int16_t, correction_slots>, 2>;
    Correction pawn_error, minor_error;
    std::array<Correction, 2> piece_error; // [colour of the pieces]
    std::array<MoveHistory, piece_square> move_error; // by the last two moves

    bool fresh = true;
    void clear() {
        std::memset(static_cast<void*>(this), 0, sizeof *this);
        fresh = true;
    }
};

// --------------------------------------------------------------------------------------------------- the search

// What the search keeps for each ply of the line it is looking at.
struct Frame {
    Code move = no_code;     // the move being searched from here
    Code excluded = no_code; // singular extensions: the move left out
    int piece = 0;           // the piece that move moves
    MoveHistory* after = nullptr;
    MoveHistory* move_error = nullptr;
    int eval = no_score;     // corrected static evaluation, no_score in check
    int history = 0;         // the move's history when it was reduced
    int reduction = 0;       // by how many plies the move is being searched less
    int cutoffs = 0;         // nodes one ply further that failed high
    int move_count = 0;
    bool noisy = false;
    bool was_pv = false;     // on a principal line now or in the table
};

struct RootMove {
    Code move;
    int score = -infinite, previous = -infinite;
    std::uint64_t nodes = 0;
};

enum NodeKind { scout, principal, root };

class Worker {
public:
    Worker() : learned(new Learned) { learned->clear(); }

    // One search. `stop` is shared by the threads; `main` decides when to raise it.
    void prepare(const Board& board, const std::vector<Key>& history, const SearchOptions& options, Table& table,
                 std::atomic<bool>& stop, bool main, std::uint64_t node_limit, int depth_limit);
    void run();

    const RootMove& best() const { return root_moves_.front(); }
    bool has_moves() const { return !root_moves_.empty(); }
    int completed_depth() const { return completed_depth_; }
    int score() const { return root_moves_.front().score; }
    std::uint64_t nodes() const { return nodes_; }
    std::unique_ptr<Learned> learned;
#ifdef CORE_TUNE
    Params p;
#else
    static constexpr Params p{};
#endif

private:
    class Picker;

    template <NodeKind Kind> int negamax(int ply, int alpha, int beta, int depth, bool cut);
    template <bool Pv> int quiesce(int ply, int alpha, int beta);

    // --- moves
    Frame& frame(int ply) { return frames_[static_cast<std::size_t>(ply + frame_offset)]; }
    void push(int ply, Code m, bool check);
    void push_null(int ply);
    void pop() {
        if (state_) state_->pop();
    }
    bool drawn(const Position& pos, int ply) const;
    // Can the side to move go back to a position of this search with its next move, and so claim a draw?
    bool can_repeat(const Position& pos, int ply) const;
    // Counts a node made; true when the search must stop (the values returned on the way out are not used).
    bool out_of_budget();

    // --- evaluation
    int raw_eval(const Position& pos) {
#ifdef CORE_CHECK_EVAL_STATE
        if (state_ && !state_->consistent(pos.board)) {
            std::fprintf(stderr, "evaluator state differs from a full refresh\n");
            std::abort();
        }
#endif
        int value = state_ ? state_->evaluate(pos.board) : evaluator_->evaluate(pos.board);
        if (unit_ != p.scale) value = value * p.scale / unit_;
        if (p.material) {
            const Board& b = pos.board;
            const int material = 3 * __builtin_popcountll(b.pieces[KNIGHT] | b.pieces[BISHOP]) + 5 * __builtin_popcountll(b.pieces[ROOK])
                + 9 * __builtin_popcountll(b.pieces[QUEEN]) + __builtin_popcountll(b.pieces[PAWN]);
            value = value * (1024 - p.material * (78 - std::min(material, 78)) / 8) / 1024;
        }
        return value;
    }
    int correction(const Position& pos, int ply);
    int corrected(const Position& pos, int raw, int correction) const;
    void learn_error(const Position& pos, int ply, int error, int depth);

    // --- history
    static std::size_t quiet_side(const Position& pos, Code m) {
        return static_cast<std::size_t>(4 * pos.turn() + 2 * ((pos.attacked >> from_of(m)) & 1) + ((pos.attacked >> to_of(m)) & 1));
    }
    MoveHistory& pawn_history(const Position& pos) { return learned->pawns[pos.keys.pawns & (pawn_slots - 1)]; }
    int follow_history(int ply, std::size_t slot) { return (*frame(ply - 1).after)[slot] + (*frame(ply - 2).after)[slot]; }
    void learn_after(int ply, std::size_t slot, int bonus);
    void learn_quiet(const Position& pos, int ply, Code m, int bonus);
    void learn_noisy(const Position& pos, Code m, int bonus) {
        learn(learned->noisy[slot_of(pos.at[from_of(m)], to_of(m))][static_cast<std::size_t>(pos.captured(m))], bonus);
    }
    int bonus(int depth) const { return std::clamp(p.hist_mult * depth - p.hist_offset, 0, p.hist_max); }
    int malus(int depth) const { return std::clamp(p.malus_mult * depth - p.malus_offset, 0, p.malus_max); }

    // --- time
    void after_iteration();

    static constexpr int frame_offset = 7;
    std::array<Position, max_ply + 4> positions_;
    std::array<Frame, max_ply + frame_offset + 6> frames_;
    std::vector<std::uint64_t> line_; // keys of the game and of the line being searched
    std::size_t line_root_ = 0;
    std::vector<RootMove> root_moves_;
    std::array<std::array<int, 64>, 64> quiet_reduction_{}, noisy_reduction_{};

    const Evaluator* evaluator_ = nullptr;
    int unit_ = 100;
    std::unique_ptr<EvalState> state_;
    bool endgame_scale_ = false;
    Table* table_ = nullptr;
    std::atomic<bool>* stop_ = nullptr;
    bool main_ = true, timed_ = false, polling_ = false, stopped_ = false;
    std::uint64_t nodes_ = 0, node_limit_ = 0;
    int depth_limit_ = max_depth, root_depth_ = 0, completed_depth_ = 0;
    int null_floor_ = 0; // no null move before this ply (verification searches)
    TimeLimits limits_;
    Stopwatch watch_;
    Code last_best_ = no_code;
    int stable_ = 0;
    int last_score_ = no_score;
    int root_window_ = 1;
};

// ------------------------------------------------------------------------------------------------- move ordering

// Hands out the legal moves of a node, the most promising first, and makes and sorts them only as they are needed:
// the table move, captures that do not lose material, quiet moves by history, then the losing captures and the quiet
// moves with a bad history. In the capture search only the first two, unless in check.
class Worker::Picker {
public:
    Picker(Worker& worker, const Position& pos, int ply, Code table_move, int depth, bool only_noisy, int threshold)
        : worker_(worker), pos_(pos), ply_(ply), table_move_(table_move), depth_(depth), threshold_(threshold),
          only_noisy_(only_noisy) {}

    void skip_quiets() { skip_quiets_ = true; }
    // The move handed out last came from the losing captures or the bad quiet moves.
    bool late() const { return stage_ >= bad_noisy; }

    Code next() {
        switch (stage_) {
        case table_stage:
            stage_ = make_noisy;
            if (table_move_) return table_move_;
            [[fallthrough]];
        case make_noisy:
            add_noisy();
            stage_ = good_noisy;
            [[fallthrough]];
        case good_noisy:
            while (current_ < end_) {
                const Scored best = select();
                if (best.move == table_move_) continue;
                const int threshold = only_noisy_ ? threshold_ : -best.score * worker_.p.see_history / 1024;
                if (!pos_.exchange_at_least(best.move, threshold)) {
                    if (!only_noisy_) moves_[static_cast<std::size_t>(bad_end_++)] = best;
                    continue;
                }
                return best.move;
            }
            if (only_noisy_) {
                stage_ = done;
                return no_code;
            }
            stage_ = make_quiet;
            [[fallthrough]];
        case make_quiet:
            if (!skip_quiets_) add_quiet();
            stage_ = good_quiet;
            [[fallthrough]];
        case good_quiet:
            while (!skip_quiets_ && current_ < end_ && moves_[static_cast<std::size_t>(current_)].score > -worker_.p.quiet_floor) {
                const Code m = moves_[static_cast<std::size_t>(current_++)].move;
                if (m != table_move_) return m;
            }
            quiet_rest_ = current_;
            bad_current_ = 0;
            stage_ = bad_noisy;
            [[fallthrough]];
        case bad_noisy:
            if (bad_current_ < bad_end_) return moves_[static_cast<std::size_t>(bad_current_++)].move;
            current_ = quiet_rest_;
            stage_ = bad_quiet;
            [[fallthrough]];
        case bad_quiet:
            while (!skip_quiets_ && current_ < end_) {
                const Code m = moves_[static_cast<std::size_t>(current_++)].move;
                if (m != table_move_) return m;
            }
            stage_ = done;
            [[fallthrough]];
        default:
            return no_code;
        }
    }

private:
    enum Stage { table_stage, make_noisy, good_noisy, make_quiet, good_quiet, bad_noisy, bad_quiet, done };
    struct Scored {
        Code move;
        int score;
    };

    Scored select() {
        int best = current_;
        for (int i = current_ + 1; i < end_; ++i) {
            if (moves_[static_cast<std::size_t>(i)].score > moves_[static_cast<std::size_t>(best)].score) best = i;
        }
        std::swap(moves_[static_cast<std::size_t>(best)], moves_[static_cast<std::size_t>(current_)]);
        return moves_[static_cast<std::size_t>(current_++)];
    }

    void add_noisy() {
        MoveList list;
        pos_.noisy_moves(list);
        const Learned& learned = *worker_.learned;
        for (Code m : list) {
            const int victim = pos_.captured(m);
            int score = worker_.p.order_victim * exchange_value[static_cast<std::size_t>(victim)] / 64
                + learned.noisy[slot_of(pos_.at[from_of(m)], to_of(m))][static_cast<std::size_t>(victim)];
            if (promotion_of(m)) score += 16 * exchange_value[QUEEN];
            moves_[static_cast<std::size_t>(end_++)] = {m, score};
        }
    }

    void add_quiet() {
        MoveList list;
        pos_.quiet_moves(list);
        const Learned& learned = *worker_.learned;
        const Params& p = worker_.p;
        const MoveHistory& pawns = worker_.pawn_history(pos_);
        const MoveHistory& one = *worker_.frame(ply_ - 1).after;
        const MoveHistory& two = *worker_.frame(ply_ - 2).after;
        const MoveHistory& four = *worker_.frame(ply_ - 4).after;
        // The squares where a piece of each type stands to be won by a cheaper one.
        const std::array<Bits, 7> danger{0, 0, pos_.by_pawn, pos_.by_pawn, pos_.by_minor, pos_.by_rook, 0};
        current_ = end_ = bad_end_;
        // The moves of a piece follow each other, so what depends only on the piece is looked up once.
        int from = -1, type = 0, stake = 0;
        Bits risky = 0;
        const std::int16_t *safe_to = nullptr, *attacked_to = nullptr;
        std::size_t row = 0;
        for (Code m : list) {
            if (from_of(m) != from) {
                from = from_of(m);
                const int code = pos_.at[from];
                type = type_of(code);
                row = slot_of(code, 0);
                const std::size_t side = 4 * pos_.turn() + 2 * ((pos_.attacked >> from) & 1);
                safe_to = &learned.quiet[side][static_cast<std::size_t>(from) * 64];
                attacked_to = &learned.quiet[side + 1][static_cast<std::size_t>(from) * 64];
                risky = danger[static_cast<std::size_t>(type)];
                stake = p.order_threat * exchange_value[static_cast<std::size_t>(type)] / 8;
            }
            const int to = to_of(m);
            const std::size_t slot = row + static_cast<std::size_t>(to);
            const std::int16_t* quiet = (pos_.attacked >> to) & 1 ? attacked_to : safe_to;
            int score = (p.order_main * quiet[to] + p.order_pawn * pawns[slot] + p.order_cont1 * one[slot]
                         + p.order_cont2 * two[slot] + p.order_cont4 * four[slot]) / 64;
            if (risky) score += stake * (static_cast<int>((risky >> from) & 1) - static_cast<int>((risky >> to) & 1));
            if ((pos_.check_squares[static_cast<std::size_t>(type)] >> to) & 1 && pos_.exchange_at_least(m, -75)) score += p.order_check;
            if (ply_ < low_plies) {
                score += p.order_low_ply * learned.near_root[static_cast<std::size_t>(ply_)][butterfly(m)] / (64 * (1 + ply_));
            }
            moves_[static_cast<std::size_t>(end_++)] = {m, score};
        }
        // Sort the moves that will probably be looked at; the others keep the generator's order behind them.
        const int limit = -3'000 * depth_;
        int sorted = current_;
        for (int i = current_; i < end_; ++i) {
            const Scored entry = moves_[static_cast<std::size_t>(i)];
            if (entry.score < limit) continue;
            moves_[static_cast<std::size_t>(i)] = moves_[static_cast<std::size_t>(sorted)];
            int j = sorted++;
            for (; j > current_ && moves_[static_cast<std::size_t>(j - 1)].score < entry.score; --j) {
                moves_[static_cast<std::size_t>(j)] = moves_[static_cast<std::size_t>(j - 1)];
            }
            moves_[static_cast<std::size_t>(j)] = entry;
        }
    }

    Worker& worker_;
    const Position& pos_;
    int ply_;
    Code table_move_;
    int depth_, threshold_;
    bool only_noisy_, skip_quiets_ = false;
    int stage_ = table_stage;
    int current_ = 0, end_ = 0, bad_end_ = 0, bad_current_ = 0, quiet_rest_ = 0;
    std::array<Scored, 256> moves_;
};

// --------------------------------------------------------------------------------------------- moves and budget

void Worker::push(int ply, Code m, bool check) {
    const Position& pos = positions_[static_cast<std::size_t>(ply)];
    Position& next = positions_[static_cast<std::size_t>(ply) + 1];
    table_->prefetch(pos.key_after(m));
    Frame& f = frame(ply);
    f.move = m;
    f.piece = pos.at[from_of(m)];
    f.noisy = pos.noisy(m);
    const std::size_t slot = slot_of(promotion_of(m) ? code_of(pos.turn(), promotion_of(m)) : f.piece, to_of(m));
    f.after = &learned->after[f.noisy][slot];
    f.move_error = &learned->move_error[slot];
    PieceChanges changes;
    pos.make(m, check, next, changes);
    if (state_) state_->push(next.board, changes);
    line_[line_root_ + static_cast<std::size_t>(ply) + 1] = next.keys.all;
    ++nodes_;
}

void Worker::push_null(int ply) {
    Position& next = positions_[static_cast<std::size_t>(ply) + 1];
    positions_[static_cast<std::size_t>(ply)].make_null(next);
    table_->prefetch(next.keys.all);
    Frame& f = frame(ply);
    f.move = no_code;
    f.piece = 0;
    f.noisy = false;
    f.after = &learned->after[0][0];
    f.move_error = &learned->move_error[0];
    if (state_) state_->push(next.board, PieceChanges{});
    line_[line_root_ + static_cast<std::size_t>(ply) + 1] = next.keys.all;
    ++nodes_;
}

// Repetitions, the fifty-move rule and bare minor pieces. A position seen once before inside the search is a draw at
// once; one seen before the root only if it would be there for the third time.
bool Worker::drawn(const Position& pos, int ply) const {
    const Board& b = pos.board;
    if (b.halfmove >= 100) {
        if (!pos.checkers) return true;
        MoveList list;
        Position copy = pos;
        copy.prepare();
        copy.noisy_moves(list);
        copy.quiet_moves(list);
        if (list.count) return true;
    }
    if (!(b.pieces[PAWN] | b.pieces[ROOK] | b.pieces[QUEEN]) && __builtin_popcountll(b.all()) <= 3) return true;
    const std::size_t here = line_root_ + static_cast<std::size_t>(ply);
    const std::size_t reach = std::min<std::size_t>({static_cast<std::size_t>(b.halfmove), static_cast<std::size_t>(pos.since_pass), here});
    int seen = 0;
    for (std::size_t back = 4; back <= reach; back += 2) {
        if (line_[here - back] != pos.keys.all) continue;
        if (back < static_cast<std::size_t>(ply) || ++seen == 2) return true;
    }
    return false;
}

bool Worker::can_repeat(const Position& pos, int ply) const {
    const int reach = std::min({pos.board.halfmove, pos.since_pass, ply - 1});
    if (reach < 3) return false;
    const std::uint64_t* here = &line_[line_root_ + static_cast<std::size_t>(ply)];
    for (int back = 3; back <= reach; back += 2) {
        Step step;
        if (!find_step(*here ^ here[-back], step)) continue;
        if (!((attacks::between(step.a, step.b)) & pos.all())) return true;
    }
    return false;
}

bool Worker::out_of_budget() {
    if (stopped_) return true;
    if (completed_depth_ == 0) return false; // the first iteration always ends, so there is always a move
    if (nodes_ >= node_limit_) return stopped_ = true;
    if (polling_ && (nodes_ & 511) == 0) {
        if (stop_->load(std::memory_order_relaxed) || (timed_ && watch_.elapsed_ms() >= limits_.hard_ms)) return stopped_ = true;
    }
    return false;
}

// ------------------------------------------------------------------------------------------------- evaluation

namespace {
std::size_t correction_slot(std::uint64_t key) { return static_cast<std::size_t>(key & (correction_slots - 1)); }
} // namespace

// In centipawns: how much to add to the evaluation, judging by similar positions.
int Worker::correction(const Position& pos, int ply) {
    const std::size_t us = pos.turn();
    const Learned& l = *learned;
    int sum = p.corr_pawn * l.pawn_error[us][correction_slot(pos.keys.pawns)]
        + p.corr_minor * l.minor_error[us][correction_slot(pos.keys.minors)]
        + p.corr_pieces * (l.piece_error[WHITE][us][correction_slot(pos.keys.pieces[WHITE])]
                           + l.piece_error[BLACK][us][correction_slot(pos.keys.pieces[BLACK])]);
    const Frame& last = frame(ply - 1);
    if (last.move) {
        sum += p.corr_cont * (*frame(ply - 2).move_error)[slot_of(last.piece, to_of(last.move))];
        if (p.corr_cont4) sum += p.corr_cont4 * (*frame(ply - 4).move_error)[slot_of(last.piece, to_of(last.move))];
    }
    return sum / history_limit;
}

int Worker::corrected(const Position& pos, int raw, int correction) const {
    int scaled = raw;
    if (endgame_scale_) {
        // The scale factor is 1 when the better side has two pawns and a knight, rook or queen, so skip its counting then.
        const Board& b = pos.board;
        const Bits better = b.occupied[raw > 0 ? b.turn : !b.turn];
        if (several(better & b.pieces[PAWN]) && (better & (b.pieces[KNIGHT] | b.pieces[ROOK] | b.pieces[QUEEN]))) {
            scaled = static_cast<int>(static_cast<long long>(raw) * (200 - std::min(b.halfmove, 100)) / 200);
        } else {
            scaled = endgame_scale(b, raw);
        }
    }
    return std::clamp(scaled + correction, -max_static_score, max_static_score);
}

void Worker::learn_error(const Position& pos, int ply, int error, int depth) {
    const int bonus = std::clamp(p.corr_rate * error * depth / 128, -history_limit / 4, history_limit / 4);
    const std::size_t us = pos.turn();
    Learned& l = *learned;
    learn(l.pawn_error[us][correction_slot(pos.keys.pawns)], bonus);
    learn(l.minor_error[us][correction_slot(pos.keys.minors)], bonus);
    learn(l.piece_error[WHITE][us][correction_slot(pos.keys.pieces[WHITE])], bonus);
    learn(l.piece_error[BLACK][us][correction_slot(pos.keys.pieces[BLACK])], bonus);
    const Frame& last = frame(ply - 1);
    if (last.move) {
        learn((*frame(ply - 2).move_error)[slot_of(last.piece, to_of(last.move))], bonus);
        if (p.corr_cont4) learn((*frame(ply - 4).move_error)[slot_of(last.piece, to_of(last.move))], bonus);
    }
}

// ---------------------------------------------------------------------------------------------------- history

void Worker::learn_after(int ply, std::size_t slot, int bonus) {
    for (const int back : {1, 2, 4, 6}) {
        Frame& f = frame(ply - back);
        if (f.move) learn((*f.after)[slot], bonus);
    }
}

void Worker::learn_quiet(const Position& pos, int ply, Code m, int bonus) {
    const std::size_t slot = slot_of(pos.at[from_of(m)], to_of(m));
    learn(learned->quiet[quiet_side(pos, m)][butterfly(m)], bonus);
    if (ply < low_plies) learn(learned->near_root[static_cast<std::size_t>(ply)][butterfly(m)], bonus);
    learn(pawn_history(pos)[slot], bonus);
    learn_after(ply, slot, bonus);
}

// ------------------------------------------------------------------------------------------------- capture search

// Searches captures (every move in check) until the position is quiet enough for the static evaluation.
template <bool Pv>
int Worker::quiesce(int ply, int alpha, int beta) {
    Position& pos = positions_[static_cast<std::size_t>(ply)];
    Frame& f = frame(ply);
    if (out_of_budget()) return 0;
    if (drawn(pos, ply)) return 0;
    const bool in_check = pos.in_check();
    if (ply >= max_ply) return in_check ? 0 : corrected(pos, raw_eval(pos), 0);

    TableEntry entry;
    const bool hit = table_->probe(pos.keys.all, entry);
    const int table_score = hit ? from_table(entry.score, ply) : no_score;
    if (!Pv && table_score != no_score && (entry.bound & (table_score >= beta ? lower : upper))) return table_score;
    const bool was_pv = Pv || (hit && entry.pv);

    f.excluded = no_code;
    int raw = no_score, best = -infinite, futile = -infinite;
    if (in_check) {
        f.eval = no_score;
    } else {
        raw = hit && entry.eval != no_score ? entry.eval : raw_eval(pos);
        best = f.eval = corrected(pos, raw, correction(pos, ply));
        if (table_score != no_score && !is_mate(table_score) && (entry.bound & (table_score > best ? lower : upper))) best = table_score;
        if (best >= beta) {
            if (!hit) table_->store(pos.keys.all, no_code, no_score, raw, -7, none, false);
            return is_mate(best) ? best : (best + beta) / 2;
        }
        alpha = std::max(alpha, best);
        futile = f.eval + p.qs_futility;
    }

    pos.prepare(); // not before: many of these positions are settled by the evaluation alone
    Code table_move = hit ? entry.move : no_code;
    if (table_move && ((!in_check && !pos.noisy(table_move)) || !pos.legal(table_move))) table_move = no_code;
    Picker picker(*this, pos, ply, table_move, 0, !in_check, p.qs_see);
    Code best_move = no_code;
    int count = 0;
    while (const Code m = picker.next()) {
        const bool check = pos.gives_check(m);
        ++count;
        if (best > -mate_bound) {
            if (!in_check && !check && promotion_of(m) == 0) {
                if (count > 3) continue;
                const int reach = futile + exchange_value[static_cast<std::size_t>(pos.captured(m))];
                if (reach <= alpha) {
                    best = std::max(best, reach);
                    continue;
                }
                if (futile <= alpha && !pos.exchange_at_least(m, 1)) {
                    best = std::max(best, futile);
                    continue;
                }
            }
            if (in_check && !pos.noisy(m)) {
                picker.skip_quiets(); // one quiet evasion that is not mated is enough
            }
            if (p.qs_hist && !pos.noisy(m)) {
                const std::size_t slot = slot_of(pos.at[from_of(m)], to_of(m));
                if (follow_history(ply, slot) + pawn_history(pos)[slot] < -p.qs_hist) continue;
            }
        }
        push(ply, m, check);
        const int score = -quiesce<Pv>(ply + 1, -beta, -alpha);
        pop();
        if (stopped_) return 0;
        if (score > best) {
            best = score;
            if (score > alpha) {
                best_move = m;
                if (score >= beta) break;
                alpha = score;
            }
        }
    }
    if (in_check && count == 0) return -mate + ply;
    if (best >= beta && !is_mate(best)) best = (best + beta) / 2;
    table_->store(pos.keys.all, best_move, to_table(best, ply), raw, 0, best >= beta ? lower : upper, was_pv);
    return best;
}

// --------------------------------------------------------------------------------------------------- main search

template <NodeKind Kind>
int Worker::negamax(int ply, int alpha, int beta, int depth, bool cut) {
    constexpr bool pv = Kind != scout, at_root = Kind == root;
    if (depth <= 0) return quiesce<pv>(ply, alpha, beta);
    depth = std::min(depth, max_depth);

    Position& pos = positions_[static_cast<std::size_t>(ply)];
    Frame& f = frame(ply);
    Frame& last = frame(ply - 1);
    const Code excluded = f.excluded;
    const bool in_check = pos.in_check(), us = pos.turn();
    if (!at_root) {
        if (out_of_budget()) return 0;
        if (!excluded && drawn(pos, ply)) return 0;
        if (ply >= max_ply) return in_check ? 0 : corrected(pos, raw_eval(pos), 0);
        if (alpha < 0 && !excluded && can_repeat(pos, ply)) {
            alpha = 0;
            if (alpha >= beta) return alpha;
        }
        // A mate already found is shorter than any this node can find.
        alpha = std::max(alpha, -mate + ply);
        beta = std::min(beta, mate - ply - 1);
        if (alpha >= beta) return alpha;
    }
    frame(ply + 1).excluded = no_code;
    frame(ply + 2).cutoffs = 0;
    f.move_count = 0;
    const int prior_reduction = last.reduction;
    last.reduction = 0;

    // --- the table
    TableEntry entry;
    const bool hit = table_->probe(pos.keys.all, entry);
    const int table_score = hit ? from_table(entry.score, ply) : no_score;
    Code table_move = at_root ? root_moves_.front().move : hit ? entry.move : no_code;
    if (!excluded) f.was_pv = pv || (hit && entry.pv);
    if (!pv && !excluded && table_score != no_score && entry.depth > depth - (table_score <= beta)
        && (entry.bound & (table_score >= beta ? lower : upper)) && (cut == (table_score >= beta) || depth > 5)
        && pos.board.halfmove < 90) {
        if (table_score >= beta && table_move) {
            pos.prepare();
            if (pos.legal(table_move) && !pos.noisy(table_move)) learn_quiet(pos, ply, table_move, bonus(depth) * p.cut_bonus / 128);
            if (p.early_malus && last.move && !last.noisy && last.move_count <= 3) {
                learn_after(ply - 1, slot_of(last.piece, to_of(last.move)), -malus(depth + 1));
            }
        }
        return table_score;
    }
    // Many nodes end before they need this. (With a move excluded, the caller has done it.)
    bool prepared = excluded != no_code;
    if (table_move && !prepared) {
        pos.prepare();
        prepared = true;
    }
    if (!at_root && table_move && !pos.legal(table_move)) table_move = no_code;
    const bool table_noisy = table_move && pos.noisy(table_move);

    // --- static evaluation
    int raw = no_score, eval = no_score, correct = 0;
    bool improving = false, worsening = false;
    if (in_check) {
        f.eval = no_score;
    } else {
        correct = correction(pos, ply);
        if (excluded) {
            eval = f.eval;
        } else {
            raw = hit && entry.eval != no_score ? entry.eval : raw_eval(pos);
            f.eval = eval = corrected(pos, raw, correct);
            if (!hit) table_->store(pos.keys.all, no_code, no_score, raw, -7, none, f.was_pv);
            if (table_score != no_score && (entry.bound & (table_score > eval ? lower : upper))) eval = table_score;
        }
        const int before = frame(ply - 2).eval != no_score ? frame(ply - 2).eval : frame(ply - 4).eval;
        improving = before == no_score || f.eval > before;
        if constexpr (!at_root) {
            worsening = last.eval != no_score && f.eval > -last.eval; // for the opponent
            // The opponent's last quiet move was good if our evaluation dropped, bad if it rose.
            if (last.eval != no_score && !excluded && last.move && !last.noisy) {
                const int change = std::clamp(-p.eval_hist * (last.eval + f.eval), -1'400, 1'400);
                const Position& before_it = positions_[static_cast<std::size_t>(ply) - 1];
                learn(learned->quiet[quiet_side(before_it, last.move)][butterfly(last.move)], change);
            }
        }
    }

    // A move that was reduced a lot and turns out to be better than thought gets some depth back, and vice versa.
    if (!excluded && !in_check && last.eval != no_score) {
        if (prior_reduction >= 3 && !worsening) ++depth;
        else if (prior_reduction >= 1 && depth >= 2 && f.eval + last.eval > p.hind_margin) --depth;
    }

    if (!pv && !in_check && !excluded) {
        // --- razoring: hopeless unless a capture helps
        if (depth <= 4 && eval + p.razor_base + p.razor_margin * depth * depth / 2 < alpha) {
            const int score = quiesce<false>(ply, alpha, alpha + 1);
            if (stopped_) return 0;
            if (score <= alpha) return score;
        }
        // --- reverse futility: so far ahead that one more move cannot matter
        if (!f.was_pv && depth <= p.rfp_depth && eval >= beta && !is_mate(beta) && !is_mate(eval) && (!table_move || table_noisy)
            && eval - p.rfp_margin * depth + p.rfp_improving * improving + p.rfp_worsening * worsening - std::abs(correct) * p.rfp_correction / 128 >= beta) {
            return (2 * beta + eval) / 3;
        }
        // --- null move: still ahead after passing
        if (cut && last.move && eval >= beta && f.eval >= beta - p.null_margin * depth + p.null_offset && !is_mate(beta)
            && pos.has_pieces(us) && ply >= null_floor_ && depth >= 2) {
            const int reduction = p.null_base + depth / p.null_div + std::min((eval - beta) / p.null_eval_div, p.null_cap);
            push_null(ply);
            const int score = -negamax<scout>(ply + 1, -beta, -beta + 1, depth - reduction, false);
            pop();
            if (stopped_) return 0;
            if (score >= beta && score < mate_bound) {
                if (null_floor_ || depth < 14) return score;
                // Deep in the tree, check for zugzwang with a search in which this side may not pass.
                null_floor_ = ply + 3 * (depth - reduction) / 4;
                const int verified = negamax<scout>(ply, beta - 1, beta, depth - reduction, false);
                null_floor_ = 0;
                if (stopped_) return 0;
                if (verified >= beta) return score;
            }
        }
    }
    improving |= f.eval != no_score && f.eval >= beta;
    if (!prepared) pos.prepare();

    // --- without a table move this node is not worth its full depth yet
    if ((pv || cut) && depth >= 5 && !table_move && !excluded) --depth;

    // --- probcut: a capture that beats beta by a margin at low depth will very likely beat beta here
    const int probcut_beta = beta + p.probcut_margin - p.probcut_improving * improving;
    if (!pv && !in_check && !excluded && depth >= 4 && !is_mate(beta)
        && !(table_score != no_score && table_score < probcut_beta)) {
        Picker picker(*this, pos, ply, table_noisy ? table_move : no_code, 0, true, probcut_beta - f.eval);
        const int probcut_depth = depth - 4;
        while (const Code m = picker.next()) {
            // The picker checks every move but the table move.
            if (m == table_move && !pos.exchange_at_least(m, probcut_beta - f.eval)) continue;
            push(ply, m, pos.gives_check(m));
            int score = -quiesce<false>(ply + 1, -probcut_beta, -probcut_beta + 1);
            if (score >= probcut_beta && probcut_depth > 0 && !stopped_) {
                score = -negamax<scout>(ply + 1, -probcut_beta, -probcut_beta + 1, probcut_depth, !cut);
            }
            pop();
            if (stopped_) return 0;
            if (score >= probcut_beta) {
                table_->store(pos.keys.all, m, to_table(score, ply), raw, probcut_depth + 1, lower, f.was_pv);
                return is_mate(score) ? score : score - (probcut_beta - beta);
            }
        }
    }

    // --- the moves
    Picker picker(*this, pos, ply, table_move, depth, false, 0);
    std::array<Code, 32> quiets, noisies;
    int quiet_count = 0, noisy_count = 0;
    int best = -infinite, count = 0;
    const int first_alpha = alpha;
    Code best_move = no_code;

    while (const Code m = picker.next()) {
        if (m == excluded) continue;
        if (at_root && std::none_of(root_moves_.begin(), root_moves_.end(), [m](const RootMove& r) { return r.move == m; })) continue;
        const std::uint64_t nodes_before = nodes_;
        f.move_count = ++count;
        const bool noisy = pos.noisy(m), check = pos.gives_check(m);
        const std::size_t slot = slot_of(pos.at[from_of(m)], to_of(m));
        const int noisy_history = noisy ? learned->noisy[slot][static_cast<std::size_t>(pos.captured(m))] : 0;
        const int follow = noisy ? 0 : follow_history(ply, slot) + pawn_history(pos)[slot];
        const int history = noisy ? 2 * noisy_history : follow + learned->quiet[quiet_side(pos, m)][butterfly(m)] * p.stat_main / 64;
        const auto& table = noisy ? noisy_reduction_ : quiet_reduction_;
        int reduction = table[static_cast<std::size_t>(std::min(depth, 63))][static_cast<std::size_t>(std::min(count, 63))];
        if (!improving) reduction += p.lmr_not_improving * !noisy;
        int new_depth = depth - 1;

        // --- pruning at low depth
        if (!at_root && best > -mate_bound && pos.has_pieces(us)) {
            if (count >= (p.lmp_base + p.lmp_growth * depth * depth / 64) / (2 - improving)) picker.skip_quiets();
            int low_depth = std::max(new_depth - reduction / 1024, 0);
            if (noisy) {
                if (!check && !in_check && low_depth < 7 && promotion_of(m) == 0) {
                    const int reach = f.eval + p.cap_fut_base + p.cap_fut_margin * low_depth
                        + exchange_value[static_cast<std::size_t>(pos.captured(m))] + noisy_history / 64;
                    if (reach <= alpha) continue;
                }
                if (depth <= 10 && !pos.exchange_at_least(m, -p.see_noisy * depth - noisy_history * p.see_history / 1024)) continue;
            } else {
                if (low_depth <= 5 && follow < -p.hist_prune * depth) continue;
                low_depth = std::max(0, low_depth + history / (p.fut_history * 128));
                if (!in_check && !check && low_depth <= p.fut_depth) {
                    const int reach = f.eval + p.fut_base + p.fut_margin * low_depth;
                    if (reach <= alpha) {
                        if (best <= reach && !is_mate(best) && !is_mate(reach)) best = reach;
                        picker.skip_quiets();
                        continue;
                    }
                }
                if (!pos.exchange_at_least(m, -p.see_quiet * low_depth * low_depth)) continue;
            }
        }

        // --- singular extension: is the table move much better than all others?
        int extension = 0;
        if (!at_root && m == table_move && !excluded && depth >= 6 + f.was_pv && ply < 2 * root_depth_ && table_score != no_score
            && !is_mate(table_score) && (entry.bound & lower) && entry.depth >= depth - 3) {
            const int target = table_score - (p.sing_margin + p.sing_pv * (f.was_pv && !pv)) * depth / 64;
            f.excluded = m;
            const int score = negamax<scout>(ply, target - 1, target, new_depth / 2, cut);
            f.excluded = no_code;
            if (stopped_) return 0;
            if (score < target) {
                const int gap = p.sing_double + p.sing_double_pv * pv;
                extension = 1 + (score < target - gap) + (score < target - gap - p.sing_triple);
            } else if (score >= beta && !is_mate(score)) {
                return score; // several moves beat beta
            } else if (table_score >= beta) {
                extension = -3;
            } else if (cut) {
                extension = -2;
            }
            f.move_count = count;
        }
        new_depth += extension;

        push(ply, m, check);
        f.history = history;
        Frame& child = frame(ply + 1);
        int score = -infinite;

        // --- late move reductions
        if (depth >= 2 && count > 1 + at_root) {
            if (cut) reduction += p.lmr_cut + p.lmr_cut_no_move * !table_move;
            if (f.was_pv) {
                reduction -= p.lmr_tt_pv + p.lmr_pv * pv + 512 * (table_score != no_score && table_score > alpha)
                    + 512 * (hit && entry.depth >= depth);
            }
            if (table_noisy) reduction += p.lmr_tt_noisy;
            if (child.cutoffs > 2) reduction += p.lmr_cutoffs;
            if (check) reduction -= p.lmr_check;
            if (picker.late()) reduction += p.lmr_bad;
            if (m == table_move) reduction -= 2048;
            reduction -= history * p.lmr_history / 1024;
            if (p.lmr_captured && noisy) reduction -= exchange_value[static_cast<std::size_t>(pos.captured(m))] * p.lmr_captured / 64;
            if (p.lmr_window && pv) reduction -= p.lmr_window * (beta - alpha) / std::max(1, root_window_);
            reduction -= std::abs(correct) * p.lmr_correction;
            const int reduced = std::clamp(new_depth - reduction / 1024, 1, new_depth + pv);
            f.reduction = new_depth - reduced;
            score = -negamax<scout>(ply + 1, -alpha - 1, -alpha, reduced, true);
            f.reduction = 0;
            if (score > alpha && reduced < new_depth && !stopped_) {
                new_depth += (score > best + p.deeper_base + 2 * new_depth) - (score < best + 8);
                if (reduced < new_depth) score = -negamax<scout>(ply + 1, -alpha - 1, -alpha, new_depth, !cut);
                if (!noisy) learn_after(ply, slot, score <= alpha ? -malus(new_depth) : bonus(new_depth));
            }
        } else if (!pv || count > 1) {
            if (p.lmr_first) {
                if (cut) reduction += p.lmr_cut + p.lmr_cut_no_move * !table_move;
                if (f.was_pv) reduction -= p.lmr_tt_pv;
                reduction -= history * p.lmr_history / 1024;
            }
            score = -negamax<scout>(ply + 1, -alpha - 1, -alpha, new_depth - (p.lmr_first && reduction > p.lmr_first && !extension), !cut);
        }
        if (pv && (count == 1 || score > alpha) && !stopped_) {
            score = -negamax<principal>(ply + 1, -beta, -alpha, new_depth, false);
        }
        pop();
        if (stopped_) return 0;

        if (at_root) {
            RootMove& entry_at_root = *std::find_if(root_moves_.begin(), root_moves_.end(), [m](const RootMove& r) { return r.move == m; });
            entry_at_root.nodes += nodes_ - nodes_before;
            entry_at_root.score = count == 1 || score > alpha ? score : -infinite;
        }
        if (score > best) {
            best = score;
            if (score > alpha) {
                best_move = m;
                if (score >= beta) {
                    last.cutoffs += 1 + (extension < 2);
                    break;
                }
                if (depth > 2 && depth < 14 && !is_mate(score)) depth -= 2; // the best move is probably found
                alpha = score;
            }
        }
        if (m != best_move) {
            if (noisy) {
                if (noisy_count < 32) noisies[static_cast<std::size_t>(noisy_count++)] = m;
            } else if (quiet_count < 32) {
                quiets[static_cast<std::size_t>(quiet_count++)] = m;
            }
        }
    }

    if (count == 0) return excluded ? alpha : in_check ? -mate + ply : 0;
    if (best >= beta && !is_mate(best) && !is_mate(beta)) best = (best * depth + beta) / (depth + 1);

    // --- learn from the result
    if (best_move) {
        const int gain = bonus(depth), loss = malus(depth);
        if (!pos.noisy(best_move)) {
            learn_quiet(pos, ply, best_move, gain);
            for (int i = 0; i < quiet_count; ++i) learn_quiet(pos, ply, quiets[static_cast<std::size_t>(i)], -loss);
        } else {
            learn_noisy(pos, best_move, gain);
        }
        for (int i = 0; i < noisy_count; ++i) learn_noisy(pos, noisies[static_cast<std::size_t>(i)], -loss);
        // The first quiet move the opponent tried was refuted.
        if (last.move && !last.noisy && last.move_count == 1) {
            learn_after(ply - 1, slot_of(last.piece, to_of(last.move)), -loss);
        }
    } else if constexpr (!at_root) {
        // No move helped here, so the opponent's last move was a good one.
        if (last.move && !last.noisy) {
            learn_quiet(positions_[static_cast<std::size_t>(ply) - 1], ply - 1, last.move, bonus(depth) * p.prior_bonus / 128);
        }
    }
    if (best <= first_alpha) f.was_pv = f.was_pv || (last.was_pv && depth > 3);

    if (!excluded) {
        const Bound bound = best >= beta ? lower : pv && best_move ? exact : upper;
        table_->store(pos.keys.all, best_move, to_table(best, ply), raw, depth, bound, f.was_pv);
        if (!in_check && !(best_move && pos.noisy(best_move)) && !is_mate(best)
            && !(bound == lower && best <= f.eval) && !(bound == upper && best >= f.eval)) {
            learn_error(pos, ply, best - f.eval, depth);
        }
    }
    return best;
}

// -------------------------------------------------------------------------------------------- iterative deepening

void Worker::prepare(const Board& board, const std::vector<Key>& history, const SearchOptions& options, Table& table,
                     std::atomic<bool>& stop, bool main, std::uint64_t node_limit, int depth_limit) {
    evaluator_ = options.evaluator ? options.evaluator : &classic_evaluator();
    unit_ = evaluator_->unit();
    state_ = evaluator_->start(board);
    endgame_scale_ = options.endgame_scale;
    table_ = &table;
    stop_ = &stop;
    main_ = main;
    timed_ = main && options.timed;
    polling_ = timed_ || options.threads > 1;
    limits_.hard_ms = std::max<std::int64_t>(0, options.hard_ms);
    limits_.soft_ms = std::clamp<std::int64_t>(options.soft_ms, 0, limits_.hard_ms);
    watch_ = Stopwatch();
    node_limit_ = node_limit ? node_limit : std::numeric_limits<std::uint64_t>::max();
    depth_limit_ = depth_limit > 0 ? std::min(depth_limit, max_depth) : max_depth;
    nodes_ = 0;
    completed_depth_ = root_depth_ = null_floor_ = stable_ = 0;
    stopped_ = false;
    last_best_ = no_code;
    last_score_ = no_score;

    line_.clear();
    for (const Key& key : history) line_.push_back(key_of(key));
    positions_[0] = Position::from_board(board);
    if (line_.empty()) line_.push_back(positions_[0].keys.all);
    line_root_ = line_.size() - 1;
    line_.resize(line_.size() + max_ply + 4);
    positions_[0].since_pass = static_cast<int>(line_root_);

    frames_.fill(Frame{});
    for (Frame& f : frames_) {
        f.after = &learned->after[0][0];
        f.move_error = &learned->move_error[0];
    }
    learned->near_root = {};
    if (p.hist_start && learned->fresh) {
        for (auto& table : learned->pawns) table.fill(static_cast<std::int16_t>(-p.hist_start));
        for (auto& kind : learned->after) for (auto& table : kind) table.fill(static_cast<std::int16_t>(-p.hist_start));
    }
    learned->fresh = false;
    if (p.fade) {
        for (auto& side : learned->quiet) {
            for (auto& value : side) value = static_cast<std::int16_t>(value * (64 - p.fade) / 64);
        }
    }

    root_moves_.clear();
    MoveList moves;
    positions_[0].noisy_moves(moves);
    positions_[0].quiet_moves(moves);
    for (Code m : moves) root_moves_.push_back(RootMove{m});

    static const auto logarithms = [] {
        std::array<double, 64> values{};
        for (int i = 1; i < 64; ++i) values[static_cast<std::size_t>(i)] = std::log(i);
        return values;
    }();
    for (std::size_t deep = 1; deep < 64; ++deep) {
        for (std::size_t count = 1; count < 64; ++count) {
            const double product = logarithms[deep] * logarithms[count];
            quiet_reduction_[deep][count] = p.lmr_quiet_base + static_cast<int>(p.lmr_quiet_scale * product);
            noisy_reduction_[deep][count] = p.lmr_noisy_base + static_cast<int>(p.lmr_noisy_scale * product);
        }
    }
}

void Worker::run() {
    if (root_moves_.empty()) return;
    for (root_depth_ = 1; root_depth_ <= depth_limit_ && !stopped_; ++root_depth_) {
        for (RootMove& r : root_moves_) r.previous = r.score;
        const int center = root_moves_.front().previous;
        int delta = p.asp_delta, alpha = -infinite, beta = infinite, failed_high = 0;
        if (root_depth_ >= 4 && !is_mate(center)) {
            delta += center * center / 30'000;
            alpha = std::max(center - delta, -infinite);
            beta = std::min(center + delta, infinite);
        }
        for (;;) {
            const int depth = std::max(1, root_depth_ - failed_high);
            root_window_ = beta - alpha;
            const int score = negamax<root>(0, alpha, beta, depth, false);
            std::stable_sort(root_moves_.begin(), root_moves_.end(), [](const RootMove& a, const RootMove& b) {
                return a.score != b.score ? a.score > b.score : a.previous > b.previous;
            });
            if (stopped_) break;
            if (score <= alpha) {
                beta = (alpha + beta) / 2;
                alpha = std::max(score - delta, -infinite);
                failed_high = 0;
            } else if (score >= beta) {
                beta = std::min(score + delta, infinite);
                failed_high = std::min(failed_high + 1, 3);
            } else {
                break;
            }
            delta += delta * p.asp_grow / 100;
            if (delta > 1'000) {
                alpha = -infinite;
                beta = infinite;
            }
        }
        if (!stopped_) {
            completed_depth_ = root_depth_;
            after_iteration();
        }
    }
}

// Between iterations: is another one worth its time?
void Worker::after_iteration() {
    if (nodes_ >= node_limit_ || stop_->load(std::memory_order_relaxed)) stopped_ = true;
    const RootMove& first = root_moves_.front();
    const int drop = last_score_ == no_score ? 0 : last_score_ - first.score;
    last_score_ = last_score_ == no_score ? first.score : (last_score_ + first.score) / 2;
    stable_ = first.move == last_best_ ? stable_ + 1 : 0;
    last_best_ = first.move;
    if (!timed_ || completed_depth_ < 4) return;
    // A forced mate that a much deeper search still thinks is the shortest needs no more time.
    if (is_mate(first.score) && completed_depth_ > 3 * (mate - std::abs(first.score)) + 4) stopped_ = true;
    if (root_moves_.size() == 1 || limits_.soft_ms >= limits_.hard_ms) {
        if (root_moves_.size() == 1) stopped_ = true;
        return;
    }
    // Think longer while the best move keeps changing, while other moves take a large share of the nodes, and while
    // the score is falling; answer sooner when nothing is in doubt.
    const double share = static_cast<double>(first.nodes) / static_cast<double>(std::max<std::uint64_t>(nodes_, 1));
    const double factor = p.time_soft / 1e6 * std::max(75, p.time_new - p.time_stable * stable_)
        * std::clamp(p.time_doubt - p.time_share * share, 40.0, 180.0) * std::clamp(1.0 + 0.001 * p.time_drop * drop, 0.7, 1.8);
    const auto soft = static_cast<std::int64_t>(static_cast<double>(limits_.soft_ms) * factor);
    if (watch_.elapsed_ms() >= std::min(soft, limits_.hard_ms)) stopped_ = true;
}

extern "C" void* run_fast_helper(void* argument) {
    static_cast<Worker*>(argument)->run();
    return nullptr;
}

} // namespace

struct Memory::Impl {
    std::unique_ptr<Table> table;
    std::vector<std::unique_ptr<Worker>> workers;
#ifdef CORE_TUNE
    Params params;
#endif
};

Memory::Memory() : impl(std::make_unique<Impl>()) {}
Memory::~Memory() = default;
void Memory::clear() {
    impl->table.reset();
    for (auto& worker : impl->workers) worker->learned->clear();
}

#ifdef CORE_TUNE
Params& tuned(Memory& memory) { return memory.impl->params; }
#endif

Result search(const Board& board, const std::vector<Key>& history, int depth, std::uint64_t nodes,
              const SearchOptions& options, Memory& memory) {
    Memory::Impl& kept = *memory.impl;
    const int threads = std::clamp(options.threads, 1, max_threads);
    const int megabytes = options.hash_mb > 0 ? options.hash_mb : default_hash_mb;
    if (!kept.table || kept.table->megabytes() != megabytes) {
        kept.table.reset(); // free the old table before the new one is allocated
        kept.table = std::make_unique<Table>(megabytes);
    }
    kept.table->next_search();
    while (static_cast<int>(kept.workers.size()) < threads) kept.workers.push_back(std::make_unique<Worker>());
    kept.workers.resize(static_cast<std::size_t>(threads));

    std::atomic<bool> stop{false};
    for (int i = 0; i < threads; ++i) {
        Worker& worker = *kept.workers[static_cast<std::size_t>(i)];
#ifdef CORE_TUNE
        worker.p = kept.params;
#endif
        worker.prepare(board, history, options, *kept.table, stop, i == 0, i == 0 ? nodes : 0, depth);
    }
    Worker& main = *kept.workers.front();
    if (!main.has_moves()) return {Move{}, board.in_check() ? -mate : 0, 0, 0};

    // Lazy SMP: every thread searches the same root and shares only the table.
    std::vector<pthread_t> handles;
    if (threads > 1) {
        pthread_attr_t attributes;
        pthread_attr_init(&attributes);
        pthread_attr_setstacksize(&attributes, std::size_t{16} << 20);
        for (int i = 1; i < threads; ++i) {
            pthread_t handle;
            if (pthread_create(&handle, &attributes, run_fast_helper, kept.workers[static_cast<std::size_t>(i)].get()) == 0) {
                handles.push_back(handle);
            }
        }
        pthread_attr_destroy(&attributes);
    }
    main.run();
    stop.store(true, std::memory_order_relaxed);
    for (pthread_t handle : handles) pthread_join(handle, nullptr);

    // The threads vote: each for its own move, with a weight that grows with its score and depth.
    const Worker* chosen = &main;
    if (threads > 1) {
        int lowest_score = infinite;
        for (const auto& worker : kept.workers) lowest_score = std::min(lowest_score, worker->score());
        const auto weight = [&](const Worker& w) {
            return static_cast<std::int64_t>(w.score() - lowest_score + 15) * w.completed_depth();
        };
        const auto votes = [&](Code m) {
            std::int64_t sum = 0;
            for (const auto& worker : kept.workers) sum += worker->best().move == m ? weight(*worker) : 0;
            return sum;
        };
        for (const auto& worker : kept.workers) {
            if (worker->completed_depth() == 0) continue;
            if (is_mate(chosen->score()) || is_mate(worker->score())) {
                if (worker->score() > chosen->score() && worker->completed_depth() >= chosen->completed_depth()) chosen = worker.get();
                continue;
            }
            const std::int64_t mine = votes(worker->best().move), current = votes(chosen->best().move);
            if (mine > current || (mine == current && weight(*worker) > weight(*chosen))) chosen = worker.get();
        }
    }
    int score = chosen->score();
    const int unit = (options.evaluator ? options.evaluator : &classic_evaluator())->unit();
    if (!is_mate(score)) score = std::clamp(score * unit / chosen->p.scale, -max_static_score, max_static_score);
    Result result{unpack(chosen->best().move), score, chosen->completed_depth(), 0};
    for (const auto& worker : kept.workers) result.nodes += worker->nodes();
    return result;
}

} // namespace core::fast
