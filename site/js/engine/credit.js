// The Stockfish credit line (#285). Stockfish is GPL-3.0 software; the site says so wherever it
// uses it: one caption in the page's footer, with links to the project, the WebAssembly build and
// the licence text that sits next to the engine files. Added once per page, when the engine starts.

/** The licence file fetched with the engine (scripts/fetch_stockfish.sh). */
export const LICENCE_URL = new URL('../../engine-sf/Copying.txt', import.meta.url).href;

const LINKS = [
  ['Stockfish', 'https://stockfishchess.org'],
  ['stockfish.js', 'https://github.com/nmrugg/stockfish.js'],
  ['GPL-3.0 licence', LICENCE_URL],
];

/**
 * addStockfishCredit: append "Positions are analysed by Stockfish (WebAssembly build: stockfish.js), free
 * software under the GPL-3.0 licence." to `host` (default: the page's first footer), once. Returns the
 * element, or null when there is no host or the line is already on the page.
 */
export function addStockfishCredit(doc = globalThis.document, host = doc?.querySelector('footer')) {
  if (!host || doc.querySelector('[data-stockfish-credit]')) return null;
  const p = doc.createElement('p');
  p.className = 't-caption';
  p.dataset.stockfishCredit = '';
  const link = ([label, href]) => {
    const a = doc.createElement('a');
    a.href = href;
    a.textContent = label;
    a.rel = 'noopener';
    return a;
  };
  const [project, build, licence] = LINKS.map(link);
  p.append('Positions are analysed by ', project, ' (WebAssembly build: ', build, '), free software under the ', licence, '.');
  host.append(p);
  return p;
}
