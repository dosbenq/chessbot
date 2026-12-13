// Self-play data generator: the compiled engine plays games against itself at a fixed
// node budget per move and writes every kept position, labelled with its own search.
// It links the core's board, evaluation, search and network sources, never main.cpp
// (no UCI, no clock, no system randomness). scripts/run_selfplay.py drives it and writes
// the shards.
//
//   selfplay --seed S --first-game A --games N --nodes B [options]   (binary stream on stdout)
//
//   --seed S           run seed (unsigned 64-bit, default 0)
//   --first-game A     index of the first game (default 0); game g uses the seed
//                      splitmix(S, g), so any block of games is the same whoever plays it
//   --games N          number of games, indices A .. A+N-1
//   --nodes B          node budget of every search (the search is told nodes=B, depth unlimited)
//   --selective 0|1    null-move pruning and late-move reductions (default 1)
//   --eval-file PATH   exported network (scripts/export_net_for_core.py); default the classic evaluation
//   --random-plies K   the first K plies are uniformly random legal moves (default 8)
//   --max-plies M      a game longer than M plies is a draw (default 1000)
//   --win-cp T --win-count C    end the game as a win for a side whose score has been >= T for
//                      C consecutive searched positions (0 = off, the default)
//   --draw-cp T --draw-count C --draw-min-ply P   end it as a draw when |score| <= T for C
//                      consecutive searched positions, all at ply >= P (C = 0: off)
//   Filters (a position is dropped by the first that applies; each flag keeps that class):
//   --keep-random      the K random plies (they are searched only when kept)
//   --keep-in-check    positions with the side to move in check
//   --keep-captures    positions whose best move is a capture or a promotion
//   --keep-mate        positions whose score is a forced mate
//
// Output (little-endian, all integers fixed width):
//   stream header   "SPF1" u32 row_bytes(=140)
//   per game        u32 game, u8 result (0 black wins, 1 draw, 2 white wins), u8 termination,
//                   u16 plies (moves played), u16 kept, u16 dropped_random, u16 dropped_in_check,
//                   u16 dropped_capture, u16 dropped_mate,
//                   plies x u16 move (from | to << 6 | promotion << 12; promotion 2..5 = n b r q),
//                   kept x row
//   row (140 bytes) u16 ply, i16 score (centipawns, side to move), u32 nodes, u8 depth, u8 0,
//                   u16 best move, u16 x[64]  (the dataset row: 32 `us` indices then 32 `them`,
//                   each padded with 768; chessbot/nn/features.py)
// plies == kept + the four drops. Termination codes: see Termination below.
// A summary line goes to stderr at the end.
//
// How a position is searched: exactly as core/main.cpp answers `go nodes B` after
// `position startpos moves ...`: search(board, history, 0, B, options) with the history
// that main.cpp keeps (cleared at every irreversible move, the root last), the same
// SearchOptions, and, for a network, scores clamped to +-max_static_score. Each search is
// a fresh Search (its table starts empty), so the stored score of a position is what the
// engine returns for it with that history and nothing else.
#include "../board.hpp"
#include "../nnue.hpp"
#include "../search.hpp"

#include <algorithm>
#include <charconv>
#include <cstdio>
#include <cstdlib>
#include <iostream>
#include <memory>
#include <stdexcept>
#include <string>
#include <vector>

