#include "search.hpp"

#include <algorithm>
#include <charconv>
#include <iostream>
#include <optional>
#include <sstream>
#include <stdexcept>
#include <utility>

namespace {
using namespace core;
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

void go(const Position& pos, std::istream& args) {
    int depth = 0;
    std::uint64_t nodes = 0;
    for (std::string option; args >> option;) {
        if (option != "depth" && option != "nodes")
            throw std::invalid_argument("only depth and nodes supported");
        const auto n = number(args);
        if (!n) throw std::invalid_argument("limits must be positive");
        if (option == "depth") depth = static_cast<int>(std::min<std::uint64_t>(n, 64));
        else nodes = n;
    }
    if (!depth && !nodes) throw std::invalid_argument("missing search limit");
    if (!pos.board.has_legal_move()) {
        std::cout << "bestmove 0000\n";
        return;
    }
    const auto result = search(pos.board, pos.history, depth, nodes);
    std::cout << "info depth " << result.depth << " score ";
    if (result.score > 29872) std::cout << "mate " << (30000 - result.score + 1) / 2;
    else if (result.score < -29872) std::cout << "mate " << -((30000 + result.score + 1) / 2);
    else std::cout << "cp " << result.score;
    std::cout << " nodes " << result.nodes << "\nbestmove " << result.move.uci() << '\n';
}
} // namespace

int main() {
    // Empty after a rejected `position`: nothing is playable until a valid one arrives.
    std::optional<Position> current{Position(start_fen)};
    for (std::string line; std::getline(std::cin, line);) {
        std::istringstream args(line);
        std::string cmd;
        args >> cmd;
        try {
            if (cmd == "position") current.reset();
            else if (cmd == "go" || cmd == "eval" || cmd == "legal" || cmd == "perft") {
                if (!current) throw std::invalid_argument("no valid position (send position first)");
            }
            Position* pp = current ? &*current : nullptr;
            if (cmd == "quit") break;
            if (cmd == "uci") std::cout << "id name chessbot-core\nuciok\n";
            else if (cmd == "isready") std::cout << "readyok\n";
            else if (cmd == "ucinewgame") current.emplace(start_fen);
            else if (cmd == "position") current.emplace(position(args));
            else if (cmd == "go") go(*pp, args);
            else if (cmd == "eval") std::cout << "eval " << evaluate(pp->board) << '\n';
            else if (cmd == "legal") {
                std::cout << "legal";
                for (auto m : pp->board.legal_moves()) std::cout << ' ' << m.uci();
                std::cout << '\n';
            } else if (cmd == "perft") {
                auto depth = number(args);
                if (depth > 10) throw std::invalid_argument("perft depth exceeds 10");
                std::cout << "perft " << perft(pp->board, static_cast<int>(depth)) << '\n';
            }
        } catch (const std::exception& e) {
            std::cout << "info string error " << e.what() << '\n';
            if (cmd == "go") std::cout << "bestmove 0000\n";
        }
        std::cout.flush();
    }
}
