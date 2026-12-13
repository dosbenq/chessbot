#pragma once

// Static exchange evaluation (SEE): the material outcome of the sequence of captures
// that follows a move onto one square, with both sides free to stop at any point.
//
// The whole implementation is in this header on purpose. The search uses it, and
// several existing build lines (core/tools/build_search_check.sh and the tests that
// use it) list the engine's sources by name; an inline header needs no new line in
// any of them. The attack tables below are private to this header, built from the
// public Board fields only.
//
// What is and is not modelled (tests/test_core_see.py measures the disagreement):
//  * X-rays: modelled. A rook, bishop or queen behind a piece that has captured (or
//    behind the captured en passant pawn) joins the exchange once the piece in front
//    of it has left the line.
//  * The pieces recapture in order of value, the cheapest first, the lowest square
//    first among equals. A king recaptures only when the other side has no further
//    attacker on the square. The fixed order is a simplification: an exhaustive search
//    may prefer to recapture with a piece of equal value that leaves a blocking piece
//    in place (for example one of two queens, to keep an enemy x-ray battery shut).
//  * Pins: NOT modelled. A piece pinned to its king is treated as free to capture,
//    and a recapture that would leave a king in check is treated as legal. So is a
//    capture while the side is in check. These make the value differ from an exact
//    legal-move exchange in a small fraction of positions (reported by the test).
//  * Promotions: a pawn that captures onto the last rank promotes to a queen (the move
//    being evaluated uses its own promotion piece). Underpromotion later in the
//    exchange is not considered.
//  * Only the square of the move is considered: no check, mate or capture elsewhere.
//
// Values are in centipawns and fixed (they do not depend on the evaluation, which is
// tapered): P 100, N 300, B 300, R 500, Q 900, K 20000. Knight and bishop are equal,
// so a bishop taking a defended knight is an even trade, not a loss.

#include <algorithm>
#include <array>

#include "board.hpp"

