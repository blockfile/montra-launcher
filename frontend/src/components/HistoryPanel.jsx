import Section from './Section.jsx';

/** One line per launch: when, the token, the amounts, how many buys filled. */
export default function HistoryPanel({ entries, explorer = '' }) {
  if (!entries.length) {
    return (
      <Section title="History">
        <div className="history">No launches yet. Every launch and dry run is recorded here once it runs.</div>
      </Section>
    );
  }

  return (
    <Section title="History">
      <div className="history">
        {entries.map((e, i) => {
          const buys = e.buys || [];
          const filled = buys.filter((b) => b.status === 'confirmed').length;
          const label = (e.params && e.params.symbol) || e.token;
          return (
            <div key={`${e.at}-${i}`}>
              {String(e.at).replace('T', ' ').slice(0, 19)} · {label}
              {e.token ? <span className="mono"> {e.token}</span> : null} ·{' '}
              {/* No per-token page URL is documented, so this goes to Montra's site, not a guessed path. */}
              <a href="https://montramarkets.xyz" target="_blank" rel="noopener noreferrer">
                montramarkets.xyz
              </a>
              {explorer && e.token ? (
                <>
                  {' '}
                  ·{' '}
                  <a href={`${explorer}/address/${e.token}`} target="_blank" rel="noopener noreferrer">
                    explorer
                  </a>
                </>
              ) : null}{' '}
              · first buy {e.firstBuyAmount ?? 0} + wallets {e.walletBuyTotal ?? 0} {e.quoteSymbol || 'HYPE'} · {filled}/
              {buys.length} filled
              {e.dryRun ? ' · DRY RUN' : ''}
            </div>
          );
        })}
      </div>
    </Section>
  );
}
