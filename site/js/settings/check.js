// What a restored entry may hold (#362). A backup file is untrusted, and the pages put some stored
// values straight into HTML, so parseBackup (../app/backup.js) lets nothing through that the site
// would not have written itself.
//
// Two layers. Known fields are checked by type: numbers must be finite numbers, choices must be one
// of the known values, moves, squares and positions must match their pattern. Every other value,
// known field or not, may not hold "<" or an object key that reaches the prototype. A field is
// optional: older versions of the site wrote fewer of them.
//
// The one exception to "<" is ``text``: PGN text, PGN header values and player names, which come
// from the player's games. Every page that shows them escapes them or sets them as text. Do not
// mark a field ``text`` without checking that.

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const safeKey = (k) => !BAD_KEYS.has(k) && !k.includes('<');

// Each check is (value) => boolean.
const any = (v) => {
  if (typeof v === 'string') return !v.includes('<');
  if (typeof v === 'number') return Number.isFinite(v);
  if (v === null || typeof v === 'boolean') return true;
  if (Array.isArray(v)) return v.every(any);
  return Object.keys(v).every((k) => safeKey(k) && any(v[k]));
};
const text = (v) => typeof v === 'string';
const str = (v) => typeof v === 'string' && !v.includes('<');
const num = (v) => typeof v === 'number' && Number.isFinite(v);
const int = (v) => Number.isInteger(v) && v >= 0;
const bool = (v) => typeof v === 'boolean';
const re = (pattern) => (v) => typeof v === 'string' && pattern.test(v);
const oneOf = (...values) => (v) => values.includes(v);
const nul = (check) => (v) => v === null || check(v);
const list = (check) => (v) => Array.isArray(v) && v.every(check);
const map = (check) => (v) => isObject(v) && Object.keys(v).every((k) => safeKey(k) && check(v[k]));
/** An object whose named fields pass their checks; any other field passes ``any``. */
const obj = (fields) => (v) => isObject(v)
  && Object.keys(v).every((k) => safeKey(k) && (Object.hasOwn(fields, k) ? fields[k] : any)(v[k]));

const SAN = String.raw`(?:O-O(?:-O)?|[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?)[+#]?`;
const san = re(new RegExp(`^${SAN}$`));
const saidSan = re(new RegExp(`^(?:\\.\\.\\.)?${SAN}$`)); // "...exd5", as the facts name a move of Black's
const uci = re(/^[a-h][1-8][a-h][1-8][qrbn]?$/);
const uciLine = re(/^(?:[a-h][1-8][a-h][1-8][qrbn]?(?: |$))*$/);
const square = re(/^[a-h][1-8]$/);
const fen = re(/^[1-8pnbrqkPNBRQK/]{15,90} [wb] (?:-|[KQkqA-Ha-h]{1,4}) (?:-|[a-h][36])(?: \d{1,4} \d{1,5})?$/);
const token = re(/^[\w.:-]{0,80}$/);
// A saved opening line's id is its colour and every move (analysis/prep.js), so it has no length limit.
const prepId = re(/^[wb](?:-[a-h][1-8][a-h][1-8][qrbn]?)+$/);
const time = re(/^\d{4}-\d{2}-\d{2}T[\d:.]{5,15}(?:Z|[+-]\d{2}:\d{2})?$/);
const color = oneOf('white', 'black');
const timeChoice = oneOf('all', 'bullet', 'blitz', 'rapid'); // importers.js's TIME_CHOICES
const site = oneOf('chesscom', 'lichess', 'pgn');
const piece = oneOf('pawn', 'knight', 'bishop', 'rook', 'queen', 'king');
/** results.js's REPORT_TYPES and the classifier's "other" (a test holds them equal). */
export const GAP_LABELS = ['hung_piece', 'missed_tactic', 'king_safety', 'threw_away_win', 'opening_trouble', 'time_trouble', 'other'];
/** review/classify.js's CLASSES (a test holds them equal). */
export const MOVE_CLASSES = ['brilliant', 'great', 'best', 'excellent', 'good', 'book', 'inaccuracy', 'mistake', 'miss', 'blunder'];

// ------------------------------------------------------------------ the analysis

const record = obj({
  ply: int, move_number: int, color, fen, move: uci, san, best: nul(uci), best_line: list(uci), reply_line: list(uci),
  expected_before: nul(num), expected_after: nul(num), drop: num, severity: nul(oneOf('blunder', 'mistake')),
  endgame_guard: bool, clock: nul(num), initial_clock: nul(num), result: oneOf('win', 'loss', 'draw', 'unknown'),
});
const fact = obj({
  kind: token, side: oneOf('played', 'better'), how: nul(token), file: re(/^[a-h]$/), by: saidSan, chased_by: saidSan,
  square, to: square, takes: square, pinned: square, behind: square, front: square, target: square, moved: square,
  better_square: square, targets: list(square), piece, taken: piece, took: piece, for: piece,
  in: num, loss: num, gain: num, reach: num, better_reach: num, lead: num,
});
const position = obj({
  game: obj({ index: int }), previous: nul(uci), record,
  gap: obj({ label: oneOf(...GAP_LABELS), also: list(oneOf(...GAP_LABELS)), reason: str, facts: list(fact) }),
});
const count = obj({ measured: num, games: num });
const results = obj({
  version: oneOf(1),
  savedAt: time,
  report: obj({
    player: obj({ username: text, site, rating: nul(num), band: nul(num), nextBand: nul(num) }),
    games: obj({ analysed: num, from: str, to: str }),
    engine: obj({ nodes: num, threshold: num, backgroundNodes: num }),
    gaps: map(count),
    norms: map(map(num)),
    normsSample: bool,
    positions: list(position),
  }),
  games: list(obj({ index: int, color, pgn: text, headers: map(text), records: list(record) })),
});

