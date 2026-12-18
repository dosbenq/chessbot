// The evaluation graph (#291): white's winning chances at every position of the game, as an area:
// white's share in the light square colour, black's in the dark one. Click or drag to jump.

/** The path of white's share and the line along its top, for `wins` (white win percent, one per position). */
export function paths(wins, width = 1000, height = 100) {
  const n = wins.length - 1;
  const pts = wins.map((w, k) => [n ? (k / n) * width : 0, height - (w / 100) * height]);
  const line = pts.map(([x, y], k) => `${k ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('');
  return { line, area: `${line}L${width} ${height}L0 ${height}Z` };
}

/** The graph's markup (without the markers, which the page lays over it so they keep their shape). */
export function graphSvg(wins) {
  const { line, area } = paths(wins);
  return `<svg class="eg-svg" viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true">
    <rect class="eg-black" width="1000" height="100"/>
    <path class="eg-white" d="${area}"/>
    <path class="eg-mid" d="M0 50H1000"/>
    <path class="eg-line" d="${line}" vector-effect="non-scaling-stroke"/>
  </svg>`;
}

/** The position (ply) nearest to a horizontal point: `x` of `width`, for a game of `plies` moves. */
export const plyAt = (x, width, plies) => Math.max(0, Math.min(plies, Math.round((x / width) * plies)));
