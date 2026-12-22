#pragma once

// The "kb2" network: king-bucketed inputs (8 buckets x 768, left-right mirroring), 1,024 SCReLU units per
// view, no further layer, 8 output heads chosen by the piece count. docs/kb2-network.md is the contract
// (shape, integer arithmetic and file layout); chessbot/nn/kb2_reference.py is its integer oracle and
// chessbot/nn/kb_features.py (sections 1 and 2) defines inputs, buckets and incremental updates.
//
// Everything here is integer arithmetic, so the value is the same on every platform, for the portable
// kernels and for the vector ones (NEON where __ARM_NEON is defined, AVX2 chosen at run time on x86; define
// CORE_KB2_NO_SIMD to compile the portable code only). The value is only ever the contract's value.
//
// Incremental evaluation (State):
//  * one int16 accumulator per colour per ply; push records the row changes of the move (and prefetches
//    the rows), the first evaluation at a depth applies the pending plies from the nearest computed one, or
//    from the nearest refresh, for each view on its own; a ply that changes no piece (a null move) uses the
//    accumulator of the ply before it;
//  * the mover's view is refreshed when its own king changes bucket or mirror side. A refresh does not
//    start from the bias: an "accumulator cache" (the "Finny table") keeps, for each (view colour, bucket,
//    mirror side), the accumulator and the piece bitboards it was last built from, and a refresh applies
//    only the difference between those bitboards and the board. The cache is exact (the same integers as
//    a recomputation), so it changes no value, only the work.

#include <cstdint>
#include <memory>
#include <string>
#include <vector>

#include "board.hpp"
#include "search.hpp"

namespace core::nnue_kb2 {

constexpr int QA = 255;
constexpr int QB = 64;
constexpr int BUCKETS = 8;
constexpr int HIDDEN = 1024;
constexpr int HEADS = 8;
constexpr int PER_BUCKET = 768;
constexpr int INPUTS = BUCKETS * PER_BUCKET;
constexpr int WEIGHT_BOUND_FIRST = 505; // |W1q|, |b1q|
constexpr int WEIGHT_BOUND_OUT = 127;   // |OWq|

// Steps 4 and 5 of the contract: y = floor(S / QA) + out_bias, cp = floor((400 y + 8160) / 16320).
int centipawns(std::int64_t sum, std::int32_t out_bias);
// Output head for a position with `pieces` pieces, kings included.
inline int head_for(int pieces) { return pieces < 6 ? 0 : (pieces - 2) / 4 > 7 ? 7 : (pieces - 2) / 4; }
// Bucket of an own king at view square `king_view_square`, and its mirror mask (7 or 0).
int king_bucket(int king_view_square);
inline int king_mirror(int king_view_square) { return (king_view_square & 7) >= 4 ? 7 : 0; }
// Input index (kb_features.py): piece type PAWN..KING, its colour and absolute square, seen from `view`.
inline int input_index(bool view, int piece, bool colour, int square, int bucket, int mask) {
    const int base = (colour == view ? 0 : 384) + (piece - 1) * 64 + (view == WHITE ? square : square ^ 56);
    return bucket * PER_BUCKET + (base ^ mask);
}

// The kernels: portable always, vector where compiled in / available; all give the same integers.
namespace kernel {
// out[j] = in[j] + sum over add rows - sum over sub rows, for j < n (n a multiple of 128; wraps like int16).
void update_scalar(std::int16_t* out, const std::int16_t* in, const std::int16_t* const* add, int adds,
                   const std::int16_t* const* sub, int subs, int n);
// sum over j < n of min(max(a[j], 0), QA)^2 * w[j] (n a multiple of 16; |w| <= 127).
std::int64_t dot_scalar(const std::int16_t* a, const std::int16_t* w, int n);
bool vector_available();
const char* vector_name(); // "neon", "avx2" or "none"
// The vector kernels; callable only when vector_available().
void update_vector(std::int16_t* out, const std::int16_t* in, const std::int16_t* const* add, int adds,
                   const std::int16_t* const* sub, int subs, int n);
std::int64_t dot_vector(const std::int16_t* a, const std::int16_t* w, int n);
// What the engine uses (vector when available unless `portable`).
void update(std::int16_t* out, const std::int16_t* in, const std::int16_t* const* add, int adds,
            const std::int16_t* const* sub, int subs, int n);
std::int64_t dot(const std::int16_t* a, const std::int16_t* w, int n);
// Two plies in one pass: mid = in + first change, out = mid + second change.
struct Rows {
    const std::int16_t* const* add;
    int adds;
    const std::int16_t* const* sub;
    int subs;
};
void update_two(std::int16_t* mid, std::int16_t* out, const std::int16_t* in, const Rows& first, const Rows& second, int n);
// acc += change, and a copy of the result in `out`, in one pass.
void update_copy(std::int16_t* acc, std::int16_t* out, const Rows& change, int n);
// dot() with the weights as bytes (n a multiple of 64). Callable only when byte_dot_available(): Arm with FEAT_I8MM.
bool byte_dot_available();
std::int64_t dot_bytes(const std::int16_t* a, const std::int8_t* w, int n);
} // namespace kernel

struct FreeDeleter {
    void operator()(void* p) const;
};
using Int16Array = std::unique_ptr<std::int16_t[], FreeDeleter>;

class Network {
public:
    // Throws std::runtime_error with a clear message on a missing or truncated file, wrong magic, version
    // or shape, a size that does not match, a checksum mismatch, or a weight outside the contract's bounds.
    static Network load(const std::string& path);
    static Network parse(const unsigned char* data, std::size_t size);

