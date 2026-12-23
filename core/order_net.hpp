#pragma once

// A small network that helps order quiet moves near the root (the OrderFile option, off by default). It never
// changes a score or which moves are legal: it only adds to the ordering score of the quiet moves at plies 0 to 2
// that have no other claim (not the table move, a killer, the counter move or a threat escape).
//
// Input: 768 piece-square features seen from the side to move (own pieces first, ranks flipped for Black).
// One layer of 32 ReLU units, then one output per from-square and one per to-square; a move's value is the sum of its
// two. The file is raw little-endian float32, in this order: e[768][32], b[32], w[128][32], bias[128].
// The arithmetic is plain float addition and multiplication in a fixed order, and the build forbids contracting them
// (-ffp-contract=off), so a position gives the same values on every machine.

#include <algorithm>
#include <array>
#include <cmath>
#include <fstream>
#include <memory>
#include <stdexcept>
#include <string>

#include "board.hpp"

namespace core {

class OrderNet {
public:
    static constexpr int hidden = 32;
    static constexpr int last_ply = 2;
    using Hidden = std::array<float, hidden>;

    static std::unique_ptr<OrderNet> load(const std::string& path) {
        static_assert(sizeof(Weights) == 115'328, "the file is the weights, without padding");
        std::unique_ptr<OrderNet> net(new OrderNet);
        std::ifstream file(path, std::ios::binary);
        char extra = 0;
        if (!file.read(reinterpret_cast<char*>(&net->weights_), sizeof(Weights)) || file.read(&extra, 1)) {
            throw std::invalid_argument("OrderFile cannot be read or is not 115328 bytes long");
        }
        const float* values = reinterpret_cast<const float*>(&net->weights_);
        for (std::size_t i = 0; i < sizeof(Weights) / sizeof(float); ++i) {
            if (!(std::abs(values[i]) < 1e6f)) throw std::invalid_argument("OrderFile holds a value out of range");
        }
        return net;
    }

    Hidden encode(const Board& board) const {
        Hidden h = weights_.b;
        const int flip = board.turn ? 0 : 56;
        for (int piece = PAWN; piece <= KING; ++piece) {
            for (Bits squares = board.pieces[piece]; squares; squares &= squares - 1) {
                const int square = __builtin_ctzll(squares);
                const bool own = (board.occupied[board.turn] & bit(square)) != 0;
                const auto& row = weights_.e[(own ? 0 : 384) + (piece - 1) * 64 + (square ^ flip)];
                for (int j = 0; j < hidden; ++j) h[j] += row[j];
            }
        }
        for (float& value : h) value = std::max(0.0f, value);
        return h;
    }

    // What to add to the ordering score of a quiet move of `board` (whose encoding is `h`).
    int bonus(const Board& board, Move move, const Hidden& h) const {
        const int flip = board.turn ? 0 : 56;
        const int from = move.from ^ flip, to = 64 + (move.to ^ flip);
        float value = weights_.bias[from] + weights_.bias[to];
        for (int j = 0; j < hidden; ++j) value += h[j] * (weights_.w[from][j] + weights_.w[to][j]);
        return static_cast<int>(64.0f * std::clamp(value, -32.0f, 32.0f));
    }

private:
    struct Weights {
        std::array<Hidden, 768> e;
        Hidden b;
        std::array<Hidden, 128> w;
        std::array<float, 128> bias;
    } weights_;
    OrderNet() = default;
};

} // namespace core
