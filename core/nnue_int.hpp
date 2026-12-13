#pragma once

// The integer network: the second kind of network file beside the exact one (nnue.hpp).
//
// Everything below is integer arithmetic. No floating-point number is read, computed or
// converted anywhere between the file and the value the search sees, so the value is the
// same on every platform, under every compiler flag, and for the scalar and the vector
// code. The exact network of nnue.hpp is untouched and stays the reference for the float
// network; this one is a *different function* (the float weights are quantised once, by
// scripts/export_net_for_core.py) and its value is *defined by the arithmetic written here*.
// chessbot/nn/core_reference.py implements the same definition in NumPy from this text.
//
// File ("CBNI", little endian; the first four bytes select this kind, "CBNN" is the exact one):
//    0  "CBNI"          4  u32 format version (1)
//    8  contract name, 16 bytes, NUL padded ("psq768-v1": the inputs of nnue.hpp's FeatureSet)
//   24  u32 inputs, u32 hidden (64, 128 or 256), u32 FT_SHIFT (must be 7), u32 OUT_SHIFT (must be 12)
//   40  i16 ft_weight[inputs][hidden], i16 ft_bias[hidden], i16 out_weight[2*hidden], i32 out_bias
//  end  u64 FNV-1a (64 bit) of every byte before it
//
// Scales (all powers of two):
//   QA = 2^FT_SHIFT = 128    a first-layer value v stands for the real number v / QA
//   QB = 2^OUT_SHIFT = 4096  an output weight w2 stands for the real number w2 / QB
//   out_bias stands for out_bias / (QA * QB) = out_bias / 2^19
//
// Definition of the value of a position (the "integer forward pass"):
//  1. Inputs: for each colour view c (White, Black) the active inputs are the ones the feature
//     contract gives for every piece on the board (nnue.hpp FeatureSet; psq768-v1 is
//     chessbot/nn/features.py), at most one per occupied square, so at most MAX_ACTIVE = 64.
//  2. First layer: acc_c[j] = ft_bias[j] + sum over the active inputs i of ft_weight[i][j],
//     an int16. The sum is exact in integers; any order, any path of pushes and pops, lazy or
//     eager, and a full refresh give the same value. (The piece changes of one move are applied
//     as "- captured, - mover, + mover or promoted": every row to subtract first, then every row
//     to add, in all the kernels, so that each partial sum is a sum over a set of at most 64
//     inputs; see the overflow argument.)
//  3. Activation: a_k = min(max(acc[j], 0), QA), k = 0 .. 2*hidden-1; the side to move's view
//     first (k < hidden), then the other view.
//  4. Output layer: S = out_bias + sum_k a_k * out_weight[k], in integers (int64 for the sum
//     of the two int32 halves and the bias; the products and each half fit int32).
//  5. Scale: the real value is 400 * S / (QA * QB) = 25 * S / 2^15 centipawns. The integer
//     result is that rounded to nearest, ties towards +infinity:
//         cp = floor((25 * S + 2^14) / 2^15)        (mathematical floor, also for negative S)
//  What the search sees is cp clamped to +-max_static_score (search.hpp); the adapter does it.
//
// Overflow argument (holds for ANY file the loader and the exporter accept; both refuse the rest):
//  * First layer. The loader refuses a file unless, for every hidden unit j, the sum of the
//    MAX_ACTIVE = 64 largest positive entries max(w, 0) of column j plus ft_bias[j] is <= 32767,
//    and ft_bias[j] minus the sum of the 64 largest max(-w, 0) of the column is >= -32768. Every
//    sum the code forms (a full sum, or a partial sum over any subset of at most 64 distinct
//    inputs, which is what an incremental update passes through) lies between those two
//    numbers, so int16 never overflows, for every board a FEN can describe (64 squares).
//  * Activation: a_k is in [0, 128].
//  * Output layer: the loader refuses unless QA * sum|out_weight[k]| <= 2^31 - 1 (with at most 512
//    weights of magnitude at most 32767 that holds for every file the exporter writes; the check
//    stops a hand-made file of -32768s), so every partial sum of products, in any lane order, is
//    within int32; out_bias is an int32. S is then
//    below 2^31 + 2^31 in magnitude and 25 * S + 2^14 is below 2^37: int64 holds it.
//  * cp is below 25 * 2^32 / 2^15 + 1 < 2^22 in magnitude: int holds it. No fused or
//    floating-point operation exists anywhere, so there is no rounding to depend on.
//
// No clock, no randomness, no file access after load. Vector code (NEON on arm64, chosen at
// compile time; define CORE_NNUE_NO_NEON to force the portable code) gives the same integers as
// the portable code: that is what the tests compare. CORE_NNUE_EAGER (a build flag for
// measurement, not for play) applies every piece change at push instead of at the first
// evaluation; it changes no value.

