#pragma once

#include <cstdint>

// Clock to node budget. Everything here is a pure function: no clock is read,
// nothing is stored. The program that owns the clock (main.cpp) measures the
// speed and passes it in; the search only ever sees a node count.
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

}  // namespace core
