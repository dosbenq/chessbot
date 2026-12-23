// Short ways to write the arrows and rings of a lesson step (#290, story CB-25).
//
// An arrow is {from, to, color, side}; a ring is {square, color, side}. `side` ('w' or 'b') is the
// side the mark talks about: the arrow starts on one of that side's pieces (a test checks it).
// An arrow that crosses another piece on purpose (a pin, a shut-in bishop) says so with `{ through: true }`
// as its last argument; any other arrow that crosses a piece is a mistake a test reports.
// Colours follow the board's convention: green is the idea, red is danger, amber is an alternative.

export const green = (from, to, side, opts = {}) => ({ from, to, color: 'green', side, ...opts });
export const red = (from, to, side, opts = {}) => ({ from, to, color: 'red', side, ...opts });
export const amber = (from, to, side, opts = {}) => ({ from, to, color: 'amber', side, ...opts });
export const ring = (square, color, side) => ({ square, color, side });
