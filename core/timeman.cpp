#include "timeman.hpp"

#include <algorithm>

namespace core {
namespace {
// Clamps keep every product far below 2^63 whatever a GUI sends.
constexpr std::int64_t max_ms = 1'000'000'000;  // about 11 days
constexpr std::uint64_t max_nps = 10'000'000'000ULL;
constexpr int max_overhead_ms = 1'000'000;
constexpr int max_moves_left = 100;

std::int64_t clamp_ms(std::int64_t ms) { return std::clamp<std::int64_t>(ms, 0, max_ms); }
}  // namespace

std::int64_t allotted_ms(const ClockState& clock, int overhead_ms) {
    const std::int64_t overhead = std::clamp(overhead_ms, 0, max_overhead_ms);
    const std::int64_t usable = std::max<std::int64_t>(0, clamp_ms(clock.time_ms) - overhead);
    const int moves_left =
        std::clamp(clock.moves_to_go > 0 ? clock.moves_to_go : default_moves_left, 1, max_moves_left);
    // An equal share of the time left plus half of the increment. The increment
    // arrives only after the move, so `usable` still bounds what may be spent.
    const std::int64_t share = usable / moves_left + clamp_ms(clock.inc_ms) / 2;
    // Keep half in reserve unless this is the last move before the next control.
    const std::int64_t cap = moves_left == 1 ? usable : usable / 2;
    return std::min(share, cap);
}

std::uint64_t nodes_for_ms(std::int64_t ms, const Speed& speed) {
    const auto nps = std::min(speed.nps, max_nps);
    const auto pct = static_cast<std::uint64_t>(std::clamp(speed.safety_percent, 1, 100));
    const auto m = static_cast<std::uint64_t>(clamp_ms(ms));
    const std::uint64_t nodes = (m / 1000 * nps + m % 1000 * nps / 1000) * pct / 100;
    return std::max<std::uint64_t>(nodes, 1);
}

std::uint64_t node_budget(const ClockState& clock, const Speed& speed) {
    return nodes_for_ms(allotted_ms(clock, speed.overhead_ms), speed);
}

std::uint64_t movetime_budget(std::int64_t movetime_ms, const Speed& speed) {
    const std::int64_t overhead = std::clamp(speed.overhead_ms, 0, max_overhead_ms);
    return nodes_for_ms(std::max<std::int64_t>(0, clamp_ms(movetime_ms) - overhead), speed);
}

TimeLimits clock_limits(const ClockState& clock, int overhead_ms) {
    const std::int64_t overhead = std::clamp(overhead_ms, 0, max_overhead_ms);
    const std::int64_t avail = std::max<std::int64_t>(0, clamp_ms(clock.time_ms) - overhead);
    TimeLimits limits;
    if (clock.moves_to_go <= 0 && clamp_ms(clock.inc_ms) == 0) {
        // Sudden death (no increment, no moves-to-go): every later move still costs network
        // and bridge latency that no search can save, so hold back a reserve of up to 3 s for
        // it and plan for a longer game. (A 3+0 game was lost on time with the plain rule.)
        const std::int64_t reserve = std::min<std::int64_t>(avail / 2, sudden_death_reserve_ms);
        const std::int64_t spend = avail - reserve;
        const std::int64_t soft = spend / sudden_death_moves_left;
        limits.hard_ms = std::min(3 * soft, spend / 5);
        limits.soft_ms = std::min(soft, limits.hard_ms);
        return limits;
    }
    const int moves_left =
        std::clamp(clock.moves_to_go > 0 ? clock.moves_to_go : clock_moves_left, 1, max_moves_left);
    const std::int64_t soft = avail / moves_left + clamp_ms(clock.inc_ms) * 3 / 4;
    limits.hard_ms = std::min(5 * soft, avail * 2 / 5);
    limits.soft_ms = std::min(soft, limits.hard_ms);
    return limits;
}

TimeLimits movetime_limits(std::int64_t movetime_ms, int overhead_ms) {
    const std::int64_t overhead = std::clamp(overhead_ms, 0, max_overhead_ms);
    const std::int64_t ms = std::max<std::int64_t>(0, clamp_ms(movetime_ms) - overhead);
    return {ms, ms};
}

}  // namespace core
