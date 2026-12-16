// Headless check of demo.html (issue #179, stage 2): the page starts the worker, which loads
// the WebAssembly core and the network, and runs one search.
//
//   node core/wasm/demo-check.js http://127.0.0.1:<port>/demo.html
//
// Needs the `playwright` package and its Chromium. Prints the search result as JSON, or exits
// non-zero with the reason. tests/test_wasm_parity.py runs it against a local http server.
"use strict";
const { chromium } = require("playwright");

async function main() {
  const url = process.argv[2];
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const problems = [];
    page.on("pageerror", (err) => problems.push(String(err)));
    page.on("console", (msg) => { if (msg.type() === "error") problems.push(msg.text()); });
    await page.goto(url);
    await page.waitForFunction(() => window.demo && window.demo.done, null, { timeout: 120000 });
    const state = await page.evaluate(() => ({ result: window.demo.result, error: window.demo.error,
                                               text: document.getElementById("out").textContent }));
    if (state.error || !state.result) throw new Error(`demo failed: ${state.error} ${problems.join("; ")}`);
    if (problems.length) throw new Error(`page errors: ${problems.join("; ")}`);
    process.stdout.write(JSON.stringify(state.result) + "\n");
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  process.stderr.write(String((err && err.stack) || err) + "\n");
  process.exit(1);
});
