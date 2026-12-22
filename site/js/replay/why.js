// Why a move is right or wrong, in words (#405). Find the move never quotes an evaluation: a try is answered
// with what it does on the board. Pure: no DOM, no engine.
//
//   whyWrong({ fen, uci, line, ev, bestLine, evBest, threat })   // "This leaves the knight on f6 undefended, and Bxf6 wins it."
//   whyGood({ fen, line, ev, threat })                           // "Rxd5 wins a rook."
//   plainReason('c4 on move 2 cost 0.19 of the expected score.') // '' (a number is not a reason)
//
// `line` is the engine's line in UCI, from the move itself on. An evaluation is {cp, mate} for the side that moves:
// `mate` K when it mates in K, -K when it is mated. It is only used to check a claim (material that the score does not
// bear out is not called won). `threat` is what the other side threatens in `fen` (threatOf, ../coach/guide.js), or null.
//
// The facts are those of the game review (../review/explain.js) and the coach (../coach/guide.js), so the pages agree.

import { Position, KING, PAWN, KNIGHT, BISHOP, ROOK, QUEEN, moveFromUci, squareFile, squareName } from '../gaps/board.js';
import { NAME, VALUE, attackedTargets, exchangeGain, filePawns, sanOf } from '../gaps/facts.js';
import { factsFor, playedSentence, betterSentence, replySentence } from '../review/explain.js';
import { bestFacts, stopsThreat } from '../coach/guide.js';
import { playLine, materialBalance } from './explain.js';
import { numberLine } from './explore.js';

/** Moves of the line quoted when a quiet move is explained by what follows. */
const FOLLOW_PLIES = 5;

const sideName = (white) => (white ? 'White' : 'Black');
const listOf = (items) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);

/** An evaluation for the side to move in the shape the review's facts read; `flip` for the other side's view of it. */
function asEval(ev, flip = false) {
  const mate = ev.mate ?? null;
  const sign = flip ? -1 : 1;
  return { score: mate === null ? sign * (ev.cp ?? 0) : null, mate: mate === null ? null : sign * mate };
}

/** A reason stored with a game, or '' when it is an engine number and not a reason. */
export const plainReason = (reason) => (/expected score|\bpoints of expected\b/i.test(reason || '') ? '' : reason || '');

/** Counted material in words a player uses: "2 points of material" is "material worth 2 pawns". */
const inPawns = (text) => text
  .replace(/(\d+) (?:points?|pawns?) of material/g, (_, n) => `material worth ${n === '1' ? 'a pawn' : `${n} pawns`}`)
  .replace(/ while \d+ points? ahead/, ' while ahead in material');

/** The reply takes something for nothing, and could not have after the best move: said before anything the move misses. */
function taken(board, move, reply, best, swing) {
  const after = board.pushed(move);
  if (!reply || !after.isLegal(reply) || !after.isCapture(reply) || after.isEnPassant(reply)) return null;
  if (board.isCapture(move) && reply.to === move.to) { // it took something too: said as what was given for what
    const given = trade(board, move, [reply]);
    return given?.startsWith('This gives up') ? given : null;
  }
  const gain = exchangeGain(after, reply);
  if (gain < 1 || swing < 75 * gain) return null;
  const other = best && board.isLegal(best) ? board.pushed(best) : null;
  if (other && other.isLegal(reply) && other.isCapture(reply) && exchangeGain(other, reply) >= gain) return null;
  const type = after.pieceTypeAt(reply.to);
  return `The ${NAME[type]} on ${squareName(reply.to)} can be taken: ${sanOf(after, reply)} wins ${gain >= VALUE[type] ? 'it' : 'material'}.`;
}

/** The best move takes something that is simply there, and the line played never does. */
function leftAlone(board, move, reply, best) {
  if (!best || !board.isLegal(best) || !board.isCapture(best) || board.isEnPassant(best) || move.to === best.to) return null;
  if (exchangeGain(board, best) < 1) return null;
  let b = board.pushed(move);
  for (const m of reply) {
    if (!b.isLegal(m)) break;
    if (b.turn === board.turn && m.to === best.to && b.isCapture(m)) return null;
    b = b.pushed(m);
  }
  return `This leaves the ${NAME[board.pieceTypeAt(best.to)]} on ${squareName(best.to)}, which could be taken.`;
}

