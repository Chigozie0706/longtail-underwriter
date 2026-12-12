'use client'

import { Icon } from './Icon'
import { StateCard } from './StateCard'

/** Labeled "Upcoming" per product plan: no placeholder holdings, scores or balances are shown. */
export function PortfolioView() {
  return (
    <main className="app-page">
      <div className="page-heading">
        <div>
          <span className="eyebrow compact"><Icon name="wallet" size={14} /> UPCOMING FEATURE</span>
          <h1>Portfolio risk triage</h1>
          <p>Prioritize holdings by market-integrity risk—not profit and loss.</p>
        </div>
      </div>
      <div className="state-grid single">
        <StateCard
          variant="upcoming"
          icon="wallet"
          title="Portfolio triage is coming after the core analysis flow"
          description="Once wallet connection ships, this page will read your SPL token balances (read-only), run the same deterministic analysis on each holding, and rank them by risk. It will never request transaction permissions."
        />
      </div>
      <div className="info-callout"><Icon name="shield" size={18} /><p><strong>A note on ranking</strong>Scores reflect market integrity, liquidity, and token structure. They do not predict price performance.</p></div>
    </main>
  )
}
