'use client'

import { StateCard } from './StateCard'
import { useApp } from './AppShell'

/** Reference page for the shared system states used across the app. */
export function StatesView() {
  const { go } = useApp()
  return (
    <main className="app-page states-page">
      <div className="page-heading">
        <div>
          <span className="eyebrow compact">SYSTEM RESPONSES</span>
          <h1>Clear at every step</h1>
          <p>Purposeful states keep the investigation transparent.</p>
        </div>
      </div>
      <div className="state-grid">
        <StateCard variant="empty" title="Start with a token" description="Paste a Solana mint address to investigate its market integrity." action={<button className="button primary" onClick={() => go('analyze')}>Analyze a token</button>} />
        <StateCard variant="loading" title="Following the evidence" description="Cross-checking markets, liquidity, holders, and security signals.">
          <div className="skeleton-lines"><i /><i /><i /></div>
        </StateCard>
        <StateCard variant="error" title="Market data not verified" description="We could not verify this token’s market data. Check the address or try again." />
        <StateCard variant="insufficient" title="Not enough reliable data" description="There isn’t enough evidence to issue a confident verdict, so no verdict is shown." />
      </div>
    </main>
  )
}