/** Pieces that go off on one square: an even trade, or one that costs the mover the better piece. Null when it favours the mover. */
function trade(board, move, reply) {
  const after = board.pushed(move);
  const [first, second] = reply;
  if (!first || !after.isLegal(first) || !after.isCapture(first) || after.isEnPassant(first)) return null;
  const san = sanOf(after, first);
  if (board.isCapture(move) && first.to === move.to) {
    const [got, gave] = [board.isEnPassant(move) ? PAWN : board.pieceTypeAt(move.to), after.pieceTypeAt(move.to)];
    if (VALUE[got] === VALUE[gave]) return `This only trades: ${san} takes back.`;
    return VALUE[got] < VALUE[gave] ? `This gives up a ${NAME[gave]} for a ${NAME[got]}: ${san} takes back.` : null;
  }
  const next = after.pushed(first);
  if (!second || second.to !== first.to || !next.isLegal(second)) return null;
  if (VALUE[after.pieceTypeAt(first.to)] !== VALUE[after.pieceTypeAt(first.from)]) return null;
  const [mine, theirs] = [NAME[after.pieceTypeAt(first.to)], NAME[after.pieceTypeAt(first.from)]];
  return `This allows a trade: ${san} takes the ${mine}, and ${sanOf(next, second)} takes the ${theirs} back.`;
}

