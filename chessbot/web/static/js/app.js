// Rookery front end: ties the server state to the board.
//
// The server is the referee. This file never decides legality; it draws what
// the server says (legal moves, premove targets, results) and sends the
// player's choices back. The board shows the live position unless the player
// is browsing history (viewPly !== null).
//
// Overlaps that need care, and how they are handled:
//  * own move   : drawn at once (optimistic), then confirmed or rolled back by
//                 the server's answer (`pendingMove`, `expectedPly`).
//  * premove    : stored on the server; it plays the premove the instant the
//                 reply lands, or discards it with an event the page shows.
//  * reply while animating : each ply glides from where its piece visually is;
//                 several plies arriving together (reply + premove) are
//                 queued and a pointer-down starts the rest immediately.
//  * reply while dragging : the dragged piece stays under the pointer; if the
//                 reply captured it the gesture is abandoned; hints are
//                 recomputed from the new state when the drag ends.
//  * stale answers : every state carries a version; older ones are ignored.

import { api, ApiError } from "./api.js";
import { Board, fileOf } from "./board.js";
import { Input } from "./input.js";
import { Marks } from "./marks.js";
import * as sound from "./sound.js";

const $ = (id) => document.getElementById(id);
const other = (c) => (c === "white" ? "black" : "white");

// ------------------------------------------------------------------ state

let cfg = null;
let G = null; // latest game state from the server (or null)
let serverId = null;
let lastVersion = 0;
let curGameId = null;
let shownPly = 0; // plies the live board shows (or is animating towards)
let viewPly = null; // null = live; otherwise the history position being viewed
let premove = null; // { from, to, uci } as drawn
let premoveBusy = 0; // premove requests in flight (do not overwrite the drawn premove)
let pendingMove = false; // our move is drawn but the server has not answered yet
let expectedPly = 0;
let chain = Promise.resolve(); // orders requests: a premove never overtakes the move before it
let lastEventSeq = 0;
let resultDismissedFor = null;
let startedByUser = false;

// ------------------------------------------------------------------ board

const board = new Board($("board"), { onDragLost: () => input.dragLost() });
const marks = new Marks(board.marksSvg, () => board.orientation);

const ctl = {
  mode() {
    if (!G || viewPly !== null || G.status.over) return "none";
    if (G.your_turn && !pendingMove) return "move";
    if (G.thinking || pendingMove) return "premove";
    return "none";
  },
  ownPiece(sq) {
    const p = board.pieces.get(sq);
    return !!p && !!G && p.code[0] === G.human[0];
  },
  targets(sq) {
    const mode = ctl.mode();
    if (mode === "move") return G.legal[sq] || [];
    if (mode === "premove" && !pendingMove) return G.premove_targets[sq] || [];
    return [];
  },
  isCapture(from, to) {
    if (board.pieces.has(to)) return true;
    return board.pieces.get(from)?.code[1] === "P" && fileOf(from) !== fileOf(to);
  },
  premove: () => premove,
  cancelPremove: () => cancelPremove(),
  commit: (from, to, dragged) => commit(from, to, dragged),
  beforeInteract: () => board.flushQueue(),
  unlockAudio: () => sound.unlock(),
};
const input = new Input(board, marks, ctl);

// -------------------------------------------------------- applying state

function applyState(st, { force = false } = {}) {
  if (st.server !== serverId) {
    serverId = st.server; // the server restarted: versions start over
    lastVersion = 0;
  }
  if (!force && st.version <= lastVersion) return;
  lastVersion = Math.max(lastVersion, st.version);
  G = st.game;
  if (!G) {
    curGameId = null;
    renderAll();
    return;
  }
  const n = G.moves.length;
  if (force) pendingMove = false;
  else if (pendingMove && n >= expectedPly) pendingMove = false;

  if (G.id !== curGameId) startGameView();
  else reconcileBoard(n);
  if (!premoveBusy) premove = G.premove ? { from: G.premove.slice(0, 2), to: G.premove.slice(2, 4), uci: G.premove } : null;
  handleEvent();
  renderAll();
}

