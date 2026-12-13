// Standalone check program for core/nnue.*: links board.cpp and nnue.cpp, not main.cpp
// and nothing from search. Build with core/tools/build_nnue_check.sh.
//
//   nnue_check WEIGHTS.bin eval          one FEN per line on stdin
//        prints "cp float" per line: the rounded and the unrounded centipawns
//        (side to move's view) from a full refresh.
//   nnue_check WEIGHTS.bin check         "FEN [uci moves...]" per line
//        plays the moves, and after every move and after every undo compares the
//        incrementally updated accumulator with a full refresh (exact, every sum);
//        also tries the first other legal move at every ply and undoes it; checks the
//        piece changes Board::after reports against the board it returns.
//        Exit status 1 if anything differs.
//   nnue_check WEIGHTS.bin changes       one FEN per line: each legal move and its piece changes
//   nnue_check WEIGHTS.bin pop0          pop() at depth 0 must be refused (prints "refused")
//   nnue_check WEIGHTS.bin bench R       "FEN [uci moves...]" per line
//        R interleaved rounds (the order of the two strategies alternates) of
//        evaluating every position along every line, by a full refresh at each
//        position and by incremental updates; prints one line per round and strategy.
//
// Random move sequences come from the caller (the tests use a seeded generator); the
// tool has no randomness. The clock is read only in bench mode.

#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <iostream>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>

#include "../board.hpp"
#include "../nnue.hpp"

using namespace core;
using namespace core::nnue;

namespace {

struct Line {
    Board start;
    std::vector<Move> moves; // legal, in order from `start`
};

[[noreturn]] void die(const std::string& message) {
    std::cerr << "nnue_check: " << message << '\n';
    std::exit(2);
}

Move find_move(const Board& board, const std::string& uci) {
    for (Move m : board.legal_moves()) {
        if (m.uci() == uci) return m;
    }
    die("illegal move " + uci);
}

bool parse_line(const std::string& text, Line& line) {
    std::istringstream words(text);
    std::string fen, word;
    for (int i = 0; i < 6; ++i) {
        if (!(words >> word)) return false;
        fen += (i ? " " : "") + word;
    }
    line.start = Board::from_fen(fen);
    line.moves.clear();
    Board board = line.start;
    while (words >> word) {
        const Move m = find_move(board, word);
        line.moves.push_back(m);
        board = board.after(m);
    }
    return true;
}

std::vector<Line> read_lines() {
    std::vector<Line> lines;
    for (std::string text; std::getline(std::cin, text);) {
        if (text.empty() || text[0] == '#') continue;
        Line line;
        try {
            if (!parse_line(text, line)) die("need a FEN with six fields: " + text);
        } catch (const std::invalid_argument&) {
            die("bad FEN: " + text);
        }
        lines.push_back(std::move(line));
    }
    return lines;
}

struct Counts {
    long lines = 0, plies = 0, mismatches = 0, castles = 0, en_passant = 0, promotions = 0,
         captures = 0, king_moves = 0, siblings = 0, undos = 0;
};

bool fresh_equal(const Network& net, const Evaluator& ev, const Board& board) {
    Accumulator fresh;
    for (const bool view : {WHITE, BLACK}) net.refresh_view(board, view, fresh.view[view].data());
    fresh.turn = board.turn;
    return same_state(ev.accumulator(), fresh, net.hidden());
}

// Applying the reported changes to the old board must give exactly the new board.
bool changes_match(const Board& before, const Board& after, const PieceChanges& changes) {
    Board copy = before;
    for (const PieceChange& c : changes) {
        if (c.added) copy.put(c.piece, c.colour, c.square);
        else copy.remove(c.piece, c.colour, c.square);
    }
    return copy.pieces == after.pieces && copy.occupied == after.occupied;
}

void check_line(const Network& net, const Line& line, Counts& counts) {
    Evaluator ev(net);
    ev.refresh(line.start);
    std::vector<Board> boards{line.start};
    auto report = [&](const char* what, const Board& board, int ply) {
        ++counts.mismatches;
        std::cout << "MISMATCH " << what << " at ply " << ply << " in " << line.start.pieces[PAWN] << ":" << board.pieces[PAWN] << '\n';
    };
    if (!fresh_equal(net, ev, line.start)) report("refresh", line.start, 0);

    for (std::size_t i = 0; i < line.moves.size(); ++i) {
        const Board& before = boards.back();
        const Move m = line.moves[i];
        const int moving = before.piece_at(m.from);
        counts.king_moves += moving == KING;
        counts.castles += moving == KING && std::abs(m.to - m.from) == 2;
        counts.en_passant += moving == PAWN && m.to == before.ep && m.to % 8 != m.from % 8 && !(before.all() & bit(m.to));
        counts.promotions += m.promotion != EMPTY;
        counts.captures += before.is_capture(m);

        // A sibling move first: push, compare, undo, compare. Tests that undo is exact
        // and that the stack slot can be reused.
        for (Move other : before.legal_moves()) {
            if (other == m) continue;
            PieceChanges changes;
            const Board sibling = before.after(other, &changes);
            if (!changes_match(before, sibling, changes)) report("changes (sibling)", sibling, int(i));
            ev.push(sibling, changes);
            if (!fresh_equal(net, ev, sibling)) report("push (sibling)", sibling, int(i));
            ev.pop();
            if (!fresh_equal(net, ev, before)) report("pop (sibling)", before, int(i));
            ++counts.siblings;
            break;
        }

        PieceChanges changes;
        const Board next = before.after(m, &changes);
        if (!changes_match(before, next, changes)) report("changes", next, int(i) + 1);
        ev.push(next, changes);
        boards.push_back(next);
        if (!fresh_equal(net, ev, next)) report("push", next, int(i) + 1);
        ++counts.plies;
    }
    while (ev.depth() > 0) {
        ev.pop();
        boards.pop_back();
        ++counts.undos;
        if (!fresh_equal(net, ev, boards.back())) report("pop", boards.back(), ev.depth());
    }
    ++counts.lines;
}

double seconds_since(std::chrono::steady_clock::time_point start) {
    return std::chrono::duration<double>(std::chrono::steady_clock::now() - start).count();
}

// Both strategies make every move with Board::after; they differ only in how the
// accumulator follows. Returns the sum of all evaluations, to compare and to keep the
// work from being optimised away.
long run_refresh(const Network& net, const std::vector<Line>& lines, long& evals) {
    Evaluator ev(net);
    long sum = 0;
    for (const Line& line : lines) {
        Board board = line.start;
        for (Move m : line.moves) {
            board = board.after(m);
            ev.refresh(board);
            sum += ev.evaluate();
            ++evals;
        }
    }
    return sum;
}

long run_incremental(const Network& net, const std::vector<Line>& lines, long& evals) {
    Evaluator ev(net);
    long sum = 0;
    for (const Line& line : lines) {
        Board board = line.start;
        ev.refresh(board);
        for (Move m : line.moves) {
            PieceChanges changes;
            board = board.after(m, &changes);
            ev.push(board, changes);
            sum += ev.evaluate();
            ++evals;
        }
        while (ev.depth() > 0) ev.pop();
    }
    return sum;
}

} // namespace

