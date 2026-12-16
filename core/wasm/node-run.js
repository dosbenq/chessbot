// Run the WebAssembly core under Node on a list of positions (issue #179, stage 2).
// Used by tests/test_wasm_parity.py and for the speed figures in docs/site/wasm.md.
//
//   node core/wasm/node-run.js JOB.json
//
// JOB.json: {"dist": "core/wasm/dist", "net": "<path to .cbni>" or null,
//            "options": [["Selective", "true"], ...],
//            "nodes": 20000, "positions": ["fen <6 fields> [moves ...]", "startpos", ...]}
// Prints one JSON line per position (the result of cb_analyse), then a final line
// {"total_nodes": N, "seconds": S} with the time spent searching. The time is measured here,
// around the calls, for reporting only; the engine never sees it.
"use strict";
const fs = require("fs");
const path = require("path");

async function main() {
  const job = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
  const dist = path.resolve(job.dist || path.join(__dirname, "dist"));
  const createChessbotCore = require(path.join(dist, "chessbot-core.js"));
  const core = await createChessbotCore({ print: () => {}, printErr: (s) => process.stderr.write(s + "\n") });
  const setoption = core.cwrap("cb_setoption", "string", ["string"]);
  const analyse = core.cwrap("cb_analyse", "string", ["string", "number"]);
  const set = (line) => {
    const r = JSON.parse(setoption(line));
    if (r.error) throw new Error(`${line}: ${r.error}`);
  };
  for (const [name, value] of job.options || []) set(`name ${name} value ${value}`);
  if (job.net) {
    core.FS.writeFile("/eval_net.cbni", fs.readFileSync(job.net));
    set("name EvalFile value /eval_net.cbni");
  }
  let total = 0;
  let ns = 0n;
  for (const position of job.positions) {
    const begin = process.hrtime.bigint();
    const text = analyse(position, job.nodes);
    ns += process.hrtime.bigint() - begin;
    const r = JSON.parse(text);
    if (r.nodes) total += r.nodes;
    process.stdout.write(text + "\n");
  }
  process.stdout.write(JSON.stringify({ total_nodes: total, seconds: Number(ns) / 1e9 }) + "\n");
}

main().catch((err) => {
  process.stderr.write(String((err && err.stack) || err) + "\n");
  process.exit(1);
});
