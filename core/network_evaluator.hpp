#pragma once
// The adapter between the search's evaluator seam (search.hpp) and the networks: one place
// for the UCI binary (main.cpp) and the tools (tools/selfplay.cpp).
//
//   clamp_static(cp)             a network's value clamped to +-max_static_score, so that a network
//                                can never report a mate (the Python reference,
//                                chessbot/nn/core_reference.py, clamps the same way)
//   NetworkEvaluator             the exact network (nnue.hpp, a "CBNN" file) as an Evaluator; start()
//                                gives a NetworkState that follows the search move by move
//   load_network_evaluator(path) either kind of network file: an integer network (nnue_int.hpp, a "CBNI"
//                                file) when the first four bytes say so, otherwise the exact loader, which
//                                refuses a bad file with its own message. Throws on a file that cannot
//                                be loaded.
//
// Build flags for tests and measurements (the first two change no answer, the third is wrong on purpose;
// they apply to the exact network, and are read by network_evaluator.cpp):
//   -DCORE_CHECK_EVAL_STATE  every node compares the incremental state with a full
//                            refresh (and its depth with the ply) and aborts on a difference
//   -DCORE_NETWORK_REFRESH   no incremental update: every evaluation is a full refresh,
//                            what a stateless evaluator seam would have to do
//   -DCORE_TEST_DROP_CAPTURE_CHANGES  with the check: a wrong update, to show the check stops it
#include "nnue.hpp"
#include "search.hpp"

#include <memory>
#include <string>
#include <utility>

namespace core {

int clamp_static(int centipawns);

class NetworkEvaluator final : public Evaluator {
public:
    explicit NetworkEvaluator(nnue::Network network) : network_(std::move(network)) {}
    // The stateless path: a full refresh of the one position.
    int evaluate(const Board& board) const override;
    std::unique_ptr<EvalState> start(const Board& root) const override;

private:
    nnue::Network network_;
};

std::unique_ptr<Evaluator> load_network_evaluator(const std::string& path);

} // namespace core
