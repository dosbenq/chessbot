#include "nnue_int.hpp"

#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <functional>
#include <iterator>
#include <stdexcept>

#ifdef CORE_NNUE_NEON
#include <arm_neon.h>
#endif

namespace core::nnue_int {
namespace {

// File layout: see nnue_int.hpp.
constexpr std::size_t HEADER = 40;
constexpr int PIECE_CHANGES_MAX = PieceChanges::MAX;

[[noreturn]] void fail(const std::string& what) { throw std::runtime_error("integer network file: " + what); }

std::uint32_t read_u32(const unsigned char* p) {
    return std::uint32_t(p[0]) | std::uint32_t(p[1]) << 8 | std::uint32_t(p[2]) << 16 | std::uint32_t(p[3]) << 24;
}

std::int16_t read_i16(const unsigned char* p) {
    return std::int16_t(std::uint16_t(p[0]) | std::uint16_t(p[1]) << 8);
}

std::uint64_t fnv1a(const unsigned char* data, std::size_t size) {
    std::uint64_t hash = 0xcbf29ce484222325ULL;
    for (std::size_t i = 0; i < size; ++i) hash = (hash ^ data[i]) * 0x100000001b3ULL;
    return hash;
}

int highest_square(Bits bits) { return 63 - __builtin_clzll(bits); }

// Contract "psq768-v1" (nnue.hpp, Psq768::index), written out for the hot path.
inline int psq768_index(bool view, int piece, bool colour, int square) {
    return (colour == view ? 0 : 384) + (piece - PAWN) * 64 + (view == WHITE ? square : square ^ 56);
}

#ifdef CORE_NNUE_COUNTERS
struct CounterReport {
    ~CounterReport() {
        const Counters& c = counters();
        std::fprintf(stderr, "nnue_int counters: pushes %llu evaluations %llu slots_applied %llu refreshes %llu\n",
                     static_cast<unsigned long long>(c.pushes), static_cast<unsigned long long>(c.evaluations),
                     static_cast<unsigned long long>(c.slots_applied), static_cast<unsigned long long>(c.refreshes));
    }
};
#endif

} // namespace

#ifdef CORE_NNUE_COUNTERS
Counters& counters() {
    static Counters instance;
    static CounterReport report;
    return instance;
}
#define COUNT(field) (++counters().field)
#else
#define COUNT(field) ((void)0)
#endif

int centipawns(std::int64_t sum) {
    // floor((25 * S + 2^14) / 2^15), the floor taken on the mathematical value. A right shift of a
    // negative number is not used: for n < 0, floor(n / 2^15) = -ceil(-n / 2^15).
    const std::int64_t n = FINAL_MUL * sum + (std::int64_t{1} << (FINAL_SHIFT - 1));
    const std::int64_t unit = std::int64_t{1} << FINAL_SHIFT;
    return int(n >= 0 ? n >> FINAL_SHIFT : -((-n + unit - 1) >> FINAL_SHIFT));
}

namespace kernel {

void update_scalar(std::int16_t* out, const std::int16_t* in, const std::int16_t* const* add, int adds,
                   const std::int16_t* const* sub, int subs, int n) {
    // Subtract first, then add (the header's argument: every partial sum is a sum over at most 64 inputs).
    // One pass per row so that a compiler can vectorise each loop; the int32 value of every sum is within
    // int16 for an accepted network (see the header), so narrowing back after each step loses nothing.
    for (int j = 0; j < n; ++j) out[j] = in[j];
    for (int s = 0; s < subs; ++s) {
        const std::int16_t* row = sub[s];
        for (int j = 0; j < n; ++j) out[j] = std::int16_t(out[j] - row[j]);
    }
    for (int a = 0; a < adds; ++a) {
        const std::int16_t* row = add[a];
        for (int j = 0; j < n; ++j) out[j] = std::int16_t(out[j] + row[j]);
    }
}

std::int32_t dot_scalar(const std::int16_t* a, const std::int16_t* w, int n) {
    std::int32_t sum = 0;
    for (int k = 0; k < n; ++k) {
        const std::int32_t x = a[k] < 0 ? 0 : (a[k] > QA ? QA : a[k]);
        sum += x * std::int32_t(w[k]);
    }
    return sum;
}

#ifdef CORE_NNUE_NEON
namespace {
// The same loop with the number of rows to add and to subtract known at compile time, so that it unrolls.
template <int A, int S>
inline void update_neon_shape(std::int16_t* out, const std::int16_t* in, const std::int16_t* const* add,
                              const std::int16_t* const* sub, int n) {
    for (int j = 0; j < n; j += 32) {
        int16x8_t v0 = vld1q_s16(in + j), v1 = vld1q_s16(in + j + 8), v2 = vld1q_s16(in + j + 16),
                  v3 = vld1q_s16(in + j + 24);
        for (int s = 0; s < S; ++s) {
            const std::int16_t* r = sub[s] + j;
            v0 = vsubq_s16(v0, vld1q_s16(r));
            v1 = vsubq_s16(v1, vld1q_s16(r + 8));
            v2 = vsubq_s16(v2, vld1q_s16(r + 16));
            v3 = vsubq_s16(v3, vld1q_s16(r + 24));
        }
        for (int a = 0; a < A; ++a) {
            const std::int16_t* r = add[a] + j;
            v0 = vaddq_s16(v0, vld1q_s16(r));
            v1 = vaddq_s16(v1, vld1q_s16(r + 8));
            v2 = vaddq_s16(v2, vld1q_s16(r + 16));
            v3 = vaddq_s16(v3, vld1q_s16(r + 24));
        }
        vst1q_s16(out + j, v0);
        vst1q_s16(out + j + 8, v1);
        vst1q_s16(out + j + 16, v2);
        vst1q_s16(out + j + 24, v3);
    }
}
} // namespace

void update_neon(std::int16_t* out, const std::int16_t* in, const std::int16_t* const* add, int adds,
                 const std::int16_t* const* sub, int subs, int n) {
    // The shapes of nearly every move: a quiet move or a promotion (1, 1), a capture or en passant
    // (1, 2), castling (2, 2), a pass (0, 0). Anything else takes the general loop below.
    if (adds == 1 && subs == 1) return update_neon_shape<1, 1>(out, in, add, sub, n);
    if (adds == 1 && subs == 2) return update_neon_shape<1, 2>(out, in, add, sub, n);
    if (adds == 2 && subs == 2) return update_neon_shape<2, 2>(out, in, add, sub, n);
    if (adds == 0 && subs == 0) return update_neon_shape<0, 0>(out, in, add, sub, n);
    for (int j = 0; j < n; j += 32) {
        int16x8_t v0 = vld1q_s16(in + j), v1 = vld1q_s16(in + j + 8), v2 = vld1q_s16(in + j + 16),
                  v3 = vld1q_s16(in + j + 24);
        for (int s = 0; s < subs; ++s) {
            const std::int16_t* r = sub[s] + j;
            v0 = vsubq_s16(v0, vld1q_s16(r));
            v1 = vsubq_s16(v1, vld1q_s16(r + 8));
            v2 = vsubq_s16(v2, vld1q_s16(r + 16));
            v3 = vsubq_s16(v3, vld1q_s16(r + 24));
        }
        for (int a = 0; a < adds; ++a) {
            const std::int16_t* r = add[a] + j;
            v0 = vaddq_s16(v0, vld1q_s16(r));
            v1 = vaddq_s16(v1, vld1q_s16(r + 8));
            v2 = vaddq_s16(v2, vld1q_s16(r + 16));
            v3 = vaddq_s16(v3, vld1q_s16(r + 24));
        }
        vst1q_s16(out + j, v0);
        vst1q_s16(out + j + 8, v1);
        vst1q_s16(out + j + 16, v2);
        vst1q_s16(out + j + 24, v3);
    }
}

std::int32_t dot_neon(const std::int16_t* a, const std::int16_t* w, int n) {
    const int16x8_t zero = vdupq_n_s16(0), top = vdupq_n_s16(QA);
    int32x4_t s0 = vdupq_n_s32(0), s1 = s0, s2 = s0, s3 = s0;
    for (int k = 0; k < n; k += 16) {
        const int16x8_t c0 = vminq_s16(vmaxq_s16(vld1q_s16(a + k), zero), top);
        const int16x8_t c1 = vminq_s16(vmaxq_s16(vld1q_s16(a + k + 8), zero), top);
        const int16x8_t w0 = vld1q_s16(w + k), w1 = vld1q_s16(w + k + 8);
        s0 = vmlal_s16(s0, vget_low_s16(c0), vget_low_s16(w0));
        s1 = vmlal_high_s16(s1, c0, w0);
        s2 = vmlal_s16(s2, vget_low_s16(c1), vget_low_s16(w1));
        s3 = vmlal_high_s16(s3, c1, w1);
    }
    return vaddvq_s32(vaddq_s32(vaddq_s32(s0, s1), vaddq_s32(s2, s3)));
}
#endif

void update(std::int16_t* out, const std::int16_t* in, const std::int16_t* const* add, int adds,
            const std::int16_t* const* sub, int subs, int n) {
#ifdef CORE_NNUE_NEON
    update_neon(out, in, add, adds, sub, subs, n);
#else
    update_scalar(out, in, add, adds, sub, subs, n);
#endif
}

std::int32_t dot(const std::int16_t* a, const std::int16_t* w, int n) {
#ifdef CORE_NNUE_NEON
    return dot_neon(a, w, n);
#else
    return dot_scalar(a, w, n);
#endif
}

} // namespace kernel

// ------------------------------------------------------------------ network

Network Network::load(const std::string& path) {
    std::ifstream in(path, std::ios::binary);
    if (!in) fail("cannot open " + path);
    std::vector<unsigned char> bytes((std::istreambuf_iterator<char>(in)), std::istreambuf_iterator<char>());
    return parse(bytes);
}

Network Network::parse(const std::vector<unsigned char>& bytes, std::unique_ptr<nnue::FeatureSet> features) {
    if (bytes.size() < HEADER + 8) fail("truncated");
    const unsigned char* p = bytes.data();
    if (std::memcmp(p, "CBNI", 4) != 0) fail("bad magic");
    if (read_u32(p + 4) != 1) fail("unsupported format version");
    const std::size_t body = bytes.size() - 8;
    std::uint64_t stored = 0;
    for (int i = 7; i >= 0; --i) stored = stored << 8 | p[body + i];
    if (stored != fnv1a(p, body)) fail("checksum mismatch");

    Network net;
    std::size_t name_length = 0;
    while (name_length < 16 && p[8 + name_length]) ++name_length;
    const std::string contract(reinterpret_cast<const char*>(p + 8), name_length);
    net.feature_set_ = nnue::make_feature_set(contract);
    if (!net.feature_set_) fail("unknown feature contract '" + contract + "'");
    net.psq768_ = contract == "psq768-v1";
    if (features) {
        net.feature_set_ = std::move(features);
        net.psq768_ = false;
    }
    const std::uint32_t inputs = read_u32(p + 24), hidden = read_u32(p + 28);
    if (inputs != std::uint32_t(net.feature_set_->count())) fail("input count does not match the contract");
    if (hidden != 64 && hidden != 128 && hidden != 256) fail("hidden size must be 64, 128 or 256");
    if (read_u32(p + 32) != FT_SHIFT || read_u32(p + 36) != OUT_SHIFT) fail("unsupported scales");
    net.hidden_ = int(hidden);
    const std::size_t shorts = std::size_t(inputs) * hidden + hidden + 2 * hidden;
    if (body != HEADER + 2 * shorts + 4) fail("size does not match the header");

    const unsigned char* cursor = p + HEADER;
    auto read_block = [&cursor](std::vector<std::int16_t>& dest, std::size_t count) {
        dest.resize(count);
        for (std::int16_t& v : dest) {
            v = read_i16(cursor);
            cursor += 2;
        }
    };
    read_block(net.first_weight_, std::size_t(inputs) * hidden);
    read_block(net.first_bias_, hidden);
    read_block(net.out_weight_, 2 * std::size_t(hidden));
    net.out_bias_ = std::int32_t(read_u32(cursor));

    // The overflow bounds of the header: refuse a file that could make a sum leave its type.
    std::vector<std::int32_t> positive(inputs), negative(inputs);
    for (std::uint32_t j = 0; j < hidden; ++j) {
        for (std::uint32_t i = 0; i < inputs; ++i) {
            const std::int32_t w = net.first_weight_[std::size_t(i) * hidden + j];
            positive[i] = w > 0 ? w : 0;
            negative[i] = w < 0 ? -w : 0;
        }
        std::int64_t high = net.first_bias_[j], low = net.first_bias_[j];
        const std::size_t top = std::min<std::size_t>(MAX_ACTIVE, inputs);
        std::nth_element(positive.begin(), positive.begin() + (top - 1), positive.end(), std::greater<>());
        std::nth_element(negative.begin(), negative.begin() + (top - 1), negative.end(), std::greater<>());
        for (std::size_t i = 0; i < top; ++i) {
            high += positive[i];
            low -= negative[i];
        }
        if (high > 32767 || low < -32768) fail("first-layer sums can overflow int16 (hidden unit " + std::to_string(j) + ")");
    }
    std::int64_t magnitude = 0;
    for (const std::int16_t w : net.out_weight_) magnitude += w < 0 ? -std::int64_t(w) : w;
    if (magnitude * QA > 2147483647LL) fail("output layer too large: QA * sum|w| exceeds 2^31 - 1");
    return net;
}

void Network::refresh_view(const Board& board, bool view, std::int16_t* out) const {
    std::memcpy(out, first_bias_.data(), sizeof(std::int16_t) * hidden_);
    const Bits kings = board.pieces[KING] & board.occupied[view];
    const int own_king = kings ? highest_square(kings) : -1;
    for (const bool colour : {view, !view}) {
        for (int piece = PAWN; piece <= KING; ++piece) {
            for (Bits bits = board.pieces[piece] & board.occupied[colour]; bits; bits &= bits - 1) {
                const std::int16_t* w = row(feature_set_->index(view, piece, colour, __builtin_ctzll(bits), own_king));
                for (int j = 0; j < hidden_; ++j) out[j] = std::int16_t(out[j] + w[j]);
            }
        }
    }
}

std::int64_t Network::output_sum(const Accumulator& acc, bool portable) const {
    std::int64_t sum = out_bias_;
    if (portable) {
        sum += kernel::dot_scalar(acc.view[acc.turn].data(), out_weight_.data(), hidden_);
        sum += kernel::dot_scalar(acc.view[!acc.turn].data(), out_weight_.data() + hidden_, hidden_);
    } else {
        sum += kernel::dot(acc.view[acc.turn].data(), out_weight_.data(), hidden_);
        sum += kernel::dot(acc.view[!acc.turn].data(), out_weight_.data() + hidden_, hidden_);
    }
    return sum;
}

int Network::evaluate(const Accumulator& acc) const { return centipawns(output_sum(acc)); }

bool same_state(const Accumulator& a, const Accumulator& b, int hidden) {
    if (a.turn != b.turn) return false;
    for (const bool view : {WHITE, BLACK}) {
        if (std::memcmp(a.view[view].data(), b.view[view].data(), sizeof(std::int16_t) * hidden) != 0) return false;
    }
    return true;
}

// ------------------------------------------------------------------- stack

AccumulatorStack::AccumulatorStack(const Network& network) : network_(network), stack_(64) {
    if (network.features().depends_on_king()) boards_.resize(stack_.size());
}

void AccumulatorStack::refresh(const Board& board) {
    depth_ = 0;
    Entry& root = stack_[0];
    for (const bool view : {WHITE, BLACK}) network_.refresh_view(board, view, root.acc.view[view].data());
    root.acc.turn = board.turn;
    root.computed = true;
    if (!boards_.empty()) boards_[0] = board;
}

void AccumulatorStack::pop() {
    if (depth_ == 0) throw std::logic_error("AccumulatorStack::pop at depth 0");
    --depth_;
}

void AccumulatorStack::push(const Board& after, const PieceChanges& changes) {
    if (std::size_t(depth_) + 2 > stack_.size()) {
        stack_.resize(stack_.size() * 2);
        if (!boards_.empty()) boards_.resize(stack_.size());
    }
    COUNT(pushes);
    Entry& next = stack_[depth_ + 1];
    next.acc.turn = after.turn;
    next.computed = false;
    if (network_.psq768()) {
        // Find the rows now and ask for them: each is 512 bytes of a 393 kB table that the search's
        // other tables push out of the first-level cache, and they are read soon after (CORE_NNUE_NO_PREFETCH
        // turns the request off; it changes no value).
        next.adds = next.subs = 0;
        for (const PieceChange& c : changes) (c.added ? next.adds : next.subs) += 1;
        for (const bool view : {WHITE, BLACK}) {
            int adds = 0, subs = 0;
            for (const PieceChange& c : changes) {
                const std::int16_t* row = network_.row(psq768_index(view, c.piece, c.colour, c.square));
                (c.added ? next.add[view][adds++] : next.sub[view][subs++]) = row;
#ifndef CORE_NNUE_NO_PREFETCH
                for (int k = 0; k < network_.hidden(); k += 64) __builtin_prefetch(row + k);
#endif
            }
        }
    } else {
        next.changes = changes;
    }
    if (!boards_.empty()) boards_[depth_ + 1] = after;
    ++depth_;
#ifdef CORE_NNUE_EAGER
    materialise();
#endif
}

void AccumulatorStack::apply(Accumulator& next, const Accumulator& before, const Entry& entry,
                             const Board* after) const {
    const int hidden = network_.hidden();
    if (network_.psq768()) {
        for (const bool view : {WHITE, BLACK}) {
            kernel::update(next.view[view].data(), before.view[view].data(), entry.add[view], entry.adds,
                           entry.sub[view], entry.subs, hidden);
        }
        return;
    }
    const nnue::FeatureSet& features = network_.features();
    const bool king_dependent = features.depends_on_king();
    for (const bool view : {WHITE, BLACK}) {
        int own_king = -1;
        if (king_dependent) {
            const Bits kings = after->pieces[KING] & after->occupied[view];
            own_king = kings ? highest_square(kings) : -1;
            int from = -1, to = -1;
            for (const PieceChange& c : entry.changes) {
                if (c.piece == KING && c.colour == view) (c.added ? to : from) = c.square;
            }
            if (from >= 0 && to >= 0 && features.refresh_needed(view, from, to)) {
                network_.refresh_view(*after, view, next.view[view].data());
                COUNT(refreshes);
                continue;
            }
        }
        const std::int16_t* add[PIECE_CHANGES_MAX];
        const std::int16_t* sub[PIECE_CHANGES_MAX];
        int adds = 0, subs = 0;
        for (const PieceChange& c : entry.changes) {
            const int index = features.index(view, c.piece, c.colour, c.square, own_king);
            (c.added ? add[adds++] : sub[subs++]) = network_.row(index);
        }
        kernel::update(next.view[view].data(), before.view[view].data(), add, adds, sub, subs, hidden);
    }
}

void AccumulatorStack::materialise() {
    int k = depth_;
    while (!stack_[k].computed) --k;
    for (int i = k + 1; i <= depth_; ++i) {
        Entry& e = stack_[i];
        apply(e.acc, stack_[i - 1].acc, e, boards_.empty() ? nullptr : &boards_[i]);
        e.computed = true;
        COUNT(slots_applied);
    }
}

const Accumulator& AccumulatorStack::accumulator() {
    materialise();
    return stack_[depth_].acc;
}

void AccumulatorStack::peek(Accumulator& out) const {
    int k = depth_;
    while (!stack_[k].computed) --k;
    if (k == depth_) {
        out = stack_[k].acc;
        return;
    }
    Accumulator a = stack_[k].acc, b;
    Accumulator* current = &a;
    Accumulator* next = &b;
    for (int i = k + 1; i <= depth_; ++i) {
        apply(*next, *current, stack_[i], boards_.empty() ? nullptr : &boards_[i]);
        next->turn = stack_[i].acc.turn;
        std::swap(current, next);
    }
    out = *current;
}

// ----------------------------------------------------------------- adapter

namespace {

int clamp_static(int centipawns) { return std::clamp(centipawns, -max_static_score, max_static_score); }

class State final : public EvalState {
public:
    State(const Network& network, const Board& root) : network_(network), stack_(network) { stack_.refresh(root); }
    void push(const Board& after, const PieceChanges& changes) override { stack_.push(after, changes); }
    void pop() override { stack_.pop(); }
    int evaluate([[maybe_unused]] const Board& board) override {
        COUNT(evaluations);
#ifdef CORE_CHECK_EVAL_STATE
        // The materialised state (after any catch-up from a stale ancestor) against a full refresh.
        Accumulator fresh;
        fresh.turn = board.turn;
        for (const bool view : {WHITE, BLACK}) network_.refresh_view(board, view, fresh.view[view].data());
        if (!same_state(fresh, stack_.accumulator(), network_.hidden())) {
            std::fprintf(stderr, "integer network: materialised accumulator differs from a full refresh\n");
            std::abort();
        }
#endif
        return clamp_static(stack_.evaluate());
    }
    int depth() const override { return stack_.depth(); }
    // Non-mutating: the pending changes are applied to a copy, so a stale or missing "computed"
    // flag cannot hide behind this check.
    bool consistent(const Board& board) const override {
        Accumulator fresh, lazy;
        fresh.turn = board.turn;
        for (const bool view : {WHITE, BLACK}) network_.refresh_view(board, view, fresh.view[view].data());
        stack_.peek(lazy);
        return same_state(fresh, lazy, network_.hidden());
    }

private:
    const Network& network_;
    AccumulatorStack stack_;
};

class IntEvaluator final : public Evaluator {
public:
    explicit IntEvaluator(Network network) : network_(std::move(network)) {}
    int evaluate(const Board& board) const override {
        AccumulatorStack stack(network_);
        stack.refresh(board);
        return clamp_static(stack.evaluate());
    }
    std::unique_ptr<EvalState> start(const Board& root) const override { return std::make_unique<State>(network_, root); }

private:
    Network network_;
};

} // namespace

bool is_integer_network_file(const std::string& path) {
    std::ifstream in(path, std::ios::binary);
    char magic[4] = {0, 0, 0, 0};
    in.read(magic, 4);
    return in.gcount() == 4 && std::memcmp(magic, "CBNI", 4) == 0;
}

std::unique_ptr<Evaluator> make_evaluator(Network network) { return std::make_unique<IntEvaluator>(std::move(network)); }

std::unique_ptr<Evaluator> load_evaluator(const std::string& path) { return make_evaluator(Network::load(path)); }

} // namespace core::nnue_int
