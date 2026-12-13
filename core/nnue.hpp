#pragma once

// Neural evaluation for the compiled core, with an incrementally updated first layer.
//
// Self-contained: it depends on board.hpp only. The search reaches it through the
// evaluator seam of search.hpp; the adapter that does so is in main.cpp (the weights are
// read when the EvalFile option is set, never during a search). The network is the one in chessbot/nn (feature contract and forward pass
// of network version 1); weights come from the flat file written by
// scripts/export_net_for_core.py and are read once, by Network::load.
//
// Arithmetic (the definition of the value; a reference can be written from this alone).
//  Weights: each float32 first-layer weight and bias w is stored as the int64
//    F(w) = llrint(w * 2^40). The scaling is exact; llrint rounds to nearest, ties to
//    even (default rounding mode). Quantisation error is at most 2^-41 per value. The
//    exporter and loader refuse |w| > 64, so every sum stays below 2^53 units and is
//    exact in int64 and exactly convertible to double.
//  First layer: for each colour view c (White, Black), acc_c[j] = F(bias[j]) + the sum
//    over the pieces on the board of F(W[index(c, piece)][j]), in int64. Integer sums
//    are exact and associative, so any order, any path of pushes and pops, and a full
//    refresh give identical values. Inputs: see FeatureSet (psq768-v1 is
//    chessbot/nn/features.py).
//  Output layer, k = 0 .. 2*hidden-1, the side to move's view first (k < hidden), then
//    the other view (acc_{!turn}[k - hidden]):
//      x_k = clip(double(acc[j]) * 2^-40, 0, 1)        (exact; clip is min/max)
//      p_k = x_k * double(w2_k)                         (double multiply)
//      s   = (((0 + p_0) + p_1) + ... + p_{2*hidden-1}) (double, strictly in order)
//      cp  = 400 * (s + double(b2))                     (bias added after the sum,
//                                                        before the scale)
//    The integer result is cp rounded to nearest, ties to even (std::nearbyint in the
//    default mode), after clamping cp to [-2^30, 2^30]. The file loader refuses
//    weights with 400 * (sum|w2_k| + |b2|) > 2^30, a bound on |cp| (the clip keeps
//    every x_k in [0, 1]) that keeps the conversion to int far from overflow; the
//    clamp keeps it defined regardless.
//  No fused multiply-add may be used anywhere above: it would change the products and
//    sums. The #pragma in nnue.cpp is only a hint (it has no effect under
//    -ffp-contract=fast); the build MUST pass -ffp-contract=off. core/build.sh and
//    core/tools/build_nnue_check.sh both do.
//  What the search sees is this value clamped to +-max_static_score (search.hpp), so a
//    network can never report a mate; the clamp is applied by the adapter, not here.
//  Against chessbot/nn/infer.py (float32 sums, BLAS dot) the value agrees to float32
//    rounding only; tests/test_core_nnue.py and results/core-nnue-v1/ quantify that.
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

// A stack of accumulator states along one line of play. (Named AccumulatorStack so it
// cannot be confused with core::Evaluator, the search's evaluator seam in search.hpp.)
//   refresh(board)       start (or restart) from a position: depth 0
//   push(after, changes) the board after one move and the piece changes
//                        Board::after(move, &changes) reported for it; a null move
//                        (pass) is a push of the board with the other side to move
//                        and an empty list
//   pop()                exact undo of the last push
class AccumulatorStack {
public:
    explicit AccumulatorStack(const Network& network);

    void refresh(const Board& board);
    void push(const Board& after, const PieceChanges& changes);
    void pop(); // throws std::logic_error at depth 0
    int depth() const { return depth_; }

    const Accumulator& accumulator() const { return stack_[depth_]; }
    double evaluate_float() const { return network_.evaluate_float(accumulator()); }
    int evaluate() const { return round_centipawns(evaluate_float()); }

private:
    const Network& network_;
    std::vector<Accumulator> stack_;
    int depth_ = 0;
};

// The old name of AccumulatorStack, kept only because core/tools/nnue_check.cpp (outside
// the scope of the wiring issue) still spells it. Do not use it in new code.
using Evaluator = AccumulatorStack;

// Equal sums for both colours and the same side to move.
bool same_state(const Accumulator& a, const Accumulator& b, int hidden);

} // namespace core::nnue
