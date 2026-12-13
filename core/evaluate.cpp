#include "search.hpp"

#include <algorithm>
#include <array>

namespace core {
namespace {

// Same PeSTO material values and simplified evaluation tables as
// chessbot/engine/evaluate.py. Rows run from rank 8 to rank 1.
constexpr std::array<int, 7> middlegame_value{0, 82, 337, 365, 477, 1025, 0};
constexpr std::array<int, 7> endgame_value{0, 94, 281, 297, 512, 936, 0};
constexpr std::array<int, 7> phase_weight{0, 0, 1, 1, 2, 4, 0};
constexpr int max_phase = 24;

using PieceSquares = std::array<int, 64>;
constexpr PieceSquares pawn{
      0,   0,   0,   0,   0,   0,   0,   0,
     50,  50,  50,  50,  50,  50,  50,  50,
     10,  10,  20,  30,  30,  20,  10,  10,
      5,   5,  10,  25,  25,  10,   5,   5,
      0,   0,   0,  20,  20,   0,   0,   0,
      5,  -5, -10,   0,   0, -10,  -5,   5,
      5,  10,  10, -20, -20,  10,  10,   5,
      0,   0,   0,   0,   0,   0,   0,   0,
};

constexpr PieceSquares knight{
    -50, -40, -30, -30, -30, -30, -40, -50,
    -40, -20,   0,   0,   0,   0, -20, -40,
    -30,   0,  10,  15,  15,  10,   0, -30,
    -30,   5,  15,  20,  20,  15,   5, -30,
    -30,   0,  15,  20,  20,  15,   0, -30,
    -30,   5,  10,  15,  15,  10,   5, -30,
    -40, -20,   0,   5,   5,   0, -20, -40,
    -50, -40, -30, -30, -30, -30, -40, -50,
};

constexpr PieceSquares bishop{
    -20, -10, -10, -10, -10, -10, -10, -20,
    -10,   0,   0,   0,   0,   0,   0, -10,
    -10,   0,   5,  10,  10,   5,   0, -10,
    -10,   5,   5,  10,  10,   5,   5, -10,
    -10,   0,  10,  10,  10,  10,   0, -10,
    -10,  10,  10,  10,  10,  10,  10, -10,
    -10,   5,   0,   0,   0,   0,   5, -10,
    -20, -10, -10, -10, -10, -10, -10, -20,
};

constexpr PieceSquares rook{
      0,   0,   0,   0,   0,   0,   0,   0,
      5,  10,  10,  10,  10,  10,  10,   5,
     -5,   0,   0,   0,   0,   0,   0,  -5,
     -5,   0,   0,   0,   0,   0,   0,  -5,
     -5,   0,   0,   0,   0,   0,   0,  -5,
     -5,   0,   0,   0,   0,   0,   0,  -5,
     -5,   0,   0,   0,   0,   0,   0,  -5,
      0,   0,   0,   5,   5,   0,   0,   0,
};

constexpr PieceSquares queen{
    -20, -10, -10,  -5,  -5, -10, -10, -20,
    -10,   0,   0,   0,   0,   0,   0, -10,
    -10,   0,   5,   5,   5,   5,   0, -10,
     -5,   0,   5,   5,   5,   5,   0,  -5,
      0,   0,   5,   5,   5,   5,   0,  -5,
    -10,   5,   5,   5,   5,   5,   0, -10,
    -10,   0,   5,   0,   0,   0,   0, -10,
    -20, -10, -10,  -5,  -5, -10, -10, -20,
};

constexpr PieceSquares king{
    -30, -40, -40, -50, -50, -40, -40, -30,
    -30, -40, -40, -50, -50, -40, -40, -30,
    -30, -40, -40, -50, -50, -40, -40, -30,
    -30, -40, -40, -50, -50, -40, -40, -30,
    -20, -30, -30, -40, -40, -30, -30, -20,
    -10, -20, -20, -20, -20, -20, -20, -10,
     20,  20,   0,   0,   0,   0,  20,  20,
     20,  30,  10,   0,   0,  10,  30,  20,
};

constexpr PieceSquares endgame_pawn{
      0,   0,   0,   0,   0,   0,   0,   0,
     90,  90,  90,  90,  90,  90,  90,  90,
     55,  55,  55,  55,  55,  55,  55,  55,
     30,  30,  30,  30,  30,  30,  30,  30,
     15,  15,  15,  15,  15,  15,  15,  15,
      5,   5,   5,   5,   5,   5,   5,   5,
      0,   0,   0,   0,   0,   0,   0,   0,
      0,   0,   0,   0,   0,   0,   0,   0,
};

constexpr PieceSquares endgame_king{
    -50, -40, -30, -20, -20, -30, -40, -50,
    -30, -20, -10,   0,   0, -10, -20, -30,
    -30, -10,  20,  30,  30,  20, -10, -30,
    -30, -10,  30,  40,  40,  30, -10, -30,
    -30, -10,  30,  40,  40,  30, -10, -30,
    -30, -10,  20,  30,  30,  20, -10, -30,
    -30, -30,   0,   0,   0,   0, -30, -30,
    -50, -30, -30, -30, -30, -30, -30, -50,
};

constexpr std::array<PieceSquares, 7> middlegame{
    PieceSquares{}, pawn, knight, bishop, rook, queen, king
};
constexpr std::array<PieceSquares, 7> endgame{
    PieceSquares{}, endgame_pawn, knight, bishop, rook, queen, endgame_king
};

struct Terms {
    int middlegame;
    int endgame;
};

constexpr auto build_terms() {
    std::array<std::array<std::array<Terms, 64>, 7>, 2> table{};
    for (int piece = PAWN; piece <= KING; ++piece) {
        for (int square = 0; square < 64; ++square) {
            // Flip White vertically to index a printed table. Store Black's
            // terms negative so the accumulated score is White minus Black.
            const int white_square = square ^ 56;
            table[WHITE][piece][square] = {
                middlegame_value[piece] + middlegame[piece][white_square],
                endgame_value[piece] + endgame[piece][white_square],
            };
            table[BLACK][piece][square] = {
                -(middlegame_value[piece] + middlegame[piece][square]),
                -(endgame_value[piece] + endgame[piece][square]),
            };
        }
    }
    return table;
}

constexpr auto terms = build_terms();

} // namespace

int evaluate(const Board& board) {
    int mg = 0;
    int eg = 0;
    int phase = 0;
    for (int piece = PAWN; piece <= KING; ++piece) {
        const Bits pieces = board.pieces[piece];
        phase += phase_weight[piece] * __builtin_popcountll(pieces);
        for (bool color : {WHITE, BLACK}) {
            Bits remaining = pieces & board.occupied[color];
            while (remaining) {
                const int square = __builtin_ctzll(remaining);
                remaining &= remaining - 1;
                const Terms& values = terms[color][piece][square];
                mg += values.middlegame;
                eg += values.endgame;
            }
        }
    }
    phase = std::min(phase, max_phase);
    const int blend = mg * phase + eg * (max_phase - phase);
    const int score = board.turn == WHITE ? blend : -blend;
    // Python // rounds toward negative infinity, including negative scores.
    return score / max_phase - (score % max_phase < 0);
}

} // namespace core
