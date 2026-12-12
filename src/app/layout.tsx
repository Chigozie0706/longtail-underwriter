import type { Metadata } from 'next'
import { AppShell } from '@/components/AppShell'
import './globals.css'

export const metadata: Metadata = {
  title: 'LongTail Underwriter',
  description:
    'A deterministic, evidence-linked market-integrity agent for Solana tokens: source-linked risk memos and pre-trade guardrails. Decision support only. Not financial advice.',
  robots: { index: false },
  icons: { icon: '/favicon.png' },
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <AppShell>{children}</AppShell>
      </body>
    </html>
  )
}
