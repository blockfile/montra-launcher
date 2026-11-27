'use strict';

// Virtual time for tests that drive the real scheduler, receipts poller and sender, whose
// sleeps would otherwise wait in real time. sleep(ms) registers a timer and returns at once;
// run(promise) lets every pending microtask and immediate settle, then jumps the clock to the
// earliest timer and fires it, until the promise settles. Concurrent sleeps overlap, as real
// timers do, instead of adding up (which a clock that advances inside sleep() would do).
function virtualClock(start = 1_000_000) {
  let t = start;
  let seq = 0;
  const timers = [];
  const now = () => t;
  const sleep = (ms) => new Promise((resolve) => {
    timers.push({ at: t + Math.max(0, Number(ms) || 0), seq: seq++, resolve });
  });
  const settle = async () => { for (let i = 0; i < 25; i += 1) await new Promise((r) => setImmediate(r)); };

  async function run(promise, { maxSteps = 100_000 } = {}) {
    let done = false;
    const watched = Promise.resolve(promise).finally(() => { done = true; });
    watched.catch(() => {});
    for (let i = 0; i < maxSteps; i += 1) {
      await settle();
      if (done) return watched;
      if (!timers.length) throw new Error('virtual clock: nothing left to run, but the work has not finished');
      timers.sort((a, b) => a.at - b.at || a.seq - b.seq);
      const next = timers.shift();
      t = Math.max(t, next.at);
      next.resolve();
    }
    throw new Error('virtual clock: too many steps');
  }

  return { now, sleep, run, advance: (ms) => { t += ms; } };
}

module.exports = { virtualClock };
