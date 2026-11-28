import { useEffect, useRef, useState } from 'react';
import { isFinal, isGone } from './jobs.js';

/**
 * Poll a job until it reaches a final state (done, failed or stopped).
 * `running`, `needs-reconcile` and `planned` keep polling.
 *
 * `fetcher(id)` resolves to the job. Pass a falsy `id` to idle (returns null).
 * A failed poll keeps the last job and tries again on the next tick, so a blip
 * on the network does not freeze the display. A 404 is not a blip: the server
 * has no such job, so polling stops and `onGone(id)` lets the caller forget it.
 */
export function usePollJob(fetcher, id, { intervalMs = 1500, onGone } = {}) {
  const [job, setJob] = useState(null);
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;
  const onGoneRef = useRef(onGone);
  onGoneRef.current = onGone;

  useEffect(() => {
    setJob(null);
    if (!id) return undefined;
    let cancelled = false;
    let timer = null;

    async function tick() {
      let next = null;
      try {
        next = await fetcherRef.current(id);
      } catch (err) {
        if (isGone(err)) {
          if (!cancelled && onGoneRef.current) onGoneRef.current(id);
          return;
        }
        // Otherwise keep the last job; try again.
      }
      if (cancelled) return;
      if (next && next.job) next = next.job; // the routes answer { job }
      if (next) setJob(next);
      if (next && isFinal(next.status)) return;
      timer = setTimeout(tick, intervalMs);
    }
    tick();

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [id, intervalMs]);

  return job;
}
