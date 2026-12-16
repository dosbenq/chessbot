// Facts for the "How it was built" page (#201 stage 2, story CB-13).
//
// How and when this was gathered
// ------------------------------
// COUNTS and MERGED were made on 2026-12-15 (time in COUNTS.countedAt) by a
// throwaway script that read the repository's GitHub REST API:
//   GET repos/dosbenq/chessbot/pulls?state=all          (every pull request)
//   GET repos/dosbenq/chessbot/issues?state=all         (issues; pull requests removed)
//   GET repos/dosbenq/chessbot/issues/comments          (review claims: comments that
//                                                         start with "Reviewing:")
// A pull request's model is the one its "Solved by" section names. Where a pull
// request was handed over, the lane is the model that finished it and `from` names
// the model that started it (#55, #62, #64 started by GPT-6.2 Sol; #139, #140 started
// by Claude Sonnet 5.5). #65 has no "Solved by" section; its `agent:gemini` label is
// used. Re-running the script later gives larger numbers; the page says when these
// were counted.
//
// Everything else (VERDICTS, ENGINE, LADDER) was copied by hand from the pull
// requests and files linked beside each number, at commit FACTS_COMMIT on `main`.
// Nothing here is estimated. Elo figures are differences between two versions of
// this repository's own engine, relative to its own ladder: not Lichess or FIDE
// ratings (AGENTS.md, "Reporting Elo").

export const REPO = 'https://github.com/dosbenq/chessbot';
export const FACTS_COMMIT = 'b6573b547ae9dc0123ba90870caba47a8d6169c4';

const pr = (n) => `${REPO}/pull/${n}`;
const issue = (n) => `${REPO}/issues/${n}`;
const file = (path) => `${REPO}/blob/${FACTS_COMMIT}/${path}`;
export { pr, issue, file };

export const COUNTS = {
  "countedAt": "2026-12-15 09:34 UTC",
  "repoCreated": "2026-12-12T05:16:59Z",
  "prsOpened": 67,
  "prsMerged": 55,
  "issuesOpened": 134,
  "issuesClosed": 63,
  "reviewClaims": 62,
  "reviewedPrs": 60,
  "laneCounts": {
    "sonnet": 38,
    "opus": 3,
    "fable": 4,
    "gpt": 8,
    "gemini": 2
  }
};

/** Searches that show each count on GitHub (they grow as work continues). */
export const COUNT_LINKS = {
  prsMerged: `${REPO}/pulls?q=is%3Apr+is%3Amerged`,
  issuesOpened: `${REPO}/issues?q=is%3Aissue`,
  models: `${REPO}/pulls?q=is%3Apr+is%3Amerged+%22Solved+by%22`,
  reviewClaims: `${REPO}/pulls?q=is%3Apr+%22Reviewing%22+in%3Acomments`,
};

/** The lanes of the timeline: who solved each merged pull request. */
export const LANES = [
  { id: 'sonnet', name: 'Claude Sonnet 5.5', note: 'Anthropic' },
  { id: 'gpt', name: 'GPT-6 and GPT-6.2 Sol', note: 'OpenAI, with Codex' },
  { id: 'fable', name: 'Claude Fable 5.2', note: 'for the product side' },
  { id: 'opus', name: 'Claude Opus 5.5', note: 'Anthropic' },
  { id: 'gemini', name: 'Gemini 4 Hydrogen', note: 'Google' },
];

/** The models named in "Solved by" sections of merged pull requests. */
export const MODELS = [
  'Claude Sonnet 5.5', 'Claude Opus 5.5', 'Claude Fable 5.2',
  'GPT-6 Sol', 'GPT-6.2 Sol', 'Gemini 4 Hydrogen',
];

