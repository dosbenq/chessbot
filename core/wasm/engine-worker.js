// The compiled core in a Web Worker (issue #179, stage 2). See docs/site/wasm.md.
//
// One file, two roles:
//
// * Loaded in a page with <script src=".../engine-worker.js">, it defines
//   `ChessbotEngine`, which starts this same file as a Worker and offers a promise API:
//
//       const engine = new ChessbotEngine();          // or new ChessbotEngine({options, net})
//       await engine.ready;
//       const r = await engine.analyse({fen, nodes: 20000});   // optional: moves: ["e2e4", ...]
//       // r = {bestmove: "g1f3", score: 23, mate: null, depth: 7, nodes: 20000, pv: ["g1f3"], info}
//       engine.terminate();
//
// * Started as a Worker, it loads chessbot-core.js and chessbot-core.wasm from its own
//   folder, writes the network file (eval_net.cbni) into the module's in-memory filesystem,
//   sets the options and answers one request at a time.
//
// The search is limited by nodes only; nothing here or in the engine reads a clock, so the
// same position, options and node limit give the same answer on every machine.
// `score` is in centipawns from the side to move; `mate` is moves to mate (negative: the side
// to move is mated); exactly one of them is null. `pv` holds only the best move: the core
// does not report a longer principal variation.
/* global importScripts, createChessbotCore */
"use strict";

// The options of the web2 levels' baseline (docs/web2.md), EvalFile added by the worker.
const CHESSBOT_BASELINE_OPTIONS = [
  ["Selective", "true"], ["QsSee", "true"], ["Rfp", "true"], ["Futility", "true"],
  ["CheckExt", "true"], ["LmrLog", "true"], ["NullDynamic", "true"], ["Hash", "64"],
  ["Pvs", "true"], ["SeeOrder", "true"], ["EndgameScale", "true"],
];

const IN_WORKER = typeof window === "undefined" && typeof importScripts === "function";

if (IN_WORKER) {
  importScripts(new URL("chessbot-core.js", self.location.href).href);
  let core = null;
  let setoption = null;
  let analyse = null;

  const call = (fn, ...args) => JSON.parse(fn(...args));

  async function init(config) {
    const base = new URL(".", self.location.href);
    core = await createChessbotCore({
      locateFile: (path) => new URL(path, base).href,
      print: () => {}, printErr: () => {},
    });
    setoption = core.cwrap("cb_setoption", "string", ["string"]);
    analyse = core.cwrap("cb_analyse", "string", ["string", "number"]);
    const options = config.options || CHESSBOT_BASELINE_OPTIONS;
    for (const [name, value] of options) {
      const r = call(setoption, `name ${name} value ${value}`);
      if (r.error) throw new Error(r.error);
    }
    const net = config.net === undefined ? "eval_net.cbni" : config.net;
    if (net) {
      const response = await fetch(new URL(net, base).href);
      if (!response.ok) throw new Error(`network file ${net}: HTTP ${response.status}`);
      core.FS.writeFile("/eval_net.cbni", new Uint8Array(await response.arrayBuffer()));
      const r = call(setoption, "name EvalFile value /eval_net.cbni");
      if (r.error) throw new Error(r.error);
    }
  }

  let started = null;
  self.onmessage = async (event) => {
    const msg = event.data || {};
    try {
      if (msg.type === "init") {
        started = init(msg.config || {});
        await started;
        self.postMessage({ id: msg.id, result: { ready: true } });
        return;
      }
      if (!started) throw new Error("engine not initialised");
      await started;
      if (msg.type === "setoption") {
        const r = call(setoption, `name ${msg.name} value ${msg.value}`);
        if (r.error) throw new Error(r.error);
        self.postMessage({ id: msg.id, result: r });
      } else if (msg.type === "analyse") {
        const { fen, moves, nodes } = msg;
        if (!Number.isInteger(nodes) || nodes < 1) throw new Error("nodes must be a positive integer");
        let position = fen && fen !== "startpos" ? `fen ${fen.trim()}` : "startpos";
        if (moves && moves.length) position += ` moves ${moves.join(" ")}`;
        const r = call(analyse, position, nodes);
        if (r.error) throw new Error(r.error);
        self.postMessage({ id: msg.id, result: r });
      } else {
        throw new Error(`unknown request ${msg.type}`);
      }
    } catch (err) {
      self.postMessage({ id: msg.id, error: String((err && err.message) || err) });
    }
  };
} else {
  const SCRIPT_URL = typeof document !== "undefined" && document.currentScript
    ? document.currentScript.src : "engine-worker.js";

  class ChessbotEngine {
    // config.url: where engine-worker.js lives (default: where this script was loaded from);
    // config.options: [[name, value], ...] replaces the baseline; config.net: network file
    // relative to the worker ("" for the classic evaluation).
    constructor(config = {}) {
      this.worker = new Worker(config.url || SCRIPT_URL);
      this.pending = new Map();
      this.nextId = 1;
      this.worker.onmessage = (event) => {
        const { id, result, error } = event.data;
        const p = this.pending.get(id);
        if (!p) return;
        this.pending.delete(id);
        if (error) p.reject(new Error(error)); else p.resolve(result);
      };
      this.worker.onerror = (event) => {
        const err = new Error(event.message || "worker failed");
        for (const p of this.pending.values()) p.reject(err);
        this.pending.clear();
      };
      const { url, ...rest } = config;
      this.ready = this.request({ type: "init", config: rest });
    }

    request(message) {
      return new Promise((resolve, reject) => {
        const id = this.nextId++;
        this.pending.set(id, { resolve, reject });
        this.worker.postMessage({ ...message, id });
      });
    }

    // {fen, nodes, moves?} -> {bestmove, score, mate, depth, nodes, pv, info}
    async analyse({ fen, nodes, moves }) {
      await this.ready;
      return this.request({ type: "analyse", fen, nodes, moves });
    }

    async setOption(name, value) {
      await this.ready;
      return this.request({ type: "setoption", name, value: String(value) });
    }

    terminate() {
      this.worker.terminate();
      for (const p of this.pending.values()) p.reject(new Error("terminated"));
      this.pending.clear();
    }
  }

  if (typeof window !== "undefined") window.ChessbotEngine = ChessbotEngine;
  if (typeof module !== "undefined") module.exports = { ChessbotEngine, CHESSBOT_BASELINE_OPTIONS };
}