namespace {
using namespace core;

constexpr const char* start_fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
constexpr int row_bytes = 140;
constexpr int mate_threshold = 30'000 - 128; // search.cpp: |score| above this is a forced mate

enum Termination : std::uint8_t {
    CHECKMATE, STALEMATE, INSUFFICIENT_MATERIAL, FIFTY_MOVES, REPETITION,
    WIN_ADJUDICATION, DRAW_ADJUDICATION, MAX_PLIES, TERMINATION_COUNT
};
constexpr const char* termination_names[] = {"checkmate", "stalemate", "insufficient_material", "fifty_moves",
                                             "repetition", "win_adjudication", "draw_adjudication", "max_plies"};

// -------------------------------------------------------------- seeded randomness

// SplitMix64 (Steele, Lea, Flood). The whole generator is this mixing function.
std::uint64_t splitmix_step(std::uint64_t& state) {
    std::uint64_t z = (state += 0x9E3779B97F4A7C15ULL);
    z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9ULL;
    z = (z ^ (z >> 27)) * 0x94D049BB133111EBULL;
    return z ^ (z >> 31);
}

std::uint64_t game_seed(std::uint64_t run_seed, std::uint64_t game) {
    std::uint64_t state = run_seed;
    const std::uint64_t first = splitmix_step(state);
    state = first ^ (game * 0xD6E8FEB86659FD93ULL + 0x2545F4914F6CDD1DULL);
    return splitmix_step(state);
}

struct Rng {
    std::uint64_t state;
    // Uniform in [0, n); the modulo bias is below 2^-56 for n <= 256, irrelevant for data variety.
    std::uint64_t below(std::uint64_t n) { return splitmix_step(state) % n; }
};

// -------------------------------------------------------------- the network

// The same adapter as core/main.cpp (NetworkState / NetworkEvaluator), written against the
// public nnue.hpp because main.cpp's copy is private to that file: scores clamped to
// +-max_static_score so a network can never report a mate. tests/test_selfplay.py proves
// the equality with the engine, search for search, with a network.
int clamp_static(int centipawns) { return std::clamp(centipawns, -max_static_score, max_static_score); }

class NetworkState final : public EvalState {
public:
    NetworkState(const nnue::Network& network, const Board& root) : stack_(network) { stack_.refresh(root); }
    void push(const Board& after, const PieceChanges& changes) override { stack_.push(after, changes); }
    void pop() override { stack_.pop(); }
    int evaluate(const Board&) override { return clamp_static(stack_.evaluate()); }
    int depth() const override { return stack_.depth(); }

private:
    nnue::AccumulatorStack stack_;
};

class NetworkEvaluator final : public Evaluator {
public:
    explicit NetworkEvaluator(nnue::Network network) : network_(std::move(network)) {}
    int evaluate(const Board& board) const override {
        nnue::AccumulatorStack stack(network_);
        stack.refresh(board);
        return clamp_static(stack.evaluate());
    }
    std::unique_ptr<EvalState> start(const Board& root) const override {
        return std::make_unique<NetworkState>(network_, root);
    }

private:
    nnue::Network network_;
};

// -------------------------------------------------------------- rules

// python-chess Board.has_insufficient_material, ported exactly, so that the end of a game
// is the same one a replay in python-chess reaches.
bool lacks_mating_material(const Board& b, bool colour) {
    const Bits own = b.occupied[colour], other = b.occupied[!colour];
    const Bits kings = b.pieces[KING];
    if (own & (b.pieces[PAWN] | b.pieces[ROOK] | b.pieces[QUEEN])) return false;
    if (own & b.pieces[KNIGHT])
        return __builtin_popcountll(own) <= 2 && !(other & ~kings & ~b.pieces[QUEEN]);
    if (own & b.pieces[BISHOP]) {
        constexpr Bits dark = 0xAA55AA55AA55AA55ULL;
        const Bits bishops = b.pieces[BISHOP];
        const bool same_colour = !(bishops & dark) || !(bishops & ~dark);
        return same_colour && !b.pieces[PAWN] && !b.pieces[KNIGHT];
    }
    return true;
}

bool insufficient_material(const Board& b) { return lacks_mating_material(b, WHITE) && lacks_mating_material(b, BLACK); }

std::uint16_t encode_move(Move m) {
    return static_cast<std::uint16_t>(m.from | (m.to << 6) | (m.promotion << 12));
}

// -------------------------------------------------------------- the row

// The dataset row of chessbot/nn/features.py: for the side to move's view and then the
// other view, the sorted indices of every piece, padded to 32 with 768.
void encode_row(const Board& board, std::uint16_t* out) {
    for (int v = 0; v < 2; ++v) {
        const bool view = v == 0 ? board.turn : !board.turn;
        int n = 0;
        for (const bool own : {true, false}) {
            const bool colour = own ? view : !view;
            for (int piece = PAWN; piece <= KING; ++piece) {
                Bits bits = board.pieces[piece] & board.occupied[colour];
                if (view == BLACK) bits = __builtin_bswap64(bits); // square ^ 56 for every square
                for (; bits; bits &= bits - 1)
                    out[n++] = static_cast<std::uint16_t>((own ? 0 : 384) + (piece - 1) * 64 + __builtin_ctzll(bits));
            }
        }
        for (; n < 32; ++n) out[n] = 768;
        out += 32;
    }
}

// -------------------------------------------------------------- output

struct Bytes {
    std::string data;
    void u8(unsigned v) { data.push_back(static_cast<char>(v)); }
    void u16(unsigned v) { u8(v & 255); u8((v >> 8) & 255); }
    void u32(std::uint32_t v) { u16(v & 65535); u16(v >> 16); }
};

struct Options {
    std::uint64_t seed = 0, nodes = 0;
    std::uint32_t first_game = 0, games = 0;
    bool selective = true;
    std::string eval_file;
    int random_plies = 8, max_plies = 1000;
    int win_cp = 0, win_count = 0, draw_cp = 0, draw_count = 0, draw_min_ply = 0;
    bool keep_random = false, keep_in_check = false, keep_captures = false, keep_mate = false;
};

struct Totals {
    std::uint64_t games = 0, plies = 0, kept = 0, random = 0, in_check = 0, capture = 0, mate = 0;
    std::uint64_t termination[TERMINATION_COUNT] = {};
    std::uint64_t result[3] = {};
};

void play_game(const Options& opt, const SearchOptions& search_options, std::uint32_t game, Totals& totals,
               std::FILE* out) {
    Rng rng{game_seed(opt.seed, game)};
    Board board = Board::from_fen(start_fen);
    std::vector<Key> history{board.key()}; // what main.cpp keeps: cleared at halfmove 0, root last
    std::vector<std::uint16_t> moves;
    Bytes rows;
    std::uint32_t kept = 0, dropped_random = 0, dropped_check = 0, dropped_capture = 0, dropped_mate = 0;
    int win_streak = 0, win_side = 0, draw_streak = 0; // win_side: +1 White, -1 Black
    int result = 1;                                    // 0 black wins, 1 draw, 2 white wins
    Termination end = MAX_PLIES;

    for (;;) {
        // Game over? In the order python-chess decides it (checkmate first), then the claimable draws.
        if (!board.has_legal_move()) {
            if (board.in_check()) { end = CHECKMATE; result = board.turn == WHITE ? 0 : 2; }
            else end = STALEMATE;
            break;
        }
        if (insufficient_material(board)) { end = INSUFFICIENT_MATERIAL; break; }
        if (board.halfmove >= 100) { end = FIFTY_MOVES; break; }
        if (std::count(history.begin(), history.end(), history.back()) >= 3) { end = REPETITION; break; }
        if (opt.win_count && win_streak >= opt.win_count) {
            end = WIN_ADJUDICATION;
            result = win_side > 0 ? 2 : 0;
            break;
        }
        if (opt.draw_count && draw_streak >= opt.draw_count) { end = DRAW_ADJUDICATION; break; }
        if (static_cast<int>(moves.size()) >= opt.max_plies) { end = MAX_PLIES; break; }

        const int ply = static_cast<int>(moves.size());
        const bool random_ply = ply < opt.random_plies;
        Move chosen;
        if (random_ply) {
            const auto legal = board.legal_moves();
            chosen = legal[rng.below(legal.size())];
        }
        if (!random_ply || opt.keep_random) {
            const Result r = search(board, history, 0, opt.nodes, search_options);
            if (!random_ply) chosen = r.move;
            // Adjudication streaks look at searched positions only.
            if (!random_ply) {
                const int white_score = board.turn == WHITE ? r.score : -r.score;
                const int side = white_score >= opt.win_cp ? 1 : (white_score <= -opt.win_cp ? -1 : 0);
                if (!opt.win_count || side == 0) { win_streak = 0; win_side = 0; }
                else if (side == win_side) ++win_streak;
                else { win_side = side; win_streak = 1; }
                if (opt.draw_count && ply >= opt.draw_min_ply && std::abs(r.score) <= opt.draw_cp) ++draw_streak;
                else draw_streak = 0;
            }
            // First filter that applies drops the position.
            if (!opt.keep_in_check && board.in_check()) {
                ++dropped_check;
            } else if (!opt.keep_captures && (board.is_capture(r.move) || r.move.promotion)) {
                ++dropped_capture;
            } else if (!opt.keep_mate && std::abs(r.score) > mate_threshold) {
                ++dropped_mate;
            } else {
                ++kept;
                rows.u16(ply);
                rows.u16(static_cast<std::uint16_t>(static_cast<std::int16_t>(r.score)));
                rows.u32(static_cast<std::uint32_t>(r.nodes));
                rows.u8(static_cast<unsigned>(r.depth));
                rows.u8(0);
                rows.u16(encode_move(r.move));
                std::uint16_t x[64];
                encode_row(board, x);
                for (const std::uint16_t v : x) rows.u16(v);
            }
        } else {
            ++dropped_random; // random ply, not kept: not searched
        }

        moves.push_back(encode_move(chosen));
        board = board.after(chosen);
        if (board.halfmove == 0) history.clear();
        history.push_back(board.key());
    }

    Bytes head;
    head.u32(game);
    head.u8(static_cast<unsigned>(result));
    head.u8(end);
    head.u16(static_cast<unsigned>(moves.size()));
    head.u16(kept);
    head.u16(dropped_random);
    head.u16(dropped_check);
    head.u16(dropped_capture);
    head.u16(dropped_mate);
    for (const std::uint16_t m : moves) head.u16(m);
    std::fwrite(head.data.data(), 1, head.data.size(), out);
    std::fwrite(rows.data.data(), 1, rows.data.size(), out);

    ++totals.games;
    totals.plies += moves.size();
    totals.kept += kept;
    totals.random += dropped_random;
    totals.in_check += dropped_check;
    totals.capture += dropped_capture;
    totals.mate += dropped_mate;
    ++totals.termination[end];
    ++totals.result[result];
}

std::uint64_t number(const std::string& word) {
    std::uint64_t value = 0;
    const auto end = word.data() + word.size();
    const auto parsed = std::from_chars(word.data(), end, value);
    if (word.empty() || parsed.ec != std::errc{} || parsed.ptr != end)
        throw std::invalid_argument("expected an unsigned integer: " + word);
    return value;
}

Options parse(int argc, char** argv) {
    Options o;
    for (int i = 1; i < argc; ++i) {
        const std::string arg = argv[i];
        const auto value = [&]() -> std::string {
            if (i + 1 >= argc) throw std::invalid_argument("missing value for " + arg);
            return argv[++i];
        };
        const auto small = [&]() { return static_cast<int>(std::min<std::uint64_t>(number(value()), 1'000'000)); };
        if (arg == "--seed") o.seed = number(value());
        else if (arg == "--first-game") o.first_game = static_cast<std::uint32_t>(number(value()));
        else if (arg == "--games") o.games = static_cast<std::uint32_t>(number(value()));
        else if (arg == "--nodes") o.nodes = number(value());
        else if (arg == "--selective") o.selective = number(value()) != 0;
        else if (arg == "--eval-file") o.eval_file = value();
        else if (arg == "--random-plies") o.random_plies = small();
        else if (arg == "--max-plies") o.max_plies = small();
        else if (arg == "--win-cp") o.win_cp = small();
        else if (arg == "--win-count") o.win_count = small();
        else if (arg == "--draw-cp") o.draw_cp = small();
        else if (arg == "--draw-count") o.draw_count = small();
        else if (arg == "--draw-min-ply") o.draw_min_ply = small();
        else if (arg == "--keep-random") o.keep_random = true;
        else if (arg == "--keep-in-check") o.keep_in_check = true;
        else if (arg == "--keep-captures") o.keep_captures = true;
        else if (arg == "--keep-mate") o.keep_mate = true;
        else throw std::invalid_argument("unknown option " + arg);
    }
    if (!o.nodes) throw std::invalid_argument("--nodes is required and must be positive");
    if (o.first_game + static_cast<std::uint64_t>(o.games) > 0xFFFFFFFFULL) throw std::invalid_argument("game index overflow");
    if (o.win_count && !o.win_cp) throw std::invalid_argument("--win-count needs --win-cp");
    return o;
}
} // namespace