namespace core {

constexpr std::array<int, 7> see_value{0, 100, 300, 300, 500, 900, 20'000};

namespace see_detail {

// Eight ray directions; the first four (N, NE, E, NW) point toward higher square
// numbers, so the first blocker on them is the lowest set bit.
constexpr std::array<int, 8> dir_file{0, 1, 1, -1, 0, -1, -1, 1};
constexpr std::array<int, 8> dir_rank{1, 1, 0, 1, -1, -1, 0, -1};
constexpr bool dir_positive(int dir) { return dir < 4; }

struct Tables {
    std::array<Bits, 64> knight{}, king{};
    // pawn[colour][sq]: the squares a pawn of that colour standing on sq attacks.
    std::array<std::array<Bits, 64>, 2> pawn{};
    std::array<std::array<Bits, 64>, 8> ray{}; // ray[dir][sq], the square itself excluded

    Tables() {
        for (int sq = 0; sq < 64; ++sq) {
            const int file = sq % 8, rank = sq / 8;
            for (int df = -2; df <= 2; ++df) {
                for (int dr = -2; dr <= 2; ++dr) {
                    const int f = file + df, r = rank + dr;
                    if ((df == 0 && dr == 0) || f < 0 || f > 7 || r < 0 || r > 7) continue;
                    const Bits target = bit(r * 8 + f);
                    if (df * dr == 2 || df * dr == -2) knight[sq] |= target;
                    if (df >= -1 && df <= 1 && dr >= -1 && dr <= 1) king[sq] |= target;
                    if (dr == 1 && (df == 1 || df == -1)) pawn[WHITE][sq] |= target;
                    if (dr == -1 && (df == 1 || df == -1)) pawn[BLACK][sq] |= target;
                }
            }
            for (int dir = 0; dir < 8; ++dir) {
                for (int f = file + dir_file[dir], r = rank + dir_rank[dir];
                     f >= 0 && f <= 7 && r >= 0 && r <= 7; f += dir_file[dir], r += dir_rank[dir]) {
                    ray[dir][sq] |= bit(r * 8 + f);
                }
            }
        }
    }

    Bits slide(int dir, int sq, Bits occupied) const {
        const Bits line = ray[dir][sq];
        const Bits blockers = line & occupied;
        if (!blockers) return line;
        const int stop = dir_positive(dir) ? __builtin_ctzll(blockers)
                                           : 63 - __builtin_clzll(blockers);
        return line ^ ray[dir][stop];
    }
    Bits rook(int sq, Bits occupied) const {
        return slide(0, sq, occupied) | slide(2, sq, occupied) | slide(4, sq, occupied)
             | slide(6, sq, occupied);
    }
    Bits bishop(int sq, Bits occupied) const {
        return slide(1, sq, occupied) | slide(3, sq, occupied) | slide(5, sq, occupied)
             | slide(7, sq, occupied);
    }
};

inline const Tables tables{};

// Every piece of `occupied` (both colours) that attacks `sq`.
inline Bits attackers_to(const Board& board, int sq, Bits occupied) {
    const auto& p = board.pieces;
    Bits found = (tables.knight[sq] & p[KNIGHT]) | (tables.king[sq] & p[KING])
               | (tables.pawn[BLACK][sq] & p[PAWN] & board.occupied[WHITE])
               | (tables.pawn[WHITE][sq] & p[PAWN] & board.occupied[BLACK]);
    found |= tables.rook(sq, occupied) & (p[ROOK] | p[QUEEN]);
    found |= tables.bishop(sq, occupied) & (p[BISHOP] | p[QUEEN]);
    return found & occupied;
}

} // namespace see_detail

// The net material the side to move gains by `move` if both sides then trade on the
// target square as well as they can, the first capture being forced. Negative means
// the move loses material by this measure. `move` must be a legal move of `board`;
// for a quiet move the result is what the mover keeps on the square (zero or less).
inline int see(const Board& board, Move move) {
    using namespace see_detail;
    const bool us = board.turn;
    const int to = move.to;
    const int mover = board.piece_at(move.from);
    Bits occupied = board.all() & ~bit(move.from);

    int victim = board.piece_at(to);
    if (victim == EMPTY && mover == PAWN && to == board.ep && move.from % 8 != to % 8) {
        victim = PAWN; // en passant: the pawn stands behind the target square
        occupied &= ~bit(us ? to - 8 : to + 8);
    }

    // gain[k]: what the side making capture k takes with it. The longest exchange has
    // one capture per piece (32) plus the first.
    std::array<int, 34> gain;
    int count = 0;
    int on_square; // the value of the piece now on the square, at risk of the next capture
    gain[count++] = see_value[victim];
    if (move.promotion) {
        gain[0] += see_value[move.promotion] - see_value[PAWN];
        on_square = see_value[move.promotion];
    } else {
        on_square = see_value[mover];
    }

    bool side = !us;
    const bool last_rank_square = to < 8 || to >= 56;
    for (;;) {
        const Bits attackers = attackers_to(board, to, occupied);
        const Bits candidates = attackers & board.occupied[side];
        if (!candidates) break;
        int piece = PAWN;
        while (!(candidates & board.pieces[piece])) ++piece;
        // A king cannot capture into an attacked square.
        if (piece == KING && (attackers & board.occupied[!side])) break;
        const Bits chosen = candidates & board.pieces[piece];
        occupied ^= chosen & (~chosen + 1); // the lowest set bit leaves the line
        gain[count] = on_square;
        if (piece == PAWN && last_rank_square) {
            gain[count] += see_value[QUEEN] - see_value[PAWN];
            on_square = see_value[QUEEN];
        } else {
            on_square = see_value[piece];
        }
        ++count;
        side = !side;
    }

    // Walk back: a side makes capture k only if what it nets is above zero.
    int value = gain[count - 1];
    for (int k = count - 2; k >= 0; --k) {
        value = gain[k] - std::max(0, value);
    }
    return value;
}

} // namespace core
