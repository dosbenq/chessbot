// The Stockfish credit line (#285). Stockfish is GPL-3.0 software; the site says so wherever it
// uses it: one caption in the page's footer, with links to the project, the WebAssembly build and
// the licence text that sits next to the engine files. Added once per page, when the engine starts.

/** The licence file fetched with the engine (scripts/fetch_stockfish.sh). */
export const LICENCE_URL = new URL('../../engine-sf/Copying.txt', import.meta.url).href;

/** The version we serve, and the exact source of it (GPL-3 section 6(d): directions to the Corresponding Source). */
export const STOCKFISH_VERSION = '19';
export const STOCKFISHJS_VERSION = '19.0.2';
/** The stockfish.js release tag: its src/ folder holds the Stockfish C++ source the binary is built from, and build.js. */
export const BUILD_SOURCE_URL = `https://github.com/nmrugg/stockfish.js/tree/v${STOCKFISHJS_VERSION}`;
/** The upstream Stockfish release the build is based on. */
export const UPSTREAM_SOURCE_URL = `https://github.com/official-stockfish/Stockfish/tree/sf_${STOCKFISH_VERSION}`;

const link = (doc, [label, href]) => {
  const a = doc.createElement('a');
  a.href = href;
  a.textContent = label;
  a.rel = 'noopener';
  return a;
};

/**
 * addStockfishCredit: append "Positions are analysed by Stockfish 19 (WebAssembly build: stockfish.js 19.0.2),
 * free software under the GPL-3.0 licence. Source of this exact build: stockfish.js 19.0.2 and Stockfish 19." to `host` (default: the page's first footer), once. Returns the
 * element, or null when there is no host or the line is already on the page.
 */
export function addStockfishCredit(doc = globalThis.document, host = doc?.querySelector('footer')) {
  if (!host || doc.querySelector('[data-stockfish-credit]')) return null;
  const p = doc.createElement('p');
  p.className = 't-caption';
  p.dataset.stockfishCredit = '';
  const l = (label, href) => link(doc, [label, href]);
  p.append(
    'Positions are analysed by ', l(`Stockfish ${STOCKFISH_VERSION}`, 'https://stockfishchess.org'),
    ' (WebAssembly build: stockfish.js ', STOCKFISHJS_VERSION, '), free software under the ', l('GPL-3.0 licence', LICENCE_URL),
    '. Source of this exact build: ', l(`stockfish.js ${STOCKFISHJS_VERSION}`, BUILD_SOURCE_URL),
    ' and ', l(`Stockfish ${STOCKFISH_VERSION}`, UPSTREAM_SOURCE_URL), '.',
  );
  host.append(p);
  return p;
}
