// Measurement tool for the capture search options of issue #109 stage 1. It links the
// core's board, evaluation and search (not main.cpp), so it can drive the options
// through SearchOptions before they have a UCI name.
//
//   qs_check --see              one FEN per input line; prints, for every legal capture,
//                               "<uci>:<see>" (see core/see.hpp), tab separated after the FEN
//   qs_check --batch            one search per input line, tab separated fields:
//                               options, depth, nodes, fen[, moves]; prints
//                               "<move> <score> <depth> <nodes>"
//   qs_check --order            as --batch, but the output is "<move> <score> <depth> <nodes>
//                               <cutoff nodes> <first-move cuts> <sum of cutting move indices>";
//                               needs a tool built with -DCORE_ORDER_STATS
//   qs_check --pvsstats         as --batch, but the output is "<move> <score> <depth> <nodes> <scouts>
//                               <re-searches> <aborted in a re-search>" (the null-window searches made
//                               by Pvs, the ones that were searched again with the full window, and 1 when the node
//                               budget ended the search inside such a re-search); needs -DCORE_ORDER_STATS
//   qs_check --redstats         as --batch, but the output is "<move> <score> <depth> <nodes> <root fail lows>
//                               <root fail highs> <aborted inside a root re-search> <reduced probes that beat
//                               alpha> <full-depth searches after them> <upper-bound stores that kept a table move>
//                               <nodes made shallower by Iir>" (issue #109 stage 4); needs -DCORE_ORDER_STATS
//   qs_check --lmrtable         prints "<depth> <moves searched> <reduction>" for the base reduction of LmrTable,
//                               depth and moves searched 0 to 64 (no input)
//   qs_check --trace            as --batch; prints "S <fen>", then the ordering trace of the search
//                               (search.hpp, order_trace); needs -DCORE_ORDER_STATS
//   qs_check --speed --nodes N --rounds R --options "<a>;<b>;..."
//                               FENs from input. Each round searches every FEN to N nodes
//                               with every option set, the order of the sets rotating from
//                               round to round, and prints "round options nodes seconds"
//
// "options" is a comma separated list of: selective, see, delta, deltachecks, rfp, futility,
// lmp, checkext (the last five are issue #109 stage 2), malus, counter, conthist, conthist2,
// seeorder, threat (move ordering, stage 3), pvs (principal variation search, issue 89), lmrtable, iir, aspiration, keephash (issue #109 stage 4), or "-" for none.
// Zero means no limit for depth and nodes. The wall clock is read here, in the tool, to
// measure throughput; the search itself reads no clock.
#include "../search.hpp"
#include "../see.hpp"

#include <charconv>
#include <chrono>
#include <cstdio>
#include <iostream>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>

