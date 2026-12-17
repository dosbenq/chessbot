// Dev switch for the shell (#191 stage 1): reach every state from the URL, for
// design review, screenshots and tests. index.html lists the parameters.
//
//   ?state=analysing     jump to a state (driven through the mock adapter, fast)
//   ?depth=quick|standard|deep   preselect a depth;  ?device=slow|fail   the made-up device
//   ?dev=1               a small bar of links to every state
//
// The username used here is made up.

export const STATES = ['idle', 'typing', 'invalid', 'submitting', 'importing', 'analysing', 'done', 'unknown', 'empty', 'network', 'cancelled', 'measuring', 'deep', 'unmeasured'];

/** More views for review. The body state is the one a view shares with another, so tests skip these. */
export const EXTRA_STATES = ['firstbatch'];

const NAME = 'sample_player';

/** Put the app into state ``name``. ``app`` is the small API app.js hands over. */
export function devState(name, app) {
  const { input } = app;
  const go = (username, options) => {
    input.value = username;
    app.check(false);
    return app.start(username, options);
  };
  switch (name) {
    case 'typing':
      input.value = NAME;
      app.check(false);
      input.focus({ preventScroll: true });
      break;
    case 'invalid':
      input.value = 'sample player!';
      app.check(false);
      input.focus({ preventScroll: true });
      break;
    case 'submitting':
      go(NAME, { pause: { phase: 'checking' } });
      break;
    case 'importing':
      go(NAME, { speed: 3, pause: { phase: 'fetch', at: 2 } });
      break;
    case 'firstbatch': // the first games are being checked; the first report is not ready yet
      go(NAME, { speed: 40, pause: { phase: 'analyse', at: 4.4 } });
      break;
    case 'analysing':
      go(NAME, { speed: 40, pause: { phase: 'analyse', at: 38.4 } });
      break;
    case 'done':
      go(NAME, { speed: 400 });
      break;
    case 'unknown':
      go('sample_playr', { scenario: 'unknown', speed: 4 });
      break;
    case 'empty':
      go(NAME, { scenario: 'empty', speed: 4 });
      break;
    case 'network':
      go(NAME, { scenario: 'network', speed: 4 });
      break;
    case 'cancelled':
      go(NAME, { speed: 40, pause: { phase: 'analyse', at: 34.3 } }).then((run) => {
        const wait = () => {
          if (app.ui.run !== run) return;
          if (run.counts.analyseDone >= 34) app.cancel();
          else setTimeout(wait, 50);
        };
        wait();
      });
      break;
    case 'measuring': // the depth cards while the device is still being timed
      app.calibrate({ ...app.ui.adapterOptions, pause: { phase: 'calibrate' } });
      app.setState('measuring');
      break;
    case 'deep': // Deep chosen on a slow device: the longest estimate
      app.depth.setValue('deep');
      app.calibrate({ ...app.ui.adapterOptions, speed: 40, device: 'slow' });
      app.setState('deep');
      break;
    case 'unmeasured': // the device could not be timed: no estimates
      app.calibrate({ ...app.ui.adapterOptions, speed: 40, device: 'fail' });
      app.setState('unmeasured');
      break;
    case 'idle':
    default:
      app.calibrate({ ...app.ui.adapterOptions, speed: 40 });
      if (matchMedia('(pointer: fine)').matches) input.focus({ preventScroll: true });
      app.setState('idle');
      break;
  }
}

/** A floating list of links to every state, kept out of the way in a corner. */
export function mountDevBar(current) {
  const bar = document.createElement('nav');
  bar.className = 'dev-bar';
  bar.setAttribute('aria-label', 'Dev: jump to a state');
  const title = document.createElement('b');
  title.textContent = 'States (mock)';
  bar.append(title);
  for (const s of [...STATES, ...EXTRA_STATES]) {
    const q = new URLSearchParams(location.search);
    q.set('state', s);
    const a = document.createElement('a');
    a.href = `?${q}`;
    a.textContent = s;
    if (s === (current || 'idle')) a.setAttribute('aria-current', 'true');
    bar.append(a);
  }
  document.body.append(bar);
}
