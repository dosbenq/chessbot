#pragma once

#include <cstdint>

// Clock to node budget (and, for the ClockSearch option, to time limits).
// Everything here is a pure function: no clock is read, nothing is stored. The
// program that owns the clock (main.cpp) measures the speed and passes it in;
// the search sees a node count, or, only under ClockSearch ("Lichess mode"),
// the two time limits computed below.
namespace core {

struct ClockState {
    std::int64_t time_ms = 0;  // time left for the side to move (may be <= 0)
    std::int64_t inc_ms = 0;   // increment added after each move
    int moves_to_go = 0;       // moves until the next time control; 0 means none
};

struct Speed {
    std::uint64_t nps = 0;     // measured nodes per second; 0 means unknown
    int overhead_ms = 30;      // reserved per move for I/O and scheduling delay
    int safety_percent = 70;   // share of the measured speed we plan to rely on
};

constexpr int default_moves_left = 30;  // horizon when the clock has no moves-to-go

// Milliseconds this move may take: never more than time_ms - overhead_ms and
// never negative. Rises with time_ms and inc_ms, falls as moves_to_go falls.
std::int64_t allotted_ms(const ClockState& clock, int overhead_ms);

// Nodes that `ms` milliseconds buy at the planned speed. At least 1.
std::uint64_t nodes_for_ms(std::int64_t ms, const Speed& speed);

// Node budget for a game clock (go wtime/btime/winc/binc/movestogo), and for a
// fixed time (go movetime). Both are at least 1, since depth one always completes.
std::uint64_t node_budget(const ClockState& clock, const Speed& speed);
std::uint64_t movetime_budget(std::int64_t movetime_ms, const Speed& speed);

// ---- ClockSearch ("Lichess mode"): time limits instead of a node budget.

constexpr int clock_moves_left = 25;  // horizon when the clock has no moves-to-go
constexpr int sudden_death_moves_left = 40;          // horizon with no increment and no moves-to-go
constexpr std::int64_t sudden_death_reserve_ms = 3000;  // latency reserve with no increment (at most half the clock)

// soft_ms: do not start a new iteration once this much of the move has been used.
// hard_ms: abort the running iteration at this point. Both count from the moment
// the `go` arrived, are never negative, and soft_ms <= hard_ms.
struct TimeLimits {
    std::int64_t soft_ms = 0;
    std::int64_t hard_ms = 0;
};

// avail = max(0, time - overhead); soft = avail / (movestogo or 25) + 3/4 inc;
// hard = min(5 soft, 2/5 avail); soft is then at most hard. The increment arrives
// only after the move, so hard never exceeds 40% of what is really left.
TimeLimits clock_limits(const ClockState& clock, int overhead_ms);

// `go movetime T`: soft = hard = max(0, T - overhead).
TimeLimits movetime_limits(std::int64_t movetime_ms, int overhead_ms);

// The soft limit after an iteration, from how many iterations in a row the best
// move has been the same (0: it just changed; negative: no earlier iteration
// to compare with, x1). Changed: x1.5; stable for four or
// more iterations: x0.7; otherwise x1. Never above hard_ms.
// Header-only: search.cpp uses it and the measurement tools link search.cpp without timeman.cpp.
inline std::int64_t adjusted_soft_ms(const TimeLimits& limits, int stable_iterations) {
    std::int64_t soft = limits.soft_ms;
    if (stable_iterations == 0) soft = soft * 3 / 2;
    else if (stable_iterations >= 4) soft = soft * 7 / 10;
    return soft < limits.hard_ms ? soft : limits.hard_ms;
}

}  // namespace core
