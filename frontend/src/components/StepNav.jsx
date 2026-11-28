import { Node } from './Step.jsx';

/**
 * The order of work, in the sidebar, under the tab it belongs to.
 *
 * It is a map, not a gate: clicking a step scrolls to it and nothing more. Every
 * step is reachable at any time, including the ones the sequence calls `later`,
 * because the sequence describes the usual order and not the only legal one.
 *
 * Scrolling honours the operating system's reduced-motion setting: a long smooth
 * scroll is exactly the kind of movement that setting exists to stop.
 *
 * Each node draws its step's own state, and several can be `now` at once.
 * `current` is the one step you are on (`currentStep`): only that row carries
 * `aria-current` and the row emphasis.
 */
export default function StepNav({ steps, current, label = 'The order of work' }) {
  if (!steps || !steps.length) return null;

  const jump = (id) => {
    const el = document.getElementById(id);
    if (!el) return;
    const still = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.scrollIntoView({ behavior: still ? 'auto' : 'smooth', block: 'start' });
  };

  return (
    <nav className="side-steps" aria-label={label}>
      {steps.map((s) => (
        <button
          key={s.key}
          type="button"
          className={`side-step is-${s.state}${s.key === current ? ' is-current' : ''}`}
          aria-current={s.key === current ? 'step' : undefined}
          onClick={() => jump(s.id)}
          title={s.detail}
        >
          <Node n={s.n} state={s.state} small />
          <span className="side-step-t">{s.title}</span>
        </button>
      ))}
    </nav>
  );
}
