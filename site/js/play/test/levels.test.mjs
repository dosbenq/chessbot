// Node tests for the opponent's levels and the option wrapper: node --test site/js/play/test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  LEVELS, DEFAULT_LEVEL, ELO_MIN, ELO_MAX, resolveLevel, levelForRating, levelOptions, optionCommands,
  FULL_STRENGTH, levelLabel, levelById,
} from '../levels.js';
import { withOptions } from '../engine.js';
import { parseParams } from '../logic.js';

test('levels climb: strength and node limit never go down, ids are unique, nodes are positive whole numbers', () => {
  assert.equal(LEVELS.length, 8);
  for (let i = 1; i < LEVELS.length; i += 1) {
    const skill = (l) => (l.full ? 20 : l.skill);
    assert.ok(skill(LEVELS[i]) >= skill(LEVELS[i - 1]), `${LEVELS[i].id} skill`);
  }
  assert.ok(LEVELS.every((l) => l.elo == null), 'one mechanism: Skill Level, never UCI_Elo, in the ladder');
  assert.equal(new Set(LEVELS.map((l) => l.id)).size, LEVELS.length);
  for (let i = 1; i < LEVELS.length; i += 1) {
    assert.ok(LEVELS[i].rough > LEVELS[i - 1].rough, LEVELS[i].id);
    assert.ok(LEVELS[i].nodes > LEVELS[i - 1].nodes, LEVELS[i].id);
  }
  for (const l of LEVELS) assert.ok(Number.isInteger(l.nodes) && l.nodes >= 1, l.id);
  assert.ok(levelById(DEFAULT_LEVEL));
});

test('level -> Stockfish options', () => {
  const by = (id) => Object.fromEntries(levelOptions(levelById(id)));
  assert.deepEqual(by('beginner'), { UCI_LimitStrength: false, 'Skill Level': 0 });
  assert.deepEqual(by('improver'), { UCI_LimitStrength: false, 'Skill Level': 7 });
  assert.deepEqual(by('club'), { UCI_LimitStrength: false, 'Skill Level': 10 });
  assert.deepEqual(by('master'), { UCI_LimitStrength: false, 'Skill Level': 20 });
  assert.deepEqual(Object.fromEntries(levelOptions({ elo: 1500 })), { 'Skill Level': 20, UCI_LimitStrength: true, UCI_Elo: 1500 });
  assert.deepEqual(by('maximum'), { UCI_LimitStrength: false, 'Skill Level': 20 });
  assert.deepEqual(levelOptions(levelById('maximum')), FULL_STRENGTH);
  for (const l of LEVELS) {
    const o = Object.fromEntries(levelOptions(l));
    assert.ok(o['Skill Level'] >= 0 && o['Skill Level'] <= 20, l.id);
    if (o.UCI_Elo != null) assert.ok(o.UCI_Elo >= ELO_MIN && o.UCI_Elo <= ELO_MAX, l.id);
    // every level sets the strength switch, so one level never leaves the previous one's setting behind
    assert.equal(typeof o.UCI_LimitStrength, 'boolean', l.id);
  }
  assert.throws(() => levelOptions({ elo: 1000 }), RangeError);
});

test('options become UCI setoption commands', () => {
  assert.deepEqual(optionCommands(levelOptions({ elo: 1500 })), [
    'setoption name Skill Level value 20',
    'setoption name UCI_LimitStrength value true',
    'setoption name UCI_Elo value 1500',
  ]);
});

test('starting level: link level, then rating, then the last pick, then the default', () => {
  assert.equal(resolveLevel({ level: 'expert', rating: 900, stored: 'master' }).id, 'expert');
  assert.equal(resolveLevel({ level: '1' }).id, 'beginner');
  assert.equal(resolveLevel({ level: '8' }).id, 'maximum');
  assert.equal(resolveLevel({ level: '9', stored: 'master' }).id, 'master', 'a bad level is ignored');
  assert.equal(resolveLevel({ rating: 1200, stored: 'master' }).id, 'improver');
  assert.equal(resolveLevel({ rating: 1700 }).id, 'strong-club');
  assert.equal(resolveLevel({ rating: 3500 }).id, 'maximum');
  assert.equal(resolveLevel({ stored: 'master' }).id, 'master');
  assert.equal(resolveLevel({ stored: 'nonsense' }).id, DEFAULT_LEVEL);
  assert.equal(resolveLevel().id, DEFAULT_LEVEL);
  assert.equal(levelForRating(NaN), null);
  assert.equal(levelForRating(-5), null);
});

test('labels are the level number and name, and never a rating', () => {
  assert.equal(levelLabel(levelById('club')), '4. Club');
  for (const l of LEVELS) assert.doesNotMatch(levelLabel(l), /\d{3}/);
});

test('links: engine=chessbot is read, anything else is Stockfish; level is passed on', () => {
  assert.equal(parseParams('').engine, 'stockfish');
  assert.equal(parseParams('?engine=chessbot').engine, 'chessbot');
  assert.equal(parseParams('?engine=other').engine, 'stockfish');
  assert.equal(parseParams('?level=expert').level, 'expert');
  assert.equal(parseParams('').level, null);
});

// A stand-in for StockfishEngine: records what reaches the worker and the order of searches.
function fakeEngine() {
  const log = [];
  let running = 0;
  return {
    log,
    name: 'Fake',
    ready: Promise.resolve(),
    worker: { postMessage: (c) => log.push(c) },
    async analyse(req) {
      assert.equal(running, 0, 'one search at a time');
      running += 1;
      log.push(`go ${req.nodes}`);
      await new Promise((r) => setTimeout(r, 5));
      running -= 1;
      return { bestmove: 'e2e4' };
    },
    terminate() {},
  };
}

test('wrapper: options go to the worker before the search, only when they change, never during one', async () => {
  const fake = fakeEngine();
  const e = withOptions(fake);
  const club = levelOptions(levelById('club'));
  await Promise.all([
    e.analyse({ fen: 'x', nodes: 10, options: club }),
    e.analyse({ fen: 'x', nodes: 20, options: club }),
    e.analyse({ fen: 'x', nodes: 30 }), // scoring: full strength
    e.analyse({ fen: 'x', nodes: 40 }),
  ]);
  const club3 = optionCommands(club);
  const full = optionCommands(FULL_STRENGTH);
  assert.deepEqual(fake.log, [...club3, 'go 10', 'go 20', ...full, 'go 30', 'go 40']);
});

test('wrapper: a failed search does not stop the next one', async () => {
  const fake = fakeEngine();
  const real = fake.analyse;
  fake.analyse = async (req) => { if (req.nodes === 1) throw new Error('boom'); return real(req); };
  const e = withOptions(fake);
  await assert.rejects(e.analyse({ fen: 'x', nodes: 1 }), /boom/);
  assert.equal((await e.analyse({ fen: 'x', nodes: 2 })).bestmove, 'e2e4');
});
