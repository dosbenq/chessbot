// The exact result of king and pawn against king (#243, story CB-32). A JavaScript port of
// kpk_table() in scripts/check_endgames.py, and it must agree with it exactly: a plain retrograde
// analysis of every legal position, worked out in the browser the first time it is asked for (a
// fraction of a second). It is a rule of the game, not a map from positions to moves: no position
// or move is stored anywhere. The page uses it to say whether a king-and-pawn move kept the result.
//
// Squares are numbered like python-chess: a1 = 0, b1 = 1, ..., h8 = 63. The pawn's owner always
// plays "up" the board; for Black the position is mirrored (square ^ 56) before the lookup.

const adjacent = (a, b) => a !== b && Math.max(Math.abs((a & 7) - (b & 7)), Math.abs((a >> 3) - (b >> 3))) <= 1;

const KINGS = Array.from({ length: 64 }, (_, s) => [-9, -8, -7, -1, 1, 7, 8, 9]
  .map((d) => s + d).filter((t) => t >= 0 && t < 64 && Math.abs((t & 7) - (s & 7)) <= 1));

const pawnAttacks = (p) => { const out = []; if ((p & 7) > 0) out.push(p + 7); if ((p & 7) < 7) out.push(p + 9); return out; };

// state index: ((((pawn - 8) * 64 + whiteKing) * 64 + blackKing) * 2 + turn); turn 0 = the pawn's owner
const index = (wk, bk, p, turn) => ((((p - 8) * 64 + wk) * 64 + bk) << 1) | turn;

/** The owner has just promoted on q and the other side is to move: is the new queen safe and the game not a stalemate? */
function queenWins(wk, bk, q) {
  if (adjacent(bk, q) && !adjacent(wk, q)) return false;
  const attacked = (sq) => {
    const dx = (sq & 7) - (q & 7);
    const dy = (sq >> 3) - (q >> 3);
    if (sq === q || !(dx === 0 || dy === 0 || Math.abs(dx) === Math.abs(dy))) return false;
    const sx = Math.sign(dx);
    const sy = Math.sign(dy);
    let x = (q & 7) + sx;
    let y = (q >> 3) + sy;
    while (x !== (sq & 7) || y !== (sq >> 3)) {
      if (y * 8 + x === wk) return false;
      x += sx; y += sy;
    }
    return true;
  };
  const moves = KINGS[bk].filter((m) => !adjacent(m, wk) && (m === q || !attacked(m)));
  return moves.length > 0 || attacked(bk);
}

let table = null;

/** Uint8Array: 1 where the pawn's owner wins (the pawn can be forced through to a queen that is not lost). */
export function kpkTable() {
  if (table) return table;
  const N = 48 * 64 * 64 * 2;
  const valid = new Uint8Array(N);
  const won = new Uint8Array(N);
  for (let p = 8; p < 56; p++) {
    for (let wk = 0; wk < 64; wk++) {
      for (let bk = 0; bk < 64; bk++) {
        if (wk === bk || wk === p || bk === p || adjacent(wk, bk)) continue;
        for (let turn = 0; turn < 2; turn++) {
          if (turn === 0 && pawnAttacks(p).includes(bk)) continue;
          const k = index(wk, bk, p, turn);
          valid[k] = 1;
          if (turn === 0) {
            const np = p + 8;
            if (np !== wk && np !== bk && (np >> 3) === 7 && queenWins(wk, bk, np)) won[k] = 1;
          }
        }
      }
    }
  }
  // Successors, worked out on the fly: owner to move wins when a move reaches a won state; the
  // other side to move loses when it has a move and every move reaches a won state.
  const wins = (k) => valid[k] === 1 && won[k] === 1;
  let changed = true;
  while (changed) {
    changed = false;
    for (let p = 8; p < 56; p++) {
      for (let wk = 0; wk < 64; wk++) {
        for (let bk = 0; bk < 64; bk++) {
          for (let turn = 0; turn < 2; turn++) {
            const k = index(wk, bk, p, turn);
            if (!valid[k] || won[k]) continue;
            let hit = false;
            if (turn === 0) {
              for (const m of KINGS[wk]) {
                if (m !== p && !adjacent(m, bk) && wins(index(m, bk, p, 1))) { hit = true; break; }
              }
              if (!hit) {
                const np = p + 8;
                if (np !== wk && np !== bk && (np >> 3) !== 7) {
                  if (wins(index(wk, bk, np, 1))) hit = true;
                  else if ((p >> 3) === 1 && p + 16 !== wk && p + 16 !== bk && wins(index(wk, bk, p + 16, 1))) hit = true;
                }
              }
            } else {
              let any = false;
              let all = true;
              const attacks = pawnAttacks(p);
              for (const m of KINGS[bk]) {
                if (adjacent(m, wk)) continue;
                if (m === p) { if (!adjacent(wk, p)) { any = true; all = false; } continue; }
                if (attacks.includes(m)) continue;
                any = true;
                if (!wins(index(wk, m, p, 0))) { all = false; break; }
              }
              hit = any && all;
            }
            if (hit) { won[k] = 1; changed = true; }
          }
        }
      }
    }
  }
  table = won;
  return table;
}

const SQ = (name) => (name.charCodeAt(0) - 97) + 8 * (name.charCodeAt(1) - 49);

/**
 * King and pawn against king on this chess.js board? Returns {owner: 'w'|'b', wins: boolean}
 * (wins: the pawn's owner wins with best play from here) or null for any other position.
 */
export function kpkResult(chess) {
  const found = [];
  for (const row of chess.board()) for (const sq of row) if (sq) found.push(sq);
  if (found.length !== 3) return null;
  const pawns = found.filter((s) => s.type === 'p');
  if (pawns.length !== 1) return null;
  const pawn = pawns[0];
  const owner = pawn.color;
  const own = found.find((s) => s.type === 'k' && s.color === owner);
  const other = found.find((s) => s.type === 'k' && s.color !== owner);
  if (!own || !other) return null;
  const flip = owner === 'w' ? (s) => s : (s) => s ^ 56;
  const p = flip(SQ(pawn.square));
  if (p < 8 || p >= 56) return null;
  const k = index(flip(SQ(own.square)), flip(SQ(other.square)), p, chess.turn() === owner ? 0 : 1);
  return { owner, wins: kpkTable()[k] === 1 };
}

/** The player's legal moves (verbose chess.js moves) after which the exact result is the same as `want`. */
export function movesKeeping(chess, want) {
  const out = [];
  for (const m of chess.moves({ verbose: true })) {
    chess.move(m);
    const r = kpkResult(chess);
    chess.undo();
    if (r && r.wins === want.wins) out.push(m);
  }
  return out;
}