function startGameView() {
  const n = G.moves.length;
  curGameId = G.id;
  viewPly = null;
  premove = null;
  pendingMove = false;
  marks.clear();
  input.deselect();
  board.hidePromotion();
  board.setOrientation(G.human);
  board.reset(G.positions[n]);
  shownPly = n;
  lastEventSeq = G.event ? G.event.seq : 0;
  resultDismissedFor = G.status.over ? G.id : null; // a finished game found on load: no popup
  if (startedByUser) sound.play("start");
  startedByUser = false;
  paintHighlights();
}

function reconcileBoard(n) {
  if (viewPly !== null && viewPly >= n) viewPly = null; // the position we were viewing is now live
  if (viewPly !== null) return; // browsing: the live board catches up when we return
  if (pendingMove && n < expectedPly) return; // our own move is drawn, the server has not caught up
  if (n > shownPly) {
    const steps = [];
    for (let i = shownPly; i < n; i++) {
      const move = G.moves[i];
      const last = i === n - 1;
      const gives = last ? G.check : null;
      steps.push({
        uci: move.uci,
        onStart: (res) => {
          board.mark("last", [move.uci.slice(0, 2), move.uci.slice(2, 4)]);
          board.mark("check", gives ? [gives] : []);
          sound.play(gives || /[+#]$/.test(move.san) ? "check" : res.capture ? "capture" : "move");
        },
      });
    }
    board.playSequence(steps);
    shownPly = n;
  } else if (n < shownPly) {
    board.sync(G.positions[n]);
    shownPly = n;
    paintHighlights();
  } else if (!board.runner && !board.queue.length && !board.drag) {
    const want = G.positions[n].split(" ")[0];
    if (board.placement() !== want) board.sync(G.positions[n]); // drift (e.g. a rejected move)
  }
}

function handleEvent() {
  const ev = G.event;
  if (!ev || ev.seq <= lastEventSeq) return;
  lastEventSeq = ev.seq;
  if (ev.kind === "premove_discarded") {
    board.flash("fail", [ev.uci.slice(0, 2), ev.uci.slice(2, 4)], 1000);
    toast("Premove cancelled: it is no longer legal.");
    sound.play("discard");
  }
}

// ------------------------------------------------------------ highlights

function paintHighlights() {
  const n = G ? G.moves.length : 0;
  let last = null;
  let check = null;
  if (G && viewPly !== null) last = n ? G.moves[viewPly - 1]?.uci : null;
  else if (G) {
    last = G.last_move;
    check = G.check;
  }
  const settled = !board.runner && !board.queue.length && !(pendingMove && n < expectedPly);
  if (!settled && !pendingMove) board.whenIdle(paintHighlights); // paint once the queued glides are done
  if (settled) {
    board.mark("last", last ? [last.slice(0, 2), last.slice(2, 4)] : []);
    board.mark("check", check ? [check] : []);
  }
  paintPremove();
}

function paintPremove() {
  const show = premove && viewPly === null && G && !G.status.over;
  board.mark("premove", show ? [premove.from, premove.to] : []);
  input.refresh();
}

// -------------------------------------------------------------- own moves

function commit(from, to, dragged) {
  const mode = ctl.mode();
  if (mode === "move") {
    if (G.promotions.includes(from + to)) return choosePromotion(from, to, dragged);
    playOwnMove(from + to, dragged);
  } else if (mode === "premove") {
    if (dragged) board.endDrag(from, 140); // the piece goes home; the squares show the premove
    setPremove(from, to);
  }
}

function choosePromotion(from, to, dragged) {
  const piece = board.pieces.get(from);
  const home = () => {
    if (dragged && piece) board.glide(piece.el, board.transformFor(from), 140);
  };
  if (dragged && piece) {
    const el = board.releaseDrag();
    if (el) board.glide(el, board.transformFor(to), 90); // hover on the promotion square
  }
  board.showPromotion(
    to,
    G.human,
    (type) => playOwnMove(from + to + type, false),
    home,
  );
}

function playOwnMove(uci, wasDragged) {
  const from = uci.slice(0, 2);
  const to = uci.slice(2, 4);
  const ply = G.moves.length;
  if (wasDragged) board.releaseDrag();
  const { capture } = board.playMove(uci, wasDragged ? 90 : 200);
  board.mark("last", [from, to]);
  board.mark("check", []);
  sound.play(capture ? "capture" : "move");
  pendingMove = true;
  expectedPly = ply + 1;
  shownPly = ply + 1;
  paintPremove();
  renderStatus();
  renderStrips();
  const request = api
    .move(uci, ply)
    .then((st) => applyState(st))
    .catch((err) => failed(err));
  chain = chain.then(() => request);
}

function setPremove(from, to) {
  const promoting = G.premove_promotions.includes(from + to);
  const uci = from + to + (promoting ? "q" : ""); // premoved promotions always make a queen
  premove = { from, to, uci };
  premoveBusy++;
  paintPremove();
  const ply = pendingMove ? expectedPly : G.moves.length;
  chain = chain
    .then(() => api.premove(uci, ply))
    .then((st) => {
      premoveBusy--;
      applyState(st);
    })
    .catch((err) => {
      premoveBusy--;
      premove = null;
      if (err.code === "not_premove_time" || err.code === "stale_position") toast("The bot had already replied, so that premove was not set.");
      failed(err, true);
    });
}

function cancelPremove() {
  premove = null;
  premoveBusy++;
  paintPremove();
  chain = chain
    .then(() => api.premove(null, null))
    .then((st) => {
      premoveBusy--;
      applyState(st);
    })
    .catch((err) => {
      premoveBusy--;
      failed(err, true);
    });
}

/** A request failed: say why and return to the server's true position. */
async function failed(err, quiet = false) {
  if (!(err instanceof ApiError)) {
    toast("Could not reach the server.");
    return;
  }
  if (!quiet) toast(err.message);
  if (err.state) applyState(err.state, { force: true });
  else applyState(await api.state(), { force: true });
}

// ------------------------------------------------------------ navigation

function goToPly(k) {
  if (!G) return;
  const n = G.moves.length;
  board.hidePromotion();
  k = Math.max(0, Math.min(n, k));
  const target = k === n ? null : k;
  if (target === viewPly) return;
  viewPly = target;
  board.sync(G.positions[k]);
  if (viewPly === null) shownPly = n;
  marks.clear();
  paintHighlights();
  renderAll();
}

// ----------------------------------------------------------------- render

const els = {
  status: $("status"),
  moves: $("moves"),
  banner: $("history-banner"),
  frame: document.querySelector(".board-frame"),
};

function renderAll() {
  renderStatus();
  renderStrips();
  renderMoves();
  renderControls();
  renderBanner();
  renderResult();
  paintHighlights();
}

function resultTitle() {
  const s = G.status;
  if (s.reason === "opponent_error") return "Game stopped";
  if (s.reason === "abandoned" && s.winner === null) return "Game abandoned";
  return s.winner === "human" ? "You won" : s.winner === "bot" ? "You lost" : "Draw";
}

function renderStatus() {
  const s = els.status;
  s.classList.remove("over");
  s.replaceChildren();
  const line = (main, detail) => {
    s.append(main);
    const small = document.createElement("small");
    small.textContent = detail;
    small.tabIndex = 0; // keyboard users can scroll a long message
    s.append(small);
  };
  if (!G) return line("New game", "Pick a colour and a strength, then start.");
  if (G.status.over) {
    s.classList.add("over");
    return line(resultTitle(), G.status.text);
  }
  if (G.thinking || pendingMove) return line(`${G.opponent} is thinking`, "You can play a premove now.");
  return line("Your move", G.check ? "You are in check." : "");
}

function renderStrips() {
  const top = $("strip-top");
  const bottom = $("strip-bottom");
  const white = board.orientation === "white";
  const human = G ? G.human : "white";
  const set = (strip, color) => {
    const isHuman = color === human;
    strip.querySelector(".swatch").className = "swatch " + color;
    strip.querySelector(".who").textContent = G ? (isHuman ? "You" : G.opponent) : color === "white" ? "White" : "Black";
    const toMove = G && !G.status.over && G.turn === color && !pendingMove;
    strip.classList.toggle("to-move", !!toMove || (!!pendingMove && !isHuman));
    strip.querySelector(".thinking").hidden = !(G && !G.status.over && !isHuman && (G.thinking || pendingMove));
  };
  set(top, white ? "black" : "white");
  set(bottom, white ? "white" : "black");
}

let moveNodes = []; // DOM nodes added per ply, so only changes touch the DOM

function renderMoves() {
  const list = els.moves;
  const moves = G ? G.moves : [];
  if (!moves.length && !moveNodes.length) {
    if (!list.firstChild) list.innerHTML = '<div class="empty">No moves yet.</div>';
    return;
  }
  if (moves.length && list.querySelector(".empty")) list.replaceChildren();
  while (moveNodes.length > moves.length) for (const node of moveNodes.pop()) node.remove();
  moves.forEach((m, i) => {
    let nodes = moveNodes[i];
    if (!nodes) {
      nodes = [];
      if (i % 2 === 0) {
        const num = document.createElement("span");
        num.className = "num";
        num.textContent = i / 2 + 1 + ".";
        nodes.push(num);
      }
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "mv";
      btn.addEventListener("click", () => goToPly(i + 1));
      nodes.push(btn);
      moveNodes[i] = nodes;
      for (const node of nodes) list.appendChild(node);
    }
    const btn = nodes[nodes.length - 1];
    if (btn.textContent !== m.san) btn.textContent = m.san;
    btn.classList.toggle("current", i + 1 === (viewPly ?? moves.length));
  });
  if (!moves.length) list.innerHTML = '<div class="empty">No moves yet.</div>';
  const current = list.querySelector(".mv.current");
  if (current) {
    if (viewPly === null) list.scrollTop = list.scrollHeight;
    else if (current.offsetTop < list.scrollTop || current.offsetTop + current.offsetHeight > list.scrollTop + list.clientHeight) {
      list.scrollTop = current.offsetTop - list.clientHeight / 2;
    }
  }
}

function renderControls() {
  const over = !G || G.status.over;
  const n = G ? G.moves.length : 0;
  $("takeback").disabled = !G || !G.can_takeback || pendingMove;
  $("resign").disabled = over;
  $("flip").disabled = false;
  $("copy-pgn").disabled = !G;
  $("copy-fen").disabled = !G;
  const at = viewPly ?? n;
  $("nav-first").disabled = !G || at === 0;
  $("nav-prev").disabled = !G || at === 0;
  $("nav-next").disabled = !G || at === n;
  $("nav-last").disabled = !G || at === n;
  if (!G || !G.status.over) resetArmed($("resign"), "Resign");
  $("sound").textContent = sound.isMuted() ? "Sound: off" : "Sound: on";
  $("sound").setAttribute("aria-pressed", String(!sound.isMuted()));
}

let bannerN = 0;
function renderBanner() {
  const showing = G && viewPly !== null;
  els.banner.hidden = !showing;
  els.frame.classList.toggle("history", !!showing);
  if (showing) {
    $("history-text").textContent = viewPly === 0 ? "Start position" : `Move ${Math.ceil(viewPly / 2)}${viewPly % 2 ? "" : "..."}: ${G.moves[viewPly - 1].san}`;
    if (G.moves.length > bannerN) {
      els.banner.classList.remove("pulse");
      void els.banner.offsetWidth;
      els.banner.classList.add("pulse"); // the live position moved on while you were looking back
    }
  }
  bannerN = G ? G.moves.length : 0;
}

let resultTimer = null;
function renderResult() {
  const card = $("result");
  const show = G && G.status.over && resultDismissedFor !== G.id && viewPly === null;
  if (!show) {
    clearTimeout(resultTimer);
    card.hidden = true;
    return;
  }
  if (!card.hidden) return;
  clearTimeout(resultTimer);
  board.whenIdle(() => {
    resultTimer = setTimeout(() => {
      if (!G || !G.status.over || resultDismissedFor === G.id) return;
      const human = G.status.winner === "human";
      const bot = G.status.winner === "bot";
      const silent = G.status.reason === "opponent_error" || G.status.result === "*";
      $("result-title").textContent = resultTitle();
      $("result-text").textContent = G.status.text;
      $("rematch").hidden = G.status.reason === "opponent_error";
      card.hidden = false;
      if (!silent) sound.play(human ? "win" : bot ? "lose" : "draw");
      refreshScore();
      showResultScore();
    }, 350);
  });
}

async function showResultScore() {
  try {
    const s = await api.score(G.preset);
    $("result-score").textContent = `Score against ${s.label}: ${s.wins} won, ${s.draws} drawn, ${s.losses} lost`;
  } catch {
    $("result-score").textContent = "";
  }
}

// ------------------------------------------------------- controls wiring

function toast(message) {
  const t = $("toast");
  t.textContent = message;
  t.classList.add("show");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove("show"), 3500);
}

const armTimers = new WeakMap();
function arm(button, idleText, armedText, action) {
  if (button.classList.contains("armed")) {
    resetArmed(button, idleText);
    action();
    return;
  }
  button.classList.add("armed");
  button.textContent = armedText;
  armTimers.set(button, setTimeout(() => resetArmed(button, idleText), 3000));
}
function resetArmed(button, idleText) {
  clearTimeout(armTimers.get(button));
  button.classList.remove("armed");
  button.textContent = idleText;
}

async function startGame(color, preset) {
  try {
    startedByUser = true;
    const st = await api.newGame(color, preset);
    applyState(st);
    refreshScore(); // the game just left may have been scored as abandoned
  } catch (err) {
    startedByUser = false;
    failed(err);
  }
}

function formColor() {
  return document.querySelector('input[name="color"]:checked').value;
}

function wireControls() {
  $("start").addEventListener("click", () => {
    const go = () => {
      resetArmed($("start"), "Start game");
      localStorage.setItem("rookery.color", formColor());
      localStorage.setItem("rookery.preset", $("preset").value);
      startGame(formColor(), $("preset").value);
    };
    // Only a game in which you have moved is kept (as a loss); before that nothing is scored.
    if (G && !G.status.over && G.can_takeback) arm($("start"), "Start game", "Abandon this game? It counts as a loss. Click again", go);
    else go();
  });
  $("rematch").addEventListener("click", () => {
    if (!G) return;
    $("result").hidden = true;
    resultDismissedFor = G.id;
    startGame(other(G.human), G.preset); // the colours swap
  });
  $("result-close").addEventListener("click", () => {
    $("result").hidden = true;
    resultDismissedFor = G?.id ?? null;
  });
  $("flip").addEventListener("click", () => {
    board.setOrientation(other(board.orientation), true);
    marks.render();
    renderStrips();
  });
  $("takeback").addEventListener("click", async () => {
    try {
      applyState(await api.takeback());
    } catch (err) {
      failed(err);
    }
  });
  $("resign").addEventListener("click", () =>
    arm($("resign"), "Resign", "Confirm?", async () => {
      try {
        applyState(await api.resign());
      } catch (err) {
        failed(err);
      }
    }),
  );
  $("nav-first").addEventListener("click", () => goToPly(0));
  $("nav-prev").addEventListener("click", () => goToPly((viewPly ?? G.moves.length) - 1));
  $("nav-next").addEventListener("click", () => goToPly((viewPly ?? G.moves.length) + 1));
  $("nav-last").addEventListener("click", () => goToPly(G.moves.length));
  $("to-live").addEventListener("click", () => goToPly(G.moves.length));
  $("copy-pgn").addEventListener("click", () => copy(G.pgn, "PGN copied"));
  $("copy-fen").addEventListener("click", () => copy(G.positions[viewPly ?? G.moves.length], "FEN copied"));
  $("sound").addEventListener("click", () => {
    sound.setMuted(!sound.isMuted());
    sound.unlock();
    renderControls();
  });
  $("preset").addEventListener("change", () => {
    localStorage.setItem("rookery.preset", $("preset").value);
    refreshScore();
  });
  document.querySelectorAll('input[name="color"]').forEach((r) => r.addEventListener("change", () => localStorage.setItem("rookery.color", formColor())));

  document.addEventListener("keydown", (e) => {
    if (e.target.closest?.("select, input, textarea")) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const n = G ? G.moves.length : 0;
    switch (e.key) {
      case "ArrowLeft": goToPly((viewPly ?? n) - 1); break;
      case "ArrowRight": goToPly((viewPly ?? n) + 1); break;
      case "Home": goToPly(0); break;
      case "End": goToPly(n); break;
      case "f": case "F": $("flip").click(); break;
      case "Escape": {
        if (board.promotionOpen) {
          const cb = board.promoCancel;
          board.hidePromotion();
          cb?.();
        }
        input.deselect();
        marks.clear();
        if (premove) cancelPremove();
        return;
      }
      default: return;
    }
    e.preventDefault();
  });
}

async function copy(text, message) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    document.execCommand("copy");
    area.remove();
  }
  toast(message);
}

