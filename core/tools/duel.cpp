// Plays quick games between two settings of the engine inside one process, for tuning and for a first look at a change.
// It is not the arena: what a feature is worth is still reported from the arena's matches (AGENTS.md).
//
//   duel --openings FILE [--games N] [--seed S] [--threads T] [--nodes B | --ms M | --tc MS+MS] [--eval-file PATH] [--hash MB]
//        [--seconds S] [--a SPEC] [--b SPEC] [--tune ITERATIONS [--first K] [--only PREFIX]]
//
// SPEC is a comma-separated list: `old` (the search of search.hpp with the Lichess options; `old+` with DeepPrune too)
// or `fast` (the default), then NAME=VALUE for parameters of fast_search.hpp, `nodes=B`, `ms=M` or `threads=T`. Each opening
// (a line of UCI moves) is played twice with colours changed. Games end by the rules, or when both sides agree: 6 plies beyond
// 800 centipawns, or 16 plies within 8 after move 40. `--tune` runs SPSA over all parameters, starting from side A's.
// It writes the values so far every 500 pairs; `--first K` with side A set to them goes on from pair K.
// `--tc` gives each side a clock and an increment, planned by timeman.hpp as in real games. `--only time_` tunes only the
// parameters whose names begin so.
// Build: sh core/tools/build_duel.sh [output]
#include "../fast_search.hpp"
#include "../network_evaluator.hpp"
#include "../timeman.hpp"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <iostream>
#include <mutex>
#include <random>
#include <sstream>
#include <string>
#include <thread>
#include <vector>

using namespace core;