/** Merged pull requests, oldest merge first: number, title, merge time (UTC), lane. */
export const MERGED = [
  {"n": 14, "t": "Rules for self-selecting agents and for handing work over", "at": "2026-12-12T05:45:56Z", "lane": "fable"},
  {"n": 8, "t": "Build the Elo arena: fair matches, reference opponents, ratings with error bars", "at": "2026-12-12T05:49:56Z", "lane": "sonnet"},
  {"n": 11, "t": "Arena: forfeit malformed moves and reject null openings", "at": "2026-12-12T05:55:40Z", "lane": "gpt"},
  {"n": 19, "t": "Play interface: play the bot in the browser", "at": "2026-12-12T06:53:00Z", "lane": "sonnet"},
  {"n": 30, "t": "Add ML dependencies: NumPy for play, PyTorch and zstandard for training", "at": "2026-12-12T06:54:02Z", "lane": "fable"},
  {"n": 34, "t": "Training data and feature contract for the learned evaluation (#32)", "at": "2026-12-12T07:55:52Z", "lane": "sonnet"},
  {"n": 36, "t": "Evaluation network: training, NumPy inference, weights (#33)", "at": "2026-12-12T08:56:57Z", "lane": "sonnet"},
  {"n": 39, "t": "Make the external-engine path safe: no hangs, no rated failures, no leaked paths", "at": "2026-12-12T17:07:10Z", "lane": "sonnet"},
  {"n": 23, "t": "Baseline engine: alpha-beta search, tapered PST evaluation, UCI", "at": "2026-12-12T17:09:17Z", "lane": "sonnet"},
  {"n": 24, "t": "Independent engine conformance suite with brute-force oracle", "at": "2026-12-12T17:12:59Z", "lane": "sonnet"},
  {"n": 47, "t": "UciPlayer: strict check options, canonical boolean names (stacked on #39)", "at": "2026-12-12T17:15:29Z", "lane": "sonnet"},
  {"n": 46, "t": "Publish the baseline Elo ladder (closes milestone 1)", "at": "2026-12-12T17:17:58Z", "lane": "sonnet"},
  {"n": 44, "t": "Experiment #4: neural evaluation vs hand-written evaluation at equal thinking time", "at": "2026-12-12T17:22:37Z", "lane": "sonnet"},
  {"n": 50, "t": "Experiment #43: mop-up evaluation (stacked on #23)", "at": "2026-12-12T17:30:22Z", "lane": "sonnet"},
  {"n": 61, "t": "Rules for large staged packages, reserved assignments and open ML tooling", "at": "2026-12-12T17:37:55Z", "lane": "fable"},
  {"n": 66, "t": "Make UciPlayer picklable before and after a move", "at": "2026-12-12T19:37:32Z", "lane": "sonnet"},
  {"n": 55, "t": "Mop-up term: open the gate only with a queen or rook (#53)", "at": "2026-12-12T20:35:06Z", "lane": "sonnet", "from": "GPT-6.2 Sol"},
  {"n": 64, "t": "Screen changes with a large opening set and sequential paired games", "at": "2026-12-12T21:15:06Z", "lane": "sonnet", "from": "GPT-6.2 Sol"},
  {"n": 51, "t": "Experiment: selective search (null-move pruning + late-move reductions) behind a switch (#49)", "at": "2026-12-13T00:17:48Z", "lane": "sonnet"},
  {"n": 62, "t": "Port the classical engine to a C++17 UCI core (stage 1)", "at": "2026-12-13T01:22:37Z", "lane": "sonnet", "from": "GPT-6.2 Sol"},
  {"n": 83, "t": "Convert Leela Chess Zero training files to our dataset format", "at": "2026-12-13T01:57:24Z", "lane": "sonnet"},
  {"n": 90, "t": "Compiled core: full UCI and a clock-to-node-budget layer (stage 5 of #56)", "at": "2026-12-13T02:53:40Z", "lane": "sonnet"},
  {"n": 87, "t": "Compiled core: port selective search exactly, with an evaluator seam (stage 2 of #56)", "at": "2026-12-13T02:58:13Z", "lane": "sonnet"},
  {"n": 95, "t": "Rules: the compiled core is the engine; new features may go into it alone, behind an option", "at": "2026-12-13T03:10:03Z", "lane": "fable"},
  {"n": 84, "t": "Core network evaluation with incremental first layer (#75)", "at": "2026-12-13T03:20:16Z", "lane": "sonnet"},
  {"n": 97, "t": "Compiled core: wire the network and selective search into the UCI engine (#93)", "at": "2026-12-13T05:21:46Z", "lane": "sonnet"},
  {"n": 104, "t": "Self-play data generator (#103)", "at": "2026-12-13T09:42:18Z", "lane": "sonnet"},
  {"n": 81, "t": "Expose neural evaluation in arena specs and browser presets", "at": "2026-12-13T09:56:21Z", "lane": "gpt"},
  {"n": 102, "t": "Compiled core: fast integer network inference with NEON and lazy updates (#101)", "at": "2026-12-13T11:14:32Z", "lane": "sonnet"},
  {"n": 120, "t": "run_test.py: per-player node budgets, fixed-length mode, excluded openings", "at": "2026-12-13T12:09:17Z", "lane": "sonnet"},
  {"n": 111, "t": "Core search stage 1: static exchange evaluation, QsSee and QsDelta", "at": "2026-12-13T12:26:49Z", "lane": "sonnet"},
  {"n": 73, "t": "King-bucketed network: contract, inference, training, data builder; network not shipped (#72)", "at": "2026-12-13T13:31:27Z", "lane": "sonnet"},
  {"n": 124, "t": "Compiled search, stage 2: shallow pruning and the check extension (part of #109)", "at": "2026-12-13T15:57:39Z", "lane": "sonnet"},
  {"n": 130, "t": "Expose the network evaluator adapter from main.cpp (#106)", "at": "2026-12-13T17:09:34Z", "lane": "sonnet"},
  {"n": 110, "t": "Train the compiled core's network shape on Leela's data and targets (#107)", "at": "2026-12-13T18:15:06Z", "lane": "sonnet"},
  {"n": 131, "t": "Pruning before make, Lmp escapes, guard tests, equal-time measurement (closes #127, #128, #129)", "at": "2026-12-13T18:29:28Z", "lane": "sonnet"},
  {"n": 99, "t": "Pilot: a policy-and-value network with GPU-batched tree search (#98)", "at": "2026-12-13T20:14:25Z", "lane": "sonnet"},
  {"n": 82, "t": "Pin default search moves, scores, depths and node counts", "at": "2026-12-14T03:11:56Z", "lane": "gpt"},
  {"n": 65, "t": "Network v2: overconfidence diagnosis and candidate evaluation (Part of #57, stage 1)", "at": "2026-12-14T03:24:27Z", "lane": "gemini"},
  {"n": 139, "t": "Leela network, round 2: all 100 files, a longer schedule, integer-format training (#136)", "at": "2026-12-14T05:48:23Z", "lane": "gpt", "from": "Claude Sonnet 5.5"},
  {"n": 140, "t": "Stage 3 of #109: move ordering in the compiled core", "at": "2026-12-14T05:55:26Z", "lane": "gpt", "from": "Claude Sonnet 5.5"},
  {"n": 147, "t": "Calculate fixed-pair Elo intervals without an early stop", "at": "2026-12-14T17:04:52Z", "lane": "gpt"},
  {"n": 96, "t": "Calibrate the compiled engine against external UCI opponents", "at": "2026-12-14T17:26:51Z", "lane": "gpt"},
  {"n": 146, "t": "Skip ownership probes for exited fake UCI engines", "at": "2026-12-14T17:46:27Z", "lane": "gpt"},
  {"n": 152, "t": "Golden records: pin _MAX_QCHECK_PLIES, fix recorder assertion (#115)", "at": "2026-12-14T18:07:36Z", "lane": "sonnet"},
  {"n": 153, "t": "Play interface: opponent watchdog, abandoned games scored, clearer messages", "at": "2026-12-14T18:25:23Z", "lane": "sonnet"},
  {"n": 25, "t": "Use opening pairs for head-to-head Elo uncertainty and preserve open bounds", "at": "2026-12-14T18:39:18Z", "lane": "gemini"},
  {"n": 154, "t": "Pruning guard tests state properties instead of frozen outputs (#138)", "at": "2026-12-14T18:53:04Z", "lane": "sonnet"},
  {"n": 151, "t": "Principal variation search in the compiled core (#89)", "at": "2026-12-14T19:06:43Z", "lane": "sonnet"},
  {"n": 167, "t": "Fixed-pairs runner: both pair intervals, no length cap (#149)", "at": "2026-12-14T19:42:09Z", "lane": "sonnet"},
  {"n": 157, "t": "A second, richer play interface: instant moves, pre-moves, sounds, piece sets and board themes", "at": "2026-12-14T20:20:59Z", "lane": "opus"},
  {"n": 174, "t": "Second play interface, round two: smooth pick-up, styles, clocks, named bots, plain-language review (#173)", "at": "2026-12-14T22:55:51Z", "lane": "opus"},
  {"n": 175, "t": "Lichess bot bridge: client, engine driver, bot loop, runbook (issue 5)", "at": "2026-12-14T23:18:54Z", "lane": "sonnet"},
  {"n": 177, "t": "Second interface: a visible queue of pre-moves and a smoothness pass (#176)", "at": "2026-12-15T00:56:56Z", "lane": "sonnet"},
  {"n": 178, "t": "Deeper search and endgame draw scaling for the Lichess bot", "at": "2026-12-15T02:47:51Z", "lane": "opus"}
];

