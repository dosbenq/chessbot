// Runs engine searches one at a time, in two lanes (#311).
//
// A search for the position the player is looking at ('high', the default) goes before a search that
// only prepares a later position ('low'), so a prefetch never makes a verdict wait for more than the
// search already running. Order inside a lane is the order of the calls. No clock: the lanes only
// decide which request is sent next.
//
//   const queue = createQueue((req) => engine.analyse(req));
//   queue.run({ fen, nodes }, 'low');

export function createQueue(run) {
  const lanes = { high: [], low: [] };
  let busy = false;

  async function pump() {
    if (busy) return;
    busy = true;
    try {
      for (;;) {
        const job = lanes.high.shift() || lanes.low.shift();
        if (!job) break;
        try { job.resolve(await run(job.req)); } catch (err) { job.reject(err); }
      }
    } finally {
      busy = false;
    }
  }

  return {
    run(req, priority = 'high') {
      return new Promise((resolve, reject) => {
        lanes[priority === 'low' ? 'low' : 'high'].push({ req, resolve, reject });
        pump();
      });
    },
    get pending() { return lanes.high.length + lanes.low.length + (busy ? 1 : 0); },
  };
}