    const std::int16_t* row(int input) const { return w1_.get() + std::size_t(input) * HIDDEN; }
    const std::int16_t* bias() const { return b1_.get(); }
    const std::int16_t* out_weight(int head) const { return ow_.get() + std::size_t(head) * 2 * HIDDEN; }
    std::int32_t out_bias(int head) const { return ob_[head]; }

    // Full recomputation of one view from the board (bias plus one row per piece), no cache.
    void refresh_view(const Board& board, bool view, std::int16_t* out) const;
    // The integer S and the centipawns (unclamped) from two accumulators; `portable` forces scalar kernels.
    std::int64_t output_sum(const std::int16_t* us, const std::int16_t* them, int head, bool portable = false) const;

private:
    Network() = default;
    Int16Array w1_, b1_, ow_;
    std::vector<std::int8_t> ow8_; // the output weights as bytes (they fit: |w| <= 127), for dot_bytes
    std::int32_t ob_[HEADS] = {};
};

struct Accumulator {
    alignas(64) std::int16_t view[2][HIDDEN]; // indexed by colour
    bool turn = WHITE;
};

class State final : public EvalState {
public:
    State(const Network& network, const Board& root);
    void push(const Board& after, const PieceChanges& changes) override;
    void pop() override;
    int evaluate(const Board& board) override; // clamped to +-max_static_score
    int depth() const override { return depth_; }
    bool consistent(const Board& board) const override;
    // The current depth's accumulator, brought up to date (tests).
    const Accumulator& accumulator();
    // Number of cache refreshes performed (tests, profiling).
    std::uint64_t refreshes() const { return refreshes_; }

private:
    struct ViewDelta {
        bool refresh = false;
        int adds = 0, subs = 0;
        const std::int16_t* add[2] = {};
        const std::int16_t* sub[2] = {};
    };
    struct Entry {
        Accumulator acc;
        ViewDelta delta[2];
        Board board; // kept only when a view of this ply is refreshed
        bool computed[2] = {false, false};
        int at[2] = {0, 0}; // once computed: the stack index that holds the view's accumulator
    };
    struct CacheEntry {
        alignas(64) std::int16_t acc[HIDDEN];
        Bits pieces[2][7];
    };
    void refresh_cached(const Board& board, bool view, std::int16_t* out) const;
    void materialise(bool view);
    const std::int16_t* view_accumulator(bool view) const { return stack_[stack_[depth_].at[view]].acc.view[view]; }

    const Network& network_;
    std::vector<Entry> stack_;
    int depth_ = 0;
    mutable std::vector<CacheEntry> cache_; // [view][bucket][mirror]
    mutable std::uint64_t refreshes_ = 0;
};

bool is_kb2_network_file(const std::string& path);
std::unique_ptr<Evaluator> load_evaluator(const std::string& path);
std::unique_ptr<Evaluator> make_evaluator(Network network);

} // namespace core::nnue_kb2
