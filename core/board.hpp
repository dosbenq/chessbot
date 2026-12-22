#pragma once

#include <array>
#include <cstdint>
#include <cstdlib>
#include <string>
#include <vector>

namespace core {

using Bits = std::uint64_t;
enum Piece { EMPTY, PAWN, KNIGHT, BISHOP, ROOK, QUEEN, KING };
constexpr bool WHITE = true, BLACK = false;
constexpr Bits bit(int square) { return Bits{1} << square; }

// Squares run a1=0 through h8=63, with promotions encoded as Piece values.
struct Move {
    int from = 0, to = 0, promotion = EMPTY;
    bool operator==(Move m) const {
        return from == m.from && to == m.to && promotion == m.promotion;
    }
    bool operator!=(Move m) const { return !(*this == m); }
    std::string uci() const;
};

// Exact equality protects both repetition and TT probes from hash collisions.
struct Key {
    std::array<Bits, 7> pieces{}; // index 0 unused, both colours together
    Bits white = 0, rights = 0; // rights are bits on the eligible rooks
    int ep = -1;
    bool turn = WHITE;
    bool operator==(const Key& other) const {
        return pieces == other.pieces && white == other.white && rights == other.rights
            && ep == other.ep && turn == other.turn;
    }
};

// One piece appearing on, or leaving, a square.
struct PieceChange {
    int piece = EMPTY, square = 0;
    bool colour = WHITE, added = false;
};

// The pieces one move adds and removes. Contract of Board::after(move, &changes):
//  * after() first sets count to 0, so a list may be reused from move to move; it
//    holds only the changes of the last move. add() aborts on overflow (more than
//    MAX = 4 changes cannot happen for a legal move).
//  * The list is minimal and always in this order:
//      1. the captured piece off (for en passant, the pawn behind the target square);
//      2. the mover off its square;
//      3. the mover on its target, or the promoted piece on instead of the pawn;
//      4. castling only: the rook off, then the rook on.
//    Sizes: quiet move 2, capture 3, en passant 3, promotion 2, promotion
//    capture 3, castling 4.
//  * A null move (pass) is not a Board operation: a caller that implements one
//    pushes an empty list (count 0) with the side to move flipped.
//  * after() requires a legal move of the position; behaviour for any other
//    move is undefined.
struct PieceChanges {
    static constexpr int MAX = 4;
    std::array<PieceChange, MAX> items{};
    int count = 0;
    void add(PieceChange change) {
        if (count >= MAX) std::abort();
        items[count++] = change;
    }
    const PieceChange* begin() const { return items.data(); }
    const PieceChange* end() const { return items.data() + count; }
};

struct Board {
    std::array<Bits, 7> pieces{};
    std::array<Bits, 2> occupied{}; // indexed by colour
    Bits rights = 0;
    int ep = -1, halfmove = 0;
    bool turn = WHITE;

    static Board from_fen(const std::string& fen); // throw invalid_argument on bad input
    Bits all() const { return occupied[BLACK] | occupied[WHITE]; }
    int piece_at(int square) const;
    bool is_capture(Move m) const {
        return (occupied[!turn] & bit(m.to)) ||
               (m.to == ep && (pieces[PAWN] & bit(m.from)) && (m.from % 8 != m.to % 8));
    }
    bool in_check() const;
    Key key() const; // include ep only if a legal en passant capture exists
    Board after(Move move) const;
    // The same move, also appending every piece it adds or removes to *changes
    // (which may be null). The resulting board is identical to after(move).
    Board after(Move move, PieceChanges* changes) const;
    // Primitives: change one square of the piece bitboards and the colour
    // occupancy together, and record it in *log when given. They do not touch
    // rights, ep, halfmove or turn, and do not check that the square is free.
    void put(int piece, bool colour, int square, PieceChanges* log = nullptr);
    void remove(int piece, bool colour, int square, PieceChanges* log = nullptr);
    void move_piece(int piece, bool colour, int from, int to, PieceChanges* log = nullptr);
    std::vector<Move> legal_moves() const;
    bool has_legal_move() const;
    std::vector<Move> tactical_moves() const; // captures, then quiet promotions
    // The same moves in the same order, replacing the contents of a list the caller reuses.
    void legal_moves(std::vector<Move>& moves) const;
    void tactical_moves(std::vector<Move>& moves) const;
    // The rooks, bishops and queens of both colours that attack `square` when `occupied` is the set of blockers.
    Bits slider_attackers(int square, Bits occupied) const;
};

} // namespace core
