'use client'

import { COINGECKO_ATTRIBUTION_URL, DISCLAIMER } from '@/lib/constants'
import { Brand } from './Brand'
import type { Screen } from './AppShell'

export function Footer({ go }: { go: (s: Screen) => void }) {
  return (
    <footer>
      <Brand onClick={() => go('home')} />
      <p>Evidence before exposure.</p>
      <div>
        <button onClick={() => go('states')}>System states</button>
        <a href={COINGECKO_ATTRIBUTION_URL} target="_blank" rel="noopener noreferrer">CoinGecko API</a>
      </div>
      <span>{DISCLAIMER}</span>
      <small>Market data by CoinGecko</small>
    </footer>
  )
}
