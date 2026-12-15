#pragma once
// Endgame scale factor (UCI option EndgameScale, off by default): a small hand-written
// correction applied to the static evaluation where the search obtains it (search.cpp,
// Search::static_eval), for the classic evaluation and the networks alike. It shrinks
// the score towards 0 when the side the score favours cannot win, or can hardly win.
// It looks only at piece counts, a few squares and the halfmove clock: no tablebase,
// no search. Header-only so that every program that links search.cpp (the UCI binary
// and the tools under core/tools/) gets it without a new source in their build lists.
//
// Rules, for the side the score favours ("strong") against the other ("weak"); the
// factor is out of 64, and the smallest that applies wins:
//   * strong has no pawns and at most a bishop's worth more non-pawn material than weak:
//     a lone king or lone minor 0; otherwise 4 when weak has at most a minor (rook vs
//     minor), else 14 (rook and minor vs rook, queen vs rook and minor, ...);
//   * strong has no pawns and exactly two knights and nothing else: 0 if weak has no
//     pawns, else 12;
//   * strong has only bishops of one colour and pawns, all pawns on one rook file whose
//     promotion square is the other colour, and the weak king is within one square of
//     that promotion square: 0;
//   * strong has only pawns, all on one rook file, weak has a lone king: 0 when the weak
//     king is ahead of the frontmost pawn on the rook file or the file next to it; 8 when
//     it is at most one square from the 2x2 promotion corner and not behind that pawn;
//   * opposite-coloured bishops, one each, no other pieces (pawns any): 32;
//   * strong has exactly one pawn, weak has a piece, and strong has at most a bishop's
//     worth more non-pawn material: 48;
// and then, in every position, the score is multiplied by (200 - h) / 200 where h is the
// halfmove clock capped at 100 (a mild pull towards 0 as the 50-move rule approaches).
#include "board.hpp"

#include <algorithm>

namespace core {
namespace endgame_detail {

inline int count(Bits b) { return __builtin_popcountll(b); }
inline int file_of(int s) { return s & 7; }
inline int rank_of(int s) { return s >> 3; }
inline int distance(int a, int b) {
    const int df = file_of(a) - file_of(b), dr = rank_of(a) - rank_of(b);
    return std::max(df < 0 ? -df : df, dr < 0 ? -dr : dr);
}
inline int lsb(Bits b) { return __builtin_ctzll(b); }
inline int msb(Bits b) { return 63 - __builtin_clzll(b); }

constexpr Bits dark_squares = 0xAA55AA55AA55AA55ULL; // a1 is dark
constexpr Bits file_a = 0x0101010101010101ULL;
constexpr Bits file_h = file_a << 7;

// Non-pawn material in the same units as the rules above.
inline int non_pawn(const Board& b, bool side) {
    const Bits own = b.occupied[side];
    return 320 * count(b.pieces[KNIGHT] & own) + 330 * count(b.pieces[BISHOP] & own)
        + 500 * count(b.pieces[ROOK] & own) + 900 * count(b.pieces[QUEEN] & own);
}

// The factor (out of 64) for `strong`, the side the score favours.
inline int scale_factor(const Board& b, bool strong) {
    const bool weak = !strong;
    const Bits s = b.occupied[strong], w = b.occupied[weak];
    const Bits s_pawns = b.pieces[PAWN] & s, w_pawns = b.pieces[PAWN] & w;
    const Bits s_bishops = b.pieces[BISHOP] & s, w_bishops = b.pieces[BISHOP] & w;
    const Bits s_major_knights = (b.pieces[KNIGHT] | b.pieces[ROOK] | b.pieces[QUEEN]) & s;
    const int s_npm = non_pawn(b, strong), w_npm = non_pawn(b, weak);
    const int weak_king = lsb(b.pieces[KING] & w);
    int sf = 64;

    if (!s_pawns) {
        if (s_npm - w_npm <= 330) {
            sf = s_npm < 500 ? 0 : (w_npm <= 330 ? 4 : 14);
        }
        if (s_npm == 640 && count(b.pieces[KNIGHT] & s) == 2) {
            sf = std::min(sf, w_pawns ? 12 : 0);
        }
        return sf;
    }

    // From here on strong has pawns.
    const bool rook_file = !(s_pawns & ~file_a) || !(s_pawns & ~file_h);
    if (rook_file) {
        const int file = file_of(lsb(s_pawns));
        const int queening = strong == WHITE ? 56 + file : file;
        // The frontmost pawn, and how far up the board it is from strong's side (0..7).
        const int front = strong == WHITE ? msb(s_pawns) : lsb(s_pawns);
        const auto rel_rank = [&](int sq) { return strong == WHITE ? rank_of(sq) : 7 - rank_of(sq); };

        // Wrong-coloured bishop(s): strong has bishops of one colour and pawns, nothing else.
        if (s_bishops && !s_major_knights) {
            const bool queening_dark = (dark_squares & bit(queening)) != 0;
            const bool all_dark = !(s_bishops & ~dark_squares), all_light = !(s_bishops & dark_squares);
            const bool wrong = queening_dark ? all_light : all_dark;
            if (wrong && distance(weak_king, queening) <= 1) {
                return 0;
            }
        }

        // King and rook pawn(s) against a lone king.
        if (!s_npm && w == (b.pieces[KING] & w)) {
            const int df = file_of(weak_king) - file;
            const bool adjacent_file = df >= -1 && df <= 1;
            if (adjacent_file && rel_rank(weak_king) > rel_rank(front)) {
                return 0;
            }
            // The 2x2 corner: the promotion square, its neighbour on the next file, and the
            // two squares below them.
            const int inner = file == 0 ? 1 : 6;
            const int corner[4] = {queening, queening - file + inner,
                                   queening + (strong == WHITE ? -8 : 8),
                                   queening - file + inner + (strong == WHITE ? -8 : 8)};
            int near = 8;
            for (int c : corner) near = std::min(near, distance(weak_king, c));
            if (near <= 1 && rel_rank(weak_king) >= rel_rank(front)) {
                sf = std::min(sf, 8);
            }
        }
    }

    // Opposite-coloured bishops, one each, and only pawns besides.
    if (count(s_bishops) == 1 && count(w_bishops) == 1 && s_npm == 330 && w_npm == 330
        && (((s_bishops & dark_squares) != 0) != ((w_bishops & dark_squares) != 0))) {
        sf = std::min(sf, 32);
    }

    // One pawn, and weak has a piece to give for it.
    if (count(s_pawns) == 1 && w_npm > 0 && s_npm - w_npm <= 330) {
        sf = std::min(sf, 48);
    }
    return sf;
}

} // namespace endgame_detail

// `score` is a static evaluation from the side to move's perspective; the result is the
// same score scaled as described above, and never further from 0 than `score`.
inline int endgame_scale(const Board& board, int score) {
    if (score == 0) {
        return 0;
    }
    const bool strong = score > 0 ? board.turn : !board.turn;
    const int sf = endgame_detail::scale_factor(board, strong);
    long long v = static_cast<long long>(score) * sf / 64;
    const int h = board.halfmove < 100 ? board.halfmove : 100;
    v = v * (200 - h) / 200;
    return static_cast<int>(v);
}

} // namespace core
