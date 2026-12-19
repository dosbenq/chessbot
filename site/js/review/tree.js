// The moves of a review as a tree (#333): the game is the main line, and every move played on the board from
// any position starts a side line, chess.com Game Review style. Pure: no DOM, no engine.
//
//   const tree = createTree(steps, moves);         // steps from analyse.js walk(); moves in UCI
//   const id = addMove(tree, 'm12', 'g1f3');       // a side line from the position after ply 12, or the game move
//   nextOf(tree, id); tree.nodes.get(id).parent;   // walking the line the node is on
//   removeLine(tree, id);                          // the side line `id` starts, with everything that grows from it
//   layoutList(tree);                              // rows of the move list, side lines under the move they replace
//
// Ids: the game's own positions are `m<ply>` ('m0' is the start), the side-line moves `v<n>`. A node is
// {id, parent, uci, san, fen, ply, main, children}. A game position's first child is the game's next move
// (when there is one); a side-line move's first child is the move that continues its line, and its other
// children are sub-variations. The side lines of a game position are all its children that are not main.

import { Chess } from '../../vendor/chess.js/chess.js';

const parseUci = (uci) => ({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || undefined });

/** The tree of a game: `steps[k]` is {fen, san} after k plies (analyse.js walk()), `moves` the game in UCI. */
export function createTree(steps, moves) {
  const nodes = new Map();
  for (let k = 0; k < steps.length; k += 1) {
    nodes.set(`m${k}`, {
      id: `m${k}`, parent: k ? `m${k - 1}` : null, uci: k ? moves[k - 1] : null, san: steps[k].san, fen: steps[k].fen,
      ply: k, main: true, children: k + 1 < steps.length ? [`m${k + 1}`] : [],
    });
  }
  return { nodes, length: steps.length - 1, next: 1 };
}

/** The move `uci` in `fen` as {uci, san, fen}, or null when it is not legal there. */
export function playMove(fen, uci) {
  try {
    const chess = new Chess(fen);
    const m = chess.move(parseUci(uci));
    if (!m) return null;
    return { uci: m.from + m.to + (m.promotion || ''), san: m.san, fen: chess.fen() };
  } catch {
    return null;
  }
}

/**
 * Play `uci` from node `fromId`. When that move is already a child (the game move, or a side line played
 * before) the existing node is returned, so nothing is duplicated. Returns the node's id, or null for an illegal move.
 */
export function addMove(tree, fromId, uci, id = null) {
  const from = tree.nodes.get(fromId);
  if (!from) return null;
  const move = playMove(from.fen, uci);
  if (!move) return null;
  const same = from.children.find((c) => tree.nodes.get(c).uci === move.uci);
  if (same) return same;
  const nid = id || `v${tree.next}`;
  const n = Number(nid.slice(1));
  if (nid[0] === 'v' && n >= tree.next) tree.next = n + 1;
  tree.nodes.set(nid, { id: nid, parent: fromId, uci: move.uci, san: move.san, fen: move.fen, ply: from.ply + 1, main: false, children: [] });
  from.children.push(nid);
  return nid;
}

/** Play a line of UCI moves from `fromId`, as far as they are legal. Returns the ids, in order. */
export function addLine(tree, fromId, ucis) {
  const out = [];
  let at = fromId;
  for (const uci of ucis) {
    const id = addMove(tree, at, uci);
    if (!id) break;
    out.push(id);
    at = id;
  }
  return out;
}

/** Whether node `id` begins a side line (it is not the move that continues its parent's line). */
export function startsLine(tree, id) {
  const n = tree.nodes.get(id);
  if (!n || n.main || !n.parent) return false;
  const p = tree.nodes.get(n.parent);
  return p.main || p.children[0] !== id;
}

/** The first move of the side line that `id` is on (`id` itself when it starts one); null on the main line. */
export function lineStart(tree, id) {
  let at = id;
  while (at && !tree.nodes.get(at).main) {
    if (startsLine(tree, at)) return at;
    at = tree.nodes.get(at).parent;
  }
  return null;
}

/** The move after `id` on its own line: the game's next move on the main line, the line's next move on a side line. */
export function nextOf(tree, id) {
  const n = tree.nodes.get(id);
  if (!n) return null;
  if (n.main) return n.children.find((c) => tree.nodes.get(c).main) || null;
  return n.children[0] || null;
}

/** The last move of the line `id` is on, following it forward. */
export function endOf(tree, id) {
  let at = id;
  for (let next = nextOf(tree, at); next; next = nextOf(tree, at)) at = next;
  return at;
}

