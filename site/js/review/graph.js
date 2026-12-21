// The evaluation graph (#291): white's winning chances at every position of the game, as an area:
// white's share in the light square colour, black's in the dark one. Click or drag to jump.

/**
 * The path of white's share and the line along its top, for `wins` (white win percent, one per position). `plies` is
 * the length of the whole game: while only its start is known, the graph is drawn to scale up to `end`.
 */
export function paths(wins, width = 1000, height = 100, plies = wins.length - 1) {
  const n = plies;
  const pts = wins.map((w, k) => [n ? (k / n) * width : 0, height - (w / 100) * height]);
  const line = pts.map(([x, y], k) => `${k ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('');
  const end = n ? Number(pts[pts.length - 1][0].toFixed(1)) : width;
  return { line, area: `${line}L${end} ${height}L0 ${height}Z`, end };
}

/** The graph's markup (without the markers, which the page lays over it so they keep their shape). */
export function graphSvg(wins, plies = wins.length - 1) {
  const { line, area, end } = paths(wins, 1000, 100, plies);
  return `<svg class="eg-svg" viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true">
    <rect class="eg-black" width="${end}" height="100"/>
    <path class="eg-white" d="${area}"/>
    <path class="eg-mid" d="M0 50H1000"/>
    <path class="eg-line" d="${line}" vector-effect="non-scaling-stroke"/>
  </svg>`;
}

/** The position (ply) nearest to a horizontal point: `x` of `width`, for a game of `plies` moves. */
export const plyAt = (x, width, plies) => Math.max(0, Math.min(plies, Math.round((x / width) * plies)));
