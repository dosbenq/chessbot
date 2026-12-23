#pragma once

// The position of the fast search (core/fast_search.hpp): the engine's Board, which the evaluators read, plus what a
// search asks for all the time. A piece per square, hash keys kept up to date move by move, and, once prepare() has
// run, the pins, the squares that give check and the squares the other side attacks. With those the generator emits
// legal moves only, and "is this legal" and "does this give check" need no move to be made.
//
// Positions are copied, not undone: the search keeps one per ply and make() writes the next one.
// Sliding attacks come from magic multiplication tables (PEXT where the compiler targets BMI2).
// tests/test_core_fast.py compares every part with the slow and simple version in the chess library.

#include <array>
#include <cstdint>

#include "board.hpp"

namespace core::fast {

// A move in 16 bits: from | to << 6 | promotion piece << 12. 0 is "no move". The same packing as the old search's table.
using Code = std::uint16_t;
constexpr Code no_code = 0;
constexpr Code make_code(int from, int to, int promotion = 0) {
    return static_cast<Code>(from | to << 6 | promotion << 12);
}
constexpr int from_of(Code m) { return m & 63; }
constexpr int to_of(Code m) { return (m >> 6) & 63; }
constexpr int promotion_of(Code m) { return m >> 12; }
inline Move unpack(Code m) { return {from_of(m), to_of(m), promotion_of(m)}; }

// A coloured piece: 0 none, 1..6 Black's pawn..king, 7..12 White's.
constexpr int piece_codes = 13;
constexpr int code_of(bool colour, int type) { return type + (colour ? 6 : 0); }
constexpr std::array<std::uint8_t, piece_codes> type_table{0, 1, 2, 3, 4, 5, 6, 1, 2, 3, 4, 5, 6};
constexpr int type_of(int code) { return type_table[static_cast<std::size_t>(code)]; }

inline int lowest(Bits b) { return __builtin_ctzll(b); }
inline int pop_lowest(Bits& b) {
    const int square = lowest(b);
    b &= b - 1;
    return square;
}
inline bool several(Bits b) { return (b & (b - 1)) != 0; }

namespace attacks {
struct Magic {
    Bits mask, magic;
    const Bits* table;
    int shift;
    std::size_t index(Bits occupied) const {
#ifdef __BMI2__
        return __builtin_ia32_pext_di(occupied, mask);
#else
        return static_cast<std::size_t>(((occupied & mask) * magic) >> shift);
#endif
    }
};
extern std::array<Magic, 64> rook_magic, bishop_magic;
extern std::array<Bits, 64> knight_table, king_table;
extern std::array<std::array<Bits, 64>, 2> pawn_table; // [colour of the pawn][its square]
extern std::array<std::array<Bits, 64>, 64> line_table;    // the whole line through two squares, or 0
extern std::array<std::array<Bits, 64>, 64> between_table; // the squares strictly between two squares, or 0

inline Bits rook(int s, Bits occupied) { return rook_magic[s].table[rook_magic[s].index(occupied)]; }
inline Bits bishop(int s, Bits occupied) { return bishop_magic[s].table[bishop_magic[s].index(occupied)]; }
inline Bits knight(int s) { return knight_table[s]; }
inline Bits king(int s) { return king_table[s]; }
inline Bits pawn(bool colour, int s) { return pawn_table[colour][s]; }
inline Bits line(int a, int b) { return line_table[a][b]; }
inline Bits between(int a, int b) { return between_table[a][b]; }
inline Bits piece(int type, int s, Bits occupied) {
    switch (type) {
    case KNIGHT: return knight(s);
    case BISHOP: return bishop(s, occupied);
    case ROOK: return rook(s, occupied);
    case QUEEN: return rook(s, occupied) | bishop(s, occupied);
    default: return king(s);
    }
}
} // namespace attacks

// Static exchange values, in the centipawns of the search's margins.
constexpr std::array<int, 7> exchange_value{0, 100, 320, 320, 500, 950, 0};

struct MoveList {
    // No legal position has more than 218 moves.
    std::array<Code, 256> items;
    int count = 0;
    void add(Code m) { items[static_cast<std::size_t>(count++)] = m; }
    const Code* begin() const { return items.data(); }
    const Code* end() const { return items.data() + count; }
};

struct Keys {
    std::uint64_t all = 0;            // everything that makes two positions the same
    std::uint64_t pawns = 0;          // pawns of both sides
    std::uint64_t minors = 0;         // knights, bishops and kings of both sides
    std::array<std::uint64_t, 2> pieces{}; // [colour]: everything but pawns
};

// What a move carries from one position to the next. `board.ep` is set only if a legal en passant capture exists.
struct PositionCore {
    Board board;
    std::array<std::uint8_t, 64> at{};
    Keys keys;
    Bits checkers = 0; // enemy pieces giving check to the side to move
    int since_pass = 0; // plies since the last null move or the root; bounds the search for repetitions
};

struct Position : PositionCore {
    // Filled in by prepare().
    Bits pinned = 0;       // our pieces that may move only along the line to our king
    Bits discoverers = 0;  // our pieces that uncover a check when they leave the line to the enemy king
    std::array<Bits, 7> check_squares{}; // [type]: squares from which that piece of ours gives check
    Bits attacked = 0;     // squares the enemy attacks, our king taken off the board
    Bits by_pawn = 0, by_minor = 0, by_rook = 0; // ... by pawns; by pawns and minors; by pawns, minors and rooks

