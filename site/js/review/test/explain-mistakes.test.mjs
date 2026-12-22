// The sentences for real mistakes (#359). explain-mistakes.json holds mistakes, misses and blunders from generated
// games with the grading search's lines (depth 18 or more). Every claim a sentence makes is read back out of the
// words and checked with chess.js, not with the board code that wrote it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Chess } from '../../../vendor/chess.js/chess.js';
import { explainMove, reasonFor } from '../explain.js';

const CASES = JSON.parse(readFileSync(new URL('./explain-mistakes.json', import.meta.url), 'utf8'));
const VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const LETTER = { pawn: 'p', knight: 'n', bishop: 'b', rook: 'r', queen: 'q', king: 'k' };
const uciMove = (c, u) => c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
const material = (c, side) => c.board().flat().filter(Boolean).reduce((n, p) => n + (p.color === side ? 1 : -1) * VALUE[p.type], 0);
const bare = (san) => san.replace(/^\.\.\./, '');

/** Material for `side` after a line, at every position from ply `from` on. */
function along(fen, ucis, side) {
  const c = new Chess(fen);
  const out = [material(c, side)];
  for (const u of ucis) { uciMove(c, u); out.push(material(c, side)); }
  return out;
}

function explain(k) {
  const best = new Chess(k.fen);
  const m = { index: 0, class: k.class, fenBefore: k.fen, uci: k.uci, best: k.best, bestSan: uciMove(best, k.best).san };
  const positions = [{ ...k.before, pv: k.bestLine }, { ...k.after, pv: k.replyLine }];
  return { ex: explainMove(m, positions), m };
}

const PROVEN = (s) => !/The best reply line is/.test(s);

/** Throws when a claim of the sentence does not hold for the case. */
function check(s, k) {
  const start = new Chess(k.fen);
  const side = start.turn();
  const after = new Chess(k.fen);
  uciMove(after, k.uci);
  const reply = new Chess(after.fen());
  const first = k.replyLine[0] ? uciMove(reply, k.replyLine[0]).san : null;
  const base = material(start, side);
  const played = along(after.fen(), k.replyLine, side);
  const better = along(k.fen, k.bestLine, side);
  let m;
  // a line written out is the reply line itself
  if ((m = s.match(/(\d+)(\.\.\.|\.)(\S.*)\.$/)) && /line is|wins .*: /.test(s)) {
    const c = new Chess(after.fen());
    assert.equal(Number(m[1]), c.moveNumber(), s);
    m[3].split(/ (?:\d+\.)?/).forEach((san, i) => assert.equal(uciMove(c, k.replyLine[i]).san, san, s));
  }
  if ((m = s.match(/allows (?:a back-rank )?mate in (\d+)/))) { assert.equal(k.after.mate, Number(m[1])); assert.ok(!(k.before.mate < 0)); }
  if ((m = s.match(/misses mate in (\d+)/))) { assert.equal(k.before.mate, Number(m[1])); assert.ok(!(k.after.mate < 0)); }
  // "The queen on d5 ..." and "takes the pawn on g3": the piece stands there
  for (const [, name, sq] of s.matchAll(/the (pawn|knight|bishop|rook|queen) on ([a-h][1-8])/gi)) {
    const where = /passes up/.test(s) ? start : /forks|pins|skewers|uncovers/.test(s) ? reply : after;
    assert.equal(where.get(sq)?.type, LETTER[name.toLowerCase()], s);
  }
  if ((m = s.match(/ on ([a-h][1-8])/)) && /(?:can be taken: |wins it|takes it|takes the .* and wins)/.test(s)) {
    const sq = m[1];
    const c = new Chess(after.fen());
    const taken = uciMove(c, k.replyLine[0]);
    assert.ok(taken.captured && taken.to === sq && s.includes(taken.san), s);
    const foe = side === 'w' ? 'b' : 'w';
    if (/undefended|takes away the defence/.test(s)) assert.equal(after.attackers(sq, side).length, 0, s);
    if (/takes away the defence/.test(s)) assert.ok(start.attackers(sq, side).includes(k.uci.slice(0, 2)), s);
    if (/already under attack/.test(s)) assert.ok(start.attackers(sq, foe).length > 0, s);
    if (/more attackers/.test(s)) assert.ok(after.attackers(sq, foe).length > after.attackers(sq, side).length, s);
  }
  if (/passes up/.test(s)) assert.ok(new Chess(k.fen).moves({ verbose: true }).some((x) => x.captured && s.includes(` ${x.to},`)), s);
  if ((m = s.match(/(\S+) (?:forks|pins|skewers|uncovers)/))) assert.equal(bare(m[1]), first, s);
  if ((m = s.match(/promotes with (\S+)\.$/))) {
    const c = new Chess(after.fen());
    assert.ok(k.replyLine.map((u) => uciMove(c, u)).some((x) => x.promotion && x.color !== side && x.san === bare(m[1])), s);
  }
  // material said to be won is really gone at some point of the reply line, and still so at its end
  if (/wins/.test(s) && !/chance to win/.test(s)) {
    const points = Number(s.match(/(\d+) points? of material/)?.[1] ?? 1);
    assert.ok(base - Math.min(...played) >= points, s);
    assert.ok(played.at(-1) < base, s);
  }
  if ((m = s.match(/chance to win (?:(\d+) points?|material)/))) assert.ok(Math.max(...better) - base >= Number(m[1] ?? 1), s);
}

test('at least 60 real mistakes, and no sentence claims what the line does not show', () => {
  assert.ok(CASES.length >= 60);
  let proven = 0;
  for (const k of CASES) {
    const { ex, m } = explain(k);
    assert.ok(ex.played, `${k.fen} ${k.uci}`);
    assert.equal(reasonFor(m, ex), ex.played, 'the played move comes first');
    assert.doesNotMatch(ex.played, /\b(you|your)\b|undefined|null|NaN/i);
    check(ex.played, k);
    proven += PROVEN(ex.played);
  }
  assert.ok(proven >= CASES.length * 0.25, `${proven} of ${CASES.length} have a proven cause`);
});

test('an even trade on the first square is not named as what wins the material', () => {
  const played = (fen, uci) => explain(CASES.find((k) => k.fen.startsWith(fen) && k.uci === uci)).ex.played;
  // Qxg7+ Rxg7 is queen for queen: the knight on c2 falls a move later
  assert.doesNotMatch(played('4b3/p1r4k/1p1ppq1p/6Q1/3PpP1R/', 'f6g7'), /wins|can be taken/);
  // Bxe4 fxe4 is bishop for knight: the sentence has to show ...fxe3, which wins the bishop
  assert.equal(played('r3kb1r/p1p5/7p/2pb2p1/', 'd2e4'), 'This allows ...Bxe4, which wins material: 17...Bxe4 18.fxe4 fxe3.');
});
