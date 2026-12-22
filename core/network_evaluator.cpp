#include "network_evaluator.hpp"

#include "nnue_int.hpp"
#include "nnue_kb2.hpp"

#include <algorithm>
#include <utility>

namespace core {

int clamp_static(int centipawns) {
    return std::clamp(centipawns, -max_static_score, max_static_score);
}

namespace {

class NetworkState final : public EvalState {
public:
    NetworkState(const nnue::Network& network, const Board& root) : network_(network), stack_(network) {
        stack_.refresh(root);
    }
#ifdef CORE_NETWORK_REFRESH
    void push(const Board&, const PieceChanges&) override { ++depth_; }
    void pop() override { --depth_; }
    int evaluate(const Board& board) override {
        stack_.refresh(board);
        return clamp_static(stack_.evaluate());
    }
    int depth() const override { return depth_; }
#else
    void push(const Board& after, const PieceChanges& changes) override {
#ifdef CORE_TEST_DROP_CAPTURE_CHANGES
        // Test only: a deliberately wrong update (a capture changes nothing), to show that
        // CORE_CHECK_EVAL_STATE stops it.
        if (changes.count == 3) {
            stack_.push(after, PieceChanges{});
            return;
        }
#endif
        stack_.push(after, changes);
    }
    void pop() override { stack_.pop(); }
    int evaluate(const Board&) override { return clamp_static(stack_.evaluate()); }
    int depth() const override { return stack_.depth(); }
    bool consistent(const Board& board) const override {
        nnue::Accumulator fresh;
        fresh.turn = board.turn;
        for (const bool view : {WHITE, BLACK}) network_.refresh_view(board, view, fresh.view[view].data());
        return nnue::same_state(fresh, stack_.accumulator(), network_.hidden());
    }
#endif

private:
    [[maybe_unused]] const nnue::Network& network_;
    nnue::AccumulatorStack stack_;
    [[maybe_unused]] int depth_ = 0;
};

} // namespace

int NetworkEvaluator::evaluate(const Board& board) const {
    nnue::AccumulatorStack stack(network_);
    stack.refresh(board);
    return clamp_static(stack.evaluate());
}

std::unique_ptr<EvalState> NetworkEvaluator::start(const Board& root) const {
    return std::make_unique<NetworkState>(network_, root);
}

std::unique_ptr<Evaluator> load_network_evaluator(const std::string& path) {
    // The file's first four bytes select the kind; anything else goes to the exact loader,
    // which refuses it with its own message.
    if (nnue_kb2::is_kb2_network_file(path)) return nnue_kb2::load_evaluator(path);
    if (nnue_int::is_integer_network_file(path)) return nnue_int::load_evaluator(path);
    return std::make_unique<NetworkEvaluator>(nnue::Network::load(path));
}

} // namespace core
