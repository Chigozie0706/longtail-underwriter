'use client'

import { useCallback, useEffect, useState } from 'react'
import { Icon } from './Icon'
import { MemoView } from './MemoView'
import { StateCard } from './StateCard'
import { useApp } from './AppShell'
import { Attribution } from './Attribution'
import { parseMintInput } from '@/lib/validation'
import type { AnalysisResponse } from '@/types/risk'

type State =
  | { kind: 'loading' }
  | { kind: 'error'; title: string; message: string }
  | { kind: 'done'; data: Extract<AnalysisResponse, { ok: true }> }

const ERROR_TITLES: Record<string, string> = {
  invalid_mint: 'That isn’t a valid Solana mint address',
  mint_not_found: 'No token found at this address',
  not_a_token_mint: 'Not a recognized token mint',
  rate_limited: 'Too many requests',
  not_configured: 'Market data isn’t configured on this server',
  bad_request: 'The request could not be processed',
  internal_error: 'The analysis failed',
}

export function AnalyzeView({ rawMint }: { rawMint: string }) {
  const { go, toast } = useApp()
  const parsed = parseMintInput(rawMint)
  const mint = parsed.ok ? parsed.mint : null
  const [state, setState] = useState<State>({ kind: 'loading' })
  const [run, setRun] = useState(0)
  const rerun = useCallback(() => setRun((n) => n + 1), [])

  useEffect(() => {
    if (!mint) return
    const ac = new AbortController()
    setState({ kind: 'loading' })
    // The browser only ever talks to our own /api/analyze route.
    fetch('/api/analyze', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mint }), signal: ac.signal })
      .then(async (res) => {
        const json = (await res.json().catch(() => null)) as AnalysisResponse | null
        if (!json || typeof json.ok !== 'boolean') {
          setState({ kind: 'error', title: ERROR_TITLES.internal_error, message: 'The server returned an unexpected response. Please try again.' })
        } else if (!json.ok) {
          setState({ kind: 'error', title: ERROR_TITLES[json.error.code] ?? 'The analysis failed', message: json.error.message })
        } else {
          setState({ kind: 'done', data: json })
        }
      })
      .catch((err: unknown) => {
        if (err instanceof Error && err.name === 'AbortError') return
        setState({ kind: 'error', title: 'Could not reach the server', message: 'Check your connection and try again.' })
      })
    return () => ac.abort()
  }, [mint, run])

  const crumbs = (
    <div className="breadcrumb"><button onClick={() => go('home')}>Home</button><Icon name="chevron" size={13} /><span>Token analysis</span></div>
  )

  if (!parsed.ok) {
    return (
      <main className="app-page">
        {crumbs}
        <div className="state-grid single">
          <StateCard variant="error" title="That isn’t a valid Solana mint address" description={parsed.message} action={<button className="button secondary" onClick={() => go('analyze')}>Try another token</button>} />
        </div>
      </main>
    )
  }

  return (
    <main className="app-page">
      {crumbs}
      {state.kind === 'loading' && (
        <div className="state-grid single">
          <StateCard variant="loading" title="Following the evidence" description="Our server is querying CoinGecko and the Solana network, then running the deterministic checks. This usually takes a few seconds.">
            <div className="skeleton-lines"><i /><i /><i /></div>
            <Attribution />
          </StateCard>
        </div>
      )}
      {state.kind === 'error' && (
        <div className="state-grid single">
          <StateCard
            variant="error"
            title={state.title}
            description={state.message}
            action={<div className="mm-actions"><button className="button secondary" onClick={rerun}>Try again</button><button className="button secondary" onClick={() => go('analyze')}>Analyze another token</button></div>}
          />
        </div>
      )}
      {state.kind === 'done' && <MemoView data={state.data} onRerun={rerun} toast={toast} />}
    </main>
  )
}
