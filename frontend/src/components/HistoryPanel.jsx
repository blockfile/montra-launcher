import Section from './Section.jsx';
import { showUnits } from '../lib/amounts.js';

/**
 * One line per launch. Amounts are recorded as raw base-unit strings and the record carries only the
 * quote symbol, not its decimals, so they are shown at 18 (right for HYPE and the 18-decimal quotes).
 * No filled count: history is written at launch time, before any buy, so it would always read 0/0.
 */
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
          // The symbol, then the token address in the data face. With no symbol the
          // address alone names the launch, so it is printed once, not as a label too.
          const symbol = (e.params && e.params.symbol) || '';
          return (
            <div key={`${e.at}-${i}`}>
              <span className="mono">{String(e.at).replace('T', ' ').slice(0, 19)}</span> · {symbol}
              {e.token ? <span className="mono">{symbol ? ' ' : ''}{e.token}</span> : null} ·{' '}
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
              · first buy <span className="mono">{showUnits(e.firstBuyAmount ?? '0', 18)}</span> + wallets{' '}
              <span className="mono">{showUnits(e.walletBuyTotal ?? '0', 18)}</span>{' '}
              {e.quoteSymbol || 'HYPE'}
              {e.dryRun ? ' · DRY RUN' : ''}
            </div>
          );
        })}
      </div>
    </Section>
  );
}
