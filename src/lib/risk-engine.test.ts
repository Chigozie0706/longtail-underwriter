import { describe, expect, it } from 'vitest'
import { assessRisk, CHECKS, TOTAL_WEIGHT, VERDICT_BANDS } from './risk-engine'
import { healthyInput, markUnavailable, NOW, src } from './__fixtures__/market'
import type { EngineInput } from './risk-engine'

const get = (a: ReturnType<typeof assessRisk>, id: string) => a.findings.find((f) => f.id === id)
const withLiquidity = (usd: number): EngineInput => {
  const i = healthyInput()
  return { ...i, token: { ...i.token!, data: { ...i.token!.data, totalReserveUsd: usd } } }
}

describe('configuration', () => {
  it('weights sum to 100', () => expect(TOTAL_WEIGHT).toBe(100))
  it('informational checks carry no weight', () => {
    expect(CHECKS.onchain_activity.weight).toBe(0)
    expect(CHECKS.data_quality.weight).toBe(0)
  })
})

describe('healthy synthetic token', () => {
  const a = assessRisk(healthyInput())
  it('evaluates every scored check and flags none', () => {
    expect(a.unavailable).toEqual([])
    expect(a.findings.filter((f) => f.weight > 0 && f.status === 'flagged')).toEqual([])
    expect(a.method.coverage).toBe(1)
    expect(a.riskScore).toBe(0)
    expect(a.verdict).toBe('Monitor')
    expect(a.escalations).toEqual([])
  })
  it('every finding has all required fields', () => {
    for (const f of a.findings) {
      expect(f.id).toBeTruthy()
      expect(['low', 'medium', 'high', 'critical']).toContain(f.severity)
      expect(f.metrics.length).toBeGreaterThan(0)
      expect(f.sources.length).toBeGreaterThan(0)
      expect(Number.isFinite(Date.parse(f.dataTimestamp))).toBe(true)
      expect(f.confidence).toBeGreaterThan(0)
      expect(f.confidence).toBeLessThanOrEqual(1)
      expect(f.recommendedAction.length).toBeGreaterThan(0)
      expect(f.explanation.length).toBeGreaterThan(0)
    }
  })
  it('is deterministic', () => expect(assessRisk(healthyInput())).toEqual(assessRisk(healthyInput())))
})

describe('liquidity depth thresholds', () => {
  const cases: Array<[number, string | null]> = [
    [250_000, null],
    [249_999, 'low'],
    [100_000, 'low'],
    [99_999, 'medium'],
    [25_000, 'medium'],
    [24_999, 'high'],
    [5_000, 'high'],
    [4_999, 'critical'],
  ]
  it.each(cases)('liquidity %i -> %s', (usd, sev) => {
    const f = get(assessRisk(withLiquidity(usd)), 'liquidity_depth')!
    expect(f.status).toBe(sev === null ? 'clear' : 'flagged')
    if (sev) expect(f.severity).toBe(sev)
  })
})

