// Honest progress: one bar that moves smoothly and never goes backwards, and a
// time estimate measured from the work actually done. No DOM here, so it can be
// checked on its own (see test/progress.test.mjs).

/** Share of the bar given to downloading; the rest is analysis, which takes far longer. */
export const FETCH_SHARE = 0.08;

/** The true fraction of the whole job that is done, from the adapter's counts. */
export function trueFraction({ fetchDone = 0, fetchTotal = 0, analyseDone = 0, analyseTotal = 0, fetched = false }) {
  const f = fetched ? 1 : fetchTotal > 0 ? Math.min(1, fetchDone / fetchTotal) : 0;
  const a = analyseTotal > 0 ? Math.min(1, analyseDone / analyseTotal) : 0;
  return FETCH_SHARE * f + (1 - FETCH_SHARE) * a;
}

/**
 * The bar's shown value. It glides towards the true value (time constant
 * ``tau`` ms), never passes it and never goes backwards. With reduced motion,
 * ``jump`` makes it take the true value at once.
 */
export class Smoother {
  constructor(tau = 280) {
    this.tau = tau;
    this.value = 0;
    this.target = 0;
  }

  setTarget(t) {
    this.target = Math.max(this.target, Math.min(1, t)); // monotonic, even if a caller slips
  }

  /** Advance by ``dt`` ms. Returns true while still moving. */
  step(dt, jump = false) {
    if (jump) {
      this.value = this.target;
      return false;
    }
    const gap = this.target - this.value;
    if (gap <= 1e-4) {
      this.value = this.target;
      return false;
    }
    this.value += gap * (1 - Math.exp(-dt / this.tau));
    return true;
  }
}

/**
 * Remaining time, from the rate of analysis over a sliding window. The shown
 * estimate counts down with the clock between updates and is pulled towards each
 * new measurement, so it neither jumps about nor hides a slowdown.
 */
export class Estimator {
  constructor({ window = 20000, minGames = 2, minMs = 3000 } = {}) {
    this.window = window;
    this.minGames = minGames;
    this.minMs = minMs;
    this.samples = []; // [t, done]
    this.shown = null; // ms, or null while there is not enough to go on
    this.shownAt = 0;
  }

  /** Record that ``done`` of ``total`` games are analysed at time ``t`` (ms). */
  add(t, done, total) {
    this.total = total;
    this.samples.push([t, done]);
    while (this.samples.length > 2 && t - this.samples[0][0] > this.window) this.samples.shift();
    const [t0, d0] = this.samples[0];
    if (done < this.minGames || t - t0 < this.minMs || done <= d0) return;
    const rate = (done - d0) / (t - t0); // games per ms
    const fresh = (total - done) / rate;
    if (this.shown === null) {
      this.shown = fresh;
    } else {
      const counted = Math.max(0, this.shown - (t - this.shownAt));
      this.shown = counted + (fresh - counted) * 0.35;
    }
    this.shownAt = t;
  }

  /** Milliseconds left at time ``t``, or null when unknown. */
  remaining(t) {
    if (this.shown === null) return null;
    return Math.max(0, this.shown - (t - this.shownAt));
  }
}

/** Words for a remaining time; deliberately coarse so the text is calm. */
export function formatRemaining(ms) {
  if (ms === null || ms === undefined) return 'Estimating time left';
  const s = ms / 1000;
  if (s < 12) return 'A few seconds left';
  if (s < 50) return `About ${Math.max(15, Math.round(s / 5) * 5)} seconds left`;
  if (s < 90) return 'About a minute left';
  return `About ${Math.round(s / 60)} minutes left`;
}

/** "1 min 42 s", for elapsed times in the done state. */
export function formatDuration(ms) {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  return `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`;
}