async function refreshScore() {
  const preset = $("preset").value;
  if (!preset) return;
  try {
    const s = await api.score(preset);
    $("score").innerHTML = "";
    const label = document.createElement("span");
    label.textContent = `Your record against ${s.label}: `;
    const nums = document.createElement("b");
    nums.textContent = `${s.wins} won, ${s.draws} drawn, ${s.losses} lost`;
    $("score").append(label, nums);
  } catch {
    $("score").textContent = "";
  }
}

// ------------------------------------------------------------- start up

async function pollLoop() {
  let backoff = 500;
  for (;;) {
    try {
      applyState(await api.poll(lastVersion));
      $("conn").hidden = true;
      backoff = 500;
    } catch {
      $("conn").hidden = false;
      await new Promise((r) => setTimeout(r, backoff));
      backoff = Math.min(backoff * 2, 4000);
    }
  }
}

async function init() {
  wireControls();
  try {
    cfg = await api.config();
  } catch {
    $("status").textContent = "Cannot reach the server. Is scripts/serve.py running?";
    $("conn").hidden = false;
    return;
  }
  const select = $("preset");
  for (const p of cfg.presets) {
    const opt = document.createElement("option");
    opt.value = p.id;
    opt.textContent = p.label;
    select.appendChild(opt);
  }
  const savedPreset = localStorage.getItem("rookery.preset");
  select.value = cfg.presets.some((p) => p.id === savedPreset) ? savedPreset : cfg.default_preset;
  const savedColor = localStorage.getItem("rookery.color");
  const radio = document.querySelector(`input[name="color"][value="${savedColor}"]`);
  if (radio) radio.checked = true;
  board.reset("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1");
  renderAll();
  refreshScore();
  try {
    applyState(await api.state());
  } catch {
    $("conn").hidden = false;
  }
  if (G) select.value = cfg.presets.some((p) => p.id === G.preset) ? G.preset : select.value;
  refreshScore();
  pollLoop();
}

window.rookery = { board, input, marks, get state() { return G; } }; // handy in the browser console
init();