describe('missing data handling', () => {
  it('excludes unavailable checks from the score and lowers confidence', () => {
    let i = healthyInput()
    i = markUnavailable(i, 'coin', 'cg.coin')
    i = markUnavailable(i, 'tickers', 'cg.tickers')
    i = markUnavailable(i, 'holders', 'cg.holders', 'rate limited by CoinGecko (HTTP 429)')
    const full = assessRisk(healthyInput())
    const a = assessRisk(i)
    const ids = a.unavailable.map((u) => u.id)
    expect(ids).toContain('holder_concentration')
    expect(ids).toContain('venue_coverage')
    const holderReason = a.unavailable.find((u) => u.id === 'holder_concentration')!.reason
    expect(holderReason).toContain('rate limited')
    expect(a.findings.find((f) => f.id === 'holder_concentration')).toBeUndefined()
    expect(a.method.evaluatedWeight).toBeLessThan(a.method.totalWeight)
    expect(a.method.evaluatedWeight).toBe(a.method.totalWeight - a.unavailable.reduce((s, u) => s + u.weight, 0))
    expect(a.confidence).toBeLessThan(full.confidence)
    expect(a.verdict).toBe('Monitor')
  })
  it('the score ignores missing checks instead of treating them as risk-free or risky', () => {
    const base = withLiquidity(30_000) // medium finding only
    const a1 = assessRisk(base)
    const a2 = assessRisk(markUnavailable(base, 'holders', 'cg.holders'))
    // removing a clear check raises the flagged share of the evaluated weight
    expect(a2.riskScore!).toBeGreaterThanOrEqual(a1.riskScore!)
  })
  it('returns Insufficient data and no verdict when core data is missing', () => {
    let i = healthyInput()
    i = markUnavailable(i, 'token', 'cg.token')
    i = markUnavailable(i, 'pools', 'cg.pools')
    const a = assessRisk(i)
    expect(a.verdict).toBe('Insufficient data')
    expect(a.baseVerdict).toBeNull()
    expect(a.insufficientReasons.join(' ')).toMatch(/liquidity depth/i)
  })
  it('returns Insufficient data when only the Solana mint data exists', () => {
    const h = healthyInput()
    const i: EngineInput = { ...h, token: null, info: null, pools: null, trades: null, candles: null, holders: null, holdersChart: null, coin: null, tickers: null, signatures: null, sourceStatus: { 'sol.mint': { ok: true, reason: 'ok' } } }
    const a = assessRisk(i)
    expect(a.verdict).toBe('Insufficient data')
    expect(a.findings.some((f) => f.id === 'mint_authority')).toBe(true)
  })
})

describe('listing and venue coverage', () => {
  it('flags (not "unavailable") a token with no CoinGecko coin listing', () => {
    const h = healthyInput()
    const i: EngineInput = { ...h, token: { ...h.token!, data: { ...h.token!.data, coinId: null } }, info: { ...h.info!, data: { ...h.info!.data, coinId: null } }, coin: null, tickers: null }
    const f = get(assessRisk(i), 'venue_coverage')!
    expect(f.status).toBe('flagged')
    expect(f.explanation).toMatch(/no coin listing/i)
  })
  it('marks coverage unavailable (not zero) when the listing is unknown because token info failed', () => {
    let i = healthyInput()
    i = markUnavailable(i, 'token', 'cg.token')
    i = markUnavailable(i, 'info', 'cg.info')
    expect(assessRisk(i).unavailable.map((u) => u.id)).toContain('venue_coverage')
  })
})

describe('cross-venue price consistency', () => {
  it('flags a large deviation between venues', () => {
    const i = healthyInput()
    i.tickers!.data[0] = { ...i.tickers!.data[0], priceUsd: 0.8 }
    const f = get(assessRisk(i), 'price_consistency')!
    expect(f.status).toBe('flagged')
    expect(['high', 'critical']).toContain(f.severity)
  })
  it('is unavailable with fewer than two comparable venues', () => {
    const h = healthyInput()
    const i: EngineInput = { ...h, tickers: null, pools: { ...h.pools!, data: [h.pools!.data[0]] } }
    expect(assessRisk(i).unavailable.map((u) => u.id)).toContain('price_consistency')
  })
  it('ignores dust pools and stale or anomalous tickers', () => {
    const i = healthyInput()
    i.pools!.data.push({ ...i.pools!.data[0], address: 'dust', reserveUsd: 100, tokenPriceUsd: 5 })
    i.tickers!.data.push({ ...i.tickers!.data[0], venueId: 'stale', priceUsd: 5, stale: true }, { ...i.tickers!.data[0], venueId: 'anom', priceUsd: 5, anomaly: true })
    expect(get(assessRisk(i), 'price_consistency')!.status).toBe('clear')
  })
})

