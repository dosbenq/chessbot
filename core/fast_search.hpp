#pragma once

// The fast search (UCI option FastSearch, off by default): a second search, written from scratch for playing strength.
// It shares the rules, the evaluators and the UCI front end with the search in search.hpp and nothing else; that one
// stays the reference, and none of its options apply here.
//
// What it does: iterative deepening with aspiration windows and principal variation search; a shared transposition
// table that also remembers static evaluations; staged move generation, ordered by what earlier parts of the search
// learned (histories by move, by the moves before it, by pawn structure and by captured piece); a static evaluation
// corrected by how wrong it was in similar positions; and reductions, pruning and extensions that depend on all of these.
// core/docs/fast-search.md describes the parts and gives the measurements.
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
    X(asp_delta, 25, 5, 40) \
    X(asp_grow, 51, 20, 150)               /* percent the window grows by after a failure */ \
    X(rfp_depth, 12, 6, 16)                /* reverse futility pruning */ \
    X(rfp_margin, 100, 30, 160) \
    X(rfp_improving, 45, 0, 160) \
    X(rfp_worsening, 25, 0, 80) \
    X(razor_base, 213, 80, 500) \
    X(razor_margin, 261, 60, 400) \
    X(null_base, 5, 2, 9)                  /* null move: reduction in plies */ \
    X(null_div, 4, 2, 6) \
    X(null_eval_div, 164, 80, 400) \
    X(null_margin, 18, 0, 40) \
    X(null_offset, 202, 0, 400) \
    X(probcut_margin, 87, 20, 400) \
    X(probcut_improving, 34, 0, 150) \
    X(lmp_base, 2, 1, 8)                   /* late move pruning */ \
    X(fut_depth, 11, 5, 16)                /* futility pruning of quiet moves */ \
    X(fut_base, 11, 0, 250) \
    X(fut_margin, 50, 40, 220) \
    X(fut_history, 66, 32, 512) \
    X(cap_fut_base, 139, 0, 400)          /* ... and of captures */ \
    X(cap_fut_margin, 94, 20, 350) \
    X(hist_prune, 2492, 1000, 9000) \
    X(see_quiet, 22, 8, 60) \
    X(see_noisy, 142, 40, 200) \
    X(see_history, 44, 8, 128) \
    X(sing_margin, 37, 4, 160)            /* singular extensions: 1/64 centipawn per ply */ \
    X(sing_pv, 91, 0, 160) \
    X(sing_double, 4, 0, 60) \
    X(sing_double_pv, 183, 40, 400) \
    X(sing_triple, 137, 30, 250) \
    X(lmr_quiet_base, 506, 0, 2000)        /* late move reductions */ \
    X(lmr_quiet_scale, 517, 250, 900) \
    X(lmr_noisy_base, -194, -500, 1500) \
    X(lmr_noisy_scale, 214, 150, 700) \
    X(lmr_not_improving, 850, 0, 2000) \
    X(lmr_cut, 81, 0, 3500) \
    X(lmr_cut_no_move, 627, 0, 2500) \
    X(lmr_tt_pv, 650, 0, 3000) \
    X(lmr_pv, 1539, 0, 2500) \
    X(lmr_tt_noisy, 922, 0, 2500) \
    X(lmr_cutoffs, 335, 0, 2500) \
    X(lmr_check, 998, 0, 2500) \
    X(lmr_history, 102, 20, 300)           /* 1/1024 ply per 1,024 points of history */ \
    X(lmr_correction, 2, 0, 60)            /* ... per centipawn of correction */ \
    X(deeper_base, 60, 10, 120) \
    X(hist_mult, 316, 60, 600)             /* history bonus: per ply, less an offset, up to a limit */ \
    X(hist_offset, 73, 0, 600) \
    X(hist_max, 2712, 700, 4500) \
    X(malus_mult, 565, 60, 700) \
    X(malus_offset, 172, 0, 600) \
    X(malus_max, 1409, 500, 4500) \
    X(eval_hist, 17, 0, 40)                /* history from the change of the static evaluation */ \
    X(order_main, 41, 32, 256)             /* move ordering weights, out of 64 */ \
    X(order_pawn, 49, 0, 200) \
    X(order_cont1, 72, 16, 200) \
    X(order_cont2, 81, 16, 200) \
    X(order_cont4, 53, 0, 200) \
    X(order_check, 11231, 0, 30000) \
    X(order_threat, 89, 0, 400) \
    X(order_low_ply, 261, 0, 1024) \
    X(corr_pawn, 51, 0, 120)               /* evaluation correction: most centipawns from each table */ \
    X(corr_minor, 35, 0, 120) \
    X(corr_pieces, 77, 0, 120) \
    X(corr_cont, 63, 0, 120) \
    X(qs_futility, 155, 50, 400) \
    X(qs_see, 25, -200, 50) \
    X(fade, 6, 0, 32)                      /* between searches: quiet history loses n/64 */ \
    X(material, 16, 0, 150)                /* evaluation less n/1024 per missing 8 pawns of material */ \
    X(corr_cont4, 32, 0, 120)              /* continuation correction, four plies back */ \
    X(early_malus, 1, 0, 1)                /* table cutoff: malus for the opponent's early quiet move */ \
    X(null_cap, 6, 0, 8)                   /* most extra null move reduction from the evaluation */ \
    X(qs_hist, 4624, 500, 12000)           /* capture search: skip evasions with a history below -n */ \
    X(corr_rate, 465, 64, 800)             /* correction bonus factor, 1/128 per depth and point */ \
    X(prior_bonus, 142, 0, 300)            /* bonus for the move that caused a fail low, 1/128 */ \
    X(lmr_captured, 44, 0, 160)            /* captures: the captured piece's value in the reduction, 1/64 */ \
    X(lmr_first, 5778, 2000, 9000)         /* first move: one ply less when the reduction exceeds n */ \
    X(lmr_window, 451, 0, 1500)            /* less reduction in a window as wide as the root's */ \
    X(hist_start, 364, 0, 1500)            /* follow-up and pawn histories start at -n */ \
    X(scale, 100, 60, 160)                 /* evaluation, in percent */ \
    X(stat_main, 128, 0, 384)              /* weight of the from-to history in a move's history, 1/64 */ \
    X(hind_margin, 170, 40, 400)           /* one ply less when both sides' evaluations add up to more */ \
    X(quiet_floor, 9000, 2000, 20000)      /* quiet moves below -n wait until after the losing captures */ \
    X(order_victim, 1024, 256, 3000)       /* captures: weight of the captured piece's value, 1/64 */ \
    X(cut_bonus, 64, 0, 200)               /* bonus for the table move at a table cutoff, 1/128 */ \
    X(rfp_correction, 64, 0, 256)          /* reverse futility: margin by the size of the correction, 1/128 */ \
    X(lmp_growth, 64, 24, 160)             /* late move pruning: moves per depth squared, 1/64 */ \
    X(lmr_bad, 0, -1000, 1500)             /* moves handed out last: more reduction */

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
