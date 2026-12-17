// Username handling for the home form: tidy what was typed or pasted, and
// say gently what is wrong with it. Pure functions, no DOM.

import { SITES } from './config.js';

const ALLOWED = /^[A-Za-z0-9_-]*$/;

/**
 * Tidy raw input. Accepts a bare username, "@name", or a pasted profile link
 * ("chess.com/member/name", "lichess.org/@/name"), in which case the site is
 * taken from the link.
 * @returns {{username: string, site: string|null}} site is null unless a link named it
 */
export function parseInput(raw) {
  let s = String(raw ?? '').trim();
  let site = null;
  const link = /^(?:https?:\/\/)?(?:www\.)?(chess\.com|lichess\.org)\/(?:member\/|@\/|players\/)?([^/?#\s]+)/i.exec(s);
  if (link) {
    site = link[1].toLowerCase() === 'chess.com' ? 'chesscom' : 'lichess';
    s = link[2];
  }
  if (s.startsWith('@')) s = s.slice(1);
  return { username: s, site };
}

/**
 * Check a tidied username for a site.
 * ``final`` is true when the user tries to submit; while typing (false) a name
 * that is merely too short is not an error yet, because they are still typing.
 * @returns {{ok: boolean, message: string}} message is '' when there is nothing to say
 */
export function validate(username, siteId, { final = false } = {}) {
  const site = SITES[siteId];
  const u = username;
  if (site.free) return u.length > site.max ? { ok: false, message: `Keep the name under ${site.max} characters.` } : { ok: true, message: '' };
  if (!u) return { ok: false, message: final ? `Type your ${site.label} username.` : '' };
  if (/\s/.test(u)) return { ok: false, message: 'Usernames have no spaces.' };
  if (!ALLOWED.test(u)) {
    const bad = [...new Set(u.replace(/[A-Za-z0-9_-]/g, ''))].join(' ');
    return { ok: false, message: `${site.label} usernames use letters, numbers, _ and - only (not ${bad}).` };
  }
  if (u.length > site.max) return { ok: false, message: `That is longer than ${site.label} allows (${site.max} characters).` };
  if (u.length < site.min) {
    return { ok: false, message: final ? `${site.label} usernames are at least ${site.min} characters.` : '' };
  }
  if (site.edgesAlnum && !/^[A-Za-z0-9].*[A-Za-z0-9]$/.test(u)) {
    return { ok: false, message: final ? 'Lichess usernames start and end with a letter or number.' : '' };
  }
  return { ok: true, message: '' };
}
