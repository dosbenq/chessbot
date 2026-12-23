#include "fast_position.hpp"
#include "fast_search.hpp"
#include "network_evaluator.hpp"
#include "order_net.hpp"
#include "search.hpp"
#include "timeman.hpp"

#include <algorithm>
#include <cctype>
#include <charconv>
#include <chrono>
#include <iostream>
#include <memory>
#include <optional>
#include <sstream>
#include <stdexcept>
#include <utility>

// The UCI front end and the only place that reads a clock. The search below it
// sees nothing but depth and node limits; time is turned into a node budget
// here, before the search starts (see timeman.hpp and core/docs/uci.md).
namespace {
using namespace core;
using Steady = std::chrono::steady_clock;
constexpr auto start_fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

struct Position {
    Board board;
    std::vector<Key> history;

    explicit Position(const std::string& fen) : board(Board::from_fen(fen)), history{board.key()} {}

    void play(const std::string& uci) {
        for (Move move : board.legal_moves()) {
            if (move.uci() != uci) continue;
            board = board.after(move);
            if (board.halfmove == 0) history.clear();
            history.push_back(board.key());
            return;
        }
        throw std::invalid_argument("illegal position move");
    }
};

// Build the whole position before replacing the active game. The history before
// the root matters even when the same final FEN can be reached another way.
Position position(std::istream& args) {
    std::string token, fen;
    args >> token;
    if (token == "startpos") {
        fen = start_fen;
    } else if (token == "fen") {
        for (int i = 0; i < 6; ++i) {
            if (!(args >> token)) throw std::invalid_argument("incomplete FEN");
            if (i) fen += ' ';
            fen += token;
        }
    } else {
        throw std::invalid_argument("expected startpos or fen");
    }
    Position next(fen);
    if (args >> token) {
        if (token != "moves") throw std::invalid_argument("expected moves");
        while (args >> token) next.play(token);
    }
    return next;
}

std::uint64_t perft(const Board& board, int depth) {
    if (!depth) return 1;
    const auto moves = board.legal_moves();
    if (depth == 1) return moves.size();
    std::uint64_t count = 0;
    for (Move m : moves) count += perft(board.after(m), depth - 1);
    return count;
}

std::uint64_t number(std::istream& args) {
    std::string word;
    args >> word;
    std::uint64_t value = 0;
    const auto end = word.data() + word.size();
    auto parsed = std::from_chars(word.data(), end, value);
    if (parsed.ec != std::errc{} || parsed.ptr != end)
        throw std::invalid_argument("expected unsigned integer");
    return value;
}

// Clock values may be negative (a flagged side); everything else is unsigned.
std::int64_t signed_number(std::istream& args) {
    std::string word;
    args >> word;
    std::int64_t value = 0;
    const auto end = word.data() + word.size();
    auto parsed = std::from_chars(word.data(), end, value);
    if (parsed.ec != std::errc{} || parsed.ptr != end) throw std::invalid_argument("expected integer");
    return value;
}

// ---------------------------------------------------------------- options

// One row per option. Adding an option is one line in `Engine::options()`.
// `check` options are stored as 0 or 1. A `string` option has no stored integer:
// `Engine::set_option` handles it by name.
struct Option {
    enum Kind { Spin, Check, String } kind;
    const char* name;
    std::int64_t* value;
    std::int64_t def, min, max;
};

bool same_name(const std::string& a, const std::string& b) {
    return a.size() == b.size() &&
           std::equal(a.begin(), a.end(), b.begin(), [](unsigned char x, unsigned char y) {
               return std::tolower(x) == std::tolower(y);
           });
}

struct Engine {
    std::optional<Position> current{Position(start_fen)};
    // Settings. Nps = 0 means "measure on the first timed go".
    std::int64_t nps = 0, overhead_ms = 30, speed_percent = 70, infinite_nodes = 2'000'000;
    // Search settings. `selective` is a check option (0 or 1).
    std::int64_t selective = 0;
    // Capture search pruning (issue #109, stage 1): check options (0 or 1).
    std::int64_t qs_see = 0, qs_delta = 0;
    // Shallow pruning and the check extension (issue #109, stage 2): check options (0 or 1).
    std::int64_t rfp = 0, futility = 0, lmp = 0, check_ext = 0, qs_delta_checks = 0;
    // Move ordering (issue #109, stage 3): check options (0 or 1).
    std::int64_t history_malus = 0, counter_move = 0, cont_history = 0, see_order = 0, threat_order = 0;
    // Principal variation search (issue #89): a check option (0 or 1).
    std::int64_t pvs = 0;
    // Deeper selective search: check options (0 or 1) and the fixed table's size in MB (0: the
    // reference table).
    std::int64_t lmr_log = 0, null_dynamic = 0, qs_tt = 0, hash_mb = 0;
    // Endgame scale factor on the static evaluation (core/endgame_scale.hpp): a check option.
    std::int64_t endgame_scale = 0;
    // Root upgrades (search-upgrades branch): check options (0 or 1).
    std::int64_t partial_root = 0, aspiration = 0, cont_history2 = 0, improving = 0, iir = 0, singular = 0, cut_node = 0, see_prune = 0, hist_prune = 0;
    // "Lichess mode" (AGENTS.md): ClockSearch makes a timed `go` read the clock inside the search
    // instead of turning the time into a node budget in advance. Off by default.
    std::int64_t clock_search = 0;
    // Lazy SMP search threads (also "Lichess mode"): 1 is the deterministic single-threaded search.
    std::int64_t threads = 1;
    // DeepPrune: wider shallow pruning, a check option. KeepHash (also "Lichess mode"): the fixed table is kept
    // from one `go` to the next, and emptied by `ucinewgame` and by every setoption.
    std::int64_t deep_prune = 0, keep_hash = 0;
    SearchMemory memory;
    // FastSearch: the search of fast_search.hpp instead of the one of search.hpp, a check option.
    std::int64_t fast_search = 0;
    fast::Memory fast_memory;
    // The network of the EvalFile option, or none (the classic evaluation): the exact network
    // (nnue.hpp, a "CBNN" file) or the integer one (nnue_int.hpp, a "CBNI" file).
    std::unique_ptr<Evaluator> network;
    // The network of the OrderFile option (order_net.hpp), or none.
    std::unique_ptr<OrderNet> order_net;
    // Speed estimate for timed searches: measured by the benchmark, or set by Nps.
    std::uint64_t measured_nps = 0;
    // `go infinite` computes its result at once but may only announce it on `stop`.
    std::optional<std::string> held_bestmove;

