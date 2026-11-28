import { Node } from './Step.jsx';

/**
 * The order of work, in the sidebar, under the tab it belongs to.
 *
 * It is a map, not a gate: clicking a step scrolls to it and moves focus there,
 * and nothing more. Every step is reachable at any time, including the ones the
 * sequence calls `later`, because the sequence describes the usual order and not
 * the only legal one.
 *
 * Scrolling honours the operating system's reduced-motion setting: a long smooth
 * scroll is exactly the kind of movement that setting exists to stop.
 *
 * Each node draws its step's own state, and several can be `now` at once.
 * `current` is the one step you are on (`currentStep`): only that row carries
 * `aria-current` and the row emphasis.
 *
 * The rows are an ordered list so assistive tech hears "3 of 7". A done step
 * says "done" in hidden text, since ARIA has no word for it; the current one
 * says nothing extra, because `aria-current="step"` is already announced.
 */
export default function StepNav({ steps, current, label = 'The order of work' }) {
  if (!steps || !steps.length) return null;

  const jump = (id) => {
    const el = document.getElementById(id);
    if (!el) return;
    const still = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.scrollIntoView({ behavior: still ? 'auto' : 'smooth', block: 'start' });
    // Focus follows the view, so the next Tab starts inside the step jumped to
    // rather than back in the sidebar. preventScroll leaves the scroll above in
    // charge.
    el.focus({ preventScroll: true });
  };

  return (
    <nav aria-label={label}>
      <ol className="side-steps">
        {steps.map((s) => {
          const isCurrent = s.key === current;
          const said = s.state === 'done' ? 'done' : '';
          return (
            <li key={s.key}>
              <button
                type="button"
                className={`side-step is-${s.state}${isCurrent ? ' is-current' : ''}`}
                aria-current={isCurrent ? 'step' : undefined}
                onClick={() => jump(s.id)}
                title={s.detail}
              >
                <Node n={s.n} state={s.state} small />
                <span className="side-step-t">{s.title}</span>
                {said && <span className="sr-only">, {said}</span>}
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