#include <array>
#include <cstdint>
#include <memory>
#include <string>
#include <vector>

#include "board.hpp"
#include "nnue.hpp"
#include "search.hpp"

namespace core::nnue_int {

constexpr int FT_SHIFT = 7;
constexpr int OUT_SHIFT = 12;
constexpr int QA = 1 << FT_SHIFT;
constexpr int MAX_HIDDEN = nnue::MAX_HIDDEN;
constexpr int MAX_ACTIVE = 64;
constexpr int FINAL_SHIFT = FT_SHIFT + OUT_SHIFT - 4; // 400 / 2^19 = 25 / 2^15
constexpr std::int64_t FINAL_MUL = 25;

#if defined(__ARM_NEON) && !defined(CORE_NNUE_NO_NEON)
#define CORE_NNUE_NEON 1
#endif

// Rounded centipawns from the integer sum S (step 5 of the definition).
int centipawns(std::int64_t sum);

// The kernels, scalar always, vector where compiled in; both give the same integers.
namespace kernel {
// out[j] = in[j] + sum over add rows - sum over sub rows, for j < n (n a multiple of 64).
void update_scalar(std::int16_t* out, const std::int16_t* in, const std::int16_t* const* add, int adds,
                   const std::int16_t* const* sub, int subs, int n);
// sum over k < n of min(max(a[k], 0), QA) * w[k]
std::int32_t dot_scalar(const std::int16_t* a, const std::int16_t* w, int n);
#ifdef CORE_NNUE_NEON
void update_neon(std::int16_t* out, const std::int16_t* in, const std::int16_t* const* add, int adds,
                 const std::int16_t* const* sub, int subs, int n);
std::int32_t dot_neon(const std::int16_t* a, const std::int16_t* w, int n);
#endif
// What the engine uses.
void update(std::int16_t* out, const std::int16_t* in, const std::int16_t* const* add, int adds,
            const std::int16_t* const* sub, int subs, int n);
std::int32_t dot(const std::int16_t* a, const std::int16_t* w, int n);
} // namespace kernel

// One first-layer sum per colour (not per side to move: the mover alternates).
struct Accumulator {
    alignas(16) std::array<std::array<std::int16_t, MAX_HIDDEN>, 2> view{}; // indexed by colour
    bool turn = WHITE;                                                     // side to move
};

class Network {
public:
    // Throws std::runtime_error on a missing, truncated or corrupt file, a wrong checksum, an
    // unknown contract, inconsistent sizes, a scale other than FT_SHIFT / OUT_SHIFT, or weights
    // that break the overflow bounds above. `features` replaces the contract's feature set
    // (tests use it to exercise a king-dependent set; it must have the file's input count).
    static Network load(const std::string& path);
    static Network parse(const std::vector<unsigned char>& bytes,
                         std::unique_ptr<nnue::FeatureSet> features = nullptr);

