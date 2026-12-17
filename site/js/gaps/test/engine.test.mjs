// End to end through the real engine (#207, story CB-15): one sample game analysed in Node with
// the WebAssembly build of the core. Skipped, not failed, when core/wasm/dist/ does not exist
// (build it with `sh scripts/build_wasm.sh`, see docs/site/wasm.md).
//
//   node --test site/js/gaps/test/engine.test.mjs
//
// The engine here is the same cb_analyse the worker (core/wasm/engine-worker.js) calls, with the
// worker's options and network, driven directly because Node has no Web Worker.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { analyseGames } from '../index.js';

const dist = new URL('../../../../core/wasm/dist/', import.meta.url);
const built = existsSync(new URL('chessbot-core.wasm', dist)) && existsSync(new URL('eval_net.cbni', dist));

const OPTIONS = [['Selective', 'true'], ['QsSee', 'true'], ['Rfp', 'true'], ['Futility', 'true'], ['CheckExt', 'true'],
  ['LmrLog', 'true'], ['NullDynamic', 'true'], ['Hash', '64'], ['Pvs', 'true'], ['SeeOrder', 'true'], ['EndgameScale', 'true']];

async function realEngine() {
  const create = createRequire(import.meta.url)(new URL('chessbot-core.js', dist).pathname);
  const core = await create({ print: () => {}, printErr: () => {} });
  const setoption = core.cwrap('cb_setoption', 'string', ['string']);
  const analyse = core.cwrap('cb_analyse', 'string', ['string', 'number']);
  for (const [name, value] of OPTIONS) assert.ok(!JSON.parse(setoption(`name ${name} value ${value}`)).error);
  core.FS.writeFile('/eval_net.cbni', readFileSync(new URL('eval_net.cbni', dist)));
  assert.ok(!JSON.parse(setoption('name EvalFile value /eval_net.cbni')).error);
  return {
    // what engine-worker.js does with a request
    async analyse({ fen, nodes }) {
      const r = JSON.parse(analyse(`fen ${fen.trim()}`, nodes));
      if (r.error) throw new Error(r.error);
      return r;
    },
  };
}

const GAME = '[White "Ann"]\n[Black "Bob"]\n[Result "1-0"]\n\n1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6 4. Qxf7# 1-0';

test('a sample game through the real engine', { skip: built ? false : 'core/wasm/dist/ is not built' }, async () => {
  const engine = await realEngine();
  const run = () => analyseGames({ games: [GAME], username: 'Bob', engine, nodes: 5000 });
  const out = await run();
  const game = out.games[0];
  const flagged = game.moves.filter((m) => m.severity);
  console.log(`engine: ${out.engine}`);
  for (const m of game.moves) console.log(`  ${m.move_number}. ${m.san}: drop ${m.drop}, ${m.severity ?? 'not flagged'}`);
  for (const g of game.gaps) console.log(`  ${g.record.san} -> ${g.gap.label}: ${g.gap.reason}`);
  assert.equal(game.moves.length, 3);
  assert.ok(flagged.some((m) => m.san === 'Nf6' && m.severity === 'blunder'), 'Nf6 allows Qxf7#');
  const gap = game.gaps.find((g) => g.record.san === 'Nf6').gap;
  assert.equal(gap.label, 'king_safety');
  assert.match(gap.reason, /allowed mate: .*Qxf7#/);
  assert.deepEqual(await run(), out); // deterministic
});