describe('concentration and token controls', () => {
  it('flags high top-holder concentration with a caveat', () => {
    const i = healthyInput()
    i.holders!.data.holders[0].pct = 45
    const f = get(assessRisk(i), 'holder_concentration')!
    expect(f.status).toBe('flagged')
    expect(f.explanation).toMatch(/liquidity-pool vaults/)
    expect(f.confidence).toBeLessThan(0.7)
  })
  it('flags concentrated trading using cautious language', () => {
    const i = healthyInput()
    i.trades!.value.data.forEach((t, idx) => { if (idx % 2 === 0) t.wallet = 'whale' })
    const f = get(assessRisk(i), 'trade_concentration')!
    expect(f.status).toBe('flagged')
    expect(f.explanation).toMatch(/not by itself evidence of manipulation/)
  })
  it('marks trade concentration unavailable on a tiny sample', () => {
    const i = healthyInput()
    i.trades!.value.data = i.trades!.value.data.slice(0, 5)
    expect(assessRisk(i).unavailable.map((u) => u.id)).toContain('trade_concentration')
  })
  it('flags an active mint authority and risky Token-2022 extensions', () => {
    const i = healthyInput()
    i.mintInfo!.data = { ...i.mintInfo!.data, program: 'spl-token-2022', mintAuthority: 'AuthorityAddr', freezeAuthority: 'FreezeAddr', extensions: ['permanentDelegate', 'transferFeeConfig'], transferFeeBps: 500 }
    const a = assessRisk(i)
    expect(get(a, 'mint_authority')!.status).toBe('flagged')
    const ext = get(a, 'freeze_and_extensions')!
    expect(ext.severity).toBe('high')
    expect(ext.explanation).toContain('500 bps')
  })
})

describe('verdict and escalation', () => {
  it('uses the documented score bands', () => {
    expect(VERDICT_BANDS).toEqual({ monitorBelow: 35, cautionBelow: 65 })
  })
  it('escalates to Avoid when liquidity is below the critical floor', () => {
    const a = assessRisk(withLiquidity(3_000))
    expect(a.verdict).toBe('Avoid')
    expect(a.escalations.map((e) => e.id)).toContain('unexitable_liquidity')
  })
  it('escalates to Avoid for an active mint authority combined with high liquidity risk', () => {
    const i = withLiquidity(20_000)
    i.mintInfo!.data = { ...i.mintInfo!.data, mintAuthority: 'AuthorityAddr' }
    const a = assessRisk(i)
    expect(a.escalations.map((e) => e.id)).toContain('mint_authority_with_thin_liquidity')
    expect(a.verdict).toBe('Avoid')
  })
  it('never lowers a verdict via escalation and records whether a rule raised it', () => {
    const a = assessRisk(withLiquidity(3_000))
    expect(a.baseVerdict).not.toBeNull()
    expect(a.escalations.every((e) => typeof e.raisedVerdict === 'boolean')).toBe(true)
  })
})

describe('staleness', () => {
  it('lowers confidence when a source is older than 24 hours', () => {
    const fresh = get(assessRisk(healthyInput()), 'holder_concentration')!
    const i = healthyInput()
    i.holders = { ...i.holders!, source: src('cg.holders', '2026-12-08T00:00:00.000Z') }
    const stale = get(assessRisk(i), 'holder_concentration')!
    expect(stale.confidence).toBeLessThan(fresh.confidence)
    expect(NOW.getTime()).toBeGreaterThan(Date.parse('2026-12-08T00:00:00.000Z'))
  })
})

