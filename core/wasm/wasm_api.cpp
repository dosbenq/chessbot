// The WebAssembly entry of the compiled core (issue #179, stage 2).
//
// This file compiles core/main.cpp itself, with its `main` renamed, so the browser build uses
// the very same option table, `setoption` parsing, EvalFile loading and `position` parsing as
// the native UCI program. Nothing here changes how a move is chosen: `cb_analyse` calls the same
// `search()` with `Engine::search_options()`, exactly as `go nodes N` does, and formats the
// score with the same `print_info`. It never reads a clock: the native `go` reads one only to
// report time or to turn a clock into a node budget, and neither applies to a node limit.
//
// Exported C functions (core/wasm/engine-worker.js is the JavaScript side):
//   cb_setoption("name Hash value 64")              -> {"ok":true} or {"error":"..."}
//   cb_analyse("fen <6 fields> [moves ...]", nodes) -> {"bestmove":..,"score":..,...}
// Both answer JSON text; the pointer stays valid until the next call.

// Include everything core/main.cpp includes first, so that renaming `main` below can only
// touch main.cpp's own definition (the headers are already included and are not read again).
#include "../network_evaluator.hpp"
#include "../search.hpp"
#include "../timeman.hpp"

#include <algorithm>
#include <cctype>
#include <charconv>
#include <chrono>
#include <cstdint>
#include <iostream>
#include <memory>
#include <optional>
#include <sstream>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

// Renamed, `main` loses its implicit `return 0`; the function is never called here.
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wreturn-type"
#define main chessbot_core_uci_main
#include "../main.cpp"
#undef main
#pragma clang diagnostic pop

#include <emscripten/emscripten.h>

namespace {

// One engine for the life of the module, like one UCI process. Options persist between
// searches; every search builds its own tables (core/README.md), so each call is fresh.
Engine& engine() {
    static Engine instance;
    return instance;
}

std::string& reply() {
    static std::string text;
    return text;
}

std::string json_string(const std::string& s) {
    std::string out = "\"";
    for (unsigned char c : s) {
        if (c == '"' || c == '\\') { out += '\\'; out += static_cast<char>(c); }
        else if (c < 0x20) {
            static const char hex[] = "0123456789abcdef";
            out += "\\u00";
            out += hex[c >> 4];
            out += hex[c & 15];
        } else out += static_cast<char>(c);
    }
    return out + "\"";
}

const char* answer(std::string text) {
    reply() = std::move(text);
    return reply().c_str();
}

const char* error(const std::exception& e) {
    return answer("{\"error\":" + json_string(e.what()) + "}");
}

}  // namespace

extern "C" {

// `args` is what follows `setoption` on a UCI line: "name <id> [value <x>]".
EMSCRIPTEN_KEEPALIVE const char* cb_setoption(const char* args) {
    try {
        std::istringstream in(args);
        engine().set_option(in);
        return answer("{\"ok\":true}");
    } catch (const std::exception& e) {
        return error(e);
    }
}

// `position_args` is what follows `position` on a UCI line: "startpos [moves ...]" or
// "fen <six fields> [moves ...]". `nodes` is the node limit (a double, so that JavaScript
// numbers pass unchanged; it is converted to an integer and must be at least 1).
EMSCRIPTEN_KEEPALIVE const char* cb_analyse(const char* position_args, double nodes) {
    try {
        if (!(nodes >= 1) || nodes > 9007199254740992.0) throw std::invalid_argument("nodes must be at least 1");
        std::istringstream in(position_args);
        const Position pos = position(in);
        const std::uint64_t limit = static_cast<std::uint64_t>(nodes);
        // As `go`: a position with no legal move answers 0000 and searches nothing.
        if (!pos.board.has_legal_move())
            return answer("{\"bestmove\":\"0000\",\"score\":null,\"mate\":null,\"depth\":0,\"nodes\":0,"
                          "\"info\":null,\"pv\":[]}");
        const Result result = search(pos.board, pos.history, 0, limit, engine().search_options());

        // The `info` line exactly as the native `go nodes N` prints it (no time: not timed).
        std::ostringstream info;
        std::streambuf* saved = std::cout.rdbuf(info.rdbuf());
        print_info(result, std::nullopt);
        std::cout.rdbuf(saved);
        std::string line = info.str();
        if (!line.empty() && line.back() == '\n') line.pop_back();

        // Score in centipawns from the side to move, or mate in moves (negative: being mated),
        // with the same thresholds as print_info.
        std::string cp = "null", mate = "null";
        if (result.score > 29872) mate = std::to_string((30000 - result.score + 1) / 2);
        else if (result.score < -29872) mate = std::to_string(-((30000 + result.score + 1) / 2));
        else cp = std::to_string(result.score);

        const std::string move = result.move.uci();
        return answer("{\"bestmove\":" + json_string(move) + ",\"score\":" + cp + ",\"mate\":" + mate +
                      ",\"raw\":" + std::to_string(result.score) + ",\"depth\":" + std::to_string(result.depth) +
                      ",\"nodes\":" + std::to_string(result.nodes) + ",\"info\":" + json_string(line) +
                      ",\"pv\":[" + json_string(move) + "]}");
    } catch (const std::exception& e) {
        return error(e);
    }
}

}  // extern "C"
