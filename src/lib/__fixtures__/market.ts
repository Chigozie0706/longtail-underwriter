/**
 * TEST FIXTURES: synthetic data for unit tests only. Not real market data and never imported by the app.
 */
import type { EngineInput } from '../risk-engine'
import type { Sourced, SourceRef } from '@/types/market'

export const MINT = 'Dfh5DzRgSvvCFDoYc2ciTkMrbDfRKybA4SoFbPmApump'
export const NOW = new Date('2026-12-10T12:00:00.000Z')

export const src = (id: string, dataTimestamp: string | null = null, provider: SourceRef['provider'] = id.startsWith('sol') ? 'Solana RPC' : 'CoinGecko'): SourceRef => ({
  id,
  provider,
  endpoint: `/test/${id}`,
  fetchedAt: NOW.toISOString(),
  dataTimestamp,
})
const s = <T>(id: string, data: T, ts: string | null = null): Sourced<T> => ({ data, source: src(id, ts) })

const ALL_OK = ['cg.token', 'cg.info', 'cg.pools', 'cg.pool_trades', 'cg.pool_ohlcv', 'cg.holders', 'cg.holders_chart', 'cg.coin', 'cg.tickers', 'sol.mint', 'sol.signatures']

/** A synthetic token where every check is evaluated and none should flag. */
export function healthyInput(): EngineInput {
  const pool = (address: string, dexId: string, reserve: number, price: number) => ({
    address, name: `TEST / SOL (${dexId})`, dexId, createdAt: '2026-11-01T00:00:00Z', reserveUsd: reserve, volume24hUsd: 100_000,
    tokenPriceUsd: price, priceChange24hPct: 1.2, buys24h: 400, sells24h: 350,
  })
  const trades = Array.from({ length: 60 }, (_, i) => ({ timestamp: `2026-12-10T11:${String(i % 60).padStart(2, '0')}:00Z`, kind: i % 2 ? 'buy' : 'sell', volumeUsd: 100, wallet: `wallet_${i % 40}` }))
  const candles = Array.from({ length: 24 }, (_, i) => ({ t: 1_765_000_000 + i * 3600, o: 0.5, h: 0.53, l: 0.48, c: 0.5, v: 1000 }))
  const holderPcts = [3, 2.5, 2.2, 2, 1.8, 1.6, 1.5, 1.4, 1.3, 1.2]
  const t0 = Date.parse('2026-12-03T12:00:00Z')
  return {
    mint: MINT,
    now: NOW,
    token: s('cg.token', { priceUsd: 0.5, name: 'Test Token', symbol: 'TEST', decimals: 6, coinId: 'test-coin', marketCapUsd: 5_000_000, fdvUsd: 5_000_000, totalReserveUsd: 1_500_000, volume24hUsd: 400_000 }),
    info: s('cg.info', { name: 'Test Token', symbol: 'TEST', coinId: 'test-coin', gtScore: 80, holderCount: 4200 }),
    pools: s('cg.pools', [pool('poolA', 'raydium', 900_000, 0.5), pool('poolB', 'orca', 400_000, 0.501), pool('poolC', 'meteora', 200_000, 0.499)]),
    trades: { scope: 'pool', value: s('cg.pool_trades', trades, '2026-12-10T11:59:00Z') },
    candles: { scope: 'pool', value: s('cg.pool_ohlcv', candles, '2026-12-10T11:00:00Z') },
    holders: s('cg.holders', { lastUpdatedAt: '2026-12-10T10:00:00Z', holders: holderPcts.map((pct, i) => ({ rank: i + 1, address: `holder_${i}`, label: null, pct, valueUsd: null })) }, '2026-12-10T10:00:00Z'),
    holdersChart: s('cg.holders_chart', [[t0, 4000], [NOW.getTime(), 4200]] as [number, number][], NOW.toISOString()),
    coin: s('cg.coin', { id: 'test-coin', priceUsd: 0.5, marketCapUsd: 5_000_000, volume24hUsd: 450_000, fdvUsd: 5_000_000, circulatingSupply: 10_000_000, lastUpdated: NOW.toISOString() }, NOW.toISOString()),
    tickers: s('cg.tickers', Array.from({ length: 10 }, (_, i) => ({ venueId: `venue_${i}`, venueName: `Venue ${i}`, pair: 'TEST/USDT', priceUsd: 0.5 + (i % 3) * 0.001, volumeUsd: 50_000, stale: false, anomaly: false, trust: 'green', lastTradedAt: '2026-12-10T11:58:00Z' })), '2026-12-10T11:58:00Z'),
    mintInfo: s('sol.mint', { program: 'spl-token', decimals: 6, supplyRaw: '1000000000000', mintAuthority: null, freezeAuthority: null, extensions: [], transferFeeBps: null, defaultAccountFrozen: false, slot: 123 }),
    signatures: s('sol.signatures', { count: 25, newestBlockTime: 1_765_000_000, oldestBlockTime: 1_764_990_000, failedCount: 0 }, new Date(1_765_000_000 * 1000).toISOString()),
    sourceStatus: Object.fromEntries(ALL_OK.map((k) => [k, { ok: true, reason: 'valid data returned' }])),
  }
}

export function markUnavailable(input: EngineInput, key: keyof EngineInput | string, sourceKey: string, reason = 'unavailable in test'): EngineInput {
  const out = { ...input, [key]: null, sourceStatus: { ...input.sourceStatus, [sourceKey]: { ok: false, reason } } }
  return out as EngineInput
}