    const nnue::FeatureSet& features() const { return *feature_set_; }
    bool psq768() const { return psq768_; }
    int hidden() const { return hidden_; }
    const std::int16_t* row(int feature) const { return &first_weight_[std::size_t(feature) * hidden_]; }
    const std::int16_t* bias() const { return first_bias_.data(); }
    const std::int16_t* out_weight() const { return out_weight_.data(); }
    std::int32_t out_bias() const { return out_bias_; }

    // Full recomputation of one view's sums from the board (bias plus one row per piece).
    void refresh_view(const Board& board, bool view, std::int16_t* out) const;
    // Steps 3 to 5 on top of an accumulator: centipawns for the side to move (not clamped).
    int evaluate(const Accumulator& acc) const;
    // Step 4 alone, the integer S (before the final scale); `portable` selects the scalar kernels.
    std::int64_t output_sum(const Accumulator& acc, bool portable = false) const;

private:
    Network() = default;
    std::unique_ptr<nnue::FeatureSet> feature_set_;
    bool psq768_ = false;
    int hidden_ = 0;
    std::vector<std::int16_t> first_weight_, first_bias_, out_weight_;
    std::int32_t out_bias_ = 0;
};

// A stack of accumulator states along one line of play, updated lazily: push records the
// piece changes and does no arithmetic; the first evaluation at a depth (or below it) applies
// the pending changes of every ply from the nearest computed ancestor. pop is exact undo.
//   refresh(board)       start (or restart) from a position: depth 0
//   push(after, changes) the board after one move and the changes Board::after(move, &changes)
//                        reported; a null move is a push with an empty list and the other side
//   pop()                undo of the last push (throws std::logic_error at depth 0)
// A feature set that depends on the king (nnue.hpp: depends_on_king, refresh_needed) has the
// view that needs it refreshed from the board of that ply instead of updated; the stack then
// keeps the boards of the pending plies.
class AccumulatorStack {
public:
    explicit AccumulatorStack(const Network& network);

    void refresh(const Board& board);
    void push(const Board& after, const PieceChanges& changes);
    void pop();
    int depth() const { return depth_; }

    // Brings the current depth up to date and returns it.
    const Accumulator& accumulator();
    // The state at the current depth computed into `out` without touching the stack (debug builds).
    void peek(Accumulator& out) const;
    int evaluate() { return network_.evaluate(accumulator()); }

private:
    // What one move does to the first layer. For the built-in contract the rows to add and to subtract
    // are found at push (and prefetched); for any other feature set the change list is kept and the rows
    // are found when the pending move is applied, with the board of that ply when the set depends on the king.
    struct Entry {
        Accumulator acc;
        const std::int16_t* add[2][PieceChanges::MAX];
        const std::int16_t* sub[2][PieceChanges::MAX];
        int adds = 0, subs = 0;
        PieceChanges changes;
        bool computed = false;
    };
    void apply(Accumulator& next, const Accumulator& before, const Entry& entry, const Board* after) const;
    void materialise();

    const Network& network_;
    std::vector<Entry> stack_;
    std::vector<Board> boards_; // only for a feature set that depends on the king
    int depth_ = 0;
};

bool same_state(const Accumulator& a, const Accumulator& b, int hidden);

// Reads the first four bytes of a file: is it an integer network ("CBNI")?
bool is_integer_network_file(const std::string& path);

// The search's evaluator for an integer network file. Scores are clamped to +-max_static_score.
std::unique_ptr<Evaluator> load_evaluator(const std::string& path);
// The same for a parsed network (tests).
std::unique_ptr<Evaluator> make_evaluator(Network network);

#ifdef CORE_NNUE_COUNTERS
// Profile builds: counts of pushes, evaluations, accumulator slots computed, full refreshes.
struct Counters {
    std::uint64_t pushes = 0, evaluations = 0, slots_applied = 0, refreshes = 0;
};
Counters& counters();
#endif

} // namespace core::nnue_int