namespace {
using namespace core;

std::uint64_t number(const std::string& word) {
    std::uint64_t value = 0;
    const auto end = word.data() + word.size();
    const auto parsed = std::from_chars(word.data(), end, value);
    if (word.empty() || parsed.ec != std::errc{} || parsed.ptr != end)
        throw std::invalid_argument("expected unsigned integer: " + word);
    return value;
}

SearchOptions parse_options(const std::string& text) {
    SearchOptions options;
    std::istringstream words(text);
    for (std::string word; std::getline(words, word, ',');) {
        if (word == "-" || word.empty()) continue;
        if (word == "selective") options.selective = true;
        else if (word == "see") options.qs_see = true;
        else if (word == "delta") options.qs_delta = true;
        else if (word == "deltachecks") options.qs_delta_checks = true;
        else if (word == "rfp") options.rfp = true;
        else if (word == "futility") options.futility = true;
        else if (word == "lmp") options.lmp = true;
        else if (word == "checkext") options.check_ext = true;
        else if (word == "malus") options.history_malus = true;
        else if (word == "counter") options.counter_move = true;
        else if (word == "conthist") options.cont_history = 1;
        else if (word == "conthist2") options.cont_history = 2;
        else if (word == "seeorder") options.see_order = true;
        else if (word == "threat") options.threat_order = true;
        else if (word == "pvs") options.pvs = true;
        else if (word == "lmrtable") options.lmr_table = true;
        else if (word == "iir") options.iir = true;
        else if (word == "aspiration") options.aspiration = true;
        else if (word == "keephash") options.keep_hash_move = true;
        else throw std::invalid_argument("unknown option " + word);
    }
    return options;
}

std::string field(std::istringstream& line) {
    std::string text;
    std::getline(line, text, '\t');
    return text;
}

struct Root {
    Board board;
    std::vector<Key> history;
};

Root root_of(const std::string& fen, const std::string& moves) {
    Root root{Board::from_fen(fen), {}};
    root.history.push_back(root.board.key());
    std::istringstream played(moves);
    for (std::string uci; played >> uci;) {
        bool found = false;
        for (Move move : root.board.legal_moves()) {
            if (move.uci() != uci) continue;
            root.board = root.board.after(move);
            if (root.board.halfmove == 0) root.history.clear();
            root.history.push_back(root.board.key());
            found = true;
            break;
        }
        if (!found) throw std::invalid_argument("illegal move in history: " + uci);
    }
    return root;
}

Result run_search(const Root& root, const SearchOptions& options, std::uint64_t depth,
                  std::uint64_t nodes) {
    if (!depth && !nodes) throw std::invalid_argument("missing search limit");
    return search(root.board, root.history, static_cast<int>(depth > 64 ? 64 : depth), nodes,
                  options);
}

void batch() {
    for (std::string text; std::getline(std::cin, text);) {
        if (text.empty()) continue;
        std::istringstream line(text);
        const SearchOptions options = parse_options(field(line));
        const auto depth = number(field(line));
        const auto nodes = number(field(line));
        const std::string fen = field(line);
        const Root root = root_of(fen, field(line));
        const Result result = run_search(root, options, depth, nodes);
        std::cout << (root.board.has_legal_move() ? result.move.uci() : std::string("0000")) << ' '
                  << result.score << ' ' << result.depth << ' ' << result.nodes << '\n';
    }
}

void order() {
#ifdef CORE_ORDER_STATS
    for (std::string text; std::getline(std::cin, text);) {
        if (text.empty()) continue;
        std::istringstream line(text);
        const SearchOptions options = parse_options(field(line));
        const auto depth = number(field(line));
        const auto nodes = number(field(line));
        const std::string fen = field(line);
        const Root root = root_of(fen, field(line));
        order_stats = OrderStats{};
        const Result result = run_search(root, options, depth, nodes);
        std::cout << (root.board.has_legal_move() ? result.move.uci() : std::string("0000")) << ' '
                  << result.score << ' ' << result.depth << ' ' << result.nodes << ' '
                  << order_stats.cutoff_nodes << ' ' << order_stats.first_move_cuts << ' '
                  << order_stats.cut_index_sum << '\n';
    }
#else
    throw std::invalid_argument("--order needs a tool built with -DCORE_ORDER_STATS");
#endif
}

void pvs_stats() {
#ifdef CORE_ORDER_STATS
    for (std::string text; std::getline(std::cin, text);) {
        if (text.empty()) continue;
        std::istringstream line(text);
        const SearchOptions options = parse_options(field(line));
        const auto depth = number(field(line));
        const auto nodes = number(field(line));
        const std::string fen = field(line);
        const Root root = root_of(fen, field(line));
        order_stats = OrderStats{};
        const Result result = run_search(root, options, depth, nodes);
        std::cout << (root.board.has_legal_move() ? result.move.uci() : std::string("0000")) << ' '
                  << result.score << ' ' << result.depth << ' ' << result.nodes << ' '
                  << order_stats.pvs_scouts << ' ' << order_stats.pvs_researches << ' '
                  << order_stats.pvs_aborts_in_research << '\n';
    }
#else
    throw std::invalid_argument("--pvsstats needs a tool built with -DCORE_ORDER_STATS");
#endif
}

void red_stats() {
#ifdef CORE_ORDER_STATS
    for (std::string text; std::getline(std::cin, text);) {
        if (text.empty()) continue;
        std::istringstream line(text);
        const SearchOptions options = parse_options(field(line));
        const auto depth = number(field(line));
        const auto nodes = number(field(line));
        const std::string fen = field(line);
        const Root root = root_of(fen, field(line));
        order_stats = OrderStats{};
        const Result result = run_search(root, options, depth, nodes);
        std::cout << (root.board.has_legal_move() ? result.move.uci() : std::string("0000")) << ' '
                  << result.score << ' ' << result.depth << ' ' << result.nodes << ' '
                  << order_stats.asp_fail_lows << ' ' << order_stats.asp_fail_highs << ' '
                  << order_stats.asp_aborts_in_research << ' ' << order_stats.lmr_probes_beating_alpha << ' '
                  << order_stats.lmr_researches << ' ' << order_stats.keep_hash_kept << ' '
                  << order_stats.iir_reductions << '\n';
    }
#else
    throw std::invalid_argument("--redstats needs a tool built with -DCORE_ORDER_STATS");
#endif
}

void lmr_table() {
    for (int depth = 0; depth <= 64; ++depth)
        for (int count = 0; count <= 64; ++count)
            std::cout << depth << ' ' << count << ' ' << lmr_base_reduction(depth, count) << '\n';
}

void trace() {
#ifdef CORE_ORDER_STATS
    for (std::string text; std::getline(std::cin, text);) {
        if (text.empty()) continue;
        std::istringstream line(text);
        const SearchOptions options = parse_options(field(line));
        const auto depth = number(field(line));
        const auto nodes = number(field(line));
        const std::string fen = field(line);
        const Root root = root_of(fen, field(line));
        order_trace.clear();
        order_trace_on = true;
        run_search(root, options, depth, nodes);
        order_trace_on = false;
        std::cout << "S " << fen << '\n';
        for (const std::string& entry : order_trace) std::cout << entry << '\n';
    }
#else
    throw std::invalid_argument("--trace needs a tool built with -DCORE_ORDER_STATS");
#endif
}

void exchanges() {
    for (std::string fen; std::getline(std::cin, fen);) {
        if (fen.empty()) continue;
        const Board board = Board::from_fen(fen);
        std::cout << fen;
        for (Move move : board.legal_moves()) {
            if (!board.is_capture(move)) continue;
            std::cout << '\t' << move.uci() << ':' << see(board, move);
        }
        std::cout << '\n';
    }
}

void speed(std::uint64_t nodes, std::uint64_t rounds, const std::string& option_sets) {
    std::vector<std::string> names;
    std::istringstream sets(option_sets);
    for (std::string set; std::getline(sets, set, ';');) names.push_back(set);
    std::vector<Root> roots;
    for (std::string fen; std::getline(std::cin, fen);) {
        if (!fen.empty()) roots.push_back(root_of(fen, ""));
    }
    if (names.empty() || roots.empty() || !nodes || !rounds)
        throw std::invalid_argument("speed needs --nodes, --rounds, --options and positions");
    std::vector<SearchOptions> options;
    for (const auto& name : names) options.push_back(parse_options(name));
    for (std::uint64_t round = 0; round < rounds; ++round) {
        for (std::size_t k = 0; k < names.size(); ++k) {
            const std::size_t which = (k + round) % names.size();
            std::uint64_t total = 0;
            const auto begin = std::chrono::steady_clock::now();
            for (const Root& root : roots) total += run_search(root, options[which], 0, nodes).nodes;
            const double seconds =
                std::chrono::duration<double>(std::chrono::steady_clock::now() - begin).count();
            std::cout << round << ' ' << names[which] << ' ' << total << ' ' << seconds << std::endl;
        }
    }
}
} // namespace