describe('score and confidence arithmetic (hand-computed)', () => {
  // Liquidity $30,000 on a $5M valuation, volume $400k:
  //   liquidity_depth medium (w16 x 0.5 = 8.0), liquidity_vs_valuation 0.6% -> high (w9 x 0.8 = 7.2),
  //   volume_liquidity_ratio 13.3x -> medium (w4 x 0.5 = 2.0); everything else clear. Total 17.2 points.
  it('divides risk points by the weight of the checks that were evaluated', () => {
    const a = assessRisk(withLiquidity(30_000))
    expect(a.findings.filter((f) => f.status === 'flagged' && f.weight > 0).map((f) => f.id).sort()).toEqual(['liquidity_depth', 'liquidity_vs_valuation', 'volume_liquidity_ratio'])
    expect(a.method.evaluatedWeight).toBe(100)
    expect(a.riskScore).toBe(17) // 17.2 / 100
  })
  it('excludes an unavailable check from the denominator', () => {
    // top-holder concentration (w12) unavailable -> 17.2 / 88 = 19.55 -> 20
    const a = assessRisk(markUnavailable(withLiquidity(30_000), 'holders', 'cg.holders'))
    expect(a.method.evaluatedWeight).toBe(88)
    expect(a.riskScore).toBe(20)
  })
  it('computes confidence as coverage x weighted mean confidence of evaluated checks', () => {
    const a = assessRisk(markUnavailable(healthyInput(), 'holders', 'cg.holders'))
    const scored = a.findings.filter((f) => f.weight > 0)
    const w = scored.reduce((s, f) => s + f.weight, 0)
    const mean = scored.reduce((s, f) => s + f.weight * f.confidence, 0) / w
    expect(a.method.coverage).toBe(0.88)
    expect(a.confidence).toBe(Math.round(0.88 * mean * 100) / 100)
  })
})

describe('escalation rules only ever raise a verdict', () => {
  it('a single critical finding lifts a Monitor-band score to Caution', () => {
    const i = healthyInput()
    i.tickers!.data[0] = { ...i.tickers!.data[0], priceUsd: 0.8 } // >25% from the median -> critical (w11 x 1.0 = 11 points)
    const a = assessRisk(i)
    expect(a.riskScore).toBe(11)
    expect(a.baseVerdict).toBe('Monitor')
    expect(a.verdict).toBe('Caution')
    expect(a.escalations).toEqual([expect.objectContaining({ id: 'critical_finding', raisedVerdict: true })])
  })
  it('does not lower an Avoid verdict when a weaker rule also applies', () => {
    const i = withLiquidity(3_000)
    i.tickers!.data[0] = { ...i.tickers!.data[0], priceUsd: 0.8 } // a second critical finding too
    const a = assessRisk(i)
    expect(a.verdict).toBe('Avoid')
    const critical = a.escalations.find((e) => e.id === 'critical_finding')!
    expect(critical.raisedVerdict).toBe(false) // already at least Caution by the time this rule is checked
  })
  it('records base verdict from score bands before any escalation', () => {
    expect(assessRisk(healthyInput()).baseVerdict).toBe('Monitor')
    expect(assessRisk(withLiquidity(3_000)).baseVerdict).not.toBeNull()
  })
})

describe('insufficient-data rule: coverage floor in isolation', () => {
  /** Token + pools only, with pool prices removed so price consistency cannot be evaluated. */
  const base = (): EngineInput => {
    const h = healthyInput()
    return { ...h, info: null, trades: null, candles: null, holders: null, holdersChart: null, coin: null, tickers: null, mintInfo: null, signatures: null, pools: { ...h.pools!, data: h.pools!.data.map((p) => ({ ...p, tokenPriceUsd: null })) } }
  }
  it('refuses a verdict at 40% coverage even with liquidity measured and 5 scored checks', () => {
    // liquidity_depth 16 + liquidity_vs_valuation 9 + pool_concentration 4 + trading_activity 7 + volume_liquidity_ratio 4 = 40
    const a = assessRisk(base())
    expect(a.findings.filter((f) => f.weight > 0).length).toBe(5)
    expect(a.method.evaluatedWeight).toBe(40)
    expect(a.findings.some((f) => f.id === 'liquidity_depth')).toBe(true)
    expect(a.verdict).toBe('Insufficient data')
    expect(a.insufficientReasons).toEqual([expect.stringMatching(/Only 40% of the risk checks/)])
  })
  it('issues a verdict at exactly the 50% floor', () => {
    // 40 + volatility 7 + holder_trend 3 = 50
    const h = healthyInput()
    const i: EngineInput = { ...base(), holdersChart: h.holdersChart, candles: h.candles }
    const a = assessRisk(i)
    expect(a.method.evaluatedWeight).toBe(50)
    expect(a.method.coverage).toBe(0.5)
    expect(a.verdict).not.toBe('Insufficient data')
  })
})
