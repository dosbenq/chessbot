// "Your data" in the Settings panel (#362): download a backup file, or restore from one.
// The checking and writing are in ../app/backup.js; this is only the controls. Everything read
// from a file is put on the page with textContent, never as HTML.

import { MAX_BYTES, TOO_LARGE, makeBackup, parseBackup, readEverything, describe, restoreEverything } from '../app/backup.js';
import { SHUT, ShutError } from '../app/store.js';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const BLOCKED = 'This browser is not letting the site use its storage.';
const NO_BACKUP = `${SHUT} No file was made, because your analysis would be missing from it. Reload the page and try again.`;
const NO_RESTORE = `${SHUT} The backup was not put back, and nothing was changed. Reload the page and try again.`;

function el(tag, className, text) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text != null) e.textContent = text;
  return e;
}

function button(label, kind, onPress) {
  const b = el('button', kind ? `btn ${kind}` : 'btn', label);
  b.type = 'button';
  b.addEventListener('click', onPress);
  return b;
}

const storageOf = (name) => { try { return globalThis[name] ?? null; } catch { return null; } };

/** "21 December 2026 at 14:05", in the visitor's own time. */
export function savedText(iso) {
  const d = new Date(iso);
  const two = (n) => String(n).padStart(2, '0');
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()} at ${two(d.getHours())}:${two(d.getMinutes())}`;
}

function download(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = el('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** The section for the panel: {node, closed()}; call closed() when the panel closes. */
export function dataSection() {
  const node = el('section', 'st-data');
  node.setAttribute('aria-labelledby', 'st-data-title');
  const title = el('h3', 'st-legend', 'Your data');
  title.id = 'st-data-title';
  const hint = el('p', 'st-hint', 'Keep a copy of your report, plan, practice history and settings, or move them to another device. The file is not uploaded anywhere.');

  const actions = el('div', 'st-data-actions');
  const file = el('input');
  file.type = 'file';
  file.accept = '.json,application/json';
  file.hidden = true;
  const save = button('Download my data', '', onDownload);
  const pick = button('Restore from a file', '', () => { say(''); file.click(); });
  actions.append(save, pick, file);

  const message = el('p', 'st-data-msg');
  message.setAttribute('role', 'status');
  const panel = el('div', 'st-confirm');
  panel.hidden = true;
  node.append(title, hint, actions, message, panel);

  let turn = 0; // a file still being read when the panel closes or another is picked is dropped
  let restored = false;
  let rescue = false; // the panel holds the only copy of the old data: closing it must not drop that
  const warnOnLeave = (e) => { e.preventDefault(); e.returnValue = ''; };

  function say(text, bad = false) {
    message.textContent = text;
    message.classList.toggle('st-data-msg--bad', bad);
    if (text) message.scrollIntoView({ block: 'nearest' }); // on a phone the line lands below the fold
  }

  function reset() {
    turn += 1;
    panel.hidden = true;
    panel.replaceChildren();
    actions.hidden = false;
    say('');
  }

  function show(...children) {
    panel.replaceChildren(...children);
    panel.hidden = false;
    actions.hidden = true;
    panel.scrollIntoView({ block: 'nearest' });
  }

  async function onDownload() {
    const mine = turn;
    let made;
    try { made = makeBackup(await readEverything()); } catch (error) { say(error instanceof ShutError ? NO_BACKUP : BLOCKED, true); return; }
    if (mine !== turn) return;
    if (!made.count) { say('There is nothing saved in this browser yet.'); return; }
    download(made.name, made.text);
    const left = made.skipped ? ` ${made.skipped === 1 ? '1 damaged item was' : `${made.skipped} damaged items were`} left out.` : '';
    say(`Saved ${made.name} to your downloads. It holds your games, so keep it private.${left}`);
  }

  file.addEventListener('change', async () => {
    const [chosen] = file.files;
    file.value = ''; // so the same file can be picked again
    if (!chosen) return;
    reset();
    const mine = turn;
    let result;
    if (chosen.size > MAX_BYTES) result = { ok: false, error: TOO_LARGE };
    else {
      try { result = parseBackup(await chosen.text()); } catch { result = { ok: false, error: 'That file could not be read.' }; }
    }
    if (mine !== turn) return;
    if (!result.ok) { say(`${result.error} Nothing was changed.`, true); pick.focus(); return; }
    ask(result);
  });

  async function ask(backup) {
    const mine = turn;
    let here = null;
    try { here = await readEverything(); } catch (error) { say(error instanceof ShutError ? NO_RESTORE : BLOCKED, true); return; }
    if (mine !== turn) return;
    const heading = el('h4', 'st-confirm-title', 'Replace your data with this backup?');
    const when = el('p', 'st-confirm-text', backup.savedAt ? `Saved ${savedText(backup.savedAt)}. It holds:` : 'It holds:');
    const list = el('ul', 'st-confirm-list');
    for (const line of describe(backup.keys)) list.append(el('li', '', line));
    const warn = el('p', 'st-confirm-text', here.size
      ? 'Everything Gapfinder has saved in this browser now will be replaced.'
      : 'Nothing is saved in this browser yet.');
    const row = el('div', 'st-data-actions');
    const cancel = button('Cancel', '', () => { reset(); say('Nothing was changed.'); pick.focus(); });
    row.append(button('Replace my data', 'btn--primary', () => apply(backup)), cancel);
    show(heading, when, list, warn, row);
    cancel.focus({ preventScroll: true });
  }

  let applying = false;
  let left = false; // the panel was closed meanwhile
  async function apply(backup) {
    if (applying) return;
    applying = true;
    left = false;
    for (const b of panel.querySelectorAll('button')) b.disabled = true;
    const done = await restoreEverything(backup.keys, undefined, storageOf('sessionStorage'));
    applying = false;
    if (done.ok) {
      restored = true;
      if (left) { location.reload(); return; }
      const reload = button('Reload the page', 'btn--primary', () => location.reload());
      show(el('h4', 'st-confirm-title', 'Your data is restored'), el('p', 'st-confirm-text', 'Reload the page to see it.'), reload);
      reload.focus({ preventScroll: true });
      return;
    }
    reset();
    if (done.intact) {
      say(done.shut ? NO_RESTORE : 'The browser could not store that backup, so your data is as it was.', true);
      pick.focus();
      return;
    }
    say('The browser could not store that backup, or take your old data back. Download the old data now, before leaving this page.', true);
    rescue = true;
    addEventListener('beforeunload', warnOnLeave);
    const keep = button('Download my old data', 'btn--primary', () => {
      download('gapfinder-backup-old-data.json', done.old);
      removeEventListener('beforeunload', warnOnLeave);
    });
    show(keep);
    keep.focus({ preventScroll: true });
  }

  // After a restore the page still holds the old data in memory and could write it back, so closing reloads.
  return {
    node,
    closed() {
      if (restored) location.reload();
      else if (applying) left = true;
      else if (!rescue) reset();
    },
  };
}
