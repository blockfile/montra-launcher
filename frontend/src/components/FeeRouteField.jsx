

export const FEE_LOCK_WARNING = 'This fixes the fee route and the fee for good. It can never be changed.';

const KINDS = [
  { kind: 'dev', label: 'Dev wallet' },
  { kind: 'address', label: 'Another address' },
  { kind: 'holders', label: 'Holders' },
  { kind: 'split', label: 'Split' },
];
const MIN_SLOTS = 2;
const MAX_SLOTS = 4;

/** The fee route as the form holds it: { kind, address, slots }. */
export const defaultFeeRoute = () => ({
  kind: 'dev',
  address: '',
  slots: [
    { address: '', share: '5000' },
    { address: 'HOLDERS', share: '5000' },
  ],
});

/** The route the backend takes: only the fields the chosen kind uses. */
export function feeRouteBody(route) {
  if (route.kind === 'address') return { kind: 'address', address: route.address.trim() };
  if (route.kind === 'split') {
    return { kind: 'split', slots: route.slots.map((s) => ({ address: s.address === 'HOLDERS' ? 'HOLDERS' : s.address.trim(), share: s.share })) };
  }
  return { kind: route.kind };
}

/** Where the creator fee goes: the dev wallet, an address, the token's holders, or a 2-4 way split. */
export default function FeeRouteField({ value, onChange }) {
  const set = (patch) => onChange({ ...value, ...patch });
  const setSlot = (i, patch) => set({ slots: value.slots.map((s, n) => (n === i ? { ...s, ...patch } : s)) });
  const total = value.slots.reduce((sum, s) => sum + (Number(s.share) || 0), 0);
  const locks = value.kind === 'holders' || value.kind === 'split';

  return (
    <div className="wide">
      <span className="ctl-label">Fee route</span>
      <div className="row">
        {KINDS.map((k) => (
          <label key={k.kind}>
            <input
              type="radio"
              name="fee-route"
              checked={value.kind === k.kind}
              onChange={() => set({ kind: k.kind })}
            />{' '}
            {k.label}
          </label>
        ))}
      </div>
      <span className="hint">
        {value.kind === 'dev' && 'The creator fee goes to the dev wallet. Nothing is locked.'}
        {value.kind === 'address' && 'One address receives the whole creator fee.'}
        {value.kind === 'holders' && 'The fee is shared among the token\'s holders.'}
        {value.kind === 'split' && 'Two to four recipients, each an address or HOLDERS; the shares add up to 10,000.'}
      </span>

      {value.kind === 'address' && (
        <input
          aria-label="Fee recipient address"
          placeholder="0x…"
          value={value.address}
          onChange={(e) => set({ address: e.target.value })}
        />
      )}

      {value.kind === 'split' && (
        <div className="fee-split">
          {value.slots.map((s, i) => (
            <div className="row" key={i}>
              <input
                aria-label={`Recipient ${i + 1}`}
                placeholder="0x…"
                value={s.address === 'HOLDERS' ? '' : s.address}
                disabled={s.address === 'HOLDERS'}
                onChange={(e) => setSlot(i, { address: e.target.value })}
              />
              <label>
                <input
                  type="checkbox"
                  checked={s.address === 'HOLDERS'}
                  onChange={(e) => setSlot(i, { address: e.target.checked ? 'HOLDERS' : '' })}
                />{' '}
                HOLDERS
              </label>
              <input
                className="fund-input"
                inputMode="numeric"
                aria-label={`Share ${i + 1} (of 10,000)`}
                value={s.share}
                onChange={(e) => setSlot(i, { share: e.target.value })}
              />
              <button
                type="button"
                className="ghost"
                aria-label={`Remove recipient ${i + 1}`}
                disabled={value.slots.length <= MIN_SLOTS}
                onClick={() => set({ slots: value.slots.filter((_, n) => n !== i) })}
              >
                ✕
              </button>
            </div>
          ))}
          <div className="row">
            <button
              type="button"
              className="ghost"
              disabled={value.slots.length >= MAX_SLOTS}
              onClick={() => set({ slots: [...value.slots, { address: '', share: '0' }] })}
            >
              Add recipient
            </button>
            <span className={total === 10000 ? 'hint' : 'job-total short'}>shares total {total.toLocaleString('en-US')} of 10,000</span>
          </div>
        </div>
      )}

      {locks && (
        <div className="notice danger" role="alert">
          <h3>Permanent</h3>
          <ul>
            <li>{FEE_LOCK_WARNING}</li>
          </ul>
        </div>
      )}
    </div>
  );
}