namespace {

struct Setting {
    bool old = false, deep = false;
    fast::Params params;
    std::uint64_t nodes = 0;
    int ms = 0, threads = 1;
    int clock = 0, increment = 0; // a game clock, in ms
};

struct Field {
    const char* name;
    int fast::Params::*member;
    int low, high;
};
const std::vector<Field>& fields() {
    static const std::vector<Field> list{
#define FIELD(name, value, low, high) {#name, &fast::Params::name, low, high},
        CORE_FAST_PARAMS(FIELD)
#undef FIELD
    };
    return list;
}

struct Side {
    fast::Memory memory;
    SearchMemory old_memory;
    std::uint64_t nodes = 0, depth = 0, moves = 0, flags = 0;
    double seconds = 0;
};

struct Job {
    const Evaluator* evaluator;
    int hash;
};

Result think(const Setting& setting, Side& side, const Board& board, const std::vector<Key>& history, const Job& job,
             double& clock) {
    SearchOptions o;
    o.hash_mb = job.hash;
    o.evaluator = job.evaluator;
    o.endgame_scale = true;
    o.threads = setting.threads;
    if (setting.ms) {
        o.timed = true;
        o.soft_ms = o.hard_ms = setting.ms;
    } else if (setting.clock) {
        const TimeLimits limits = clock_limits({static_cast<std::int64_t>(clock), setting.increment, 0}, 1);
        o.timed = true;
        o.soft_ms = limits.soft_ms;
        o.hard_ms = limits.hard_ms;
    }
    const auto begin = std::chrono::steady_clock::now();
    Result result;
    if (setting.old) {
        o.selective = o.qs_see = o.rfp = o.futility = o.check_ext = o.lmr_log = o.null_dynamic = o.pvs = o.see_order = true;
        o.partial_root = o.aspiration = o.iir = true;
        o.deep_prune = setting.deep;
        o.memory = &side.old_memory;
        result = search(board, history, 0, setting.nodes, o);
    } else {
        fast::tuned(side.memory) = setting.params;
        result = fast::search(board, history, 0, setting.nodes, o, side.memory);
    }
    const double used = std::chrono::duration<double>(std::chrono::steady_clock::now() - begin).count();
    side.seconds += used;
    clock -= 1000 * used;
    side.nodes += result.nodes;
    side.depth += static_cast<std::uint64_t>(result.depth);
    ++side.moves;
    return result;
}

// The result for White: 2 win, 1 draw, 0 loss.
int play(const std::vector<std::string>& opening, const Setting* settings[2], Side* sides[2], const Job& job) {
    Board board = Board::from_fen("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1");
    std::vector<Key> history{board.key()};
    const auto advance = [&](Move m) {
        const bool lasting = board.is_capture(m) || board.piece_at(m.from) == PAWN;
        board = board.after(m);
        if (lasting) history.clear();
        history.push_back(board.key());
    };
    for (int i : {0, 1}) {
        sides[i]->memory.clear();
        sides[i]->old_memory.clear();
    }
    for (const std::string& text : opening) {
        for (Move m : board.legal_moves()) {
            if (m.uci() == text) {
                advance(m);
                break;
            }
        }
    }
    int winning = 0, level = 0, leader = 0;
    double clocks[2] = {double(settings[0]->clock), double(settings[1]->clock)};
    for (int ply = static_cast<int>(opening.size()); ply < 500; ++ply) {
        if (!board.has_legal_move()) return board.in_check() ? (board.turn ? 0 : 2) : 1;
        if (board.halfmove >= 100 || std::count(history.begin(), history.end(), history.back()) >= 3) return 1;
        if (!(board.pieces[PAWN] | board.pieces[ROOK] | board.pieces[QUEEN]) && __builtin_popcountll(board.all()) <= 3) return 1;
        const int who = board.turn ? 0 : 1;
        const Result result = think(*settings[who], *sides[who], board, history, job, clocks[who]);
        if (settings[who]->clock && clocks[who] < 0) {
            ++sides[who]->flags;
            return who ? 2 : 0; // out of time
        }
        clocks[who] += settings[who]->increment;
        const auto legal = board.legal_moves();
        if (std::find(legal.begin(), legal.end(), result.move) == legal.end()) {
            std::printf("illegal move %s\n", result.move.uci().c_str());
            std::exit(1);
        }
        const int white = board.turn ? result.score : -result.score;
        const int now = white >= 800 ? 1 : white <= -800 ? -1 : 0;
        winning = now && now == leader ? winning + 1 : now ? 1 : 0;
        leader = now;
        if (winning >= 6) return leader > 0 ? 2 : 0;
        level = ply >= 80 && std::abs(white) <= 8 ? level + 1 : 0;
        if (level >= 16) return 1;
        advance(result.move);
    }
    return 1;
}

std::vector<std::vector<std::string>> read_openings(const std::string& path) {
    std::vector<std::vector<std::string>> openings;
    std::ifstream in(path);
    for (std::string line; std::getline(in, line);) {
        std::istringstream words(line);
        std::vector<std::string> moves;
        for (std::string word; words >> word;) moves.push_back(word);
        if (!moves.empty()) openings.push_back(moves);
    }
    return openings;
}

void parse(const std::string& spec, Setting& setting) {
    std::istringstream items(spec);
    for (std::string item; std::getline(items, item, ',');) {
        const auto equals = item.find('=');
        const std::string name = item.substr(0, equals);
        const int value = equals == std::string::npos ? 0 : std::atoi(item.c_str() + equals + 1);
        if (name == "old" || name == "old+") {
            setting.old = true;
            setting.deep = name == "old+";
        } else if (name == "nodes") {
            setting.nodes = static_cast<std::uint64_t>(value);
            setting.ms = 0;
        } else if (name == "ms") {
            setting.ms = value;
            setting.nodes = 0;
        } else if (name == "threads") {
            setting.threads = value;
        } else if (name != "fast" && !name.empty()) {
            const auto found = std::find_if(fields().begin(), fields().end(), [&](const Field& f) { return name == f.name; });
            if (found == fields().end()) {
                std::fprintf(stderr, "unknown parameter %s\n", name.c_str());
                std::exit(2);
            }
            setting.params.*(found->member) = value;
        }
    }
}

double elo(double score) { return -400.0 * std::log10(1.0 / std::clamp(score, 0.001, 0.999) - 1.0); }

} // namespace