int main(int argc, char** argv) {
    if (argc < 3) die("usage: nnue_check WEIGHTS.bin eval|check|bench [rounds]");
    try {
        const Network net = Network::load(argv[1]);
        const std::string mode = argv[2];
        if (mode == "eval") {
            Evaluator ev(net);
            for (std::string text; std::getline(std::cin, text);) {
                if (text.empty()) continue;
                ev.refresh(Board::from_fen(text));
                std::printf("%d %.17g\n", ev.evaluate(), ev.evaluate_float());
            }
        } else if (mode == "check") {
            Counts c;
            for (const Line& line : read_lines()) check_line(net, line, c);
            std::printf("lines=%ld plies=%ld undos=%ld siblings=%ld mismatches=%ld castles=%ld "
                        "en_passant=%ld promotions=%ld captures=%ld king_moves=%ld\n",
                        c.lines, c.plies, c.undos, c.siblings, c.mismatches, c.castles,
                        c.en_passant, c.promotions, c.captures, c.king_moves);
            return c.mismatches ? 1 : 0;
        } else if (mode == "changes") {
            // One FEN per line: every legal move with its piece changes, one list reused
            // for all of them (a stale list would overflow, which ASan reports).
            PieceChanges changes;
            for (std::string text; std::getline(std::cin, text);) {
                if (text.empty()) continue;
                const Board board = Board::from_fen(text);
                for (Move m : board.legal_moves()) {
                    board.after(m, &changes);
                    std::printf("%s", m.uci().c_str());
                    for (const PieceChange& c : changes)
                        std::printf(" %c%d,%d,%d", c.added ? '+' : '-', c.piece, int(c.colour), c.square);
                    std::printf("\n");
                }
            }
        } else if (mode == "pop0") {
            Evaluator ev(net);
            ev.refresh(Board::from_fen("4k3/8/8/8/8/8/8/4K3 w - - 0 1"));
            try {
                ev.pop();
            } catch (const std::logic_error&) {
                std::printf("refused\n");
                return 0;
            }
            std::printf("accepted\n");
            return 1;
        } else if (mode == "bench") {
            const int rounds = argc > 3 ? std::atoi(argv[3]) : 5;
            const std::vector<Line> lines = read_lines();
            long warm = 0;
            run_incremental(net, lines, warm);
            run_refresh(net, lines, warm);
            for (int r = 0; r < rounds; ++r) {
                for (int k = 0; k < 2; ++k) {
                    const bool incremental = (r + k) % 2 == 1; // alternate which goes first
                    long evals = 0;
                    const auto start = std::chrono::steady_clock::now();
                    const long sum = incremental ? run_incremental(net, lines, evals) : run_refresh(net, lines, evals);
                    const double elapsed = seconds_since(start);
                    std::printf("round=%d strategy=%s seconds=%.6f evals=%ld checksum=%ld\n", r,
                                incremental ? "incremental" : "refresh", elapsed, evals, sum);
                }
            }
        } else {
            die("unknown mode " + mode);
        }
    } catch (const std::exception& e) {
        std::cerr << "nnue_check: " << e.what() << '\n';
        return 2;
    }
    return 0;
}
