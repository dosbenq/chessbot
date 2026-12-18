// Runs the fetched Stockfish in Node as if it were a Web Worker, so the tests can search for real.
// The engine script speaks UCI over stdin and stdout when started as a program (see its README).

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const ENGINE_FILE = fileURLToPath(new URL('../../../engine-sf/stockfish.js', import.meta.url));
export const ENGINE_FETCHED = existsSync(ENGINE_FILE) && existsSync(ENGINE_FILE.replace(/\.js$/, '.wasm'));
export const SKIP = ENGINE_FETCHED ? false : 'Stockfish is not fetched (sh scripts/fetch_stockfish.sh)';

/** A Worker look-alike over a child process: postMessage(command), onmessage({data: line}), terminate(). */
export function nodeWorker() {
  const child = spawn(process.execPath, [ENGINE_FILE], { stdio: ['pipe', 'pipe', 'inherit'] });
  const worker = {
    onmessage: null,
    onerror: null,
    postMessage: (command) => child.stdin.write(`${command}\n`),
    terminate: () => child.kill(),
  };
  let rest = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    const parts = (rest + chunk).split('\n');
    rest = parts.pop();
    for (const line of parts) worker.onmessage?.({ data: line });
  });
  child.on('error', (error) => worker.onerror?.({ message: error.message }));
  return worker;
}
