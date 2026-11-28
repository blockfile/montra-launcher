// What a one-to-many send will do, in base units, before it is sent: how many wallets
// receive, how much leaves the source, and whether the source holds it. Amounts are
// base-unit strings ('' or '0' means that wallet is skipped). BigInt throughout.

const asWei = (v) => {
  if (v === undefined || v === null || v === '') return 0n;
  try { const n = BigInt(v); return n > 0n ? n : 0n; } catch { return 0n; }
};

export function sendSummary({ sourceHype, amounts }) {
  const list = Array.isArray(amounts) ? amounts : [];
  let totalWei = 0n;
  let recipients = 0;
  for (const a of list) {
    const w = asWei(a);
    if (w > 0n) { totalWei += w; recipients += 1; }
  }
  const unread = sourceHype === undefined || sourceHype === null || sourceHype === '';
  const sourceWei = unread ? null : asWei(sourceHype);
  return {
    recipients,
    of: list.length,
    totalWei,
    sourceWei,
    unread,
    short: unread ? null : totalWei > sourceWei ? totalWei - sourceWei : 0n,
  };
}
