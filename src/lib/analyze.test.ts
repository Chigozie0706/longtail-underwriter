import { describe, expect, it, vi } from 'vitest'
import { analyzeToken } from './analyze'
import type { CoinGeckoClient, CgResult } from './coingecko'
import type { SolanaClient, SolResult } from './solana'
import { healthyInput, MINT, NOW } from './__fixtures__/market'

// SYNTHETIC test doubles for the CoinGecko / Solana clients. No network is used.
const h = healthyInput()
const ref = (id: string, provider: 'CoinGecko' | 'Solana RPC' = 'CoinGecko') => ({ id, provider, endpoint: `/test/${id}`, fetchedAt: NOW.toISOString(), dataTimestamp: null })
const ok = <T,>(id: string, data: T): CgResult<T> => ({ status: 'ok', data, reason: 'valid data returned', httpStatus: 200, source: ref(id), ms: 5, cached: false, dropped: 0 })
const bad = <T,>(id: string, reason = 'not found on CoinGecko', httpStatus: number | null = 404, status: CgResult<T>['status'] = 'unavailable'): CgResult<T> => ({ status, data: null, reason, httpStatus, source: ref(id), ms: 5, cached: false, dropped: 0 })
const solOk = <T,>(id: string, data: T): SolResult<T> => ({ status: 'ok', data, reason: 'valid data returned', source: ref(id, 'Solana RPC'), ms: 5 })

function fakes(over: { cg?: Partial<Record<keyof CoinGeckoClient, unknown>>; sol?: Partial<Record<keyof SolanaClient, unknown>> } = {}) {
  const cg = {
    configured: true,
    token: vi.fn(async () => ok('cg.token', h.token!.data)),
    tokenInfo: vi.fn(async () => ok('cg.info', h.info!.data)),
    pools: vi.fn(async () => ok('cg.pools', h.pools!.data)),
    poolTrades: vi.fn(async () => ok('cg.pool_trades', h.trades!.value.data)),
    tokenTrades: vi.fn(async () => ok('cg.token_trades', h.trades!.value.data)),
    poolOhlcv: vi.fn(async () => ok('cg.pool_ohlcv', h.candles!.value.data)),
    tokenOhlcv: vi.fn(async () => ok('cg.token_ohlcv', h.candles!.value.data)),
    topHolders: vi.fn(async () => ok('cg.holders', h.holders!.data)),
    holdersChart: vi.fn(async () => ok('cg.holders_chart', h.holdersChart!.data)),
    coin: vi.fn(async () => ok('cg.coin', h.coin!.data)),
    coinTickers: vi.fn(async () => ok('cg.tickers', h.tickers!.data)),
    ...over.cg,
  }
  const sol = {
    getMintInfo: vi.fn(async () => solOk('sol.mint', h.mintInfo!.data)),
    getRecentSignatures: vi.fn(async () => solOk('sol.signatures', h.signatures!.data)),
    ...over.sol,
  }
  return { cg, sol, deps: { cg: cg as unknown as CoinGeckoClient, sol: sol as unknown as SolanaClient, now: () => NOW } }
}
const run = async (f = fakes()) => {
  const r = await analyzeToken(MINT, f.deps)
  if (!r.ok) throw new Error(`expected ok, got ${r.error.code}`)
  return r
}
const calls = (m: unknown) => (m as ReturnType<typeof vi.fn>).mock.calls

describe('end-to-end orchestration (listed token)', () => {
  it('produces a verdict, memo and real step statuses', async () => {
    const f = fakes()
    const r = await run(f)
    expect(r.assessment.verdict).toBe('Monitor')
    expect(r.memo.executiveSummary.length).toBeGreaterThan(0)
    expect(r.steps.find((s) => s.id === 'cg.pools')).toMatchObject({ status: 'ok', provider: 'CoinGecko', httpStatus: 200 })
    expect(r.steps.find((s) => s.id === 'sol.mint')).toMatchObject({ status: 'ok', provider: 'Solana RPC' })
    expect(r.steps.at(-1)).toMatchObject({ id: 'engine', status: 'ok' })
    expect(r.snapshot).toMatchObject({ name: 'Test Token', symbol: 'TEST', priceUsd: 0.5, liquidityUsd: 1_500_000, volume24hUsd: 400_000 })
    expect(r.snapshot.marketCapBasis).toBe('CoinGecko coin market cap')
    expect(r.sources.every((s) => s.provider === 'CoinGecko' || s.provider === 'Solana RPC')).toBe(true)
  })
  it('queries pool trades and OHLCV for the most liquid pool', async () => {
    const f = fakes()
    await run(f)
    expect(calls(f.cg.poolTrades)[0]).toEqual(['poolA']) // 900k reserve is the largest in the fixture
    expect(calls(f.cg.poolOhlcv)[0]).toEqual(['poolA'])
    expect(calls(f.cg.coin)[0]).toEqual(['test-coin'])
  })
  it('does not call lower-priority fallbacks when primary sources worked', async () => {
    const f = fakes()
    await run(f)
    expect(f.cg.tokenTrades).not.toHaveBeenCalled()
    expect(f.cg.tokenOhlcv).not.toHaveBeenCalled()
  })
})