int main(int argc, char** argv) {
    try {
        const Options opt = parse(argc, argv);
        std::unique_ptr<NetworkEvaluator> network;
        if (!opt.eval_file.empty()) network = std::make_unique<NetworkEvaluator>(nnue::Network::load(opt.eval_file));
        SearchOptions search_options;
        search_options.selective = opt.selective;
        search_options.evaluator = network.get();

        Bytes head;
        head.data = "SPF1";
        head.u32(row_bytes);
        std::fwrite(head.data.data(), 1, head.data.size(), stdout);
        Totals totals;
        for (std::uint32_t g = 0; g < opt.games; ++g) {
            play_game(opt, search_options, opt.first_game + g, totals, stdout);
            std::fflush(stdout);
        }
        std::fprintf(stderr, "selfplay: games %llu plies %llu kept %llu dropped random %llu in_check %llu capture %llu mate %llu\n",
                     (unsigned long long)totals.games, (unsigned long long)totals.plies, (unsigned long long)totals.kept,
                     (unsigned long long)totals.random, (unsigned long long)totals.in_check,
                     (unsigned long long)totals.capture, (unsigned long long)totals.mate);
        std::fprintf(stderr, "selfplay: results black %llu draw %llu white %llu\n", (unsigned long long)totals.result[0],
                     (unsigned long long)totals.result[1], (unsigned long long)totals.result[2]);
        for (int t = 0; t < TERMINATION_COUNT; ++t)
            std::fprintf(stderr, "selfplay: termination %s %llu\n", termination_names[t], (unsigned long long)totals.termination[t]);
        return 0;
    } catch (const std::exception& error) {
        std::cerr << "selfplay: " << error.what() << '\n';
        return 1;
    }
}
