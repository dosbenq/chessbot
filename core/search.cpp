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
          eval_(options.evaluator ? *options.evaluator : classic_evaluator()),
          node_limit_(nodes ? nodes : std::numeric_limits<std::uint64_t>::max()),
          state_(eval_.start(board)) {
        if (keys_.empty()) {
            keys_.push_back(board.key());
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
            try {
                result = search_root(board, root_moves, current,
                                     current > 1 ? result.move : no_move);
            } catch (const AbortSearch&) {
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
    bool qs_see_, qs_delta_;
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

    int move_score(const Board& board, Move move, Move tt_move, int ply) const {
        if (move == tt_move) {
            return tt_move_score;
        }
        if (board.is_capture(move)) {
            // An en passant capture lands on an empty square.
            const int target = board.piece_at(move.to);
            const int victim = target == EMPTY ? PAWN : target;
            const int attacker = board.piece_at(move.from);
            return capture_base + 100 * order_value[victim] - order_value[attacker]
                + 100 * order_value[move.promotion];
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
        }
        return std::min(history_[board.turn][history_index(move)], history_cap);
    }

    std::vector<OrderedMove> order_moves(const Board& board, const std::vector<Move>& moves,
                                         Move tt_move, int ply) const {
        std::vector<OrderedMove> ordered;
        ordered.reserve(moves.size());
        for (Move move : moves) {
            ordered.push_back({move, move_score(board, move, tt_move, ply), ordered.size()});
        }
        std::sort(ordered.begin(), ordered.end(), [](const OrderedMove& a, const OrderedMove& b) {
            // The generator supplies the reference's tie-break order. Freeze
            // history scores before searching any children.
            return a.score != b.score ? a.score > b.score : a.index < b.index;
        });
        return ordered;
    }

    void reward_quiet(bool color, Move move, int depth, int ply) {
        auto& killers = killers_[ply];
        if (killers[0] != move) {
            killers[1] = killers[0];
            killers[0] = move;
        }
        auto& history = history_[color];
        int& score = history[history_index(move)];
        score += depth * depth;
        if (score > history_limit) {
            for (int& value : history) {
                value >>= 1;
            }
        }
    }

    Result search_root(const Board& board, const std::vector<Move>& moves, int depth, Move pv_move) {
        int best_score = -inf;
        Move best_move = no_move;
        for (const OrderedMove& ordered : order_moves(board, moves, pv_move, 0)) {
            const Move move = ordered.move;
            const Board child = make(board, move);
            const StatePop pop(state_.get());
            const int score = -negamax(child, depth - 1, -inf, -best_score, 1);
            if (score > best_score) {
                best_score = score;
                best_move = move;
            }
        }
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

    int negamax(const Board& board, int depth, int alpha, int beta, int ply, bool allow_null = true) {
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
        if (selective_ && allow_null && depth >= null_min_depth && !in_check
            && -mate_bound < beta && beta < mate_bound && has_pieces(board)
            && static_eval(board) >= beta) {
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
            const int score = -negamax(passed, depth - 1 - null_reduction, -beta, -beta + 1,
                                       ply + 1, false);
            rep_floor_ = saved_floor;
            keys_.pop_back();
            if (score >= beta) {
                // A mate found after a pass is not claimed at this distance.
                // Nothing is stored for a node cut off by the null move.
                return score > mate_bound ? beta : score;
            }
        }

        const int original_alpha = alpha;
        int best_score = -inf;
        Move best_move = no_move;
        keys_.push_back(key);
        const bool use_lmr = selective_ && depth >= lmr_min_depth && !in_check;
        std::size_t index = 0;
        for (const OrderedMove& ordered : order_moves(board, moves, tt_move, ply)) {
            const Move move = ordered.move;
            const bool quiet = !board.is_capture(move);
            const Board child = make(board, move);
            const StatePop pop(state_.get()); // covers the reduced probe and the re-search
            int reduction = 0;
            if (use_lmr && index >= lmr_first && quiet && !move.promotion
                && move != killers_[ply][0] && move != killers_[ply][1] && !child.in_check()) {
                reduction = depth >= lmr_deep_min_depth && index >= lmr_deep_first ? 2 : 1;
            }
            ++index;
            int score;
            if (reduction) {
                // Reduced probe with a null window; look again in full if it beats alpha.
                score = -negamax(child, depth - 1 - reduction, -alpha - 1, -alpha, ply + 1);
                if (score > alpha) {
                    score = -negamax(child, depth - 1, -beta, -alpha, ply + 1);
                }
            } else {
                score = -negamax(child, depth - 1, -beta, -alpha, ply + 1);
            }
            if (score > best_score) {
                best_score = score;
                best_move = move;
                if (score > alpha) {
                    alpha = score;
                    if (alpha >= beta) {
                        if (quiet && !move.promotion) {
                            reward_quiet(board.turn, move, depth, ply);
                        }
                        break;
                    }
                }
            }
        }
        keys_.pop_back();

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
                    if (stand_pat + delta_victim[target == EMPTY ? PAWN : target] + delta_margin <= alpha) {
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

const Evaluator& classic_evaluator() {
    static const ClassicEvaluator classic;
    return classic;
}

Result search(const Board& board, const std::vector<Key>& history, int depth, std::uint64_t nodes,
              const SearchOptions& options) {
    return Search(board, history, nodes, options).run(board, depth);
}

} // namespace core
