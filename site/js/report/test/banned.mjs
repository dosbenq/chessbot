// The engine terms no page may show outside a "?" note (#368). "Rating points", the game points an opening "costs
// you" and material ("pawns of material") are a player's own words and are not banned.
export const BANNED = /expected score|\bnodes?\b|\bdepth\b|\bevaluation\b|\beval\b|centipawn|(?<!rating |costs? you |costs? you the most )\bpoints?\b|(?<![\w.])[+\u2212-]?\d+\.\d+(?![\w.])/i;