int main(int argc, char** argv) {
    std::string openings_path, eval_path, spec_a, spec_b, only;
    int games = 400, threads = 4, hash = 8, tune = 0, first = 0;
    double seconds = 1e9;
    std::uint64_t seed = 1;
    Setting a, b;
    a.nodes = b.nodes = 10'000;
    for (int i = 1; i + 1 < argc; i += 2) {
        const std::string name = argv[i], value = argv[i + 1];
        if (name == "--openings") openings_path = value;
        else if (name == "--games") games = std::stoi(value);
        else if (name == "--seed") seed = std::stoull(value);
        else if (name == "--threads") threads = std::stoi(value);
        else if (name == "--nodes") a.nodes = b.nodes = std::stoull(value);
        else if (name == "--ms") { a.ms = b.ms = std::stoi(value); a.nodes = b.nodes = 0; }
        else if (name == "--tc") {
            a.clock = b.clock = std::stoi(value);
            a.increment = b.increment = std::stoi(value.substr(value.find('+') + 1));
            a.nodes = b.nodes = 0;
        }
        else if (name == "--only") only = value;
        else if (name == "--eval-file") eval_path = value;
        else if (name == "--hash") hash = std::stoi(value);
        else if (name == "--seconds") seconds = std::stod(value);
        else if (name == "--tune") tune = std::stoi(value);
        else if (name == "--first") first = std::stoi(value);
        else if (name == "--a") spec_a = value;
        else if (name == "--b") spec_b = value;
        else { std::fprintf(stderr, "unknown option %s\n", name.c_str()); return 2; }
    }
    parse(spec_a, a);
    parse(spec_b, b);
    auto openings = read_openings(openings_path);
    if (openings.empty()) { std::fprintf(stderr, "no openings\n"); return 2; }
    std::mt19937_64 random(seed);
    std::shuffle(openings.begin(), openings.end(), random);
    std::unique_ptr<Evaluator> network;
    if (!eval_path.empty()) network = load_network_evaluator(eval_path);
    const Job job{network.get(), hash};
    const auto start = std::chrono::steady_clock::now();
    const auto elapsed = [&] { return std::chrono::duration<double>(std::chrono::steady_clock::now() - start).count(); };

    if (tune) {
        // SPSA: every worker plays pairs with all parameters moved a little up or down at random, and the shared values
        // follow the side that won.
        std::vector<double> values;
        for (const Field& f : fields()) values.push_back(a.params.*(f.member));
        std::mutex mutex;
        std::atomic<int> next{first};
        const auto print = [&](std::FILE* out) {
            for (std::size_t i = 0; i < fields().size(); ++i) std::fprintf(out, "%s%s=%.0f", i ? "," : "", fields()[i].name, values[i]);
            std::fprintf(out, "\n");
            std::fflush(out);
        };
        const auto worker = [&](int id) {
            std::mt19937_64 local(seed * 1000 + static_cast<std::uint64_t>(id));
            Side one, two;
            for (int k; (k = next++) < tune && elapsed() < seconds;) {
                const double anneal = std::pow(1.0 + k / (0.1 * tune + 1.0), -0.101), rate = std::pow(1.0 + k / (0.1 * tune + 1.0), -0.602);
                Setting plus = a, minus = a;
                std::vector<double> step(fields().size());
                {
                    std::lock_guard<std::mutex> lock(mutex);
                    for (std::size_t i = 0; i < fields().size(); ++i) {
                        const Field& f = fields()[i];
                        if (f.high - f.low == 1) continue; // a switch
                        if (std::string(f.name).rfind(only, 0) != 0) continue;
                        if (only.empty() && !a.clock && std::string(f.name).rfind("time_", 0) == 0) continue;
                        const double c = std::max(0.5, (f.high - f.low) / 12.0) * anneal;
                        step[i] = local() & 1 ? c : -c;
                        const auto rounded = [&](double v) {
                            const double floor = std::floor(v);
                            const double chance = static_cast<double>(local() % 1000) / 1000.0;
                            return std::clamp(static_cast<int>(floor) + (chance < v - floor), f.low, f.high);
                        };
                        plus.params.*(f.member) = rounded(values[i] + step[i]);
                        minus.params.*(f.member) = rounded(values[i] - step[i]);
                    }
                }
                int score = -2;
                const auto& opening = openings[static_cast<std::size_t>(k) % openings.size()];
                for (int colour : {0, 1}) {
                    const Setting* settings[2] = {colour ? &minus : &plus, colour ? &plus : &minus};
                    Side* sides[2] = {colour ? &two : &one, colour ? &one : &two};
                    const int result = play(opening, settings, sides, job);
                    score += colour ? 2 - result : result;
                }
                std::lock_guard<std::mutex> lock(mutex);
                for (std::size_t i = 0; i < fields().size(); ++i) {
                    const Field& f = fields()[i];
                    values[i] = std::clamp(values[i] + 0.06 * rate * score * step[i], static_cast<double>(f.low), static_cast<double>(f.high));
                }
                if ((k + 1) % 500 == 0) {
                    std::fprintf(stderr, "%d pairs, %.0f s\n", k + 1, elapsed());
                    print(stderr);
                }
            }
        };
        std::vector<std::thread> pool;
        for (int i = 0; i < threads; ++i) pool.emplace_back(worker, i);
        for (auto& t : pool) t.join();
        std::printf("pairs %d\n", std::min(next.load(), tune));
        print(stdout);
        return 0;
    }

    std::mutex mutex;
    std::atomic<int> next{0};
    int results[5] = {}, counts[3] = {}; // pairs by points of side A; games lost, drawn and won by A
    std::uint64_t nodes[2] = {}, depths[2] = {}, moves[2] = {}, flags[2] = {};
    double thinking[2] = {};
    const auto worker = [&] {
        Side one, two;
        for (int pair; (pair = next++) < games / 2 && elapsed() < seconds;) {
            const auto& opening = openings[static_cast<std::size_t>(pair) % openings.size()];
            int points = 0, single[3] = {};
            for (int colour : {0, 1}) {
                const Setting* settings[2] = {colour ? &b : &a, colour ? &a : &b};
                Side* sides[2] = {colour ? &two : &one, colour ? &one : &two};
                const int result = play(opening, settings, sides, job);
                const int mine = colour ? 2 - result : result;
                points += mine;
                ++single[mine];
            }
            std::lock_guard<std::mutex> lock(mutex);
            ++results[points];
            for (int i = 0; i < 3; ++i) counts[i] += single[i];
        }
        std::lock_guard<std::mutex> lock(mutex);
        const Side* sides[2] = {&one, &two};
        for (int i : {0, 1}) {
            nodes[i] += sides[i]->nodes;
            depths[i] += sides[i]->depth;
            moves[i] += sides[i]->moves;
            flags[i] += sides[i]->flags;
            thinking[i] += sides[i]->seconds;
        }
    };
    std::vector<std::thread> pool;
    for (int i = 0; i < threads; ++i) pool.emplace_back(worker);
    for (auto& t : pool) t.join();

    int pairs = 0;
    double mean = 0, square = 0;
    for (int i = 0; i < 5; ++i) {
        pairs += results[i];
        mean += results[i] * (i / 4.0);
        square += results[i] * (i / 4.0) * (i / 4.0);
    }
    if (!pairs) return 1;
    mean /= pairs;
    const double error = 1.96 * std::sqrt(std::max(0.0, square / pairs - mean * mean) / pairs);
    std::printf("games %d  +%d =%d -%d  score %.1f%%  elo %+.1f [%+.1f, %+.1f]  %.0f s\n", 2 * pairs, counts[2], counts[1],
                counts[0], 100 * mean, elo(mean), elo(mean - error), elo(mean + error), elapsed());
    for (int i : {0, 1}) {
        std::printf("  %c: depth %.1f  nodes/move %.0f  ms/move %.2f  knps %.0f", 'A' + i, double(depths[i]) / moves[i],
                    double(nodes[i]) / moves[i], 1000 * thinking[i] / moves[i], nodes[i] / thinking[i] / 1000);
        if (flags[i]) std::printf("  lost on time %llu", static_cast<unsigned long long>(flags[i]));
        std::printf("\n");
    }
}
