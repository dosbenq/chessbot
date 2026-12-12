#pragma once

#include <array>
#include <cstdint>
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
    std::vector<Move> legal_moves() const;
    bool has_legal_move() const;
    std::vector<Move> tactical_moves() const; // captures, then quiet promotions
};

} // namespace core
