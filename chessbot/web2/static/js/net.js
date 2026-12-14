// Talking to the server: commands (POST, sent one at a time and in order, so
// a pre-move can never overtake the move before it) and the event stream that
// pushes every new state the moment it exists.

let queue = Promise.resolve();

async function request(method, path, body) {
  try {
    const response = await fetch(path, {
      method,
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store',
    });
    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    return { ok: response.ok, status: response.status, data };
  } catch (err) {
    return { ok: false, status: 0, data: { error: { code: 'offline', message: 'The server cannot be reached.' } } };
  }
}

export const getJson = (path) => request('GET', path);

/** POST a command; commands run strictly one after another. */
export function command(path, body = {}) {
  const run = queue.then(() => request('POST', path, body));
  queue = run.catch(() => null);
  return run;
}

/**
 * Follow a game's event stream. ``onState(state, receivedAt)`` gets every
 * state; ``onLink(status)`` gets 'live', 'reconnecting' or 'gone'. The browser
 * reconnects by itself after a dropped connection; the server sends the full
 * state on every connect, so nothing is lost in between.
 */
export function follow(gameId, onState, onLink) {
  let source = null;
  let closed = false;
  let retry = 0;
  let timer = 0;

  const open = () => {
    if (closed) return;
    source = new EventSource(`/api/games/${encodeURIComponent(gameId)}/events`);
    source.addEventListener('open', () => { retry = 0; onLink('live'); });
    source.addEventListener('state', (event) => {
      const receivedAt = performance.now();
      let state;
      try {
        state = JSON.parse(event.data);
      } catch {
        return;
      }
      onState(state, receivedAt);
    });
    source.addEventListener('gone', () => { stop(); onLink('gone'); });
    source.addEventListener('error', async () => {
      if (closed) return;
      onLink('reconnecting');
      if (source.readyState !== EventSource.CLOSED) return; // the browser retries by itself
      // The browser gave up (the server refused the stream): find out why.
      source = null;
      const res = await getJson(`/api/games/${encodeURIComponent(gameId)}`);
      if (closed) return;
      if (res.status === 404) { onLink('gone'); return; }
      if (res.ok && res.data) onState(res.data, performance.now());
      retry = Math.min(retry + 1, 6);
      timer = setTimeout(open, 250 * 2 ** retry);
    });
  };

  const stop = () => {
    closed = true;
    clearTimeout(timer);
    if (source) source.close();
    source = null;
  };

  open();
  return {
    stop,
    /** Reopen at once if the stream is down (for example after the computer slept). */
    poke() {
      if (!closed && (!source || source.readyState === EventSource.CLOSED)) {
        clearTimeout(timer);
        open();
      }
    },
  };
}
