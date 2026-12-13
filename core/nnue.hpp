#pragma once

// Neural evaluation for the compiled core, with an incrementally updated first layer.
//
// Self-contained: it depends on board.hpp only, and nothing here is called by the
// search yet. The network is the one in chessbot/nn (feature contract and forward pass
// of network version 1); weights come from the flat file written by
// scripts/export_net_for_core.py and are read once, by Network::load.
//
// Arithmetic. The first layer is kept in 64-bit fixed point (weights rounded to a
// multiple of 2^-40, an error of at most 2^-41 per weight), so adding and removing a
// row is exact and associative: the incrementally updated accumulator is bit for bit
// the one a full refresh gives, whatever the path, and an undo is exact. The forward
// pass then converts to double, clips to [0, 1] and sums the output layer in double in
// index order, with no fused multiply-add. NumPy sums in float32 (and its dot product
// in the order of the installed BLAS, which cannot be reproduced portably), so the two
// agree to float32 rounding, not bit for bit; tests/test_core_nnue.py and
// results/core-nnue-v1/ quantify that.
//
// No clock, no randomness, no file access after load.

#include <array>
#include <cstdint>
#include <memory>
#include <string>
#include <vector>

#include "board.hpp"

namespace core::nnue {

constexpr int MAX_HIDDEN = 256;
constexpr int FIXED_SHIFT = 40; // accumulator unit is 2^-40
constexpr int MAX_ACTIVE = 32;

// Maps a piece, seen from one view (the colour whose point of view it is), to an input
// of the first layer. Network version 1 is one implementation; the king-bucketed
// contract of #72 would be another (see kb_features.py there): its index depends on the
// view's own king square, and moving that king can change the bucket or the mirror
// line, which makes refresh_needed() true and forces a full refresh of that view.
class FeatureSet {
public:
    virtual ~FeatureSet() = default;
    virtual std::string name() const = 0; // the contract name stored in the weights header
    virtual int count() const = 0;        // number of inputs of the first layer
    virtual bool depends_on_king() const = 0;
    // Input of a piece of type `piece` and colour `colour` on `square`, for the view of
    // colour `view`. `own_king` is the square of the view's own king and is ignored
    // unless depends_on_king().
    virtual int index(bool view, int piece, bool colour, int square, int own_king) const = 0;
    // Does moving the view's own king from `from` to `to` change the meaning of every
    // input of that view? Never true for a set that does not depend on the king.
    virtual bool refresh_needed(bool view, int from, int to) const = 0;
};

// Contract "psq768-v1": chessbot/nn/features.py, 768 inputs, no king dependence.
// Returns null for an unknown contract name.
std::unique_ptr<FeatureSet> make_feature_set(const std::string& name);

// One first-layer sum per colour (not per side to move: the mover alternates).
struct Accumulator {
    std::array<std::array<std::int64_t, MAX_HIDDEN>, 2> view{}; // indexed by colour
    bool turn = WHITE;                                          // side to move
};

class Network {
public:
    // Throws std::runtime_error on a missing, truncated or corrupt file, a wrong
    // checksum, an unknown contract, inconsistent sizes or non-finite weights.
    static Network load(const std::string& path);
    static Network parse(const std::vector<unsigned char>& bytes);

    const FeatureSet& features() const { return *feature_set_; }
    int hidden() const { return hidden_; }
    const std::string& contract() const { return contract_; }

    // Full recomputation of one view's sums from the board (bias plus one row per piece).
    void refresh_view(const Board& board, bool view, std::int64_t* out) const;
    // Output layer on top of an accumulator; centipawns for the side to move.
    double evaluate_float(const Accumulator& acc) const;

    const std::int64_t* row(int feature) const { return &first_weight_[std::size_t(feature) * hidden_]; }
    const std::int64_t* bias() const { return first_bias_.data(); }

private:
    Network() = default;
    std::unique_ptr<FeatureSet> feature_set_;
    std::string contract_;
    int hidden_ = 0;
    std::vector<std::int64_t> first_weight_; // features x hidden, fixed point
    std::vector<std::int64_t> first_bias_;
    std::vector<double> out_weight_;         // 2 x hidden: side to move first
    double out_bias_ = 0;
};

// Rounded centipawns, ties to even like Python's round().
int round_centipawns(double value);

// A stack of accumulator states along one line of play.
//   refresh(board)       start (or restart) from a position: depth 0
//   push(after, changes) the board after one move and the piece changes
//                        Board::after(move, &changes) reported for it
//   pop()                exact undo of the last push
class Evaluator {
public:
    explicit Evaluator(const Network& network);

    void refresh(const Board& board);
    void push(const Board& after, const PieceChanges& changes);
    void pop() { --depth_; }
    int depth() const { return depth_; }

    const Accumulator& accumulator() const { return stack_[depth_]; }
    double evaluate_float() const { return network_.evaluate_float(accumulator()); }
    int evaluate() const { return round_centipawns(evaluate_float()); }

private:
    const Network& network_;
    std::vector<Accumulator> stack_;
    int depth_ = 0;
};

// Equal sums for both colours and the same side to move.
bool same_state(const Accumulator& a, const Accumulator& b, int hidden);

} // namespace core::nnue
