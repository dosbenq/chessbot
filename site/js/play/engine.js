// Loading the WebAssembly engine for the play page (#215). See docs/site/wasm.md.
//
// `loadEngine()` resolves to {analyse, terminate}, or rejects with an Error whose
// `code` is 'missing' (the engine files were never built) or 'failed' (they are there
// but did not start). The page must work, and say so politely, in both cases.

const BASE = new URL('../../engine/', import.meta.url);

function addScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('script did not load'));
    document.head.appendChild(s);
  });
}

function fail(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

export async function loadEngine() {
  let present = false;
  try {
    present = (await fetch(new URL('engine-worker.js', BASE), { method: 'HEAD' })).ok;
  } catch { /* offline or blocked: treated as missing below */ }
  if (!present) throw fail('missing', 'The engine files are not here.');
  if (typeof Worker === 'undefined') throw fail('failed', 'This browser cannot run web workers.');
  try {
    // A classic script: it defines ChessbotEngine and finds its own folder from its address.
    if (!window.ChessbotEngine) await addScript(new URL('engine-worker.js', BASE).href);
    const engine = new window.ChessbotEngine();
    await engine.ready;
    return {
      /** {fen, moves?: [uci], nodes} -> {bestmove, score, mate, ...}. Nodes only, never time. */
      analyse: (request) => engine.analyse(request),
      terminate: () => engine.terminate(),
    };
  } catch (e) {
    throw fail('failed', (e && e.message) || 'The engine did not start.');
  }
}
