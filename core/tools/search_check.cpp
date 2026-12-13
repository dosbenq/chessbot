// Runs searches with chosen options and prints move, score, depth and nodes.
// It links the core's board, evaluation and search, not main.cpp.
//
//   search_check [--selective] [--evaluator classic|material] [--depth N] [--nodes N]
//                --fen "<fen>" [--moves "e2e4 e7e5"]
//   search_check --batch      (one search per input line, fields separated by tabs:
//                              selective 0|1, depth, nodes, fen, moves[, evaluator];
//                              0 means no limit)
//
// "material" is a deliberately crude evaluator (piece values only) that exists to
// prove the search calls whatever evaluator it is given.
//
// Each result is one line: "<move> <score> <depth> <nodes>". The move is 0000
// when the side to move has no legal move. The history before the root is
// rebuilt from the move list exactly as the UCI program does.
#include "../search.hpp"

#include <charconv>
#include <iostream>
#include <sstream>
#include <stdexcept>
#include <string>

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

class MaterialEvaluator final : public Evaluator {
public:
    int evaluate(const Board& board) const override {
        static constexpr int value[] = {0, 100, 320, 330, 500, 900, 0};
        int score = 0;
        for (int piece = PAWN; piece <= QUEEN; ++piece) {
            const Bits all = board.pieces[piece];
            score += value[piece] * (__builtin_popcountll(all & board.occupied[board.turn])
                                     - __builtin_popcountll(all & board.occupied[!board.turn]));
        }
        return score;
    }
};

void run(bool selective, const std::string& evaluator, std::uint64_t depth, std::uint64_t nodes,
         const std::string& fen, const std::string& moves) {
    Board board = Board::from_fen(fen);
    std::vector<Key> history{board.key()};
    std::istringstream played(moves);
    for (std::string uci; played >> uci;) {
        bool found = false;
        for (Move move : board.legal_moves()) {
            if (move.uci() != uci) continue;
            board = board.after(move);
            if (board.halfmove == 0) history.clear();
            history.push_back(board.key());
            found = true;
            break;
        }
        if (!found) throw std::invalid_argument("illegal move in history: " + uci);
    }
    if (!depth && !nodes) throw std::invalid_argument("missing search limit");
    SearchOptions options;
    options.selective = selective;
    const MaterialEvaluator material;
    if (evaluator == "material") options.evaluator = &material;
    else if (!evaluator.empty() && evaluator != "classic")
        throw std::invalid_argument("unknown evaluator: " + evaluator);
    const int capped = static_cast<int>(depth > 64 ? 64 : depth);
    const Result result = search(board, history, capped, nodes, options);
    std::cout << (board.has_legal_move() ? result.move.uci() : std::string("0000")) << ' '
              << result.score << ' ' << result.depth << ' ' << result.nodes << std::endl;
}

std::string field(std::istringstream& line) {
    std::string text;
    std::getline(line, text, '\t');
    return text;
}
} // namespace

int main(int argc, char** argv) {
    try {
        bool selective = false, batch = false;
        std::uint64_t depth = 0, nodes = 0;
        std::string fen, moves, evaluator;
        for (int i = 1; i < argc; ++i) {
            const std::string arg = argv[i];
            const auto value = [&]() -> std::string {
                if (i + 1 >= argc) throw std::invalid_argument("missing value for " + arg);
                return argv[++i];
            };
            if (arg == "--selective") selective = true;
            else if (arg == "--batch") batch = true;
            else if (arg == "--depth") depth = number(value());
            else if (arg == "--nodes") nodes = number(value());
            else if (arg == "--evaluator") evaluator = value();
            else if (arg == "--fen") fen = value();
            else if (arg == "--moves") moves = value();
            else throw std::invalid_argument("unknown option " + arg);
        }
        if (!batch) {
            run(selective, evaluator, depth, nodes, fen, moves);
            return 0;
        }
        for (std::string text; std::getline(std::cin, text);) {
            if (text.empty()) continue;
            std::istringstream line(text);
            const bool on = field(line) == "1";
            const auto d = number(field(line));
            const auto n = number(field(line));
            const std::string position = field(line);
            const std::string played = field(line);
            run(on, field(line), d, n, position, played);
        }
        return 0;
    } catch (const std::exception& error) {
        std::cerr << "search_check: " << error.what() << '\n';
        return 1;
    }
}
