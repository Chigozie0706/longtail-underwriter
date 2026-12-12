import 'server-only'
import { generateMemo } from './memo'
import { assessRisk, type EngineInput } from './risk-engine'
import { getCoinGeckoClient, type CgResult, type CoinGeckoClient } from './coingecko'
import { getSolanaClient, type SolanaClient, type SolResult } from './solana'
import type { Pool, Sourced, SourceRef } from '@/types/market'
import type { AnalysisErrorCode, AnalysisResponse, Snapshot, StepResult, StepStatus } from '@/types/risk'


export interface AnalyzeDeps {
  cg?: CoinGeckoClient
  sol?: SolanaClient
  now?: () => Date
}

type Fail = { ok: false; error: { code: AnalysisErrorCode; message: string } }

const sourced = <T>(r: CgResult<T> | SolResult<T> | null): Sourced<T> | null => (r && r.status === 'ok' && r.data !== null ? { data: r.data, source: r.source } : null)

/**
 * Orchestrates one analysis: Solana mint check -> parallel CoinGecko / Solana fetches -> dependent fetches
 * (top pool, CoinGecko coin id) -> deterministic risk engine -> template memo.
 * Optional or lower-priority sources that fail never block the analysis; they are marked unavailable.
 */
export async function analyzeToken(mint: string, deps: AnalyzeDeps = {}): Promise<AnalysisResponse> {
  const cg = deps.cg ?? getCoinGeckoClient()
  const sol = deps.sol ?? getSolanaClient()
  const now = deps.now ?? (() => new Date())

  const steps: StepResult[] = []
  const sourceStatus: EngineInput['sourceStatus'] = {}

  const record = (id: string, label: string, provider: StepResult['provider'], endpoint: string, r: { status: string; reason: string; ms: number; source: SourceRef } & { httpStatus?: number | null; cached?: boolean }) => {
    const status: StepStatus = r.status === 'ok' ? 'ok' : r.status === 'rate_limited' ? 'rate_limited' : r.status === 'invalid' ? 'invalid' : 'unavailable'
    steps.push({ id, label, provider, endpoint, status, httpStatus: r.httpStatus ?? null, reason: r.reason, ms: r.ms, cached: r.cached ?? false, at: r.source.fetchedAt })
    sourceStatus[id] = { ok: status === 'ok', reason: r.reason }
  }
  const skipped = (id: string, label: string, provider: StepResult['provider'], endpoint: string, reason: string) =>
    steps.push({ id, label, provider, endpoint, status: 'skipped', httpStatus: null, reason, ms: 0, cached: false, at: now().toISOString() })

  // 1) Verify on-chain that this is a token mint before spending CoinGecko quota on it.
  const mintRes = await sol.getMintInfo(mint)
  if (mintRes.status === 'not_found') return fail('mint_not_found', 'No account exists at this address on Solana mainnet. Check that you pasted the token mint address.')
  if (mintRes.status === 'not_a_mint') return fail('not_a_token_mint', 'This address is not a recognized SPL or Token-2022 token mint, so it cannot be analyzed. Check that you pasted the token’s mint address, not a wallet or token account.')
  record('sol.mint', 'Read mint account (supply, authorities, program)', 'Solana RPC', 'getAccountInfo(mint, jsonParsed)', mintRes)

  // 2) Independent fetches in parallel (the CoinGecko client caps its own concurrency).
  const [token, info, pools, holders, holdersChart, signatures] = await Promise.all([
    cg.token(mint),
    cg.tokenInfo(mint),
    cg.pools(mint),
    cg.topHolders(mint),
    cg.holdersChart(mint),
    sol.getRecentSignatures(mint),
  ])
  record('cg.token', 'Token price, market cap, volume, liquidity', 'CoinGecko', token.source.endpoint, token)
  record('cg.info', 'Token info and CoinGecko listing', 'CoinGecko', info.source.endpoint, info)
  record('cg.pools', 'DEX pools, liquidity and venues', 'CoinGecko', pools.source.endpoint, pools)
  record('cg.holders', 'Top holders (up to 40)', 'CoinGecko', holders.source.endpoint, holders)
  record('cg.holders_chart', 'Holder count history (7 days)', 'CoinGecko', holdersChart.source.endpoint, holdersChart)
  record('sol.signatures', 'Recent on-chain signatures', 'Solana RPC', signatures.source.endpoint, signatures)

  // 3) Dependent fetches: most liquid pool, and CoinGecko coin id (if the token is listed).
  const poolList: Pool[] = pools.data ?? []
  const topPool = [...poolList].sort((a, b) => (b.reserveUsd ?? 0) - (a.reserveUsd ?? 0))[0] ?? null
  const coinId = token.data?.coinId ?? info.data?.coinId ?? null

  const [poolTrades, poolOhlcv, coin, tickers] = await Promise.all([
    topPool ? cg.poolTrades(topPool.address) : null,
    topPool ? cg.poolOhlcv(topPool.address) : null,
    coinId ? cg.coin(coinId) : null,
    coinId ? cg.coinTickers(coinId) : null,
  ])
  const NO_POOL = 'no pool was found to query'
  const NO_COIN = 'token has no CoinGecko coin listing'
  if (poolTrades) record('cg.pool_trades', 'Recent trades on the most liquid pool', 'CoinGecko', poolTrades.source.endpoint, poolTrades)
  else skipped('cg.pool_trades', 'Recent trades on the most liquid pool', 'CoinGecko', '/onchain/networks/solana/pools/{pool}/trades', NO_POOL)
  if (poolOhlcv) record('cg.pool_ohlcv', 'Hourly OHLCV on the most liquid pool', 'CoinGecko', poolOhlcv.source.endpoint, poolOhlcv)
  else skipped('cg.pool_ohlcv', 'Hourly OHLCV on the most liquid pool', 'CoinGecko', '/onchain/networks/solana/pools/{pool}/ohlcv/hour', NO_POOL)
  if (coin) record('cg.coin', 'Coin metadata and market data', 'CoinGecko', coin.source.endpoint, coin)
  else skipped('cg.coin', 'Coin metadata and market data', 'CoinGecko', '/coins/{coingecko_coin_id}', NO_COIN)
  if (tickers) record('cg.tickers', 'Exchange tickers (venue coverage and prices)', 'CoinGecko', tickers.source.endpoint, tickers)
  else skipped('cg.tickers', 'Exchange tickers (venue coverage and prices)', 'CoinGecko', '/coins/{coingecko_coin_id}/tickers', NO_COIN)

  // 4) Fallbacks, only when the primary source did not return usable data.
  const tradesUsable = !!poolTrades && poolTrades.status === 'ok' && (poolTrades.data?.length ?? 0) > 0
  const candlesUsable = !!poolOhlcv && poolOhlcv.status === 'ok'
  const [tokenTrades, tokenOhlcv] = await Promise.all([tradesUsable ? null : cg.tokenTrades(mint), candlesUsable ? null : cg.tokenOhlcv(mint)])
  if (tokenTrades) record('cg.token_trades', 'Recent trades across all pools (fallback)', 'CoinGecko', tokenTrades.source.endpoint, tokenTrades)
  if (tokenOhlcv) record('cg.token_ohlcv', 'Hourly OHLCV for the token (fallback)', 'CoinGecko', tokenOhlcv.source.endpoint, tokenOhlcv)

  const input: EngineInput = {
    mint,
    now: now(),
    token: sourced(token),
    info: sourced(info),
    pools: sourced(pools),
    trades: tradesUsable ? { scope: 'pool', value: sourced(poolTrades)! } : tokenTrades && sourced(tokenTrades) ? { scope: 'token', value: sourced(tokenTrades)! } : null,
    candles: candlesUsable ? { scope: 'pool', value: sourced(poolOhlcv)! } : tokenOhlcv && sourced(tokenOhlcv) ? { scope: 'token', value: sourced(tokenOhlcv)! } : null,
    holders: sourced(holders),
    holdersChart: sourced(holdersChart),
    coin: sourced(coin),
    tickers: sourced(tickers),
    mintInfo: sourced(mintRes),
    signatures: sourced(signatures),
    sourceStatus,
  }
  // A skipped dependent source is not a failure of its own; only mark attempted-and-failed ones as unavailable.
  for (const s of steps) if (s.status === 'skipped') delete sourceStatus[s.id]

  const assessment = assessRisk(input)
  const name = input.token?.data.name ?? input.info?.data.name ?? null
  const symbol = input.token?.data.symbol ?? input.info?.data.symbol ?? null
  const label = name && symbol ? `${name} (${symbol})` : name ?? symbol ?? 'This token'
  const memo = generateMemo(assessment, label)
  steps.push({ id: 'engine', label: 'Run deterministic risk checks and build memo', provider: 'Engine', endpoint: 'risk-engine + memo templates', status: 'ok', httpStatus: null, reason: `${assessment.findings.filter((f) => f.weight > 0).length} scored checks evaluated, ${assessment.unavailable.length} unavailable`, ms: 0, cached: false, at: now().toISOString() })

  const depthMetrics = assessment.findings.find((f) => f.id === 'liquidity_depth')?.metrics
  const liquidity = depthMetrics?.find((m) => m.key === 'liquidity_usd')?.value
  const liquidityBasis = depthMetrics?.find((m) => m.key === 'liquidity_basis')?.value
  const marketCap = input.coin?.data.marketCapUsd ?? input.token?.data.marketCapUsd ?? null
  const snapshot: Snapshot = {
    name,
    symbol,
    priceUsd: input.token?.data.priceUsd ?? input.coin?.data.priceUsd ?? null,
    marketCapUsd: marketCap ?? input.token?.data.fdvUsd ?? null,
    marketCapBasis: marketCap !== null ? (input.coin?.data.marketCapUsd ? 'CoinGecko coin market cap' : 'CoinGecko on-chain market cap') : input.token?.data.fdvUsd ? 'Fully diluted valuation (market cap unavailable)' : null,
    fdvUsd: input.token?.data.fdvUsd ?? input.coin?.data.fdvUsd ?? null,
    volume24hUsd: input.token?.data.volume24hUsd ?? null,
    liquidityUsd: typeof liquidity === 'number' ? liquidity : null,
    liquidityBasis: typeof liquidityBasis === 'string' ? liquidityBasis : null,
    sourceIds: [...new Set([input.token, input.coin, input.pools].flatMap((x) => (x ? [x.source.id] : [])))],
  }

  const sources = uniqueSources(
    [input.token, input.info, input.pools, input.trades?.value, input.candles?.value, input.holders, input.holdersChart, input.coin, input.tickers, input.mintInfo, input.signatures].map((x) => x?.source),
  )
  return { ok: true, mint, generatedAt: now().toISOString(), snapshot, steps, sources, assessment, memo }
}

function fail(code: AnalysisErrorCode, message: string): Fail {
  return { ok: false, error: { code, message } }
}

function uniqueSources(list: Array<SourceRef | undefined>): SourceRef[] {
  const m = new Map<string, SourceRef>()
  for (const s of list) if (s && !m.has(s.id)) m.set(s.id, s)
  return [...m.values()]
}