    std::vector<Option> options() {
        return {
            {Option::Spin, "Nps", &nps, 0, 0, 10'000'000'000},
            {Option::Spin, "MoveOverhead", &overhead_ms, 30, 0, 60'000},
            {Option::Spin, "SpeedPercent", &speed_percent, 70, 1, 100},
            {Option::Spin, "InfiniteNodes", &infinite_nodes, 2'000'000, 1, 4'000'000'000},
            {Option::Check, "Selective", &selective, 0, 0, 1},
            {Option::Check, "QsSee", &qs_see, 0, 0, 1},
            {Option::Check, "QsDelta", &qs_delta, 0, 0, 1},
            {Option::Check, "QsDeltaChecks", &qs_delta_checks, 0, 0, 1},
            {Option::Check, "Rfp", &rfp, 0, 0, 1},
            {Option::Check, "Futility", &futility, 0, 0, 1},
            {Option::Check, "Lmp", &lmp, 0, 0, 1},
            {Option::Check, "CheckExt", &check_ext, 0, 0, 1},
            {Option::Check, "HistoryMalus", &history_malus, 0, 0, 1},
            {Option::Check, "CounterMove", &counter_move, 0, 0, 1},
            {Option::Check, "ContHistory", &cont_history, 0, 0, 1},
            {Option::Check, "SeeOrder", &see_order, 0, 0, 1},
            {Option::Check, "ThreatOrder", &threat_order, 0, 0, 1},
            {Option::Check, "Pvs", &pvs, 0, 0, 1},
            {Option::Check, "LmrLog", &lmr_log, 0, 0, 1},
            {Option::Check, "NullDynamic", &null_dynamic, 0, 0, 1},
            {Option::Spin, "Hash", &hash_mb, 0, 0, 4096},
            {Option::Check, "QsTt", &qs_tt, 0, 0, 1},
            {Option::Check, "EndgameScale", &endgame_scale, 0, 0, 1},
            {Option::Check, "PartialRoot", &partial_root, 0, 0, 1},
            {Option::Check, "Aspiration", &aspiration, 0, 0, 1},
            {Option::Check, "ContHistory2", &cont_history2, 0, 0, 1},
            {Option::Check, "Improving", &improving, 0, 0, 1},
            {Option::Check, "Iir", &iir, 0, 0, 1},
            {Option::Check, "Singular", &singular, 0, 0, 1},
            {Option::Check, "CutNode", &cut_node, 0, 0, 1},
            {Option::Check, "SeePrune", &see_prune, 0, 0, 1},
            {Option::Check, "HistPrune", &hist_prune, 0, 0, 1},
            {Option::Check, "DeepPrune", &deep_prune, 0, 0, 1},
            {Option::Check, "KeepHash", &keep_hash, 0, 0, 1},
            {Option::Check, "FastSearch", &fast_search, 0, 0, 1},
            {Option::Check, "ClockSearch", &clock_search, 0, 0, 1},
            {Option::Spin, "Threads", &threads, 1, 1, 16},
            {Option::String, "EvalFile", nullptr, 0, 0, 0},
            {Option::String, "OrderFile", nullptr, 0, 0, 0},
        };
    }

    // The options of every search: selective or full-width, network or classic.
    SearchOptions search_options() const {
        SearchOptions options;
        options.selective = selective != 0;
        options.qs_see = qs_see != 0;
        options.qs_delta = qs_delta != 0;
        options.qs_delta_checks = qs_delta_checks != 0;
        options.rfp = rfp != 0;
        options.futility = futility != 0;
        options.lmp = lmp != 0;
        options.check_ext = check_ext != 0;
        options.history_malus = history_malus != 0;
        options.counter_move = counter_move != 0;
        options.cont_history = cont_history2 != 0 ? 2 : cont_history != 0 ? 1 : 0;
        options.see_order = see_order != 0;
        options.threat_order = threat_order != 0;
        options.pvs = pvs != 0;
        options.lmr_log = lmr_log != 0;
        options.null_dynamic = null_dynamic != 0;
        options.hash_mb = static_cast<int>(hash_mb);
        options.qs_tt = qs_tt != 0;
        options.endgame_scale = endgame_scale != 0;
        options.partial_root = partial_root != 0;
        options.aspiration = aspiration != 0;
        options.improving = improving != 0;
        options.iir = iir != 0;
        options.singular = singular != 0;
        options.cut_node = cut_node != 0;
        options.see_prune = see_prune != 0;
        options.hist_prune = hist_prune != 0;
        options.deep_prune = deep_prune != 0;
        options.threads = static_cast<int>(threads);
        options.evaluator = network.get();
        options.order_net = order_net.get();
        return options;
    }

    void clear_memory() {
        memory.clear();
        fast_memory.clear();
    }

    // One search with the options of `options`. `keep`: with KeepHash, use and update what earlier searches left.
    Result run(const Board& board, const std::vector<Key>& history, int depth, std::uint64_t nodes, SearchOptions options, bool keep) {
        keep = keep && keep_hash != 0;
        // The first search also answers for boards that no game can reach; the fast one can't (fast::playable).
        if (fast_search && fast::playable(board)) {
            if (!keep) fast_memory.clear();
            return fast::search(board, history, depth, nodes, options, fast_memory);
        }
        if (keep) options.memory = &memory;
        return search(board, history, depth, nodes, options);
    }

    void list_options() {
        for (const Option& o : options()) {
            if (o.kind == Option::String) {
                std::cout << "option name " << o.name << " type string default <empty>\n";
                continue;
            }
            std::cout << "option name " << o.name << " type " << (o.kind == Option::Check ? "check" : "spin")
                      << " default " << (o.kind == Option::Check ? (o.def ? "true" : "false") : std::to_string(o.def));
            if (o.kind == Option::Spin) std::cout << " min " << o.min << " max " << o.max;
            std::cout << '\n';
        }
    }

    // setoption name <words> [value <words>]. Rejects bad input without changing anything.
    void set_option(std::istream& args) {
        std::string word, name, value;
        args >> word;
        if (word != "name") throw std::invalid_argument("setoption needs name");
        bool in_value = false;
        while (args >> word) {
            if (!in_value && word == "value") { in_value = true; continue; }
            std::string& dest = in_value ? value : name;
            if (!dest.empty()) dest += ' ';
            dest += word;
        }
        clear_memory(); // KeepHash: stored scores belong to the options they were computed with
        for (const Option& o : options()) {
            if (!same_name(o.name, name)) continue;
            if (o.kind == Option::String) {
                if (same_name(o.name, "OrderFile")) set_order_file(value);
                else set_eval_file(value);
                return;
            }
            std::int64_t v = 0;
            if (o.kind == Option::Check) {
                if (value == "true") v = 1;
                else if (value != "false") throw std::invalid_argument("option " + name + " needs true or false");
            } else {
                const auto end = value.data() + value.size();
                const auto parsed = std::from_chars(value.data(), end, v);
                if (value.empty() || parsed.ec != std::errc{} || parsed.ptr != end)
                    throw std::invalid_argument("option " + name + " needs an integer");
                if (v < o.min || v > o.max)
                    throw std::invalid_argument("option " + name + " is outside " + std::to_string(o.min) + ".." +
                                                std::to_string(o.max));
            }
            *o.value = v;
            if (o.value == &nps) measured_nps = static_cast<std::uint64_t>(nps);  // 0 forces a new measurement
            // The speed depends on the search being run, so it is measured again.
            if (o.value != &nps && o.value != &overhead_ms && o.value != &speed_percent && o.value != &infinite_nodes && o.value != &clock_search && o.value != &threads) measured_nps = static_cast<std::uint64_t>(nps);
            return;
        }
        throw std::invalid_argument("unknown option " + name);
    }

    // EvalFile: read the weights now, never during a search. An empty value (or the UCI
    // spelling "<empty>") selects the classic evaluation. A file that cannot be loaded is
    // refused, with the reason, and the previous evaluator stays.
    void set_eval_file(const std::string& path) {
        std::unique_ptr<Evaluator> next;
        // The file's first four bytes select the kind (network_evaluator.hpp).
        if (!path.empty() && path != "<empty>") next = load_network_evaluator(path);  // throws on a bad file
        network = std::move(next);
        measured_nps = static_cast<std::uint64_t>(nps);  // the speed changes with the evaluator
    }

    // OrderFile: as EvalFile, a file that cannot be loaded is refused and the previous network stays.
    void set_order_file(const std::string& path) {
        std::unique_ptr<OrderNet> next;
        if (!path.empty() && path != "<empty>") next = OrderNet::load(path);
        order_net = std::move(next);
        measured_nps = static_cast<std::uint64_t>(nps);
    }

    Speed speed() const {
        Speed s;
        s.nps = measured_nps;
        s.overhead_ms = static_cast<int>(overhead_ms);
        s.safety_percent = static_cast<int>(speed_percent);
        return s;
    }
};

// ------------------------------------------------------------- benchmark

// A fixed set of positions and a fixed node count each, so the work is the same
// on every machine. Only the time it takes is measured.
struct Bench {
    std::uint64_t nodes;
    std::int64_t ns;
};

Bench benchmark(Engine& engine, const SearchOptions& options) {
    static const char* const fens[] = {
        start_fen,
        "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1",
        "rnbqkb1r/pp2pppp/3p1n2/8/3NP3/2N5/PPP2PPP/R1BQKB1R b KQkq - 2 5",
        "r1bq1rk1/pp2ppbp/2np1np1/8/3NP3/2N1BP2/PPPQ2PP/R3KB1R w KQ - 2 9",
        "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1",
    };
    constexpr std::uint64_t nodes_each = 50'000;
    Bench total{0, 0};
    const auto begin = Steady::now();
    for (const char* fen : fens) {
        const Board board = Board::from_fen(fen);
        total.nodes += engine.run(board, {board.key()}, 0, nodes_each, options, false).nodes;
    }
    total.ns = std::chrono::duration_cast<std::chrono::nanoseconds>(Steady::now() - begin).count();
    return total;
}

std::uint64_t nps_of(std::uint64_t nodes, std::int64_t ns) {
    return ns > 0 ? static_cast<std::uint64_t>(static_cast<double>(nodes) * 1e9 / static_cast<double>(ns)) : 0;
}

// ---------------------------------------------------------------------- go

struct Limits {
    int depth = 0;
    std::uint64_t nodes = 0;
    std::optional<std::int64_t> wtime, btime, movetime;
    std::int64_t winc = 0, binc = 0;
    int movestogo = 0;
    bool infinite = false;
};

Limits parse_go(std::istream& args) {
    Limits lim;
    for (std::string option; args >> option;) {
        if (option == "depth" || option == "nodes") {
            const auto n = number(args);
            if (!n) throw std::invalid_argument("limits must be positive");
            if (option == "depth") lim.depth = static_cast<int>(std::min<std::uint64_t>(n, 64));
            else lim.nodes = n;
        } else if (option == "wtime") lim.wtime = signed_number(args);
        else if (option == "btime") lim.btime = signed_number(args);
        else if (option == "winc") lim.winc = signed_number(args);
        else if (option == "binc") lim.binc = signed_number(args);
        else if (option == "movetime") lim.movetime = signed_number(args);
        else if (option == "movestogo") lim.movestogo = static_cast<int>(std::clamp<std::int64_t>(signed_number(args), 0, 1000));
        else if (option == "infinite" || option == "ponder") lim.infinite = true;
        else if (option == "mate") number(args);  // accepted, not supported
        else if (option == "searchmoves") break;   // a move list to the end of the line; not supported
        // Anything else is ignored, as UCI asks of unknown tokens.
    }
    return lim;
}

void print_info(const Result& result, std::optional<std::int64_t> ms) {
    std::cout << "info depth " << result.depth << " score ";
    if (result.score > 29872) std::cout << "mate " << (30000 - result.score + 1) / 2;
    else if (result.score < -29872) std::cout << "mate " << -((30000 + result.score + 1) / 2);
    else std::cout << "cp " << result.score;
    std::cout << " nodes " << result.nodes;
    if (ms) std::cout << " time " << *ms << " nps " << nps_of(result.nodes, *ms * 1'000'000);
    std::cout << '\n';
}

void go(Engine& engine, const Position& pos, std::istream& args) {
    const auto received = Steady::now();
    const Limits lim = parse_go(args);
    if (!pos.board.has_legal_move()) {
        std::cout << "bestmove 0000\n";
        return;
    }
    const bool white = pos.board.turn == WHITE;
    const auto own_time = white ? lim.wtime : lim.btime;
    const bool timed = lim.movetime || own_time;
    int depth = lim.depth;
    std::uint64_t nodes = lim.nodes;
    const bool hold = lim.infinite;  // `go infinite` / `go ponder`: announce the move only on `stop`

    SearchOptions search_options = engine.search_options();
    if (timed && engine.clock_search) {
        // ClockSearch: no benchmark and no node budget. The search reads the clock itself and
        // stops at the hard limit; the limits count from the moment `go` arrived. An explicit
        // `nodes` or `depth` still applies.
        const std::int64_t spent =
            std::chrono::duration_cast<std::chrono::milliseconds>(Steady::now() - received).count();
        const int overhead = static_cast<int>(engine.overhead_ms);
        TimeLimits limits;
        if (lim.movetime) {
            limits = movetime_limits(*lim.movetime - spent, overhead);
        } else {
            ClockState clock;
            clock.time_ms = *own_time - spent;
            clock.inc_ms = white ? lim.winc : lim.binc;
            clock.moves_to_go = lim.movestogo;
            limits = clock_limits(clock, overhead);
        }
        search_options.timed = true;
        search_options.soft_ms = limits.soft_ms;
        search_options.hard_ms = limits.hard_ms;
    } else if (timed) {
        // A node budget is planned from a single thread's speed, and the search of a budget stays the
        // deterministic one: Threads applies to ClockSearch and to `go depth` / `go nodes` only.
        search_options.threads = 1;
        // Speed first, from the fixed benchmark if no option gave it. The
        // benchmark runs here, once, and only for a timed search; the time it
        // takes is already off the clock and is subtracted below.
        if (!engine.measured_nps) {
            const Bench b = benchmark(engine, search_options);
            engine.measured_nps = std::max<std::uint64_t>(nps_of(b.nodes, b.ns), 1000);
            std::cout << "info string benchmark nodes " << b.nodes << " nps " << engine.measured_nps << '\n';
        }
        const std::int64_t spent =
            std::chrono::duration_cast<std::chrono::milliseconds>(Steady::now() - received).count();
        const Speed speed = engine.speed();
        std::uint64_t budget;
        if (lim.movetime) {
            budget = movetime_budget(*lim.movetime - spent, speed);
        } else {
            ClockState clock;
            clock.time_ms = *own_time - spent;
            clock.inc_ms = white ? lim.winc : lim.binc;
            clock.moves_to_go = lim.movestogo;
            budget = node_budget(clock, speed);
        }
        nodes = nodes ? std::min(nodes, budget) : budget;
    } else if (!depth && !nodes) {
        // `go infinite`, a bare `go`, `go mate`, or a clock that is not ours: a fixed
        // budget stands in for a search that cannot be interrupted.
        nodes = static_cast<std::uint64_t>(engine.infinite_nodes);
    }

    const auto begin = Steady::now();
    const auto result = engine.run(pos.board, pos.history, depth, nodes, search_options, true);
    const std::int64_t ms =
        std::chrono::duration_cast<std::chrono::milliseconds>(Steady::now() - begin).count();
    print_info(result, timed ? std::optional<std::int64_t>(ms) : std::nullopt);
#ifdef CORE_CHECK_EVAL_STATE
    std::cout << "info string state checks " << eval_state_checks << '\n';
    std::cout << "info string raw score " << result.score << '\n';  // the `info` line rounds a mate to full moves
    eval_state_checks = 0;
#endif

    // Keep the speed estimate honest when the machine gets busy: fall quickly,
    // rise slowly. Only a user-set Nps is never revised.
    if (timed && !engine.clock_search && !engine.nps && ms >= 5 && result.nodes >= 2000) {
        const std::uint64_t seen = nps_of(result.nodes, ms * 1'000'000);
        std::uint64_t& est = engine.measured_nps;
        est = seen < est ? (est + seen) / 2 : est + (seen - est) / 8;
        est = std::max<std::uint64_t>(est, 1000);
    }

    const std::string best = "bestmove " + result.move.uci();
    if (hold) engine.held_bestmove = best;
    else std::cout << best << '\n';
}

// Debug: the ClockSearch limits on their own. `limits time T [inc I] [togo M] [overhead O]` or
// `limits movetime T [overhead O]` prints the soft and hard limits in milliseconds.
void limits_command(const Engine& engine, std::istream& args) {
    ClockState clock;
    std::optional<std::int64_t> movetime;
    int overhead = static_cast<int>(engine.overhead_ms);
    for (std::string option; args >> option;) {
        if (option == "time") clock.time_ms = signed_number(args);
        else if (option == "inc") clock.inc_ms = signed_number(args);
        else if (option == "togo") clock.moves_to_go = static_cast<int>(std::clamp<std::int64_t>(signed_number(args), 0, 1000));
        else if (option == "movetime") movetime = signed_number(args);
        else if (option == "overhead") overhead = static_cast<int>(std::clamp<std::int64_t>(signed_number(args), 0, 1'000'000));
        else throw std::invalid_argument("unknown limits argument " + option);
    }
    const TimeLimits l = movetime ? movetime_limits(*movetime, overhead) : clock_limits(clock, overhead);
    std::cout << "limits soft_ms " << l.soft_ms << " hard_ms " << l.hard_ms << '\n';
}

// Debug: the pure time layer on its own. `budget time T [inc I] [togo M] [nps N] [overhead O]
// [percent P]` or `budget movetime T ...` prints the allotment and the node budget.
void budget(const Engine& engine, std::istream& args) {
    ClockState clock;
    Speed speed = engine.speed();
    std::optional<std::int64_t> movetime;
    for (std::string option; args >> option;) {
        if (option == "time") clock.time_ms = signed_number(args);
        else if (option == "inc") clock.inc_ms = signed_number(args);
        else if (option == "togo") clock.moves_to_go = static_cast<int>(std::clamp<std::int64_t>(signed_number(args), 0, 1000));
        else if (option == "movetime") movetime = signed_number(args);
        else if (option == "nps") speed.nps = number(args);
        else if (option == "overhead") speed.overhead_ms = static_cast<int>(std::clamp<std::int64_t>(signed_number(args), 0, 1'000'000));
        else if (option == "percent") speed.safety_percent = static_cast<int>(std::clamp<std::int64_t>(signed_number(args), 1, 100));
        else throw std::invalid_argument("unknown budget argument " + option);
    }
    if (movetime) {
        std::cout << "budget nodes " << movetime_budget(*movetime, speed) << '\n';
    } else {
        std::cout << "budget allotted_ms " << allotted_ms(clock, speed.overhead_ms) << " nodes "
                  << node_budget(clock, speed) << '\n';
    }
}
} // namespace

int main() {
#ifdef CORE_ORDER_STATS
    core::search_stats_to_stderr = true;  // measurement builds only: per-search counters on stderr
#endif
    Engine engine;
    // `engine.current` is empty after a rejected `position`: nothing is playable
    // until a valid one arrives.
    auto& current = engine.current;
    for (std::string line; std::getline(std::cin, line);) {
        std::istringstream args(line);
        std::string cmd;
        args >> cmd;
        try {
            if (cmd == "position") {
                current.reset();
                engine.held_bestmove.reset();
            } else if (cmd == "go" || cmd == "eval" || cmd == "legal" || cmd == "perft") {
                if (!current) throw std::invalid_argument("no valid position (send position first)");
                if (cmd == "go") engine.held_bestmove.reset();
            }
            Position* pp = current ? &*current : nullptr;
            if (cmd == "quit") break;
            if (cmd == "uci") {
                std::cout << "id name chessbot-core\nid author chessbot\n";
                engine.list_options();
                std::cout << "uciok\n";
            }
            else if (cmd == "isready") std::cout << "readyok\n";
            else if (cmd == "setoption") engine.set_option(args);
            else if (cmd == "ucinewgame") {
                current.emplace(start_fen);
                engine.clear_memory();
                engine.held_bestmove.reset();
            }
            else if (cmd == "position") current.emplace(position(args));
            else if (cmd == "go") go(engine, *pp, args);
            else if (cmd == "stop") {
                // The search is synchronous, so a `stop` is read only after it has
                // finished. It releases the move of a `go infinite`, if one is waiting.
                if (engine.held_bestmove) std::cout << *engine.held_bestmove << '\n';
                engine.held_bestmove.reset();
            }
            else if (cmd == "eval") std::cout << "eval " << evaluate(pp->board) << '\n';
            else if (cmd == "legal") {
                std::cout << "legal";
                for (auto m : pp->board.legal_moves()) std::cout << ' ' << m.uci();
                std::cout << '\n';
            } else if (cmd == "perft") {
                auto depth = number(args);
                if (depth > 10) throw std::invalid_argument("perft depth exceeds 10");
                std::cout << "perft " << perft(pp->board, static_cast<int>(depth)) << '\n';
            } else if (cmd == "bench") {
                const Bench b = benchmark(engine, engine.search_options());
                std::cout << "bench nodes " << b.nodes << " time_ms " << b.ns / 1'000'000 << " nps "
                          << nps_of(b.nodes, b.ns) << '\n';
            } else if (cmd == "budget") budget(engine, args);
            else if (cmd == "limits") limits_command(engine, args);
            // Anything else, including `ponderhit` and `debug`, is ignored.
        } catch (const std::exception& e) {
            std::cout << "info string error " << e.what() << '\n';
            if (cmd == "go") std::cout << "bestmove 0000\n";
        }
        std::cout.flush();
    }
}
