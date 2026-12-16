// Runs the JavaScript side of the parity test (tests/gaps/test_js_parity.py):
//
//   node site/js/gaps/test/parity-runner.mjs cases.json > out.json
//
// `cases.json` holds scripted inputs: engine answers recorded in a table (so no engine is
// needed), records to classify, positions to take apart. The output has the same shape as the
// Python side's, for the test to compare. Also used by parity.test.mjs against the golden file.

import { readFileSync } from 'node:fs';
import { Position, moveFromUci, moveUci, WHITE, BLACK } from '../board.js';
import { analyseGames, EngineAnalyzer } from '../index.js';
import { classifyMove, shelter } from '../classify.js';
import * as analyseModule from '../analyse.js';
import * as classifyModule from '../classify.js';
import { MoveRecord } from '../analyse.js';
import { makeEvaluation } from '../analyse.js';
import { exchangeGain, motifAfter, settled, threats, withTurn } from '../facts.js';

/** An engine that answers from a recorded table, and fails on any question not in it. */
export function tableEngine(table) {
  const asked = new Set();
  return {
    asked,
    async analyse({ fen, nodes }) {
      const key = `${fen}|${nodes}`;
      asked.add(key);
      if (!(key in table)) throw new Error(`the table has no answer for ${key}`);
      const a = table[key];
      return { bestmove: a.bestmove, score: a.score, mate: a.mate, pv: a.pv ?? [a.bestmove], nodes };
    },
  };
}

const evaluationFrom = (e) => makeEvaluation({ cp: e.cp, mate: e.mate, nodes: e.nodes ?? 0, engine: e.engine ?? '', winner: e.winner, best: e.best, pv: e.pv ?? [] });

/** Rebuild a MoveRecord from the JSON the Python test wrote. */
export function recordFrom(r) {
  return new MoveRecord({
    ply: r.ply, moveNumber: r.move_number, color: r.color === 'white', fen: r.fen, move: r.move, san: r.san,
    before: evaluationFrom(r.before), after: evaluationFrom(r.after),
    expectedBefore: r.expected_before, expectedAfter: r.expected_after, drop: r.drop, severity: r.severity,
    endgameGuard: r.endgame_guard, clock: r.clock, initialClock: r.initial_clock, result: r.result,
    bestLine: r.best_line, replyLine: r.reply_line,
  });
}

/** What the primitives say about one position (compared with the Python functions of explain.py). */
export function primitives(fen) {
  const board = Position.fromFen(fen);
  const moves = board.legalMoves.map((m) => [moveUci(m), m]).sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const asMap = (m) => (m === null ? null : [...m.entries()].sort((a, b) => a[0] - b[0]));
  const out = {
    fen: board.fen(), check: board.isCheck(), over: board.isGameOver(), insufficient: board.isInsufficientMaterial(),
    mate: board.isCheckmate(), stalemate: board.isStalemate(),
    castling: [board.hasCastlingRights(WHITE), board.hasCastlingRights(BLACK)],
    shelter: [shelter(board, WHITE), shelter(board, BLACK)],
    settled: [settled(board, WHITE), settled(board, BLACK)],
    threats: [WHITE, BLACK].map((victim) => {
      const turned = withTurn(board, !victim);
      return turned === null ? null : asMap(threats(turned, victim));
    }),
    moves: moves.map(([uci, m]) => {
      const capture = board.isCapture(m);
      return {
        uci, san: board.san(m), capture, ep: board.isEnPassant(m), castling: board.isCastling(m),
        gain: capture ? exchangeGain(board, m) : null,
        facts: motifAfter(board, m, 'played').map((f) => f.public()),
        after: board.pushed(m).fen(),
      };
    }),
  };
  return out;
}

/** The thresholds the two modules export, by the names the Python modules use (compared with them). */
export function constants() {
  const out = {};
  for (const name of ['SCALE', 'MISTAKE', 'BLUNDER', 'GUARDED_MISTAKE', 'GUARDED_BLUNDER', 'LINE_PLIES']) out[name] = analyseModule[name];
  for (const name of ['GAP_TYPES', 'TIME_TROUBLE_SHARE', 'WINNING', 'LOST_WIN', 'HUNG_MATERIAL', 'OPENING_MOVES', 'SHORT_MATE', 'TACTICS']) out[name] = classifyModule[name];
  return out;
}

/** Everything in the cases file, run. */
export async function run(cases) {
  const out = { classify: [], games: [], primitives: [], constants: constants() };
  for (const r of cases.classify ?? []) out.classify.push(classifyMove(recordFrom(r)).public());
  for (const c of cases.games ?? []) {
    const engine = tableEngine(c.table);
    const analyzer = new EngineAnalyzer(engine, c.nodes, c.description);
    const result = await analyseGames({ games: c.pgns, username: c.username, analyzer });
    result.unasked = Object.keys(c.table).filter((k) => !engine.asked.has(k)).length;
    out.games.push(result);
  }
  for (const fen of cases.primitives ?? []) out.primitives.push(primitives(fen));
  return out;
}

if (process.argv[2]) {
  const cases = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  process.stdout.write(JSON.stringify(await run(cases)));
}