    static Position from_board(const Board& board);

    bool turn() const { return board.turn; }
    Bits all() const { return board.all(); }
    Bits own() const { return board.occupied[board.turn]; }
    Bits enemy() const { return board.occupied[!board.turn]; }
    Bits of(bool colour, int type) const { return board.occupied[colour] & board.pieces[static_cast<std::size_t>(type)]; }
    int king_square(bool colour) const { return lowest(of(colour, KING)); }
    bool in_check() const { return checkers != 0; }
    bool has_pieces(bool colour) const { return (board.occupied[colour] & ~(board.pieces[PAWN] | board.pieces[KING])) != 0; }

    void prepare();
    // Is `m` a legal move here? For moves that come from the table or from another position. Needs prepare().
    bool legal(Code m) const;
    // `m` must be legal. Needs prepare().
    bool gives_check(Code m) const;
    // Captures and promotions to a queen are "noisy". The other moves are quiet, every under-promotion included.
    bool noisy(Code m) const { return promotion_of(m) ? promotion_of(m) == QUEEN : captured(m) != EMPTY; }
    int captured(Code m) const { // the type of the captured piece
        const int target = at[to_of(m)];
        if (target) return type_of(target);
        return to_of(m) == board.ep && type_of(at[from_of(m)]) == PAWN ? PAWN : EMPTY;
    }
    void noisy_moves(MoveList& list) const;
    void quiet_moves(MoveList& list) const;
    // Does the exchange that `m` starts leave the mover at least `threshold` ahead? Pins are not modelled.
    bool exchange_at_least(Code m, int threshold) const;
    // Every piece of both sides that attacks `square`.
    Bits attackers(int square, Bits occupied) const;

    // The key after `m`, exact but for castling and en passant details: used only to fetch the table entry early.
    std::uint64_t key_after(Code m) const;
    // Writes the position after the legal move `m` into `next` and the pieces it moves into `changes`.
    void make(Code m, bool check, Position& next, PieceChanges& changes) const;
    void make_null(Position& next) const;

private:
    template <bool Noisy> void generate(MoveList& list) const;
    void rebuild_keys();
};

// Can the fast search work on `board`? It relies on what holds in every position of a real game: one king a side, no
// pawn on the first or last rank, no more pieces than promotions allow, and the side that has just moved not in check.
bool playable(const Board& board);

std::uint64_t key_of(const Key& key); // the same key for an entry of the game's history
extern const std::uint64_t side_key;

// If two positions of a line, an odd number of plies apart, differ by one move of one piece (not a pawn), that move
// leads from the later to the earlier one. Finds it from the difference of the two keys: false if there is none.
struct Step {
    std::uint64_t key = 0;
    std::uint8_t a = 0, b = 0; // the two squares, in either order
};
bool find_step(std::uint64_t difference, Step& step);

} // namespace core::fast
