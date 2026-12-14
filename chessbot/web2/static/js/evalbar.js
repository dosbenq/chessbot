// The evaluation bar: who is winning, according to our engine (the server's
// own analysis player). The server sends the score with white's share of the
// bar already worked out (see chessbot/web2/analysis.py); this module only
// draws it. White's part grows from the bottom when white is at the bottom of
// the board, from the top when the board is flipped (from the left or right
// on a phone, where the bar lies along the top of the board).
//
// The fill is scaled with a transform, never resized, so it animates on the
// compositor.

export class EvalBar {
  constructor(root) {
    this.root = root;
    this.fill = root.querySelector('.fill');
    this.text = root.querySelector('.label');
    this.key = '';
  }

  /** ``evaluation`` from the server, or null while it is being computed. */
  show(evaluation, orientation, engine) {
    const pending = !evaluation;
    const key = pending ? `pending|${orientation}` : `${evaluation.share}|${evaluation.label}|${orientation}`;
    if (key === this.key) return;
    this.key = key;
    this.root.classList.toggle('pending', pending);
    this.root.classList.toggle('flipped', orientation === 'black');
    if (!pending) {
      this.root.style.setProperty('--white', String(evaluation.share));
      this.text.textContent = evaluation.label.replace('-', '−');
      // The number sits at the end of the side that is ahead.
      this.root.classList.toggle('white-ahead', evaluation.share >= 0.5);
      const who = evaluation.winner ? 'the game is over' : `${evaluation.label} for white`;
      this.root.title = `Evaluation: ${who}. From ${engine}. The opponent never sees it.`;
      this.root.setAttribute('aria-label', `Evaluation ${evaluation.label} from white's side`);
    } else {
      this.text.textContent = '…';
      this.root.title = `Evaluating with ${engine}…`;
      this.root.setAttribute('aria-label', 'Evaluation being computed');
    }
  }
}
