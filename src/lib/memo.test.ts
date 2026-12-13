import { describe, expect, it } from 'vitest'
import { generateMemo, memoToText, verdictTagline } from './memo'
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

describe('Monitor wording never contradicts the findings', () => {
  /** Monitor-band score (a single high flag on a 12-weight check) that still contains a High finding. */
  const monitorWithHigh = () => {
    const i = healthyInput()
    i.holders!.data.holders[0].pct = 45
    return i
  }
  it('uses the "no material risk signals" wording only when nothing is flagged medium or higher', () => {
    const a = assessRisk(healthyInput())
    expect(a.verdict).toBe('Monitor')
    expect(verdictTagline(a)).toMatch(/no material risk signals/)
    expect(generateMemo(a, 'T').recommendedActions[0].text).toMatch(/^No scored check raised a high-severity signal/)
  })
  it('acknowledges a high-severity flag under a Monitor verdict, in the subtitle and the first action', () => {
    const a = assessRisk(monitorWithHigh())
    expect(a.verdict).toBe('Monitor')
    expect(a.findings.find((f) => f.id === 'holder_concentration')).toMatchObject({ status: 'flagged', severity: 'high' })
    const tagline = verdictTagline(a)
    expect(tagline).toBe('Overall risk is low, but 1 check raised a high-severity flag. Review it below.')
    expect(tagline).not.toMatch(/no material risk signals/)
    const first = generateMemo(a, 'T').recommendedActions[0]
    expect(first.text).toBe('Overall risk is low, but 1 check raised a high-severity flag. Verify it independently before trading, and stay within the guardrails below.')
    expect(first.text).not.toMatch(/No scored check raised a high-severity/)
    expect(first.findingIds).toEqual(['holder_concentration'])
  })
  it('pluralizes correctly for several high flags', () => {
    const i = monitorWithHigh()
    i.trades!.value.data.forEach((t, idx) => { if (idx % 2 === 0) t.wallet = 'whale' })
    const a = assessRisk(i)
    expect(a.verdict).toBe('Monitor')
    expect(verdictTagline(a)).toBe('Overall risk is low, but 2 checks raised high-severity flags. Review them below.')
  })
  it('mentions medium flags under Monitor, and leaves Caution/Avoid/Insufficient wording alone', () => {
    const med = healthyInput()
    med.mintInfo!.data = { ...med.mintInfo!.data, mintAuthority: 'AuthorityAddr' } // medium, weight 7 -> still Monitor
    const a = assessRisk(med)
    expect(a.verdict).toBe('Monitor')
    expect(verdictTagline(a)).toBe('Overall risk is low, but 1 check raised a medium-severity flag. Review it below.')
    expect(verdictTagline({ ...a, verdict: 'Caution' })).toMatch(/^Elevated risk signals/)
    expect(verdictTagline({ ...a, verdict: 'Avoid' })).toMatch(/^Conditions where exits may be difficult/)
    expect(verdictTagline({ ...a, verdict: 'Insufficient data' })).toMatch(/^Missing data sources/)
  })
  it('keeps every new sentence mapped to real finding ids', () => {
    const a = assessRisk(monitorWithHigh())
    const known = new Set([...a.findings.map((f) => f.id), ...a.unavailable.map((u) => u.id)])
    for (const s of generateMemo(a, 'T').recommendedActions) for (const id of s.findingIds) expect(known.has(id)).toBe(true)
  })
})
