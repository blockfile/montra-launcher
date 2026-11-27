'use strict';

// One scheduler per process. Every send attempt, retries included, from every
// job and user, takes a slot here first. The Montra RPC allows 20 sends a
// minute per connection, 10 approvals a minute per connection, and a shared
// 40-a-minute lane for plain transfers across all its users; the defaults sit
// under each (docs 2190-2215).

const WINDOW_MS = 60_000;
const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

function createScheduler({ perMin = 18, gapMs = 3100, approvalsPerMin = 9, transfersPerMin = 10, now = Date.now, sleep = defaultSleep } = {}) {
  const sent = []; // { at, kind }, oldest first, pruned to the rolling minute
  const history = []; // every send, never pruned, for sentLog()
  const queue = []; // { kind, priority, seq, resolve }
  let seq = 0;
  let pumping = false;

  function capFor(kind) {
    if (kind === 'approval') return approvalsPerMin;
    if (kind === 'transfer') return transfersPerMin;
    return Infinity;
  }

  function prune(t) {
    while (sent.length && t - sent[0].at >= WINDOW_MS) sent.shift();
  }

  function earliest(kind, t) {
    let at = t;
    const last = sent[sent.length - 1];
    if (last) at = Math.max(at, last.at + gapMs);
    if (sent.length >= perMin) at = Math.max(at, sent[sent.length - perMin].at + WINDOW_MS);
    const cap = capFor(kind);
    if (cap !== Infinity) {
      const same = sent.filter((s) => s.kind === kind);
      if (same.length >= cap) at = Math.max(at, same[same.length - cap].at + WINDOW_MS);
    }
    return at;
  }

  async function pump() {
    if (pumping) return;
    pumping = true;
    try {
      while (queue.length) {
        const t = now();
        prune(t);
        let best = null;
        for (const item of queue) {
          const at = earliest(item.kind, t);
          if (!best || at < best.at || (at === best.at && (item.priority < best.item.priority || (item.priority === best.item.priority && item.seq < best.item.seq)))) {
            best = { item, at };
          }
        }
        if (best.at > t) {
          await sleep(best.at - t);
          continue;
        }
        queue.splice(queue.indexOf(best.item), 1);
        sent.push({ at: t, kind: best.item.kind });
        history.push({ at: t, kind: best.item.kind });
        best.item.resolve();
      }
    } finally {
      pumping = false;
    }
  }

  function acquire(kind = 'trade', priority = 1) {
    return new Promise((resolve) => {
      queue.push({ kind, priority, seq: seq++, resolve });
      pump();
    });
  }

  return { acquire, sentLog: () => history.map((s) => ({ ...s })) };
}

module.exports = { createScheduler };
