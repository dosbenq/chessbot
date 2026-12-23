#pragma once

#include <chrono>
#include <cstdint>

namespace core {

// The one place in the search code that reads a clock (a steady one), kept in its own header so that the
// rule "the search and the evaluation never read a clock" can still be checked by a scan of their sources.
// It is used only by ClockSearch ("Lichess mode", AGENTS.md): with that option off no Stopwatch is ever
// asked for the time, so the search is what it was before the option existed.
class Stopwatch {
public:
    std::int64_t elapsed_ms() const {
        return std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - start_).count();
    }

private:
    std::chrono::steady_clock::time_point start_ = std::chrono::steady_clock::now();
};

} // namespace core
