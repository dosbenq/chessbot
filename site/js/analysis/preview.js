// "Show me" (#341): the board plays an idea, one move after another, without changing the game. Used by the
// analysis board and by the Prepare view of the openings page. The page keeps the game; this keeps the idea on show.
//
//   const preview = createPreview({ board, root, restore, onPlay });
//   preview.start(script, fen)   script {fen, show: [uci]}: played only when it is about the position on the board
//   preview.step(by)             Left and Right take over; back past the first move ends it
//   preview.end()                stop, and give the board back (the page then shows its own position)
//
//   root      the bar under the board: [data-showing=text], [data-showing=play], [data-showing=back]
//   restore() show the game's own position and marks again       onPlay(ucis)  "Play it" was pressed

import { Position, moveFromUci } from '../gaps/board.js';

const spot = (fen) => (fen ?? '').split(' ').slice(0, 4).join(' ');
/** Two FENs of the same position (placement, side to move, castling, en passant). */
export const sameSpot = (a, b) => !!a && !!b && spot(a) === spot(b);

/** The idea's moves as far as they are legal: [{uci, label: "3.Bc4", fen: the position after it}]. */
export function previewSteps(fen, ucis) {
  let position = Position.fromFen(fen);
  const steps = [];
  for (const uci of ucis ?? []) {
    let m;
    try { m = moveFromUci(uci); } catch { break; }
    if (!position.isLegal(m)) break;
    const san = position.san(m);
    const label = position.turn ? `${position.fullmoveNumber}.${san}` : (steps.length ? san : `${position.fullmoveNumber}...${san}`);
    position = position.pushed(m);
    steps.push({ uci, label, fen: position.fen() });
  }
  return steps;
}

export function createPreview({ board, root, restore, onPlay }) {
  const part = (name) => root.querySelector(`[data-showing=${name}]`);
  let on = null; // {timer, steps, at, movable}

  function end() {
    if (!on) return;
    clearTimeout(on.timer);
    board.setMovableColor(on.movable);
    on = null;
    root.hidden = true;
  }

  function start(script, fen) {
    end();
    if (!script.show?.length || !sameSpot(script.fen, fen)) return false;
    const steps = previewSteps(fen, script.show);
    if (!steps.length) return false;
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.dataset.motion === 'reduce';
    const p = { timer: 0, steps, at: 0, movable: board.movableColor };
    on = p;
    board.setMovableColor('none');
    root.hidden = false;
    p.show = (at) => {
      const s = steps[at - 1];
      board.setPosition(s.fen, { animate: !reduce, lastMove: [s.uci.slice(0, 2), s.uci.slice(2, 4)] });
      p.at = at;
      part('text').textContent = steps.slice(0, at).map((x) => x.label).join(' ');
    };
    const next = () => {
      if (on !== p) return;
      p.show(p.at + 1);
      if (p.at < steps.length) p.timer = setTimeout(next, reduce ? 900 : 700);
    };
    p.timer = setTimeout(next, 120);
    return true;
  }

  function step(by) {
    if (!on) return;
    clearTimeout(on.timer);
    const at = on.at + by;
    if (at < 1) { end(); restore({ animate: true }); } else if (at <= on.steps.length) on.show(at);
  }

  part('back').addEventListener('click', () => { end(); restore({ animate: false }); });
  part('play').addEventListener('click', () => {
    if (!on) return;
    const ucis = on.steps.map((s) => s.uci);
    end();
    onPlay(ucis);
  });

  return { start, step, end, get active() { return !!on; } };
}