/** The game position a side line grows from (`id` itself on the main line). */
export function branchPoint(tree, id) {
  let at = id;
  while (!tree.nodes.get(at).main) at = tree.nodes.get(at).parent;
  return at;
}

/** The ids from the start to `id`, both included. */
export function pathTo(tree, id) {
  const out = [];
  for (let at = id; at; at = tree.nodes.get(at).parent) out.push(at);
  return out.reverse();
}

/** How deep a side line is nested: 0 on the main line, 1 for a side line of the game, 2 for one inside it, ... */
export function depthOf(tree, id) {
  let d = 0;
  for (let at = id; at && !tree.nodes.get(at).main; at = tree.nodes.get(at).parent) if (startsLine(tree, at)) d += 1;
  return d;
}

/** Remove the side line that node `id` starts, with everything that grows from it. Returns the removed ids (none for a game move). */
export function removeLine(tree, id) {
  const n = tree.nodes.get(id);
  if (!n || n.main) return [];
  const parent = tree.nodes.get(n.parent);
  parent.children = parent.children.filter((c) => c !== id);
  const gone = [];
  const stack = [id];
  while (stack.length) {
    const at = stack.pop();
    gone.push(at);
    stack.push(...tree.nodes.get(at).children);
    tree.nodes.delete(at);
  }
  return gone;
}

/** The move as it is written in a list: "12.Nf3", "12...Nf6", or "Nf6" when the number is not needed. */
export function moveText(node, withNumber) {
  const n = Math.ceil(node.ply / 2);
  if (node.ply % 2) return `${n}.${node.san}`;
  return withNumber ? `${n}...${node.san}` : node.san;
}

/**
 * A side line laid out for the list: {start, depth, items}, where an item is {kind: 'move', id, text}
 * or {kind: 'line', line} (a sub-variation, written after the move it is an alternative to).
 */
export function layoutLine(tree, start, depth = 1) {
  const items = [];
  let at = start;
  let number = true;
  while (at) {
    const n = tree.nodes.get(at);
    items.push({ kind: 'move', id: at, text: moveText(n, number) });
    number = false;
    // the other children of this move's parent are alternatives to it (not for the line's first move: those are siblings of the line)
    if (at !== start) {
      const p = tree.nodes.get(n.parent);
      for (const c of p.children.slice(1)) { items.push({ kind: 'line', line: layoutLine(tree, c, depth + 1) }); number = true; }
    }
    at = n.children[0] || null;
  }
  return { start, depth, items };
}

/**
 * The rows of the move list: {n, white, black, lines}, `white` and `black` the ids of the game's moves
 * (null where there is none), `lines` the side lines written under the row: those that replace one of its
 * moves; the side lines from the last position of the game go under the last row.
 */
export function layoutList(tree) {
  const N = tree.length;
  const last = Math.max(1, Math.ceil(N / 2));
  const rows = [];
  for (let n = 1; n <= last; n += 1) {
    rows.push({ n, white: 2 * n - 1 <= N ? `m${2 * n - 1}` : null, black: 2 * n <= N ? `m${2 * n}` : null, lines: [] });
  }
  for (let k = 0; k <= N; k += 1) {
    const sides = tree.nodes.get(`m${k}`).children.filter((c) => !tree.nodes.get(c).main);
    if (!sides.length) continue;
    const row = rows[Math.min(last, Math.ceil((k + 1) / 2)) - 1];
    for (const s of sides) row.lines.push(layoutLine(tree, s));
  }
  return rows;
}

// ------------------------------------------------------------------ keeping them

/** The side lines as plain data, in the order they were made: [{id, parent, uci}]. */
export function saveLines(tree) {
  const out = [];
  for (const n of tree.nodes.values()) if (!n.main) out.push({ id: n.id, parent: n.parent, uci: n.uci });
  return out.sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)));
}

/** Put saved side lines back. Anything that no longer fits (another game, an illegal move) is skipped. */
export function restoreLines(tree, saved) {
  if (!Array.isArray(saved)) return 0;
  let added = 0;
  for (const s of saved) {
    if (!s || typeof s.id !== 'string' || !/^v\d+$/.test(s.id) || tree.nodes.has(s.id) || !tree.nodes.has(s.parent)) continue;
    const id = addMove(tree, s.parent, String(s.uci), s.id);
    if (id === s.id) added += 1;
  }
  return added;
}
