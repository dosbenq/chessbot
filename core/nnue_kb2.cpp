#include "nnue_kb2.hpp"

#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <iterator>
#include <stdexcept>
#include <utility>

#if defined(__ARM_NEON) && !defined(CORE_KB2_NO_SIMD)
#include <arm_neon.h>
#if defined(__APPLE__)
#include <sys/sysctl.h>
#endif
#define CORE_KB2_NEON 1
#elif (defined(__x86_64__) || defined(__i386__)) && (defined(__GNUC__) || defined(__clang__)) && !defined(CORE_KB2_NO_SIMD)
#include <immintrin.h>
#define CORE_KB2_AVX2 1
#endif

namespace core::nnue_kb2 {

void FreeDeleter::operator()(void* p) const { std::free(p); }

namespace {

Int16Array alloc_array(std::size_t count) {
    std::size_t bytes = (count * sizeof(std::int16_t) + 63) / 64 * 64;
    void* p = std::aligned_alloc(64, bytes);
    if (!p) throw std::runtime_error("kb2 network: out of memory");
    return Int16Array(static_cast<std::int16_t*>(p));
}

std::int64_t floor_div(std::int64_t a, std::int64_t b) { // b > 0
    std::int64_t q = a / b;
    if (a % b != 0 && a < 0) --q;
    return q;
}

int lowest_square(Bits b) { return __builtin_ctzll(b); }

constexpr int RANK_GROUP[8] = {0, 1, 2, 2, 3, 3, 3, 3};

} // namespace

int king_bucket(int k) {
    const int m = (k & 7) >= 4 ? k ^ 7 : k;
    return RANK_GROUP[m >> 3] * 2 + ((m & 7) >> 1);
}

int centipawns(std::int64_t sum, std::int32_t out_bias) {
    const std::int64_t y = floor_div(sum, QA) + out_bias;
    return int(floor_div(400 * y + 8160, 16320));
}

// ----------------------------------------------------------------------------------------- kernels

namespace kernel {

void update_scalar(std::int16_t* out, const std::int16_t* in, const std::int16_t* const* add, int adds,
                   const std::int16_t* const* sub, int subs, int n) {
    for (int j = 0; j < n; ++j) {
        std::uint16_t v = std::uint16_t(in[j]);
        for (int a = 0; a < adds; ++a) v = std::uint16_t(v + std::uint16_t(add[a][j]));
        for (int s = 0; s < subs; ++s) v = std::uint16_t(v - std::uint16_t(sub[s][j]));
        out[j] = std::int16_t(v);
    }
}

std::int64_t dot_scalar(const std::int16_t* a, const std::int16_t* w, int n) {
    std::int64_t sum = 0;
    for (int j = 0; j < n; ++j) {
        const std::int64_t c = std::min(std::max<int>(a[j], 0), QA);
        sum += c * c * w[j];
    }
    return sum;
}

#if defined(CORE_KB2_NEON)

bool vector_available() { return true; }
const char* vector_name() { return "neon"; }

namespace {

// One ply with the number of rows known at compile time: 64 lanes (8 vectors) per step, no inner branches.
template <int ADDS, int SUBS>
inline void apply(int16x8_t (&r)[8], const std::int16_t* const* add, const std::int16_t* const* sub, int j) {
    for (int a = 0; a < ADDS; ++a)
        for (int t = 0; t < 8; ++t) r[t] = vaddq_s16(r[t], vld1q_s16(add[a] + j + 8 * t));
    for (int s = 0; s < SUBS; ++s)
        for (int t = 0; t < 8; ++t) r[t] = vsubq_s16(r[t], vld1q_s16(sub[s] + j + 8 * t));
}

inline void load(int16x8_t (&r)[8], const std::int16_t* p) {
    for (int t = 0; t < 8; ++t) r[t] = vld1q_s16(p + 8 * t);
}

inline void store(std::int16_t* p, const int16x8_t (&r)[8]) {
    for (int t = 0; t < 8; ++t) vst1q_s16(p + 8 * t, r[t]);
}

template <int ADDS, int SUBS>
void update_fixed(std::int16_t* out, const std::int16_t* in, const std::int16_t* const* add,
                  const std::int16_t* const* sub, int n) {
    const std::int16_t* plus[2] = {add[0], ADDS > 1 ? add[1] : nullptr};
    const std::int16_t* minus[2] = {sub[0], SUBS > 1 ? sub[1] : nullptr};
    for (int j = 0; j < n; j += 64) {
        int16x8_t r[8];
        load(r, in + j);
        apply<ADDS, SUBS>(r, plus, minus, j);
        store(out + j, r);
    }
}

template <int ADDS1, int SUBS1, int ADDS2, int SUBS2>
void two_fixed(std::int16_t* mid, std::int16_t* out, const std::int16_t* in, const Rows& first, const Rows& second, int n) {
    const std::int16_t* plus1[2] = {first.add[0], ADDS1 > 1 ? first.add[1] : nullptr};
    const std::int16_t* minus1[2] = {first.sub[0], SUBS1 > 1 ? first.sub[1] : nullptr};
    const std::int16_t* plus2[2] = {second.add[0], ADDS2 > 1 ? second.add[1] : nullptr};
    const std::int16_t* minus2[2] = {second.sub[0], SUBS2 > 1 ? second.sub[1] : nullptr};
    for (int j = 0; j < n; j += 64) {
        int16x8_t r[8];
        load(r, in + j);
        apply<ADDS1, SUBS1>(r, plus1, minus1, j);
        store(mid + j, r);
        apply<ADDS2, SUBS2>(r, plus2, minus2, j);
        store(out + j, r);
    }
}

} // namespace

void update_vector(std::int16_t* out, const std::int16_t* in, const std::int16_t* const* add, int adds,
                   const std::int16_t* const* sub, int subs, int n) {
    // A quiet move or promotion, a capture, castling: nearly every update of a search.
    if (adds == 1 && subs == 1) return update_fixed<1, 1>(out, in, add, sub, n);
    if (adds == 1 && subs == 2) return update_fixed<1, 2>(out, in, add, sub, n);
    if (adds == 2 && subs == 2) return update_fixed<2, 2>(out, in, add, sub, n);
    for (int j = 0; j < n; j += 64) {
        int16x8_t r[8];
        load(r, in + j);
        for (int a = 0; a < adds; ++a) apply<1, 0>(r, add + a, sub, j);
        for (int s = 0; s < subs; ++s) apply<0, 1>(r, add, sub + s, j);
        store(out + j, r);
    }
}

void update_two(std::int16_t* mid, std::int16_t* out, const std::int16_t* in, const Rows& first, const Rows& second, int n) {
    // Two quiet moves, or a quiet move and a capture in either order, or two captures.
    if (first.adds == 1 && second.adds == 1 && first.subs >= 1 && first.subs <= 2 && second.subs >= 1 && second.subs <= 2) {
        if (first.subs == 1) {
            if (second.subs == 1) return two_fixed<1, 1, 1, 1>(mid, out, in, first, second, n);
            return two_fixed<1, 1, 1, 2>(mid, out, in, first, second, n);
        }
        if (second.subs == 1) return two_fixed<1, 2, 1, 1>(mid, out, in, first, second, n);
        return two_fixed<1, 2, 1, 2>(mid, out, in, first, second, n);
    }
    update_vector(mid, in, first.add, first.adds, first.sub, first.subs, n);
    update_vector(out, mid, second.add, second.adds, second.sub, second.subs, n);
}

void update_copy(std::int16_t* acc, std::int16_t* out, const Rows& change, int n) {
    for (int j = 0; j < n; j += 64) {
        int16x8_t r[8];
        load(r, acc + j);
        for (int a = 0; a < change.adds; ++a) apply<1, 0>(r, change.add + a, change.sub, j);
        for (int s = 0; s < change.subs; ++s) apply<0, 1>(r, change.add, change.sub + s, j);
        store(acc + j, r);
        store(out + j, r);
    }
}

std::int64_t dot_vector(const std::int16_t* a, const std::int16_t* w, int n) {
    // c in [0, 255], w in [-127, 127]: c * w fits int16, c * (c * w) is at most 8,258,175 in magnitude. Four
    // independent 32-bit accumulators (the multiply-accumulates of one accumulator form a dependency chain);
    // a pass over 1,024 inputs adds at most 64 products to a lane of one accumulator (64 * 8,258,175 < 2^31),
    // and every accumulator is widened to 64 bits at the end of the pass.
    const int16x8_t zero = vdupq_n_s16(0), top = vdupq_n_s16(QA);
    std::int64_t sum = 0;
    for (int base = 0; base < n; base += 1024) {
        const int end = std::min(n, base + 1024);
        int32x4_t acc[4] = {vdupq_n_s32(0), vdupq_n_s32(0), vdupq_n_s32(0), vdupq_n_s32(0)};
        int j = base;
        for (; j + 32 <= end; j += 32) {
            for (int k = 0; k < 4; ++k) {
                const int16x8_t c = vminq_s16(vmaxq_s16(vld1q_s16(a + j + 8 * k), zero), top);
                const int16x8_t t = vmulq_s16(c, vld1q_s16(w + j + 8 * k));
                acc[k] = vmlal_s16(acc[k], vget_low_s16(c), vget_low_s16(t));
                acc[k] = vmlal_high_s16(acc[k], c, t);
            }
        }
        for (; j < end; j += 8) { // tail of fewer than 32 inputs
            const int16x8_t c = vminq_s16(vmaxq_s16(vld1q_s16(a + j), zero), top);
            const int16x8_t t = vmulq_s16(c, vld1q_s16(w + j));
            acc[0] = vmlal_s16(acc[0], vget_low_s16(c), vget_low_s16(t));
            acc[0] = vmlal_high_s16(acc[0], c, t);
        }
        for (int k = 0; k < 4; ++k) sum += vaddlvq_s32(acc[k]);
    }
    return sum;
}

#if defined(__APPLE__) || defined(__ARM_FEATURE_MATMUL_INT8)
#define CORE_KB2_BYTE_DOT 1

bool byte_dot_available() {
#if defined(__ARM_FEATURE_MATMUL_INT8)
    return true;
#else
    static const bool ok = [] {
        int value = 0;
        std::size_t size = sizeof value;
        return sysctlbyname("hw.optional.arm.FEAT_I8MM", &value, &size, nullptr, 0) == 0 && value != 0;
    }();
    return ok;
#endif
}

#if !defined(__ARM_FEATURE_MATMUL_INT8)
__attribute__((target("i8mm")))
#endif
std::int64_t dot_bytes(const std::int16_t* a, const std::int8_t* w, int n) {
    // The saturating narrowing to unsigned bytes is the clamp to [0, 255]. c * c (at most 65,025) is split into
    // its low and high byte, and each is multiplied with the weight bytes four to a 32-bit lane. A lane gains at
    // most 4 * 255 * 127 = 129,540 per 64 inputs, so it holds more than 16,000 steps (n up to a million).
    static_assert(QA == 255, "the narrowing is the clamp only for QA = 255");
    int32x4_t low[4] = {vdupq_n_s32(0), vdupq_n_s32(0), vdupq_n_s32(0), vdupq_n_s32(0)};
    int32x4_t high[4] = {vdupq_n_s32(0), vdupq_n_s32(0), vdupq_n_s32(0), vdupq_n_s32(0)};
    for (int j = 0; j < n; j += 64) {
        for (int k = 0; k < 4; ++k) {
            const int i = j + 16 * k;
            const uint8x16_t c = vqmovun_high_s16(vqmovun_s16(vld1q_s16(a + i)), vld1q_s16(a + i + 8));
            const uint8x16_t s0 = vreinterpretq_u8_u16(vmull_u8(vget_low_u8(c), vget_low_u8(c)));
            const uint8x16_t s1 = vreinterpretq_u8_u16(vmull_high_u8(c, c));
            const int8x16_t weights = vld1q_s8(w + i);
            low[k] = vusdotq_s32(low[k], vuzp1q_u8(s0, s1), weights);
            high[k] = vusdotq_s32(high[k], vuzp2q_u8(s0, s1), weights);
        }
    }
    std::int64_t sum_low = 0, sum_high = 0;
    for (int k = 0; k < 4; ++k) {
        sum_low += vaddlvq_s32(low[k]);
        sum_high += vaddlvq_s32(high[k]);
    }
    return sum_low + 256 * sum_high;
}
#endif

#elif defined(CORE_KB2_AVX2)

bool vector_available() {
    static const bool ok = (__builtin_cpu_init(), __builtin_cpu_supports("avx2"));
    return ok;
}
const char* vector_name() { return vector_available() ? "avx2" : "none"; }

__attribute__((target("avx2"))) void update_vector(std::int16_t* out, const std::int16_t* in,
                                                   const std::int16_t* const* add, int adds,
                                                   const std::int16_t* const* sub, int subs, int n) {
    for (int j = 0; j < n; j += 128) { // 8 vectors of 16 lanes
        __m256i r[8];
        for (int t = 0; t < 8; ++t) r[t] = _mm256_loadu_si256(reinterpret_cast<const __m256i*>(in + j + 16 * t));
        for (int a = 0; a < adds; ++a)
            for (int t = 0; t < 8; ++t)
                r[t] = _mm256_add_epi16(r[t], _mm256_loadu_si256(reinterpret_cast<const __m256i*>(add[a] + j + 16 * t)));
        for (int s = 0; s < subs; ++s)
            for (int t = 0; t < 8; ++t)
                r[t] = _mm256_sub_epi16(r[t], _mm256_loadu_si256(reinterpret_cast<const __m256i*>(sub[s] + j + 16 * t)));
        for (int t = 0; t < 8; ++t) _mm256_storeu_si256(reinterpret_cast<__m256i*>(out + j + 16 * t), r[t]);
    }
}

__attribute__((target("avx2"))) std::int64_t dot_vector(const std::int16_t* a, const std::int16_t* w, int n) {
    // c in [0, 255], w in [-127, 127]: c * w fits int16 (<= 32,385); madd then sums two products
    // c * (c * w) (<= 16,516,350). A pass over 512 inputs adds 32 such sums to a lane (< 2^31); the lanes are
    // widened to 64 bits after each pass.
    const __m256i zero = _mm256_setzero_si256(), top = _mm256_set1_epi16(QA);
    std::int64_t sum = 0;
    for (int base = 0; base < n; base += 512) {
        const int end = std::min(n, base + 512);
        __m256i acc = zero;
        for (int j = base; j < end; j += 16) {
            const __m256i c = _mm256_min_epi16(
                _mm256_max_epi16(_mm256_loadu_si256(reinterpret_cast<const __m256i*>(a + j)), zero), top);
            const __m256i t = _mm256_mullo_epi16(c, _mm256_loadu_si256(reinterpret_cast<const __m256i*>(w + j)));
            acc = _mm256_add_epi32(acc, _mm256_madd_epi16(c, t));
        }
        alignas(32) std::int32_t lanes[8];
        _mm256_store_si256(reinterpret_cast<__m256i*>(lanes), acc);
        for (int i = 0; i < 8; ++i) sum += lanes[i];
    }
    return sum;
}

#else

bool vector_available() { return false; }
const char* vector_name() { return "none"; }
void update_vector(std::int16_t* out, const std::int16_t* in, const std::int16_t* const* add, int adds,
                   const std::int16_t* const* sub, int subs, int n) {
    update_scalar(out, in, add, adds, sub, subs, n);
}
std::int64_t dot_vector(const std::int16_t* a, const std::int16_t* w, int n) { return dot_scalar(a, w, n); }

#endif

#if !defined(CORE_KB2_NEON)
void update_two(std::int16_t* mid, std::int16_t* out, const std::int16_t* in, const Rows& first, const Rows& second, int n) {
    update(mid, in, first.add, first.adds, first.sub, first.subs, n);
    update(out, mid, second.add, second.adds, second.sub, second.subs, n);
}
void update_copy(std::int16_t* acc, std::int16_t* out, const Rows& change, int n) {
    update(acc, acc, change.add, change.adds, change.sub, change.subs, n);
    std::memcpy(out, acc, sizeof(std::int16_t) * std::size_t(n));
}
#endif

#if !defined(CORE_KB2_BYTE_DOT)
bool byte_dot_available() { return false; }
std::int64_t dot_bytes(const std::int16_t*, const std::int8_t*, int) { return 0; }
#endif

void update(std::int16_t* out, const std::int16_t* in, const std::int16_t* const* add, int adds,
            const std::int16_t* const* sub, int subs, int n) {
    if (vector_available()) update_vector(out, in, add, adds, sub, subs, n);
    else update_scalar(out, in, add, adds, sub, subs, n);
}

std::int64_t dot(const std::int16_t* a, const std::int16_t* w, int n) {
    return vector_available() ? dot_vector(a, w, n) : dot_scalar(a, w, n);
}

} // namespace kernel

// ----------------------------------------------------------------------------------------- network

namespace {

constexpr std::size_t HEADER_SIZE = 28;
constexpr std::size_t W1_COUNT = std::size_t(INPUTS) * HIDDEN;
constexpr std::size_t FILE_SIZE = HEADER_SIZE + 2 * (HIDDEN + W1_COUNT + std::size_t(HEADS) * 2 * HIDDEN) + 4 * HEADS + 8;

std::uint64_t fnv1a64(const unsigned char* p, std::size_t n) {
    std::uint64_t h = 0xCBF29CE484222325ULL;
    for (std::size_t i = 0; i < n; ++i) h = (h ^ p[i]) * 0x100000001B3ULL;
    return h;
}

std::uint32_t le32(const unsigned char* p) {
    return std::uint32_t(p[0]) | std::uint32_t(p[1]) << 8 | std::uint32_t(p[2]) << 16 | std::uint32_t(p[3]) << 24;
}

void read_i16(const unsigned char* p, std::int16_t* out, std::size_t count, int bound, const char* name) {
    for (std::size_t i = 0; i < count; ++i) {
        const int v = std::int16_t(std::uint16_t(p[2 * i] | p[2 * i + 1] << 8));
        if (v > bound || v < -bound)
            throw std::runtime_error(std::string("kb2 network: ") + name + " value " + std::to_string(v) + " outside +-" +
                                     std::to_string(bound));
        out[i] = std::int16_t(v);
    }
}

} // namespace

Network Network::parse(const unsigned char* data, std::size_t size) {
    if (size < 4 || std::memcmp(data, "CBK2", 4) != 0) throw std::runtime_error("kb2 network: not a CBK2 file (bad magic)");
    if (size < HEADER_SIZE) throw std::runtime_error("kb2 network: file shorter than its header");
    const std::uint32_t expect[6] = {1, BUCKETS, HIDDEN, HEADS, QA, QB};
    static const char* names[6] = {"version", "buckets", "hidden", "heads", "QA", "QB"};
    for (int i = 0; i < 6; ++i) {
        const std::uint32_t got = le32(data + 4 + 4 * i);
        if (got != expect[i])
            throw std::runtime_error(std::string("kb2 network: unsupported ") + names[i] + " " + std::to_string(got) +
                                     " (expected " + std::to_string(expect[i]) + ")");
    }
    if (size != FILE_SIZE)
        throw std::runtime_error("kb2 network: file has " + std::to_string(size) + " bytes, expected " + std::to_string(FILE_SIZE));
    std::uint64_t stored = 0;
    for (int i = 7; i >= 0; --i) stored = stored << 8 | data[size - 8 + i];
    if (stored != fnv1a64(data, size - 8)) throw std::runtime_error("kb2 network: checksum mismatch (corrupt file)");

    Network net;
    net.b1_ = alloc_array(HIDDEN);
    net.w1_ = alloc_array(W1_COUNT);
    net.ow_ = alloc_array(std::size_t(HEADS) * 2 * HIDDEN);
    const unsigned char* p = data + HEADER_SIZE;
    read_i16(p, net.b1_.get(), HIDDEN, WEIGHT_BOUND_FIRST, "first-layer bias");
    p += 2 * HIDDEN;
    read_i16(p, net.w1_.get(), W1_COUNT, WEIGHT_BOUND_FIRST, "first-layer weight");
    p += 2 * W1_COUNT;
    read_i16(p, net.ow_.get(), std::size_t(HEADS) * 2 * HIDDEN, WEIGHT_BOUND_OUT, "output weight");
    p += 2 * std::size_t(HEADS) * 2 * HIDDEN;
    net.ow8_.assign(net.ow_.get(), net.ow_.get() + std::size_t(HEADS) * 2 * HIDDEN); // checked above: within +-127
    for (int k = 0; k < HEADS; ++k) net.ob_[k] = std::int32_t(le32(p + 4 * k));
    return net;
}

Network Network::load(const std::string& path) {
    std::ifstream in(path, std::ios::binary);
    if (!in) throw std::runtime_error("kb2 network: cannot open " + path);
    std::vector<unsigned char> bytes((std::istreambuf_iterator<char>(in)), std::istreambuf_iterator<char>());
    return parse(bytes.data(), bytes.size());
}

void Network::refresh_view(const Board& board, bool view, std::int16_t* out) const {
    const Bits kings = board.pieces[KING] & board.occupied[view];
    const int ks = lowest_square(kings);
    const int vk = view == WHITE ? ks : ks ^ 56;
    const int bucket = king_bucket(vk), mask = king_mirror(vk);
    std::memcpy(out, bias(), sizeof(std::int16_t) * HIDDEN);
    for (const bool colour : {WHITE, BLACK}) {
        for (int piece = PAWN; piece <= KING; ++piece) {
            Bits b = board.pieces[piece] & board.occupied[colour];
            while (b) {
                const int sq = lowest_square(b);
                b &= b - 1;
                const std::int16_t* r = row(input_index(view, piece, colour, sq, bucket, mask));
                const std::int16_t* none[1] = {};
                kernel::update_scalar(out, out, &r, 1, none, 0, HIDDEN);
            }
        }
    }
}

std::int64_t Network::output_sum(const std::int16_t* us, const std::int16_t* them, int head, bool portable) const {
    const std::int16_t* w = out_weight(head);
    if (portable) return kernel::dot_scalar(us, w, HIDDEN) + kernel::dot_scalar(them, w + HIDDEN, HIDDEN);
    if (kernel::byte_dot_available()) {
        const std::int8_t* w8 = ow8_.data() + std::size_t(head) * 2 * HIDDEN;
        return kernel::dot_bytes(us, w8, HIDDEN) + kernel::dot_bytes(them, w8 + HIDDEN, HIDDEN);
    }
    return kernel::dot(us, w, HIDDEN) + kernel::dot(them, w + HIDDEN, HIDDEN);
}

// ----------------------------------------------------------------------------------------- state

namespace {
int clamp_static(int cp) { return std::clamp(cp, -max_static_score, max_static_score); }
} // namespace

State::State(const Network& network, const Board& root) : network_(network) {
    stack_.resize(16);
    cache_.resize(2 * BUCKETS * 2);
    for (CacheEntry& c : cache_) {
        std::memcpy(c.acc, network_.bias(), sizeof c.acc);
        std::memset(c.pieces, 0, sizeof c.pieces);
    }
    Entry& e = stack_[0];
    e.acc.turn = root.turn;
    for (const bool view : {WHITE, BLACK}) {
        refresh_cached(root, view, e.acc.view[view]);
        e.computed[view] = true;
    }
}

// Brings the cache entry of the view's (bucket, mirror) to `board` by the difference of piece sets, and
// copies the result to `out`.
void State::refresh_cached(const Board& board, bool view, std::int16_t* out) const {
    ++refreshes_;
    const int ks = lowest_square(board.pieces[KING] & board.occupied[view]);
    const int vk = view == WHITE ? ks : ks ^ 56;
    const int bucket = king_bucket(vk), mask = king_mirror(vk);
    CacheEntry& ce = cache_[(std::size_t(view) * BUCKETS + bucket) * 2 + (mask ? 1 : 0)];
    const std::int16_t* add[64];
    const std::int16_t* sub[64];
    int adds = 0, subs = 0;
    for (const bool colour : {WHITE, BLACK}) {
        for (int piece = PAWN; piece <= KING; ++piece) {
            const Bits now = board.pieces[piece] & board.occupied[colour];
            const Bits before = ce.pieces[colour][piece];
            for (Bits b = before & ~now; b; b &= b - 1)
                sub[subs++] = network_.row(input_index(view, piece, colour, lowest_square(b), bucket, mask));
            for (Bits b = now & ~before; b; b &= b - 1)
                add[adds++] = network_.row(input_index(view, piece, colour, lowest_square(b), bucket, mask));
            ce.pieces[colour][piece] = now;
        }
    }
    if (adds || subs) kernel::update_copy(ce.acc, out, {add, adds, sub, subs}, HIDDEN);
    else std::memcpy(out, ce.acc, sizeof ce.acc);
}

void State::push(const Board& after, const PieceChanges& changes) {
    if (std::size_t(depth_) + 2 > stack_.size()) stack_.resize(stack_.size() * 2);
    Entry& e = stack_[depth_ + 1];
    e.acc.turn = after.turn;
    e.computed[WHITE] = e.computed[BLACK] = false;
    bool any_refresh = false;
    for (const bool view : {WHITE, BLACK}) {
        ViewDelta& d = e.delta[view];
        d = ViewDelta{};
        int king_from = -1, king_to = -1;
        for (const PieceChange& c : changes)
            if (c.piece == KING && c.colour == view) (c.added ? king_to : king_from) = c.square;
        if (king_from >= 0 && king_to >= 0) {
            const int a = view == WHITE ? king_from : king_from ^ 56, b = view == WHITE ? king_to : king_to ^ 56;
            if (king_bucket(a) != king_bucket(b) || king_mirror(a) != king_mirror(b)) {
                d.refresh = true;
                any_refresh = true;
                continue;
            }
        }
        const int ks = lowest_square(after.pieces[KING] & after.occupied[view]);
        const int vk = view == WHITE ? ks : ks ^ 56;
        const int bucket = king_bucket(vk), mask = king_mirror(vk);
        for (const PieceChange& c : changes) {
            const std::int16_t* r = network_.row(input_index(view, c.piece, c.colour, c.square, bucket, mask));
            (c.added ? d.add[d.adds++] : d.sub[d.subs++]) = r;
#ifndef CORE_KB2_NO_PREFETCH
            for (int k = 0; k < HIDDEN; k += 64) __builtin_prefetch(r + k);
#endif
        }
    }
    if (any_refresh) e.board = after;
    ++depth_;
}

void State::pop() {
    if (depth_ == 0) throw std::logic_error("kb2 State::pop at depth 0");
    --depth_;
}

// Brings one view up to date at the current depth: from the nearest ply where it is computed, or from the
// nearest one where it is refreshed (the plies before a refresh are left pending until something needs them).
void State::materialise(bool view) {
    int k = depth_;
    while (!stack_[k].computed[view] && !stack_[k].delta[view].refresh) --k;
    if (!stack_[k].computed[view]) {
        Entry& e = stack_[k];
        refresh_cached(e.board, view, e.acc.view[view]);
        e.at[view] = k;
        e.computed[view] = true;
    }
    while (k < depth_) {
        const std::int16_t* before = stack_[stack_[k].at[view]].acc.view[view];
        Entry& e = stack_[++k];
        const ViewDelta& d = e.delta[view];
        e.computed[view] = true;
        if (!d.adds && !d.subs) { // a null move changes no piece
            e.at[view] = stack_[k - 1].at[view];
            continue;
        }
        e.at[view] = k;
        if (k < depth_ && stack_[k + 1].delta[view].adds) { // two moves in one pass
            Entry& next = stack_[++k];
            const ViewDelta& d2 = next.delta[view];
            kernel::update_two(e.acc.view[view], next.acc.view[view], before, {d.add, d.adds, d.sub, d.subs},
                               {d2.add, d2.adds, d2.sub, d2.subs}, HIDDEN);
            next.at[view] = k;
            next.computed[view] = true;
        } else {
            kernel::update(e.acc.view[view], before, d.add, d.adds, d.sub, d.subs, HIDDEN);
        }
    }
}

const Accumulator& State::accumulator() {
    Entry& e = stack_[depth_];
    for (const bool view : {WHITE, BLACK}) {
        materialise(view);
        if (e.at[view] != depth_) { // the caller gets this ply's own copy
            std::memcpy(e.acc.view[view], view_accumulator(view), sizeof e.acc.view[view]);
            e.at[view] = depth_;
        }
    }
    return e.acc;
}

int State::evaluate(const Board& board) {
    materialise(WHITE);
    materialise(BLACK);
    const int head = head_for(__builtin_popcountll(board.all()));
    const bool us = stack_[depth_].acc.turn;
    const std::int64_t s = network_.output_sum(view_accumulator(us), view_accumulator(!us), head);
    return clamp_static(centipawns(s, network_.out_bias(head)));
}

bool State::consistent(const Board& board) const {
    // Non-mutating on the stack: pending plies are applied to copies.
    if (stack_[depth_].acc.turn != board.turn) return false;
    alignas(64) std::int16_t fresh[HIDDEN], value[HIDDEN];
    for (const bool view : {WHITE, BLACK}) {
        int k = depth_;
        while (!stack_[k].computed[view] && !stack_[k].delta[view].refresh) --k;
        if (stack_[k].computed[view]) std::memcpy(value, stack_[stack_[k].at[view]].acc.view[view], sizeof value);
        else refresh_cached(stack_[k].board, view, value);
        for (int i = k + 1; i <= depth_; ++i) {
            const ViewDelta& d = stack_[i].delta[view];
            if (d.adds || d.subs) kernel::update(value, value, d.add, d.adds, d.sub, d.subs, HIDDEN);
        }
        network_.refresh_view(board, view, fresh);
        if (std::memcmp(fresh, value, sizeof fresh) != 0) return false;
    }
    return true;
}

// ----------------------------------------------------------------------------------------- evaluator

namespace {

class Kb2Evaluator final : public Evaluator {
public:
    explicit Kb2Evaluator(Network network) : network_(std::move(network)) {}
    int evaluate(const Board& board) const override {
        State state(network_, board);
        return state.evaluate(board);
    }
    std::unique_ptr<EvalState> start(const Board& root) const override { return std::make_unique<State>(network_, root); }
    // These networks score a position about twice as high as the 256-neuron ones (a pawn more is worth about 400).
    int unit() const override { return 190; }

private:
    Network network_;
};

} // namespace

bool is_kb2_network_file(const std::string& path) {
    std::ifstream in(path, std::ios::binary);
    char magic[4] = {0, 0, 0, 0};
    in.read(magic, 4);
    return in.gcount() == 4 && std::memcmp(magic, "CBK2", 4) == 0;
}

std::unique_ptr<Evaluator> make_evaluator(Network network) { return std::make_unique<Kb2Evaluator>(std::move(network)); }
std::unique_ptr<Evaluator> load_evaluator(const std::string& path) { return make_evaluator(Network::load(path)); }

} // namespace core::nnue_kb2
