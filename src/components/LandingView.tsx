'use client'

import { Icon } from './Icon'
import { TokenSearch } from './TokenSearch'
import { useApp } from './AppShell'

const features = [
  ['01', 'Cross-venue consistency', 'Compare price, volume, and exchange coverage across venues to flag fragmented markets and price anomalies.'],
  ['02', 'Liquidity reality check', 'Compare pool liquidity with market cap and trading activity instead of trusting headline numbers.'],
  ['03', 'Evidence-linked verdict', 'Every finding links to a source, metric, and timestamp. No black-box “AI says so.”'],
] as const

export function LandingView() {
  const { openWallet } = useApp()
  return (
    <main>
      <section className="hero" id="analyze">
        <div className="eyebrow"><Icon name="spark" size={15} /> Pre-trade intelligence for Solana</div>
        <h1>Know the market<br />before you <em>ape.</em></h1>
        <p>A deterministic, evidence-linked market-integrity agent for new and illiquid Solana tokens. See the risks before you size the trade.</p>
        <div className="hero-actions">
          <TokenSearch />
          <button className="button ghost-connect" onClick={openWallet}><Icon name="wallet" /> Connect wallet instead</button>
        </div>
        <div className="trust"><span>Powered by</span><strong><span className="gecko-dot" /> CoinGecko API</strong><i /> <strong><span className="solana-mini">≋</span> Solana on-chain data</strong></div>
      </section>

      <section className="features">
        {features.map(([n, title, desc]) => (
          <article className="feature-card" key={n}>
            <span>{n}</span>
            <div className="feature-icon"><Icon name={n === '01' ? 'layers' : n === '02' ? 'search' : 'file'} /></div>
            <h3>{title}</h3>
            <p>{desc}</p>
          </article>
        ))}
      </section>
    </main>
  )
}
