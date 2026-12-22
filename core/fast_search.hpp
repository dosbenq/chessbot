#pragma once

// The fast search (UCI option FastSearch, off by default): a second search, written from scratch for playing strength.
// It shares the rules, the evaluators and the UCI front end with the search in search.hpp and nothing else; that one
// stays the reference, and none of its options apply here.
//
// What it does: iterative deepening with aspiration windows and principal variation search; a shared transposition
// table that also remembers static evaluations; staged move generation, ordered by what earlier parts of the search
// learned (histories by move, by the moves before it, by pawn structure and by captured piece); a static evaluation
// corrected by how wrong it was in similar positions; and reductions, pruning and extensions that depend on all of these.
// core/docs/fast-search.md describes each part and what it was measured to be worth.
//
// With one thread and no clock the result depends only on the arguments and on what `memory` holds: the same position,
// limits and an empty memory give the same move, score and node count on every machine. Threads > 1, a clock
// (SearchOptions::timed) and a memory kept between moves are for games on a real clock ("Lichess mode", AGENTS.md).

#include <cstdint>
#include <memory>
#include <vector>

#include "search.hpp"

namespace core::fast {

// The transposition table and what each thread has learned about move ordering. Kept between the moves of a game, or
// emptied before every search for a result that does not depend on earlier ones.
class Memory {
public:
    Memory();
    ~Memory();
    Memory(const Memory&) = delete;
    Memory& operator=(const Memory&) = delete;
    void clear();
    struct Impl;
    std::unique_ptr<Impl> impl;
};

// As core::search(): `history` holds the positions since the last irreversible move, the root last; depth 0 and nodes 0
// mean no limit. Used from `options`: hash_mb (0: 64), threads, timed, soft_ms, hard_ms, endgame_scale and evaluator.
// `memory` must not be used by two searches at once.
Result search(const Board& board, const std::vector<Key>& history, int depth, std::uint64_t nodes,
              const SearchOptions& options, Memory& memory);

// The numbers of the search, all in one place: X(name, value, lowest, highest). Scores are in centipawns, reductions in
// 1/1024 of a ply. The ranges are for the tuner (core/tools/duel.cpp), which builds with CORE_TUNE.
#define CORE_FAST_PARAMS(X) \
    X(asp_delta, 12, 5, 40) \
    X(asp_grow, 45, 20, 150)               /* percent the window grows by after a failure */ \
    X(rfp_depth, 11, 6, 16)                /* reverse futility pruning */ \
    X(rfp_margin, 78, 30, 160) \
    X(rfp_improving, 70, 0, 160) \
    X(rfp_worsening, 20, 0, 80) \
    X(razor_base, 230, 80, 500) \
    X(razor_margin, 190, 60, 400) \
    X(null_base, 4, 2, 6)                  /* null move: reduction in plies */ \
    X(null_div, 3, 2, 6) \
    X(null_eval_div, 170, 80, 400) \
    X(null_margin, 14, 0, 40) \
    X(null_offset, 120, 0, 400) \
    X(probcut_margin, 190, 80, 400) \
    X(probcut_improving, 50, 0, 150) \
    X(lmp_base, 3, 1, 8)                   /* late move pruning */ \
    X(fut_depth, 11, 5, 16)                /* futility pruning of quiet moves */ \
    X(fut_base, 70, 0, 250) \
    X(fut_margin, 95, 40, 220) \
    X(fut_history, 128, 32, 512) \
    X(cap_fut_base, 190, 50, 400)          /* ... and of captures */ \
    X(cap_fut_margin, 170, 60, 350) \
    X(hist_prune, 3900, 1000, 9000) \
    X(see_quiet, 22, 8, 60) \
    X(see_noisy, 95, 40, 200) \
    X(see_history, 32, 8, 128) \
    X(sing_margin, 56, 16, 160)            /* singular extensions: 1/64 centipawn per ply */ \
    X(sing_pv, 60, 0, 160) \
    X(sing_double, 14, 0, 60) \
    X(sing_double_pv, 180, 40, 400) \
    X(sing_triple, 80, 30, 250) \
    X(lmr_quiet_base, 820, 0, 2000)        /* late move reductions */ \
    X(lmr_quiet_scale, 480, 250, 900) \
    X(lmr_noisy_base, 200, -500, 1500) \
    X(lmr_noisy_scale, 330, 150, 700) \
    X(lmr_not_improving, 700, 0, 2000) \
    X(lmr_cut, 1700, 0, 3500) \
    X(lmr_cut_no_move, 700, 0, 2500) \
    X(lmr_tt_pv, 1300, 0, 3000) \
    X(lmr_pv, 800, 0, 2500) \
    X(lmr_tt_noisy, 900, 0, 2500) \
    X(lmr_cutoffs, 900, 0, 2500) \
    X(lmr_check, 800, 0, 2500) \
    X(lmr_history, 110, 20, 300)           /* 1/1024 ply per 1,024 points of history */ \
    X(lmr_correction, 10, 0, 60)           /* ... per centipawn of correction */ \
    X(deeper_base, 40, 10, 120) \
    X(hist_mult, 230, 60, 600)             /* history bonus: per ply, less an offset, up to a limit */ \
    X(hist_offset, 180, 0, 600) \
    X(hist_max, 2200, 700, 4500) \
    X(malus_mult, 260, 60, 700) \
    X(malus_offset, 150, 0, 600) \
    X(malus_max, 2000, 500, 4500) \
    X(eval_hist, 12, 0, 40)                /* history from the change of the static evaluation */ \
    X(order_main, 128, 32, 256)            /* move ordering weights, out of 64 */ \
    X(order_pawn, 64, 16, 200) \
    X(order_cont1, 64, 16, 200) \
    X(order_cont2, 64, 16, 200) \
    X(order_cont4, 40, 0, 200) \
    X(order_check, 9000, 0, 30000) \
    X(order_threat, 110, 0, 400) \
    X(order_low_ply, 256, 0, 1024) \
    X(corr_pawn, 34, 0, 120)               /* evaluation correction: most centipawns from each table */ \
    X(corr_minor, 28, 0, 120) \
    X(corr_pieces, 32, 0, 120) \
    X(corr_cont, 28, 0, 120) \
    X(qs_futility, 170, 50, 400) \
    X(qs_see, -40, -200, 50) \
    X(x_cycle, 1, 0, 1) \
    X(x_scale, 64, 8, 200)                 /* evaluation: 1/64 */ \
    X(x_fade, 0, 0, 64)                    /* between searches: quiet history loses n/64 */ \
    X(x_material, 0, 0, 200)               /* evaluation less n/1024 per missing 8 pawns of material */ \
    X(x_cont4, 0, 0, 120)                  /* continuation correction, four plies back */ \
    X(x_small, 0, 0, 1000)                 /* cutoff by a shallower table score n over beta */ \
    X(x_early, 0, 0, 1)                    /* table cutoff: malus for the opponent's first quiet move */ \
    X(x_null_all, 0, 0, 1)                 /* null move also in all-nodes */ \
    X(x_null_cap, 3, 0, 8)                 /* most extra null move reduction from the evaluation */ \
    X(x_qs_hist, 0, 0, 10000)              /* capture search: skip evasions with a history below -n */ \
    X(x_corr_clip, 256, 64, 1024)          /* correction bonus factor, 1/128 per depth and point */ \
    X(x_prior, 96, 0, 400)                 /* bonus for the move that caused a fail low, 1/128 */ \
    X(x_pcm, 0, 0, 1)

struct Params {
#define CORE_FAST_FIELD(name, value, low, high) int name = value;
    CORE_FAST_PARAMS(CORE_FAST_FIELD)
#undef CORE_FAST_FIELD
};

#ifdef CORE_TUNE
// Tuning builds: the parameters of the searches that use `memory`.
Params& tuned(Memory& memory);
#endif

} // namespace core::fast
