#include "nnue.hpp"

#include <cmath>
#include <cstring>
#include <fstream>
#include <iterator>
#include <stdexcept>

// The output layer is a plain sequence of multiplies and adds; keep it free of fused
// multiply-add. The pragma is only a hint (ignored under -ffp-contract=fast): the
// build must pass -ffp-contract=off (see nnue.hpp).
#if defined(__clang__)
#pragma clang fp contract(off)
#elif defined(__GNUC__)
#pragma GCC optimize("fp-contract=off") // untested: the development machine has only clang
#endif

namespace core::nnue {
namespace {

// File layout, little endian (see scripts/export_net_for_core.py):
//   0   "CBNN"            4   u32 format version (1)
//   8   contract name, 16 bytes, NUL padded
//   24  u32 inputs, u32 hidden, u32 output length (2 * hidden), u32 reserved (0)
//   40  f32 first_weight[inputs][hidden], f32 first_bias[hidden],
//       f32 out_weight[2 * hidden], f32 out_bias
//   end u64 FNV-1a (64 bit) of every byte before it
constexpr std::size_t HEADER = 40;
constexpr double OUTPUT_LIMIT = 1073741824.0; // 2^30, bound on |cp| (see nnue.hpp)
constexpr double MAX_WEIGHT = 64.0; // keeps every sum below 2^53 units in fixed point

[[noreturn]] void fail(const std::string& what) { throw std::runtime_error("network file: " + what); }

std::uint32_t read_u32(const unsigned char* p) {
    return std::uint32_t(p[0]) | std::uint32_t(p[1]) << 8 | std::uint32_t(p[2]) << 16 | std::uint32_t(p[3]) << 24;
}

std::uint64_t fnv1a(const unsigned char* data, std::size_t size) {
    std::uint64_t hash = 0xcbf29ce484222325ULL;
    for (std::size_t i = 0; i < size; ++i) hash = (hash ^ data[i]) * 0x100000001b3ULL;
    return hash;
}

float read_f32(const unsigned char* p) {
    const std::uint32_t bits = read_u32(p);
    float value;
    static_assert(sizeof value == sizeof bits, "float must be 32 bits");
    std::memcpy(&value, &bits, sizeof value);
    return value;
}

int highest_square(Bits bits) { return 63 - __builtin_clzll(bits); }

// Contract "psq768-v1": index = (own ? 0 : 384) + (piece - 1) * 64 + (view white ? sq : sq ^ 56).
class Psq768 final : public FeatureSet {
public:
    std::string name() const override { return "psq768-v1"; }
    int count() const override { return 768; }
    bool depends_on_king() const override { return false; }
    int index(bool view, int piece, bool colour, int square, int) const override {
        return (colour == view ? 0 : 384) + (piece - PAWN) * 64 + (view == WHITE ? square : square ^ 56);
    }
    bool refresh_needed(bool, int, int) const override { return false; }
};

std::int64_t to_fixed(float weight) {
    // Multiplying a double by a power of two is exact; llrint rounds to nearest even.
    return std::llrint(std::ldexp(double(weight), FIXED_SHIFT));
}

} // namespace

std::unique_ptr<FeatureSet> make_feature_set(const std::string& name) {
    if (name == "psq768-v1") return std::make_unique<Psq768>();
    return nullptr;
}

int round_centipawns(double value) {
    if (!(value == value)) return 0; // NaN cannot arise from a loaded network
    constexpr double LIMIT = OUTPUT_LIMIT;
    value = value < -LIMIT ? -LIMIT : (value > LIMIT ? LIMIT : value);
    return int(std::nearbyint(value));
}

void AccumulatorStack::pop() {
    if (depth_ == 0) throw std::logic_error("AccumulatorStack::pop at depth 0");
    --depth_;
}

Network Network::load(const std::string& path) {
    std::ifstream in(path, std::ios::binary);
    if (!in) fail("cannot open " + path);
    std::vector<unsigned char> bytes((std::istreambuf_iterator<char>(in)), std::istreambuf_iterator<char>());
    return parse(bytes);
}

Network Network::parse(const std::vector<unsigned char>& bytes) {
    if (bytes.size() < HEADER + 8) fail("truncated");
    const unsigned char* p = bytes.data();
    if (std::memcmp(p, "CBNN", 4) != 0) fail("bad magic");
    if (read_u32(p + 4) != 1) fail("unsupported format version");
    const std::size_t body = bytes.size() - 8;
    std::uint64_t stored = 0;
    for (int i = 7; i >= 0; --i) stored = stored << 8 | p[body + i];
    if (stored != fnv1a(p, body)) fail("checksum mismatch");

    Network net;
    std::size_t name_length = 0;
    while (name_length < 16 && p[8 + name_length]) ++name_length;
    net.contract_ = std::string(reinterpret_cast<const char*>(p + 8), name_length);
    net.feature_set_ = make_feature_set(net.contract_);
    if (!net.feature_set_) fail("unknown feature contract '" + net.contract_ + "'");
    const std::uint32_t inputs = read_u32(p + 24), hidden = read_u32(p + 28), out_len = read_u32(p + 32);
    if (read_u32(p + 36) != 0) fail("reserved field is not zero");
    if (inputs != std::uint32_t(net.feature_set_->count())) fail("input count does not match the contract");
    if (hidden != 64 && hidden != 128 && hidden != 256) fail("hidden size must be 64, 128 or 256");
    if (out_len != 2 * hidden) fail("output length is not twice the hidden size");
    net.hidden_ = int(hidden);
    const std::size_t floats = std::size_t(inputs) * hidden + hidden + out_len + 1;
    if (body != HEADER + 4 * floats) fail("size does not match the header");

    std::vector<float> values(floats);
    for (std::size_t i = 0; i < floats; ++i) {
        values[i] = read_f32(p + HEADER + 4 * i);
        if (!std::isfinite(values[i])) fail("non-finite weight");
    }
    const float* cursor = values.data();
    net.first_weight_.resize(std::size_t(inputs) * hidden);
    for (auto& w : net.first_weight_) {
        if (std::fabs(*cursor) > MAX_WEIGHT) fail("first-layer weight too large");
        w = to_fixed(*cursor++);
    }
    net.first_bias_.resize(hidden);
    for (auto& b : net.first_bias_) {
        if (std::fabs(*cursor) > MAX_WEIGHT) fail("first-layer bias too large");
        b = to_fixed(*cursor++);
    }
    net.out_weight_.assign(cursor, cursor + out_len);
    cursor += out_len;
    net.out_bias_ = double(*cursor);
    double bound = std::fabs(net.out_bias_);
    for (const double w : net.out_weight_) bound += std::fabs(w);
    if (400.0 * bound > OUTPUT_LIMIT) fail("output layer too large: 400 * (sum|w| + |b|) exceeds 2^30");
    return net;
}

void Network::refresh_view(const Board& board, bool view, std::int64_t* out) const {
    std::memcpy(out, first_bias_.data(), sizeof(std::int64_t) * hidden_);
    const Bits kings = board.pieces[KING] & board.occupied[view];
    const int own_king = kings ? highest_square(kings) : -1;
    for (const bool colour : {view, !view}) {
        for (int piece = PAWN; piece <= KING; ++piece) {
            for (Bits bits = board.pieces[piece] & board.occupied[colour]; bits; bits &= bits - 1) {
                const std::int64_t* w = row(feature_set_->index(view, piece, colour, __builtin_ctzll(bits), own_king));
                for (int j = 0; j < hidden_; ++j) out[j] += w[j];
            }
        }
    }
}

double Network::evaluate_float(const Accumulator& acc) const {
    // The output layer sees the side to move's view first, then the other one.
    constexpr double UNIT = 1.0 / double(std::int64_t{1} << FIXED_SHIFT);
    double sum = 0.0;
    int k = 0;
    for (const bool view : {acc.turn, !acc.turn}) {
        const std::int64_t* v = acc.view[view].data();
        for (int j = 0; j < hidden_; ++j, ++k) {
            double x = double(v[j]) * UNIT; // exact: |v| < 2^53 and a power-of-two scale
            x = x < 0.0 ? 0.0 : (x > 1.0 ? 1.0 : x);
            const double product = x * out_weight_[k];
            sum += product;
        }
    }
    return 400.0 * (sum + out_bias_);
}

AccumulatorStack::AccumulatorStack(const Network& network) : network_(network), stack_(64) {}

void AccumulatorStack::refresh(const Board& board) {
    depth_ = 0;
    Accumulator& acc = stack_[0];
    for (const bool view : {WHITE, BLACK}) network_.refresh_view(board, view, acc.view[view].data());
    acc.turn = board.turn;
}

void AccumulatorStack::push(const Board& after, const PieceChanges& changes) {
    if (std::size_t(depth_) + 2 > stack_.size()) stack_.resize(stack_.size() * 2);
    const Accumulator& before = stack_[depth_];
    Accumulator& next = stack_[depth_ + 1];
    const FeatureSet& features = network_.features();
    const int hidden = network_.hidden();
    for (const bool view : {WHITE, BLACK}) {
        std::int64_t* out = next.view[view].data();
        int own_king = -1;
        bool refresh = false;
        if (features.depends_on_king()) {
            const Bits kings = after.pieces[KING] & after.occupied[view];
            own_king = kings ? highest_square(kings) : -1;
            int from = -1, to = -1;
            for (const PieceChange& c : changes) {
                if (c.piece == KING && c.colour == view) (c.added ? to : from) = c.square;
            }
            refresh = from >= 0 && to >= 0 && features.refresh_needed(view, from, to);
        }
        if (refresh) {
            network_.refresh_view(after, view, out);
            continue;
        }
        std::memcpy(out, before.view[view].data(), sizeof(std::int64_t) * hidden);
        for (const PieceChange& c : changes) {
            const std::int64_t* w = network_.row(features.index(view, c.piece, c.colour, c.square, own_king));
            if (c.added) {
                for (int j = 0; j < hidden; ++j) out[j] += w[j];
            } else {
                for (int j = 0; j < hidden; ++j) out[j] -= w[j];
            }
        }
    }
    next.turn = after.turn;
    ++depth_;
}

bool same_state(const Accumulator& a, const Accumulator& b, int hidden) {
    if (a.turn != b.turn) return false;
    for (const bool view : {WHITE, BLACK}) {
        if (std::memcmp(a.view[view].data(), b.view[view].data(), sizeof(std::int64_t) * hidden) != 0) return false;
    }
    return true;
}

} // namespace core::nnue