/** What goes wrong after a move that is not good enough. Never names the better move. '' when nothing can be said. */
export function whyWrong({ fen, uci, line, ev, bestLine = [], evBest = null, threat = null }) {
  if (!ev || !line?.length) return '';
  const board = Position.fromFen(fen);
  const move = moveFromUci(uci);
  const best = bestLine[0] ? moveFromUci(bestLine[0]) : null;
  const bestSan = best && board.isLegal(best) ? board.san(best) : null;
  const reply = line.slice(1);
  const replies = reply.map(moveFromUci);
  const steps = playLine(board.pushed(move).fen(), reply);
  // where the line itself plays the better move (the same move, or one written the same): it is not shown from there on
  const plain = (san) => san?.replace(/[+#]$/, '');
  const shows = steps.findIndex((s, i) => i % 2 === 1 && (s.uci === bestLine[0] || plain(s.san) === plain(bestSan)));
  const [played] = factsFor({
    fen, uci, best: bestLine[0] ?? null, bestLine, replyLine: reply, before: asEval(evBest ?? ev), after: asEval(ev, true), serious: true,
  });
  const causes = played.filter((f) => f.kind !== 'change');
  const kind = causes[0]?.kind ?? '';
  if (kind === 'misses_mate') return playedSentence(causes);
  if (!kind || kind === 'misses_material' || kind === 'misses_promotion') {
    const swing = evBest && ev.mate === null && (evBest.mate ?? null) === null ? evBest.cp - ev.cp : Infinity;
    const lost = taken(board, move, replies[0], best, swing);
    if (lost) return lost;
  }
  // The review's sentence quotes the promotion itself, which can be the answer.
  if (kind === 'misses_promotion') return 'This misses a chance to promote a pawn.';
  const cause = playedSentence(causes);
  const quoted = causes.find((f) => f.data?.line && cause?.includes(f.data.line))?.data.line;
  if (cause) return inPawns(quoted && shows >= 0 ? cause.replace(`: ${quoted}`, '') : cause);
  if (threat && reply[0] === threat.uci && !stopsThreat(fen, uci, threat)) return `${sideName(!board.turn)} was threatening ${threat.san}, and this does not stop it.`;
  const left = leftAlone(board, move, replies, best);
  if (left) return left;
  const traded = trade(board, move, replies);
  const answer = traded ?? replySentence(fen, uci, reply);
  if (answer && !traded && !/is the strongest reply\.$/.test(answer)) return answer;
  if (traded) return `${traded} ${sideName(board.turn)} comes out of it worse.`;
  // Nothing concrete: what follows, up to where it would show the better move.
  const shown = numberLine(board.pushed(move).fen(), steps.slice(0, shows < 0 ? FOLLOW_PLIES - 1 : Math.min(shows, FOLLOW_PLIES - 1))).map((s) => s.label).join(' ');
  return shown ? `The trouble is in what follows: ${shown}.` : '';
}

/** What a quiet move does on the board: what it attacks now, the file it takes. As the end of a sentence, or null. */
function quietIdea(board, move) {
  const after = board.pushed(move);
  const piece = board.pieceTypeAt(move.from);
  const before = new Set(attackedTargets(board, move.from));
  const hits = attackedTargets(after, move.to).filter((t) => {
    const victim = after.pieceAt(t);
    if (before.has(t) || victim.type === KING || victim.type === PAWN) return false;
    return (piece !== KING && VALUE[victim.type] > VALUE[piece]) || !after.attackers(victim.color, t).length;
  });
  if (hits.length) return `attacks ${listOf(hits.map((t) => `the ${NAME[after.pieceTypeAt(t)]} on ${squareName(t)}`))}`;
  const file = squareFile(move.to);
  if (piece === ROOK && file !== squareFile(move.from) && filePawns(after, file).every((n) => n === 0)) return `puts the rook on the open ${'abcdefgh'[file]}-file`;
  if ([KNIGHT, BISHOP, QUEEN, ROOK].includes(piece) && !board.isCapture(move)) {
    // a piece of its own that was attacked with nothing behind it, and that the moved piece now defends
    const saved = [...board.pieceMap()].filter(([sq, p]) => p.color === board.turn && p.type !== KING && sq !== move.from
      && board.attackers(!board.turn, sq).length && !board.attackers(board.turn, sq).length && after.attackers(board.turn, sq).includes(move.to));
    if (saved.length) return `defends ${listOf(saved.map(([sq, p]) => `the ${NAME[p.type]} on ${squareName(sq)}`))}`;
  }
  return null;
}

/** Why the first move of `line` is good. One or two short sentences that begin with the move; '' without a line. `best: false` for another good move. */
export function whyGood({ fen, line, ev = null, threat = null, best = true }) {
  const steps = playLine(fen, line ?? []);
  if (!steps.length) return '';
  const [first] = steps;
  const { san, uci } = first;
  if (first.mate) return `${san} is checkmate.`;
  if (ev?.mate > 0) return `${san} forces mate in ${ev.mate}.`;
  if (ev?.mate < 0 && !best) return `${san} does not stop the mate either.`;
  if (ev?.mate < 0) return `${san} is the stubborn defence: every move loses to mate, and this one holds out longest.`;
  const board = Position.fromFen(fen);
  const move = moveFromUci(uci);
  const check = first.check ? ', with check' : '';
  const relief = threat && stopsThreat(fen, uci, threat) ? `It also takes away ${sideName(!board.turn)}'s threat, ${threat.san}.` : null;
  const say = (text) => [text, relief].filter(Boolean).join(' ');

  const victim = board.isEnPassant(move) ? null : board.pieceTypeAt(move.to);
  if (victim && materialBalance(fen, first.color) <= -VALUE[victim] && exchangeGain(board, move) >= 1) return say(`${san} takes the ${NAME[victim]} on ${first.to} and wins back material${check}.`);
  const quiet = first.captured ? null : quietIdea(board, move);
  let facts = [];
  if (ev) {
    const cp = board.turn ? ev.cp : -ev.cp;
    const won = bestFacts(fen, { fen, lines: [{ ucis: line, score: { cp, mate: null } }] }).find((f) => f.kind === 'wins_material');
    [, facts] = factsFor({ fen, uci, best: uci, bestLine: line, replyLine: line.slice(1), before: asEval(ev), after: asEval(ev, true) });
    // Both the coach and the review have to see the win; a single pawn at the end of a quiet line often comes back.
    if (won && (won.gain >= 2 || first.captured) && facts.some((f) => f.kind === 'wins_material')) {
      const motif = betterSentence(facts.filter((f) => ['fork', 'skewer', 'discovered', 'pin'].includes(f.kind)), san);
      const words = inPawns(won.words);
      return say(motif ? `${motif.slice(0, -1)}, and wins ${words}.` : quiet ? `${san} ${quiet}, and wins ${words}.` : `${san} wins ${words}${check}.`);
    }
    facts = facts.filter((f) => f.kind !== 'wins_material' && f.kind !== 'check'); // a check alone is said below, with what it leads to
  }
  const does = inPawns(betterSentence(facts, san) ?? '').replace('takes a central square', first.captured ? 'captures in the centre' : 'takes a central square');
  const plain = !does || facts.every((f) => ['develops', 'centre'].includes(f.kind));
  const idea = plain ? quiet ?? quietIdea(board, move) : null;
  if (does) return say(idea ? `${does.slice(0, -1)} and ${idea}.` : does);
  if (idea) return say(`${san} ${first.check ? `gives check and ${idea}` : idea}.`);
  const follows = steps.length < 2 ? null : numberLine(fen, steps.slice(0, FOLLOW_PLIES)).map((s) => s.label).join(' ');
  if (victim) return say(`${san} takes the ${NAME[victim]} on ${first.to}${check}.${follows ? ` The point is in what follows: ${follows}.` : ''}`);
  if (first.check) return say(`${san} gives check.${follows ? ` The point is in what follows: ${follows}.` : ''}`);
  if (relief) return `${san} takes away ${sideName(!board.turn)}'s threat, ${threat.san}.`;
  return follows ? `${san} is a quiet move. The point is in what follows: ${follows}.` : '';
}
