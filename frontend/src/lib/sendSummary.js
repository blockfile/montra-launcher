// What a one-to-many send will do, in base units, before it is sent: how many wallets
// receive, how much leaves the source, and whether the source holds it. Amounts are
// base-unit strings ('' or '0' means that wallet is skipped). BigInt throughout.

const asWei = (v) => {
  if (v === undefined || v === null || v === '') return 0n;
  try { const n = BigInt(v); return n > 0n ? n : 0n; } catch { return 0n; }
};

// `quoteAmounts` (optional, same order as `amounts`) is what each wallet is sent of an ERC-20
// quote. A wallet receives when either amount is above zero, so a quote-only row counts as a
// recipient; the totals stay HYPE only.
export function sendSummary({ sourceHype, amounts, quoteAmounts = [] }) {
  const list = Array.isArray(amounts) ? amounts : [];
  const quote = Array.isArray(quoteAmounts) ? quoteAmounts : [];
  let totalWei = 0n;
  let recipients = 0;
  list.forEach((a, i) => {
    const w = asWei(a);
    if (w > 0n) totalWei += w;
    if (w > 0n || asWei(quote[i]) > 0n) recipients += 1;
  });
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