int main(int argc, char** argv) {
    try {
        std::string mode, option_sets;
        std::uint64_t nodes = 0, rounds = 0;
        for (int i = 1; i < argc; ++i) {
            const std::string arg = argv[i];
            const auto value = [&]() -> std::string {
                if (i + 1 >= argc) throw std::invalid_argument("missing value for " + arg);
                return argv[++i];
            };
            if (arg == "--see" || arg == "--batch" || arg == "--speed" || arg == "--order" || arg == "--trace" || arg == "--pvsstats" || arg == "--redstats" || arg == "--lmrtable") mode = arg;
            else if (arg == "--nodes") nodes = number(value());
            else if (arg == "--rounds") rounds = number(value());
            else if (arg == "--options") option_sets = value();
            else throw std::invalid_argument("unknown option " + arg);
        }
        if (mode == "--see") exchanges();
        else if (mode == "--batch") batch();
        else if (mode == "--order") order();
        else if (mode == "--trace") trace();
        else if (mode == "--pvsstats") pvs_stats();
        else if (mode == "--redstats") red_stats();
        else if (mode == "--lmrtable") lmr_table();
        else if (mode == "--speed") speed(nodes, rounds, option_sets);
        else throw std::invalid_argument("choose --see, --batch, --order or --speed");
        return 0;
    } catch (const std::exception& error) {
        std::cerr << "qs_check: " << error.what() << '\n';
        return 1;
    }
}
