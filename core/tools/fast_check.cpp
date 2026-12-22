// Checks core/fast_position.* against the engine's Board (which tests compare with the chess library).
//
//   fast_check DEPTH < positions.fen
//
// For every FEN, walks the legal move tree to DEPTH. At every position: the generator gives the Board's moves, noisy
// and quiet ones apart; legal() accepts those and none of the other 16-bit codes (at the first two plies, where all
// 65,536 are tried); every piece of the state kept by make() equals the state built from scratch; gives_check() is right;
// and exchange_at_least(m, t) agrees with a plain recursive exchange for thresholds around it. Prints "FEN-number leaves" per line, or the first difference and exit code 1.
#include "../fast_position.hpp"

#include <algorithm>
#include <cstdlib>
#include <iostream>
#include <string>
#include <vector>

using namespace core;
using namespace core::fast;

namespace {

std::string where;

void require(bool ok, const char* what, Code m = 0) {
    if (ok) return;
    std::cout << "difference: " << what << ' ' << unpack(m).uci() << " in " << where << std::endl;
    std::exit(1);
}

bool same_board(const Board& a, const Board& b) {
    return a.pieces == b.pieces && a.occupied == b.occupied && a.rights == b.rights && a.halfmove == b.halfmove && a.turn == b.turn;
}

// The value of the exchange on `to` for `side`, which may stop at any time: the simple version of exchange_at_least().
int exchange(const Position& p, int to, Bits occupied, bool side, int on_square) {
    const Bits reaching = p.attackers(to, occupied) & occupied;
    const Bits mine = reaching & p.board.occupied[side];
    if (!mine) return 0;
    int type = PAWN;
    while (!(mine & p.board.pieces[type])) ++type;
    if (type == KING && (reaching & p.board.occupied[!side])) return 0;
    const Bits left = occupied ^ bit(lowest(mine & p.board.pieces[type]));
    return std::max(0, exchange_value[on_square] - exchange(p, to, left, !side, type));
}

void check_exchange(const Position& p, Code m) {
    const int from = from_of(m), to = to_of(m), type = type_of(p.at[from]);
    if (type == KING && std::abs(from - to) == 2) return;
    Bits occupied = p.all() ^ bit(from);
    if (type == PAWN && to == p.board.ep) occupied ^= bit(to + (p.turn() ? -8 : 8));
    int value = exchange_value[p.captured(m)];
    int landed = type;
    if (promotion_of(m)) {
        landed = promotion_of(m);
        value += exchange_value[landed] - exchange_value[PAWN];
    }
    value -= exchange(p, to, occupied | bit(to), !p.turn(), landed);
    for (const int threshold : {value - 200, value - 1, value, value + 1, value + 200, 0}) {
        require(p.exchange_at_least(m, threshold) == (value >= threshold), "exchange_at_least()", m);
    }
}

std::uint64_t walk(const Board& board, const Position& position, int depth, int ply) {
    const Position fresh = Position::from_board(board);
    require(same_board(board, position.board), "board");
    require(position.board.ep == board.key().ep, "en passant square");
    require(position.at == fresh.at, "piece table");
    require(position.keys.all == key_of(board.key()) && position.keys.all == fresh.keys.all, "key");
    require(position.keys.pawns == fresh.keys.pawns && position.keys.minors == fresh.keys.minors
            && position.keys.pieces == fresh.keys.pieces, "partial keys");
    require(position.checkers == fresh.checkers && (position.checkers != 0) == board.in_check(), "checkers");

    std::vector<Code> expected, found;
    for (Move m : board.legal_moves()) expected.push_back(make_code(m.from, m.to, m.promotion));
    MoveList noisy, quiet;
    position.noisy_moves(noisy);
    position.quiet_moves(quiet);
    for (Code m : noisy) {
        require(position.noisy(m), "quiet move among the noisy ones", m);
        found.push_back(m);
    }
    for (Code m : quiet) {
        require(!position.noisy(m), "noisy move among the quiet ones", m);
        found.push_back(m);
    }
    std::sort(expected.begin(), expected.end());
    std::sort(found.begin(), found.end());
    require(expected == found, "moves");
    if (ply < 2) {
        for (int code = 0; code < 65'536; ++code) {
            const Code m = static_cast<Code>(code);
            require(position.legal(m) == std::binary_search(expected.begin(), expected.end(), m), "legal()", m);
        }
    }
    if (depth == 0) return 1;
    std::uint64_t leaves = 0;
    for (Code m : found) {
        require(position.legal(m), "legal()", m);
        PieceChanges ours, theirs;
        const Board after = board.after(unpack(m), &theirs);
        check_exchange(position, m);
        const bool check = position.gives_check(m);
        require(check == after.in_check(), "gives_check()", m);
        Position next;
        position.make(m, check, next, ours);
        require(ours.count == theirs.count, "number of changes", m);
        for (int i = 0; i < ours.count; ++i) {
            const PieceChange &a = ours.items[i], &b = theirs.items[i];
            require(a.piece == b.piece && a.square == b.square && a.colour == b.colour && a.added == b.added, "changes", m);
        }
        next.prepare();
        const std::string before = where;
        where += ' ' + unpack(m).uci();
        leaves += walk(after, next, depth - 1, ply + 1);
        where = before;
    }
    return leaves;
}

} // namespace

int main(int argc, char** argv) {
    const int depth = argc > 1 ? std::atoi(argv[1]) : 2;
    int number = 0;
    for (std::string fen; std::getline(std::cin, fen);) {
        if (fen.empty()) continue;
        where = fen;
        const Board board = Board::from_fen(fen);
        std::cout << ++number << ' ' << walk(board, Position::from_board(board), depth, 0) << '\n';
    }
}