// ------------------------------------------------------------------ the other stored values

const score = { score: nul(num), mate: nul(num), depth: nul(num), pv: list(uci) };
const searched = obj({ ...score, bestmove: nul(uci), lines: list(obj(score)), terminal: oneOf('checkmate', 'draw') });
const evaluation = obj({ score: nul(num), mate: nul(num) });
const grade = obj({
  class: oneOf(...MOVE_CLASSES), loss: num, depth: nul(num), quick: bool, how: token, best: nul(uci),
  bestLine: list(uci), bestEval: nul(evaluation), line: list(uci), eval: nul(evaluation),
});
const review = obj({ v: num, depth: num, maxDepth: num, multipv: num, moves: uciLine, positions: list(nul(searched)), grades: list(nul(grade)) });
const nodeId = re(/^[a-z]\d+$/);
const sideLines = obj({ moves: uciLine, lines: list(obj({ id: nodeId, parent: nodeId, uci })) });

// The plan's route becomes link targets, so only the site's own pages may be in it (never "javascript:" or another site).
const pageLink = (v) => str(v) && /^(\.\/|[\w-]+\.html)([?#]|$)/.test(v);
const route = obj({ v: num, key: text, items: list(obj({ step: str, id: str, title: str, href: pageLink, label: str, done: bool })) });

const path = obj({
  v: num, pace: obj({ perWeek: num, minutes: num }), done: list(str), start: nul(str),
  snapshot: nul(obj({ savedAt: str, games: num })), note: nul(obj({ games: num })),
});
const puzzleLog = list((e) => Array.isArray(e) && e.length === 4 && token(e[0]) && num(e[1]) && (e[2] === 0 || e[2] === 1) && list(token)(e[3]));
// practice/done.js: "#<puzzle id>", or the first three fields of a FEN, with "~" in front when it had nothing to ask.
const practised = list(re(/^(?:#[\w.:-]{1,80}|~?[1-8pnbrqkPNBRQK/]{15,90} [wb] (?:-|[KQkqA-Ha-h]{1,4}))$/));
const repair = obj({ v: num, items: map(obj({ box: int, due: int, seen: int, right: int, wrong: int })) });
const prep = obj({ version: num, lines: list(obj({ id: prepId, name: str, color, ucis: list(uci), savedAt: str })) });

// app/history.js: the players' keys are "<site>:<name>", and a PGN name may hold anything. They are only
// ever looked up, never shown, so "<" is fine there; prototype keys are still refused.
const byPlayer = (check) => (v) => isObject(v) && Object.keys(v).every((k) => !BAD_KEYS.has(k) && check(v[k]));
const summary = obj({
  savedAt: str, games: num, from: str, to: str, rating: nul(num), nodes: nul(num), newest: num, partial: bool,
  gaps: map(obj({ measured: num, games: num, cost: nul(num) })), ids: list(token),
  rows: list((r) => Array.isArray(r) && r.length === 3 && token(r[0]) && num(r[1]) && num(r[2])),
  filter: timeChoice, timeClass: token,
});
const history = obj({ version: num, players: byPlayer(obj({ current: summary, past: list(summary) })) });

// [name or prefix, check]; the first that matches is used. A name ending in "." or "-" is a prefix.
const JSON_KEYS = [
  ['gapfinder.results.v1', results],
  ['gapfinder.history.v1', history],
  ['gapfinder.more.v1', obj({ version: num, site, username: text, filter: timeChoice, fetchedAt: num, pgns: list(text) })],
  ['gapfinder.lessons.v1', obj({ v: num, done: map(str) })],
  ['gapfinder.endgames.v1', obj({ v: num, solved: map(str) })],
  ['gapfinder.openings.repair.v1', repair],
  ['gapfinder.stars.v1', obj({ v: num, rule: token, games: map(obj({ print: token, found: list(obj({ ply: int, class: oneOf(...MOVE_CLASSES) })) })) })],
  ['gapfinder.review.lines.', sideLines],
  ['gapfinder.review.', review],
  ['analysis.prep.v1', prep],
  ['gf-plan-route', route],
  ['gf-path-', path],
  ['gf-last', obj({ site, username: text })],
  ['gf-puzzle-log', puzzleLog],
  ['gf-practised', practised],
  ['gf-theme-done-', list(token)], // written before #388, still read
];
/** Keys that hold one plain word or number. */
const WORD_KEY = /^(gf-(pieces|board|theme|motion|sound|depth|site|play-level|coach-comments|coach-folded|theme-level|theme-nudge|theme-climb|puzzle-nudge|puzzle-climb|puzzle-streak|puzzle-best)$|analysis\.coach\.hidden$|(bd|lv|sg)-)/;

const matches = (key, name) => (/[.-]$/.test(name) ? key.startsWith(name) : key === name);

/** True when the stored ``value`` (a string) of ``key`` is one the site could have written. */
export function entryIsSafe(key, value) {
  if (typeof value !== 'string') return false;
  if (WORD_KEY.test(key)) return token(value);
  let data;
  try { data = JSON.parse(value); } catch { return str(value); } // the site reads it as nothing
  const known = JSON_KEYS.find(([name]) => matches(key, name));
  try { return (known ? known[1] : any)(data); } catch { return false; } // nested too deeply to walk
}
