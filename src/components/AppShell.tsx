'use client'

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { Footer } from './Footer'
import { Icon } from './Icon'
import { Navbar } from './Navbar'
import { WalletModal } from './WalletModal'

export type Screen = 'home' | 'analyze' | 'portfolio' | 'alerts' | 'states'

const routes: Record<Screen, string> = {
  home: '/',
  analyze: '/#analyze',
  portfolio: '/portfolio',
  alerts: '/alerts',
  states: '/states',
}

function screenFromPath(pathname: string): Screen {
  if (pathname === '/') return 'home'
  if (pathname.startsWith('/analyze')) return 'analyze'
  if (pathname.startsWith('/portfolio')) return 'portfolio'
  if (pathname.startsWith('/alerts')) return 'alerts'
  if (pathname.startsWith('/states')) return 'states'
  return 'home'
}

type AppContextValue = {
  go: (screen: Screen) => void
  toast: (message: string) => void
  openWallet: () => void
}

const AppContext = createContext<AppContextValue | null>(null)

export function useApp() {
  const ctx = useContext(AppContext)
  if (!ctx) throw new Error('useApp must be used inside <AppShell>')
  return ctx
}

export function AppShell({ children }: { children: ReactNode }) {
  const router = useRouter()
  const pathname = usePathname()
  const screen = screenFromPath(pathname)
  const [walletOpen, setWalletOpen] = useState(false)
  const [notice, setNotice] = useState('')
  const timer = useRef<number | undefined>(undefined)

  useEffect(() => () => window.clearTimeout(timer.current), [])

  const toast = useCallback((message: string) => {
    window.clearTimeout(timer.current)
    setNotice(message)
    timer.current = window.setTimeout(() => setNotice(''), 3200)
  }, [])

  const go = useCallback(
    (next: Screen) => {
      router.push(routes[next])
      if (!routes[next].includes('#')) window.scrollTo({ top: 0 })
    },
    [router],
  )

  const openWallet = useCallback(() => setWalletOpen(true), [])

  return (
    <AppContext.Provider value={{ go, toast, openWallet }}>
      <div className="app-shell">
        <Navbar screen={screen} go={go} openWallet={openWallet} />
        {children}
        <Footer go={go} />
        <WalletModal open={walletOpen} onOpenChange={setWalletOpen} />
        <div role="status" aria-live="polite">
          {notice && (
            <div className="toast">
              <span><Icon name="check" size={15} /></span>
              {notice}
            </div>
          )}
        </div>
      </div>
    </AppContext.Provider>
  )
}
