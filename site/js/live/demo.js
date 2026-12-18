// Drives the live view with a scripted stream of sample records (#211).
// The timer here only paces the demo; nothing in the view reads a clock.
//
//   live.html?upto=N&pause=1   show the first N events at once (and stop there),
//                              for screenshots and review.
//   live.html?paced=1          the real pace (#286): eight sample games are
//                              "analysed" one every `every` ms (default 2500) and
//                              shown by the same feeder the app uses, one game at
//                              a time, skipping ahead when analysis is faster.

import { createLiveView } from './live.js';
import { GAMES, buildRecords } from './sample.js';
import { LiveFeeder } from '../app/live-feeder.js';

const q = new URLSearchParams(location.search);
const $ = (s) => document.querySelector(s);
const STEP_MS = 1100;

const paced = q.get('paced') === '1';
const PACED_TOTAL = 8;
const view = createLiveView($('#view'), { total: paced ? PACED_TOTAL : GAMES.length });
window.liveView = view; // for the console and the measurement scripts

if (paced) {
  // Analysis finishes a game every `every` ms, whatever the board is showing.
  const every = Number(q.get('every')) || 2500;
  const feeder = new LiveFeeder(view);
  window.liveFeeder = feeder;
  for (const id of ['#pause', '#restart']) $(id).hidden = true;
  for (let k = 0; k < PACED_TOTAL; k++) {
    const game = { ...GAMES[k % GAMES.length], id: k + 1 };
    const records = buildRecords(game);
    setTimeout(() => feeder.push({
      index: k, total: PACED_TOTAL, white: game.white, black: game.black, color: game.color,
      result: game.result, records, flagged: records.filter((r) => r.severity).length,
    }), k * every);
  }
}

function script() {
  const events = [];
  for (const game of GAMES) {
    const records = buildRecords(game);
    events.push(() => view.startGame({ id: game.id, total: GAMES.length, white: game.white, black: game.black, color: game.color }));
    for (const r of records) events.push(() => view.move(r));
    events.push(() => view.finishGame({ result: game.result, moves: records.length, flagged: records.filter((r) => r.severity).length }));
  }
  return events;
}

let events = paced ? [] : script();
let next = 0;
let timer = 0;
let paused = false;
const pauseBtn = $('#pause');

function schedule() {
  clearTimeout(timer);
  if (paused || next >= events.length) return;
  timer = setTimeout(tick, next === 0 ? 400 : STEP_MS);
}
function tick() {
  events[next++]();
  syncButtons();
  schedule();
}
function syncButtons() {
  const finished = next >= events.length;
  pauseBtn.textContent = finished ? 'Finished' : paused ? 'Resume' : 'Pause';
  pauseBtn.disabled = finished;
}

pauseBtn.addEventListener('click', () => { paused = !paused; syncButtons(); schedule(); });
$('#restart').addEventListener('click', () => {
  clearTimeout(timer);
  view.reset();
  events = script();
  next = 0;
  paused = false;
  syncButtons();
  schedule();
});

const upto = Number(q.get('upto'));
if (Number.isFinite(upto) && upto > 0) while (next < Math.min(upto, events.length)) events[next++]();
if (q.get('pause') === '1') paused = true;
syncButtons();
schedule();
