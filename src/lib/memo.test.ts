import { describe, expect, it } from 'vitest'
import { generateMemo, memoToText } from './memo'
import { assessRisk } from './risk-engine'
import { healthyInput, markUnavailable } from './__fixtures__/market'
import type { EngineInput } from './risk-engine'

function scenarios(): Array<[string, EngineInput]> {
  const thin = healthyInput()
  thin.token = { ...thin.token!, data: { ...thin.token!.data, totalReserveUsd: 3_000 } }
  thin.mintInfo!.data = { ...thin.mintInfo!.data, mintAuthority: 'AuthorityAddr', freezeAuthority: 'FreezeAddr' }
  thin.holders!.data.holders[0].pct = 55
  const h = healthyInput()
  const insufficient: EngineInput = { ...h, token: null, info: null, pools: null, trades: null, candles: null, holders: null, holdersChart: null, coin: null, tickers: null, signatures: null, sourceStatus: { 'cg.token': { ok: false, reason: 'not found on CoinGecko' }, 'sol.mint': { ok: true, reason: 'ok' } } }
  let partial = healthyInput()
  partial = markUnavailable(partial, 'coin', 'cg.coin')
  partial = markUnavailable(partial, 'tickers', 'cg.tickers')
  return [['healthy', healthyInput()], ['thin + authorities', thin], ['insufficient', insufficient], ['partial data', partial]]
}

describe.each(scenarios())('memo (%s)', (_name, input) => {
  const a = assessRisk(input)
  const memo = generateMemo(a, 'Test Token (TEST)')
  const known = new Set([...a.findings.map((f) => f.id), ...a.unavailable.map((u) => u.id)])
  const all = [...memo.executiveSummary, ...memo.sections.flatMap((s) => s.sentences), ...memo.recommendedActions, ...memo.guardrails, ...memo.methodology]

  it('maps every sentence to at least one real finding id', () => {
    expect(all.length).toBeGreaterThan(0)
    for (const s of all) {
      expect(s.findingIds.length, s.text).toBeGreaterThan(0)
      for (const id of s.findingIds) expect(known.has(id), `${id} in "${s.text}"`).toBe(true)
    }
  })
  it('carries the disclaimer and never claims fraud detection or rug-pull prediction outside the denial', () => {
    expect(memo.disclaimer).toBe('Decision support only. Not financial advice.')
    const outside = [...memo.executiveSummary, ...memo.sections.flatMap((s) => s.sentences), ...memo.recommendedActions, ...memo.guardrails]
    for (const s of outside) expect(s.text).not.toMatch(/fraud|rug.?pull|scam|AI-powered/i)
    expect(memo.methodology.map((m) => m.text).join(' ')).toMatch(/not fraud detection or rug-pull prediction/)
  })
  it('lists evidence with source, metric, timestamp and confidence', () => {
    expect(memo.evidence.length).toBeGreaterThan(0)
    for (const e of memo.evidence) {
      expect(e.source).toMatch(/CoinGecko|Solana RPC/)
      expect(e.metric).toBeTruthy()
      expect(Number.isFinite(Date.parse(e.timestamp))).toBe(true)
      expect(e.confidence).toBeGreaterThan(0)
    }
  })
  it('exports plain text containing the verdict and disclaimer', () => {
    const t = memoToText(memo, { label: 'Test Token (TEST)', mint: 'MINT', generatedAt: '2026-12-10T12:00:00.000Z' })
    expect(t).toContain(`Verdict: ${a.verdict}`)
    expect(t).toContain('Not financial advice')
  })
})

describe('memo content', () => {
  const [, , , ] = scenarios()
  it('issues no verdict when data is insufficient', () => {
    const a = assessRisk(scenarios()[2][1])
    const memo = generateMemo(a, 'This token')
    expect(memo.verdict).toBe('Insufficient data')
    expect(memo.executiveSummary[0].text).toMatch(/could not gather enough reliable data/)
    expect(memo.executiveSummary.map((s) => s.text).join(' ')).not.toMatch(/Verdict: (Monitor|Caution|Avoid)/)
  })
  it('states escalation rules and computed guardrails for a thin, authority-bearing token', () => {
    const a = assessRisk(scenarios()[1][1])
    const memo = generateMemo(a, 'Test Token (TEST)')
    expect(memo.verdict).toBe('Avoid')
    expect(memo.executiveSummary[0].text).toContain('produced an Avoid verdict')
    expect(generateMemo(assessRisk(scenarios()[0][1]), 'Test Token (TEST)').executiveSummary[0].text).toContain('produced a Monitor verdict')
    expect(memo.executiveSummary.map((s) => s.text).join(' ')).toMatch(/Escalation rule applied/)
    expect(memo.guardrails[0].text).toContain('$30.00') // 1% of $3,000 measured liquidity
  })
  it('lists unavailable checks in the summary when sources are missing', () => {
    const a = assessRisk(scenarios()[3][1])
    const memo = generateMemo(a, 'Test Token (TEST)')
    expect(memo.executiveSummary.map((s) => s.text).join(' ')).toMatch(/could not be evaluated/)
  })
})
