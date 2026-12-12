/**
 * Golden regression test: pins the engine's NUMERIC output (scores, verdicts, severities, confidence, which checks
 * ran) for fixed synthetic scenarios, so presentation/copy changes cannot silently move a score.
 * Regenerate deliberately with: UPDATE_GOLDEN=1 pnpm test golden
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { assessRisk } from './risk-engine'
import { healthyInput, markUnavailable } from './__fixtures__/market'
import type { EngineInput } from './risk-engine'

const FILE = path.resolve(import.meta.dirname, '__fixtures__/golden-scores.json')

function longTail(): EngineInput {
  // Synthetic unlisted long-tail token: thin liquidity, whale-heavy trading, volatile, concentrated holders, mint authority set.
  const h = healthyInput()
  return {
    ...h,
    token: { ...h.token!, data: { ...h.token!.data, coinId: null, marketCapUsd: null, fdvUsd: 1_230_000, totalReserveUsd: 7_640, volume24hUsd: 52_000 } },
    info: { ...h.info!, data: { ...h.info!.data, coinId: null, holderCount: 812 } },
    pools: { ...h.pools!, data: [{ ...h.pools!.data[0], reserveUsd: 16_000, tokenPriceUsd: 0.0123, volume24hUsd: 40_000, buys24h: 90, sells24h: 80 }, { ...h.pools!.data[1], reserveUsd: 5_161, tokenPriceUsd: 0.0131, volume24hUsd: 12_000, buys24h: 20, sells24h: 18 }] },
    coin: null,
    tickers: null,
    trades: { scope: 'pool', value: { ...h.trades!.value, data: h.trades!.value.data.map((t, i) => ({ ...t, wallet: i % 3 === 0 ? 'whale' : t.wallet, volumeUsd: i % 3 === 0 ? 400 : 50 })) } },
    candles: { scope: 'pool', value: { ...h.candles!.value, data: h.candles!.value.data.map((c, i) => ({ ...c, h: i === 10 ? 0.0132 : c.h, l: i === 3 ? 0.0058 : c.l })) } },
    holders: { ...h.holders!, data: { ...h.holders!.data, holders: h.holders!.data.holders.map((x, i) => (i === 0 ? { ...x, pct: 38.2 } : x)) } },
    mintInfo: { ...h.mintInfo!, data: { ...h.mintInfo!.data, mintAuthority: 'AuthorityAddr' } },
  }
}

function scenarios(): Record<string, EngineInput> {
  const h = healthyInput()
  const thin = healthyInput()
  thin.token = { ...thin.token!, data: { ...thin.token!.data, totalReserveUsd: 3_000 } }
  thin.mintInfo!.data = { ...thin.mintInfo!.data, mintAuthority: 'AuthorityAddr', freezeAuthority: 'FreezeAddr' }
  return {
    healthy: h,
    thinWithAuthorities: thin,
    partial: markUnavailable(markUnavailable(healthyInput(), 'coin', 'cg.coin'), 'tickers', 'cg.tickers'),
    insufficient: { ...h, token: null, info: null, pools: null, trades: null, candles: null, holders: null, holdersChart: null, coin: null, tickers: null, signatures: null, sourceStatus: {} },
    unlistedLongTail: longTail(),
  }
}

const summarize = (i: EngineInput) => {
  const a = assessRisk(i)
  return {
    verdict: a.verdict,
    baseVerdict: a.baseVerdict,
    riskScore: a.riskScore,
    confidence: a.confidence,
    method: a.method,
    escalations: a.escalations.map((e) => [e.id, e.raisedVerdict]),
    unavailable: a.unavailable.map((u) => u.id),
    findings: a.findings.map((f) => ({ id: f.id, status: f.status, severity: f.severity, weight: f.weight, riskPoints: f.riskPoints, confidence: f.confidence, metrics: f.metrics.map((m) => [m.key, m.value]) })),
  }
}

describe('golden engine output', () => {
  const current = Object.fromEntries(Object.entries(scenarios()).map(([k, v]) => [k, summarize(v)]))
  if (process.env.UPDATE_GOLDEN === '1' || !existsSync(FILE)) writeFileSync(FILE, JSON.stringify(current, null, 2) + '\n')
  const golden = JSON.parse(readFileSync(FILE, 'utf8'))
  // Every previously pinned number must be identical. Newly added display-only metrics are allowed (superset).
  const stripMetrics = (x: { findings: Array<Record<string, unknown>> }) => ({ ...x, findings: x.findings.map(({ metrics: _m, ...rest }) => rest) })
  it.each(Object.keys(current))('%s is numerically unchanged', (name) => {
    expect(stripMetrics(current[name])).toEqual(stripMetrics(golden[name]))
    for (const gf of golden[name].findings as Array<{ id: string; metrics: Array<[string, unknown]> }>) {
      const cf = current[name].findings.find((f: { id: string }) => f.id === gf.id)
      for (const [key, value] of gf.metrics) expect(cf?.metrics, `${name}/${gf.id}/${key}`).toContainEqual([key, value])
    }
  })
})
