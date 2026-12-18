// Short ways to write the arrows and rings of a lesson step (#290, story CB-25).
//
// An arrow is {from, to, color, side}; a ring is {square, color, side}. `side` ('w' or 'b') is the
// side the mark talks about: the arrow starts on one of that side's pieces (a test checks it).
// Colours follow the board's convention: green is the idea, red is danger, blue is an alternative.

export const green = (from, to, side) => ({ from, to, color: 'green', side });
export const red = (from, to, side) => ({ from, to, color: 'red', side });
export const blue = (from, to, side) => ({ from, to, color: 'blue', side });
export const ring = (square, color, side) => ({ square, color, side });
