'use client'

import { useState } from 'react'
import { Brand } from './Brand'
import { Icon } from './Icon'
import type { Screen } from './AppShell'

export function Navbar({ screen, go, openWallet }: { screen: Screen; go: (s: Screen) => void; openWallet: () => void }) {
  const [mobile, setMobile] = useState(false)
  const nav = (target: Screen) => () => {
    go(target)
    setMobile(false)
  }
  return (
    <header className="navbar">
      <Brand onClick={() => go('home')} />
      <nav className={mobile ? 'nav-links open' : 'nav-links'} aria-label="Primary">
        <button className={screen === 'analyze' ? 'active' : ''} onClick={nav('analyze')}>Analyze token</button>
        <button className={screen === 'portfolio' ? 'active' : ''} onClick={nav('portfolio')}>Portfolio<em className="nav-tag">Soon</em></button>
        <button className={screen === 'alerts' ? 'active' : ''} onClick={nav('alerts')}>Alerts<em className="nav-tag">Soon</em></button>
      </nav>
      <div className="nav-actions">
        <button className="button secondary wallet-button" onClick={openWallet}><Icon name="wallet" size={16} /> Connect Wallet</button>
        <button className="mobile-menu" onClick={() => setMobile(!mobile)} aria-label="Toggle navigation" aria-expanded={mobile}><Icon name={mobile ? 'x' : 'menu'} /></button>
      </div>
    </header>
  )
}