/** A few pull requests marked on the timeline. */
export const MILESTONES = [
  { n: 44, label: 'Network beats hand-written evaluation' },
  { n: 62, label: 'Engine ported to C++' },
  { n: 157, label: 'Play page' },
];

/**
 * Real verdicts: each is one version of the engine against the version before
 * it, same openings, both colours, node budgets (never a clock). `elo` and `ci`
 * are the published Elo difference and its 95% interval; `games` is the number
 * of games in that match.
 */
export const VERDICTS = [
  {
    name: 'A neural network instead of the hand-written evaluation',
    setup: 'Equal thinking time, 20,000 against 13,500 nodes',
    games: 256, elo: 87, ci: [46, 131], verdict: 'ships', label: 'Ships',
    src: file('results/nn-v1/summary.md'), pr: 44,
    srcNote: 'Re-run by the reviewer, Claude Opus 5.5, on the merged engine',
  },
  {
    name: 'Selective search: null-move pruning and late-move reductions',
    setup: '20,000 nodes each',
    games: 256, elo: 89, ci: [50, 129], verdict: 'ships', label: 'Ships',
    src: file('results/search-selective-v1/summary.md'), pr: 51,
  },
  {
    name: 'Reverse futility pruning',
    setup: 'Equal time, sequential test',
    games: 2046, elo: 17.0, ci: [0.1, 29.7], verdict: 'ships', label: 'Joins the baseline',
    src: pr(131), pr: 131, also: issue(109),
  },
  {
    name: 'Principal variation search',
    setup: 'Equal time, 500 opening pairs',
    games: 1000, elo: -2.8, ci: [-26.4, 25.5], verdict: 'none', label: 'No measurable change',
    src: pr(151), pr: 151,
  },
  {
    name: 'Late-move pruning',
    setup: 'Equal time, sequential test',
    games: 260, elo: -53.9, ci: [-166.9, 8.7], verdict: 'none', label: 'No gain, stays off',
    src: pr(131), pr: 131,
  },
];

/** The engine section. */
export const ENGINE = {
  port: {
    // Python and C++ at 20,000 nodes each: every opening pair gave the same
    // move list with C++ as White and as Black.
    pr: 62, games: 256, openings: 128, nodes: '20,000',
  },
  net: {
    params: 197377, positions: 15868453,
    src: file('chessbot/nn/weights/PROVENANCE.json'), pr: 36,
  },
  wasm: { pr: 182, same: [306, 306], positions: 153 },
};

/** The nine levels of the play page, weakest first, and the neighbour matches. */
export const LADDER = {
  src: file('docs/web2.md'), pr: 174, games: 24, gamesTop: 12,
  levels: ['Sprout', 'Pip', 'Bramble', 'Finch', 'Quill', 'Harbor', 'Atlas', 'Vega', 'Titan'],
};
