// Runs engine searches one at a time, in two lanes (#311).
//
// A search for the position the player is looking at ('high', the default) goes before a search that
// only prepares a later position ('low'), so a prefetch never makes a verdict wait for more than the
// search already running. Order inside a lane is the order of the calls. No clock: the lanes only
// decide which request is sent next.
//
//   const queue = createQueue((req) => engine.analyse(req));
//   queue.run({ fen, nodes }, 'low');          // or a function that returns 'high' or 'low' when asked

export function createQueue(run) {
  const jobs = [];
  let busy = false;

  // A priority may be a function, asked each time the next search is chosen, so a prefetch that the player
  // has just arrived at can move up without being sent again.
  const lane = (job) => ((typeof job.priority === 'function' ? job.priority() : job.priority) === 'low' ? 'low' : 'high');

  async function pump() {
    if (busy) return;
    busy = true;
    try {
      for (;;) {
        const i = jobs.findIndex((j) => lane(j) === 'high');
        const job = jobs.splice(i >= 0 ? i : 0, 1)[0];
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
        jobs.push({ req, priority, resolve, reject });
        pump();
      });
    },
    get pending() { return jobs.length + (busy ? 1 : 0); },
  };
}