describe('unlisted long-tail token', () => {
  it('skips coin/ticker calls, reports them as skipped, and flags coverage', async () => {
    const f = fakes({
      cg: {
        token: vi.fn(async () => ok('cg.token', { ...h.token!.data, coinId: null })),
        tokenInfo: vi.fn(async () => ok('cg.info', { ...h.info!.data, coinId: null })),
      },
    })
    const r = await run(f)
    expect(f.cg.coin).not.toHaveBeenCalled()
    expect(f.cg.coinTickers).not.toHaveBeenCalled()
    expect(r.steps.find((s) => s.id === 'cg.coin')).toMatchObject({ status: 'skipped', reason: expect.stringMatching(/no CoinGecko coin listing/) })
    expect(r.assessment.findings.find((x) => x.id === 'venue_coverage')?.status).toBe('flagged')
    // skipped sources are not reported as failures in data quality
    expect(r.assessment.findings.find((x) => x.id === 'data_quality')?.status).toBe('clear')
  })
})

describe('fallbacks and partial failures', () => {
  it('falls back to token-level trades and OHLCV when pool-level calls fail', async () => {
    const f = fakes({ cg: { poolTrades: vi.fn(async () => bad('cg.pool_trades', 'CoinGecko server error', 500)), poolOhlcv: vi.fn(async () => bad('cg.pool_ohlcv', 'rate limited by CoinGecko (HTTP 429)', 429, 'rate_limited')) } })
    const r = await run(f)
    expect(f.cg.tokenTrades).toHaveBeenCalledTimes(1)
    expect(f.cg.tokenOhlcv).toHaveBeenCalledTimes(1)
    expect(r.steps.find((s) => s.id === 'cg.pool_ohlcv')).toMatchObject({ status: 'rate_limited' })
    expect(r.steps.find((s) => s.id === 'cg.token_ohlcv')).toMatchObject({ status: 'ok' })
    expect(r.assessment.findings.find((x) => x.id === 'volatility')?.explanation).toMatch(/token aggregate/)
  })
  it('keeps going when a lower-priority endpoint fails, marking dependent checks unavailable', async () => {
    const f = fakes({ cg: { topHolders: vi.fn(async () => bad('cg.holders', 'auth or plan not permitted', 403)), coinTickers: vi.fn(async () => bad('cg.tickers', 'unexpected response shape (tickers)', 200, 'invalid')) } })
    const r = await run(f)
    expect(r.assessment.verdict).not.toBe('Insufficient data')
    const ids = r.assessment.unavailable.map((u) => u.id)
    expect(ids).toEqual(expect.arrayContaining(['holder_concentration', 'venue_coverage']))
    expect(r.assessment.unavailable.find((u) => u.id === 'holder_concentration')!.reason).toMatch(/auth or plan/)
    expect(r.assessment.confidence).toBeLessThan(1)
  })
  it('marks authority checks unavailable (not clear) when the RPC fails, and still delivers a verdict', async () => {
    const f = fakes({ sol: { getMintInfo: vi.fn(async (): Promise<SolResult<never>> => ({ status: 'unavailable', data: null, reason: 'timed out after 8s', source: ref('sol.mint', 'Solana RPC'), ms: 8000 })) } })
    const r = await run(f)
    expect(r.assessment.unavailable.map((u) => u.id)).toEqual(expect.arrayContaining(['mint_authority', 'freeze_and_extensions']))
    expect(r.assessment.findings.find((x) => x.id === 'mint_authority')).toBeUndefined()
    expect(r.steps.find((s) => s.id === 'sol.mint')).toMatchObject({ status: 'unavailable', reason: 'timed out after 8s' })
  })
  it('returns "Insufficient data" (not an error, not a forced verdict) when CoinGecko has nothing on the token', async () => {
    const nothing = (id: string) => vi.fn(async () => bad(id))
    const f = fakes({ cg: { token: nothing('cg.token'), tokenInfo: nothing('cg.info'), pools: nothing('cg.pools'), topHolders: nothing('cg.holders'), holdersChart: nothing('cg.holders_chart'), tokenTrades: nothing('cg.token_trades'), tokenOhlcv: nothing('cg.token_ohlcv') } })
    const r = await run(f)
    expect(r.assessment.verdict).toBe('Insufficient data')
    expect(r.memo.verdict).toBe('Insufficient data')
    expect(f.cg.poolTrades).not.toHaveBeenCalled() // no pool to query
    expect(r.steps.find((s) => s.id === 'cg.pool_trades')).toMatchObject({ status: 'skipped' })
    expect(r.snapshot.priceUsd).toBeNull()
    expect(r.snapshot.liquidityUsd).toBeNull()
  })
})

describe('input errors', () => {
  it('stops before touching CoinGecko when no account exists at the address', async () => {
    const f = fakes({ sol: { getMintInfo: vi.fn(async () => ({ status: 'not_found', data: null, reason: 'no account', source: ref('sol.mint', 'Solana RPC'), ms: 1 })) } })
    const r = await analyzeToken(MINT, f.deps)
    expect(r).toMatchObject({ ok: false, error: { code: 'mint_not_found' } })
    expect(f.cg.token).not.toHaveBeenCalled()
    expect(f.cg.pools).not.toHaveBeenCalled()
  })
  it('rejects accounts that are not token mints before spending CoinGecko quota', async () => {
    const f = fakes({ sol: { getMintInfo: vi.fn(async () => ({ status: 'not_a_mint', data: null, reason: 'x', source: ref('sol.mint', 'Solana RPC'), ms: 1 })) } })
    const r = await analyzeToken(MINT, f.deps)
    expect(r).toMatchObject({ ok: false, error: { code: 'not_a_token_mint', message: expect.stringMatching(/not a recognized SPL or Token-2022 token mint/) } })
    expect(f.cg.token).not.toHaveBeenCalled()
  })
})
