/**
 * Deterministic risk engine. No LLM, no randomness, no network: the same input always yields the same output.
 *
 * METHOD (also surfaced in every memo)
 * 1. Each check reads only data that was actually fetched. If a required input is missing the check is returned as
 *    "unavailable": it is excluded from the score (its weight leaves the denominator) and lowers confidence.
 * 2. An evaluated check yields a severity (or "clear"). Severity maps to a risk fraction (SEVERITY_FRACTION).
 * 3. riskScore = 100 * sum(weight * fraction) / sum(weight of evaluated checks).
 * 4. confidence = coverage * weightedMeanConfidence, where coverage = evaluated weight / total weight. Per-check
 *    confidence reflects data quality (e.g. Beta endpoints, heuristics, stale data) and is set per check below.
 * 5. Verdict = band of riskScore (Monitor < 35 <= Caution < 65 <= Avoid), then escalation rules may raise it.
 *    Escalations never lower a verdict.
 * 6. If coverage is too low, too few checks ran, or liquidity depth could not be measured, the result is
 *    "Insufficient data" and NO verdict is issued.
 *
 * Thresholds are transparent heuristics chosen for long-tail Solana tokens, not statistical or legal findings.
 * They identify market-integrity signals, liquidity risk and concentration risk. They do not detect fraud and do
 * not predict rug pulls.
 */
import { fmtMultiple, fmtNum, fmtPct, fmtPrice, fmtTime, fmtUsd } from './format'
import type {
  Candle,
  CoinData,
  HolderPoint,
  HoldersData,
  MintInfo,
  Pool,
  SignatureSummary,
  Sourced,
  SourceRef,
  Ticker,
  TokenData,
  TokenInfo,
  Trade,
} from '@/types/market'
import type {
  CheckCategory,
  EscalationResult,
  Finding,
  Metric,
  RiskAssessment,
  Severity,
  UnavailableCheck,
  Verdict,
} from '@/types/risk'

// ---------------------------------------------------------------- configuration

export const SEVERITY_FRACTION: Record<Severity, number> = { low: 0.25, medium: 0.5, high: 0.8, critical: 1 }
export const VERDICT_BANDS = { monitorBelow: 35, cautionBelow: 65 } as const
export const MIN_COVERAGE = 0.5
export const MIN_EVALUATED_CHECKS = 4
export const STALE_AFTER_HOURS = 24
export const STALE_CONFIDENCE_MULTIPLIER = 0.85

/** USD floors so dust pools and illiquid tickers don't create noisy price/venue comparisons. */
export const MIN_POOL_RESERVE_FOR_COMPARISON_USD = 5_000
export const MIN_TICKER_VOLUME_FOR_COMPARISON_USD = 1_000
export const MIN_TRADES_FOR_CONCENTRATION = 30
export const MIN_CANDLES_FOR_VOLATILITY = 6

export const CHECKS = {
  liquidity_depth: { title: 'Liquidity depth', category: 'liquidity', weight: 16 },
  liquidity_vs_valuation: { title: 'Liquidity relative to valuation', category: 'liquidity', weight: 9 },
  pool_concentration: { title: 'Liquidity spread across pools', category: 'liquidity', weight: 4 },
  venue_coverage: { title: 'Exchange and venue coverage', category: 'cross_venue', weight: 9 },
  price_consistency: { title: 'Cross-venue price consistency', category: 'cross_venue', weight: 11 },
  trading_activity: { title: 'Trading activity', category: 'market_activity', weight: 7 },
  volume_liquidity_ratio: { title: 'Volume relative to liquidity', category: 'market_activity', weight: 4 },
  trade_concentration: { title: 'Trading concentration', category: 'market_activity', weight: 7 },
  volatility: { title: 'Short-term volatility', category: 'volatility', weight: 7 },
  holder_concentration: { title: 'Top-holder concentration', category: 'concentration', weight: 12 },
  holder_trend: { title: 'Holder count and trend', category: 'concentration', weight: 3 },
  mint_authority: { title: 'Mint authority', category: 'token_controls', weight: 7 },
  freeze_and_extensions: { title: 'Freeze authority and token extensions', category: 'token_controls', weight: 4 },
  onchain_activity: { title: 'Recent on-chain activity', category: 'market_activity', weight: 0 },
  data_quality: { title: 'Data availability and freshness', category: 'data_quality', weight: 0 },
} as const satisfies Record<string, { title: string; category: CheckCategory; weight: number }>

export type CheckId = keyof typeof CHECKS
export const TOTAL_WEIGHT = Object.values(CHECKS).reduce((s, c) => s + c.weight, 0)

/** Human labels for source keys, used in "unavailable" explanations. */
const SOURCE_LABELS: Record<string, string> = {
  'cg.token': 'CoinGecko on-chain token data',
  'cg.info': 'CoinGecko token info',
  'cg.pools': 'CoinGecko token pools',
  'cg.pool_trades': 'CoinGecko pool trades',
  'cg.token_trades': 'CoinGecko token trades',
  'cg.pool_ohlcv': 'CoinGecko pool OHLCV',
  'cg.token_ohlcv': 'CoinGecko token OHLCV',
  'cg.holders': 'CoinGecko top holders',
  'cg.holders_chart': 'CoinGecko holders chart',
  'cg.coin': 'CoinGecko coin data',
  'cg.tickers': 'CoinGecko exchange tickers',
  'sol.mint': 'Solana mint account',
  'sol.signatures': 'Solana recent signatures',
}

// ---------------------------------------------------------------- input

export interface EngineInput {
  mint: string
  now: Date
  token: Sourced<TokenData> | null
  info: Sourced<TokenInfo> | null
  pools: Sourced<Pool[]> | null
  trades: { scope: 'pool' | 'token'; value: Sourced<Trade[]> } | null
  candles: { scope: 'pool' | 'token'; value: Sourced<Candle[]> } | null
  holders: Sourced<HoldersData> | null
  holdersChart: Sourced<HolderPoint[]> | null
  coin: Sourced<CoinData> | null
  tickers: Sourced<Ticker[]> | null
  mintInfo: Sourced<MintInfo> | null
  signatures: Sourced<SignatureSummary> | null
  /** Every source that was attempted, with whether it succeeded and why not. */
  sourceStatus: Record<string, { ok: boolean; reason: string }>
}

type Outcome = { kind: 'finding'; finding: Finding } | { kind: 'unavailable'; unavailable: UnavailableCheck }

// ---------------------------------------------------------------- helpers

const SEV: Severity[] = ['low', 'medium', 'high', 'critical']
const sevRank = (s: Severity | null) => (s === null ? -1 : SEV.indexOf(s))
const maxSev = (...xs: Array<Severity | null>): Severity | null => xs.reduce<Severity | null>((a, b) => (sevRank(b) > sevRank(a) ? b : a), null)
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b)
  const m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}
const clamp01 = (x: number) => Math.min(1, Math.max(0, x))
const round2 = (x: number) => Math.round(x * 100) / 100

/** Higher value is worse: first matching threshold (most severe first). */
function gradeHigh(v: number, t: Partial<Record<Severity, number>>): Severity | null {
  for (const s of ['critical', 'high', 'medium', 'low'] as const) if (t[s] !== undefined && v >= (t[s] as number)) return s
  return null
}
/** Lower value is worse. */
function gradeLow(v: number, t: Partial<Record<Severity, number>>): Severity | null {
  for (const s of ['critical', 'high', 'medium', 'low'] as const) if (t[s] !== undefined && v < (t[s] as number)) return s
  return null
}

const metric = (key: string, label: string, value: Metric['value'], display: string): Metric => ({ key, label, value, display })
const usdMetric = (key: string, label: string, v: number) => metric(key, label, v, fmtUsd(v))
const pctMetric = (key: string, label: string, fraction: number, digits?: number) => metric(key, label, fraction, fmtPct(fraction * 100, digits))
const countMetric = (key: string, label: string, v: number) => metric(key, label, v, fmtNum(v))

function asOf(sources: SourceRef[]): string {
  const times = sources.map((s) => Date.parse(s.dataTimestamp ?? s.fetchedAt)).filter(Number.isFinite)
  return new Date(times.length ? Math.min(...times) : Date.now()).toISOString()
}

function uniqueSources(sources: Array<SourceRef | undefined | null>): SourceRef[] {
  const seen = new Map<string, SourceRef>()
  for (const s of sources) if (s && !seen.has(s.id)) seen.set(s.id, s)
  return [...seen.values()]
}

interface FindingParts {
  severity: Severity | null
  explanation: string
  metrics: Metric[]
  sources: SourceRef[]
  confidence: number
  action: string
}

function finding(id: CheckId, now: Date, p: FindingParts): Outcome {
  const def = CHECKS[id]
  const sources = uniqueSources(p.sources)
  // Stale data lowers confidence once, regardless of how many sources are stale.
  const stale = sources.some((s) => s.dataTimestamp && (now.getTime() - Date.parse(s.dataTimestamp)) / 3_600_000 > STALE_AFTER_HOURS)
  const confidence = round2(clamp01(p.confidence * (stale ? STALE_CONFIDENCE_MULTIPLIER : 1)))
  const fraction = p.severity === null ? 0 : SEVERITY_FRACTION[p.severity]
  return {
    kind: 'finding',
    finding: {
      id,
      title: def.title,
      category: def.category,
      status: p.severity === null ? 'clear' : 'flagged',
      severity: p.severity ?? 'low',
      explanation: p.explanation,
      metrics: p.metrics,
      sources,
      dataTimestamp: asOf(sources),
      confidence,
      recommendedAction: p.action,
      weight: def.weight,
      riskPoints: round2(def.weight * fraction),
    },
  }
}

function unavailable(id: CheckId, i: EngineInput, needs: string[], custom?: string): Outcome {
  const def = CHECKS[id]
  const why = needs
    .map((k) => (i.sourceStatus[k] && !i.sourceStatus[k].ok ? `${SOURCE_LABELS[k] ?? k}: ${i.sourceStatus[k].reason}` : null))
    .filter((x): x is string => x !== null)
  const reason = custom ?? (why.length ? `Required data was unavailable (${why.join('; ')}).` : 'Required data was not retrieved.')
  return { kind: 'unavailable', unavailable: { id, title: def.title, category: def.category, weight: def.weight, reason, needs } }
}

// ---------------------------------------------------------------- shared derivations

/**
 * SOURCE OF TRUTH for "total liquidity" (header, liquidity depth, liquidity vs valuation, volume/liquidity, guardrail):
 * CoinGecko's reported aggregate (`total_reserve_in_usd`) when present, otherwise the sum of per-pool reserves.
 * Only the pool-spread check uses per-pool sums, because it compares pools with each other.
 */
function liquidity(i: EngineInput): { usd: number; basis: string; basisLabel: string; sources: SourceRef[]; truncated: boolean } | null {
  const poolCount = i.pools?.data.length ?? 0
  if (i.token && i.token.data.totalReserveUsd !== null) {
    return { usd: i.token.data.totalReserveUsd, basis: 'reported aggregate liquidity from CoinGecko', basisLabel: 'Reported aggregate', sources: [i.token.source], truncated: false }
  }
  if (i.pools && poolCount > 0) {
    return {
      usd: sum(i.pools.data.map((p) => p.reserveUsd ?? 0)),
      basis: `summed reserves of the ${poolCount} pools returned`,
      basisLabel: 'Summed pool reserves',
      sources: [i.pools.source],
      truncated: poolCount >= 20,
    }
  }
  return null
}

function valuation(i: EngineInput): { usd: number; basis: string; confidence: number; sources: SourceRef[] } | null {
  if (i.coin?.data.marketCapUsd && i.coin.data.marketCapUsd > 0)
    return { usd: i.coin.data.marketCapUsd, basis: 'market cap (CoinGecko coin data)', confidence: 0.8, sources: [i.coin.source] }
  if (i.token?.data.marketCapUsd && i.token.data.marketCapUsd > 0)
    return { usd: i.token.data.marketCapUsd, basis: 'market cap (CoinGecko on-chain data)', confidence: 0.7, sources: [i.token.source] }
  if (i.token?.data.fdvUsd && i.token.data.fdvUsd > 0)
    return { usd: i.token.data.fdvUsd, basis: 'fully diluted valuation (market cap not available)', confidence: 0.6, sources: [i.token.source] }
  return null
}

function volume24h(i: EngineInput): { usd: number; sources: SourceRef[] } | null {
  if (i.token && i.token.data.volume24hUsd !== null) return { usd: i.token.data.volume24hUsd, sources: [i.token.source] }
  if (i.pools) {
    const vols = i.pools.data.map((p) => p.volume24hUsd).filter((v): v is number => v !== null)
    if (vols.length) return { usd: sum(vols), sources: [i.pools.source] }
  }
  return null
}

// ---------------------------------------------------------------- checks

function liquidityDepth(i: EngineInput): Outcome {
  const liq = liquidity(i)
  if (!liq) return unavailable('liquidity_depth', i, ['cg.token', 'cg.pools'])
  const sev = gradeLow(liq.usd, { critical: 5_000, high: 25_000, medium: 100_000, low: 250_000 })
  const n = i.pools?.data.length
  const suffix = liq.truncated ? ' This is a lower bound because only the first page of 20 pools was returned.' : ''
  return finding('liquidity_depth', i.now, {
    severity: sev,
    explanation: sev
      ? `Total liquidity is ${fmtUsd(liq.usd)} (${liq.basis}). Thin liquidity means larger orders can move the price and exits may be difficult.${suffix}`
      : `Total liquidity is ${fmtUsd(liq.usd)} (${liq.basis}), above the ${fmtUsd(250_000)} level this check treats as ordinary depth.${suffix}`,
    metrics: [usdMetric('liquidity_usd', 'Total liquidity', liq.usd), metric('liquidity_basis', 'Liquidity basis', liq.basisLabel, liq.basisLabel), ...(n !== undefined ? [countMetric('pools_returned', 'Pools returned', n)] : [])],
    sources: liq.sources,
    confidence: liq.truncated ? 0.75 : 0.85,
    action: 'Size any position as a small fraction of total liquidity and use limit orders or tight slippage settings.',
  })
}

function liquidityVsValuation(i: EngineInput): Outcome {
  const liq = liquidity(i)
  const val = valuation(i)
  if (!liq || !val) return unavailable('liquidity_vs_valuation', i, ['cg.token', 'cg.pools', 'cg.coin'], !liq ? undefined : 'No market cap or fully diluted valuation was available to compare liquidity against.')
  const ratio = liq.usd / val.usd
  const sev = gradeLow(ratio, { critical: 0.005, high: 0.02, medium: 0.05, low: 0.1 })
  return finding('liquidity_vs_valuation', i.now, {
    severity: sev,
    explanation: `Total liquidity of ${fmtUsd(liq.usd)} is ${fmtPct(ratio * 100)} of the ${val.basis} of ${fmtUsd(val.usd)}.${sev ? ' A thin ratio means the quoted valuation could not be realized if holders sold into the pools.' : ''}`,
    metrics: [usdMetric('liquidity_usd', 'Total liquidity', liq.usd), usdMetric('valuation_usd', `Valuation (${val.basis})`, val.usd), pctMetric('liquidity_to_valuation', 'Liquidity / valuation', ratio)],
    sources: [...liq.sources, ...val.sources],
    confidence: val.confidence,
    action: 'Judge the token by what you could actually sell, not by the quoted valuation.',
  })
}

function poolConcentration(i: EngineInput): Outcome {
  if (!i.pools) return unavailable('pool_concentration', i, ['cg.pools'])
  const reserves = i.pools.data.map((p) => p.reserveUsd ?? 0)
  const total = sum(reserves)
  if (total <= 0) return unavailable('pool_concentration', i, ['cg.pools'], 'The returned pools reported no reserves, so concentration could not be computed.')
  const top = Math.max(...reserves)
  const share = top / total
  const meaningful = reserves.filter((r) => r >= MIN_POOL_RESERVE_FOR_COMPARISON_USD).length
  const sev: Severity | null = share >= 0.98 && meaningful <= 1 ? 'medium' : share >= 0.9 ? 'low' : null
  // This check compares pools with each other, so it must use per-pool reserves. If CoinGecko's reported aggregate differs
  // materially, say so once, with the reason, instead of letting two liquidity figures sit side by side unexplained.
  const aggregate = i.token?.data.totalReserveUsd ?? null
  const differs = aggregate !== null && Math.abs(aggregate - total) / Math.max(aggregate, total) > 0.1
  const reconcile = differs
    ? ` CoinGecko's reported aggregate liquidity for the token is ${fmtUsd(aggregate as number)}; it is calculated separately from the per-pool reserves, so the two figures can differ. This check uses the per-pool figures.`
    : ''
  return finding('pool_concentration', i.now, {
    severity: sev,
    explanation: `The largest pool holds ${fmtPct(share * 100)} of the ${fmtUsd(total)} in summed pool reserves (${reserves.length} pool${reserves.length === 1 ? '' : 's'} returned), and ${meaningful} pool${meaningful === 1 ? ' holds' : 's hold'} at least ${fmtUsd(MIN_POOL_RESERVE_FOR_COMPARISON_USD)}.${reconcile}${sev ? ' Liquidity that depends on one pool is a single point of failure for exits.' : ''}`,
    metrics: [pctMetric('top_pool_share', 'Largest pool share of summed pool reserves', share), usdMetric('summed_pool_reserves', 'Summed pool reserves', total), ...(differs ? [usdMetric('reported_aggregate_liquidity', 'Reported aggregate liquidity', aggregate as number)] : []), countMetric('pools_with_min_reserve', `Pools with at least ${fmtUsd(MIN_POOL_RESERVE_FOR_COMPARISON_USD)}`, meaningful)],
    sources: [i.pools.source, ...(differs && i.token ? [i.token.source] : [])],
    confidence: reserves.length >= 20 ? 0.7 : 0.8,
    action: 'Check whether the main pool is locked or controlled by a single party before relying on it for exits.',
  })
}

function venueCoverage(i: EngineInput): Outcome {
  const coinId = i.token?.data.coinId ?? i.info?.data.coinId ?? null
  if (!i.token && !i.info) return unavailable('venue_coverage', i, ['cg.token', 'cg.info'])
  const mappingSources = [i.token?.source, i.info?.source].filter((s): s is SourceRef => !!s)
  const poolVenues = i.pools
    ? new Set(i.pools.data.filter((p) => (p.reserveUsd ?? 0) >= MIN_POOL_RESERVE_FOR_COMPARISON_USD && p.dexId).map((p) => p.dexId as string))
    : null

  if (coinId === null) {
    const sev: Severity = poolVenues && poolVenues.size <= 1 ? 'high' : 'medium'
    return finding('venue_coverage', i.now, {
      severity: sev,
      explanation: `CoinGecko has no coin listing mapped to this mint, so no exchange tickers were available for cross-venue comparison.${poolVenues ? ` DEX liquidity of at least ${fmtUsd(MIN_POOL_RESERVE_FOR_COMPARISON_USD)} was found on ${poolVenues.size} DEX venue${poolVenues.size === 1 ? '' : 's'}.` : ''} Without an independent listing, prices and volumes rest on DEX data alone.`,
      metrics: [metric('coingecko_listing', 'CoinGecko coin listing', false, 'Not listed'), ...(poolVenues ? [countMetric('dex_venues', 'DEX venues with liquidity', poolVenues.size)] : [])],
      sources: [...mappingSources, ...(i.pools ? [i.pools.source] : [])],
      confidence: 0.8,
      action: 'Treat prices and volume as unverified: compare quotes across several DEX aggregators before trading.',
    })
  }

  if (!i.tickers) return unavailable('venue_coverage', i, ['cg.tickers'])
  const byVenue = new Map<string, number>()
  for (const t of i.tickers.data) byVenue.set(t.venueId, (byVenue.get(t.venueId) ?? 0) + (t.volumeUsd ?? 0))
  const listed = byVenue.size
  const active = [...byVenue.values()].filter((v) => v >= MIN_TICKER_VOLUME_FOR_COMPARISON_USD).length
  const totalVol = sum([...byVenue.values()])
  const topShare = totalVol > 0 ? Math.max(...byVenue.values()) / totalVol : null
  const sev = maxSev(gradeLow(active, { high: 2, medium: 4, low: 8 }), topShare !== null && topShare >= 0.9 && active >= 2 ? 'low' : null)
  return finding('venue_coverage', i.now, {
    severity: sev,
    explanation: `CoinGecko lists ${listed} venue${listed === 1 ? '' : 's'} for this token (first page of tickers), ${active} with at least ${fmtUsd(MIN_TICKER_VOLUME_FOR_COMPARISON_USD)} of 24h volume${topShare !== null ? `; the busiest venue accounts for ${fmtPct(topShare * 100)} of listed volume` : ''}.${sev ? ' Narrow venue coverage makes prices easier to move and harder to verify.' : ''}`,
    metrics: [countMetric('listed_venues', 'Listed venues', listed), countMetric('active_venues', `Venues with at least ${fmtUsd(MIN_TICKER_VOLUME_FOR_COMPARISON_USD)} volume`, active), ...(topShare !== null ? [pctMetric('top_venue_share', 'Busiest venue share of listed volume', topShare)] : []), ...(poolVenues ? [countMetric('dex_venues', 'DEX venues with liquidity', poolVenues.size)] : [])],
    sources: [...mappingSources, i.tickers.source, ...(i.pools ? [i.pools.source] : [])],
    confidence: 0.8,
    action: 'Prefer venues with deeper volume and verify quotes on more than one venue.',
  })
}

function priceConsistency(i: EngineInput): Outcome {
  const comps: Array<{ label: string; price: number }> = []
  const srcs: SourceRef[] = []
  if (i.pools) {
    for (const p of i.pools.data) {
      if ((p.reserveUsd ?? 0) >= MIN_POOL_RESERVE_FOR_COMPARISON_USD && p.tokenPriceUsd) comps.push({ label: `${p.dexId ?? 'unknown DEX'} pool ${p.name ?? p.address}`, price: p.tokenPriceUsd })
    }
    srcs.push(i.pools.source)
  }
  if (i.tickers) {
    for (const t of i.tickers.data) {
      if (!t.stale && !t.anomaly && (t.volumeUsd ?? 0) >= MIN_TICKER_VOLUME_FOR_COMPARISON_USD) comps.push({ label: `${t.venueName} ${t.pair}`, price: t.priceUsd })
    }
    srcs.push(i.tickers.source)
  }
  if (comps.length < 2) {
    return unavailable('price_consistency', i, ['cg.pools', 'cg.tickers'], comps.length === 0 && !i.pools && !i.tickers ? undefined : `Fewer than two venues met the minimum size (${fmtUsd(MIN_POOL_RESERVE_FOR_COMPARISON_USD)} pool reserves or ${fmtUsd(MIN_TICKER_VOLUME_FOR_COMPARISON_USD)} ticker volume) needed for a price comparison.`)
  }
  const med = median(comps.map((c) => c.price))
  const devs = comps.map((c) => ({ ...c, dev: Math.abs(c.price - med) / med }))
  const worst = devs.reduce((a, b) => (b.dev > a.dev ? b : a))
  const over5 = devs.filter((d) => d.dev >= 0.05).length
  const sev = gradeHigh(worst.dev, { low: 0.02, medium: 0.05, high: 0.1, critical: 0.25 })
  return finding('price_consistency', i.now, {
    severity: sev,
    explanation: `Across ${comps.length} comparable venues the median price is ${fmtPrice(med)}; the widest deviation is ${fmtPct(worst.dev * 100)} (${worst.label}).${sev ? ' A large gap between venues can indicate stale quotes, thin books or arbitrage that is not being closed.' : ''}`,
    metrics: [countMetric('venues_compared', 'Venues compared', comps.length), metric('median_price', 'Median price', med, fmtPrice(med)), pctMetric('max_deviation', 'Largest deviation from median', worst.dev), metric('max_deviation_venue', 'Venue with largest deviation', worst.label, worst.label), countMetric('venues_over_5pct', 'Venues deviating 5% or more', over5)],
    sources: srcs,
    confidence: 0.75,
    action: 'Re-check the price on the deviating venue and avoid trading against a stale quote.',
  })
}

function tradingActivity(i: EngineInput): Outcome {
  const vol = volume24h(i)
  const txs = i.pools?.data.map((p) => (p.buys24h !== null && p.sells24h !== null ? p.buys24h + p.sells24h : null)).filter((x): x is number => x !== null)
  const txCount = txs && txs.length ? sum(txs) : null
  if (!vol && txCount === null) return unavailable('trading_activity', i, ['cg.token', 'cg.pools'])
  const sev = maxSev(vol ? gradeLow(vol.usd, { high: 1_000, medium: 10_000, low: 50_000 }) : null, txCount !== null ? gradeLow(txCount, { high: 10, medium: 50, low: 150 }) : null)
  const parts = [vol ? `24h volume is ${fmtUsd(vol.usd)}` : null, txCount !== null ? `${fmtNum(txCount)} buys and sells were recorded across the returned pools in 24h` : null].filter(Boolean)
  return finding('trading_activity', i.now, {
    severity: sev,
    explanation: `${parts.join(' and ')}.${sev ? ' Low activity means prices can be set by a few trades and positions may be hard to exit.' : ''}`.replace(/^./, (c) => c.toUpperCase()),
    metrics: [...(vol ? [usdMetric('volume_24h_usd', '24h volume', vol.usd)] : []), ...(txCount !== null ? [countMetric('tx_count_24h', '24h buys + sells (returned pools)', txCount)] : [])],
    sources: [...(vol?.sources ?? []), ...(txCount !== null && i.pools ? [i.pools.source] : [])],
    confidence: 0.85,
    action: 'Expect wide spreads and slow exits; use small sizes and re-check activity before adding.',
  })
}

function volumeLiquidityRatio(i: EngineInput): Outcome {
  const vol = volume24h(i)
  const liq = liquidity(i)
  if (!vol || !liq) return unavailable('volume_liquidity_ratio', i, ['cg.token', 'cg.pools'])
  if (liq.usd <= 0) return unavailable('volume_liquidity_ratio', i, ['cg.token', 'cg.pools'], 'Liquidity was reported as zero, so turnover could not be computed.')
  const ratio = vol.usd / liq.usd
  const sev = gradeHigh(ratio, { low: 5, medium: 10, high: 25, critical: 60 })
  return finding('volume_liquidity_ratio', i.now, {
    severity: sev,
    explanation: `24h volume of ${fmtUsd(vol.usd)} is ${fmtMultiple(ratio)} the ${fmtUsd(liq.usd)} of liquidity.${sev ? ' Turnover this high relative to depth is an anomaly flag: it can reflect heavy speculation, bot activity or volume that is not supported by real depth.' : ''}`,
    metrics: [usdMetric('volume_24h_usd', '24h volume', vol.usd), usdMetric('liquidity_usd', 'Total liquidity', liq.usd), metric('turnover', 'Volume / liquidity', ratio, fmtMultiple(ratio))],
    sources: [...vol.sources, ...liq.sources],
    confidence: 0.7,
    action: 'Do not read high volume as proof of demand; check whether the volume comes from many independent wallets.',
  })
}

function tradeConcentration(i: EngineInput): Outcome {
  if (!i.trades) return unavailable('trade_concentration', i, ['cg.pool_trades', 'cg.token_trades'])
  const withWallet = i.trades.value.data.filter((t) => t.wallet)
  if (withWallet.length < MIN_TRADES_FOR_CONCENTRATION)
    return unavailable('trade_concentration', i, ['cg.pool_trades', 'cg.token_trades'], `Only ${withWallet.length} recent trades with a wallet address were available; at least ${MIN_TRADES_FOR_CONCENTRATION} are needed for a meaningful concentration measure.`)
  const totalVol = sum(withWallet.map((t) => t.volumeUsd ?? 0))
  const byVolume = totalVol > 0
  const byWallet = new Map<string, number>()
  for (const t of withWallet) byWallet.set(t.wallet as string, (byWallet.get(t.wallet as string) ?? 0) + (byVolume ? t.volumeUsd ?? 0 : 1))
  const total = byVolume ? totalVol : withWallet.length
  const sorted = [...byWallet.values()].sort((a, b) => b - a)
  const topShare = sorted[0] / total
  const top3Share = sum(sorted.slice(0, 3)) / total
  const uniqueRatio = byWallet.size / withWallet.length
  const sev = maxSev(gradeHigh(topShare, { low: 0.2, medium: 0.3, high: 0.5, critical: 0.75 }), withWallet.length >= 50 && uniqueRatio < 0.1 ? 'medium' : null)
  const buys = withWallet.filter((t) => t.kind === 'buy').length
  const scope = i.trades.scope === 'pool' ? 'the most liquid pool' : 'all pools'
  return finding('trade_concentration', i.now, {
    severity: sev,
    explanation: `In the latest ${withWallet.length} trades on ${scope}, one wallet accounts for ${fmtPct(topShare * 100)} of ${byVolume ? 'volume' : 'trades'} and the top three for ${fmtPct(top3Share * 100)}; ${byWallet.size} distinct wallets traded.${sev ? ' Concentrated trading is an anomaly flag. It can reflect market-making or bots and is not by itself evidence of manipulation.' : ''}`,
    metrics: [countMetric('trades_sampled', 'Trades sampled', withWallet.length), pctMetric('top_wallet_share', `Top wallet share of ${byVolume ? 'volume' : 'trades'}`, topShare), pctMetric('top3_wallet_share', 'Top three wallets share', top3Share), countMetric('distinct_wallets', 'Distinct wallets', byWallet.size), pctMetric('buy_share_of_trades', 'Buys as share of trades', buys / withWallet.length)],
    sources: [i.trades.value.source],
    confidence: 0.6,
    action: 'Look at the wallets behind the volume on a block explorer before treating the activity as organic demand.',
  })
}

function volatility(i: EngineInput): Outcome {
  if (!i.candles) return unavailable('volatility', i, ['cg.pool_ohlcv', 'cg.token_ohlcv'])
  const cs = i.candles.value.data.filter((c) => c.l > 0 && c.h >= c.l)
  if (cs.length < MIN_CANDLES_FOR_VOLATILITY) return unavailable('volatility', i, ['cg.pool_ohlcv', 'cg.token_ohlcv'], `Only ${cs.length} hourly candles were available; at least ${MIN_CANDLES_FOR_VOLATILITY} are needed.`)
  const hi = Math.max(...cs.map((c) => c.h))
  const lo = Math.min(...cs.map((c) => c.l))
  const range = hi / lo - 1
  const sev = gradeHigh(range, { low: 0.4, medium: 0.75, high: 1.5, critical: 4 })
  return finding('volatility', i.now, {
    severity: sev,
    explanation: `Across ${cs.length} hourly candles (${i.candles.scope === 'pool' ? 'most liquid pool' : 'token aggregate'}) the price traded between ${fmtPrice(lo)} and ${fmtPrice(hi)}, a high-to-low range of ${fmtPct(range * 100)}.${sev ? ' Large swings raise slippage and stop-out risk.' : ''}`,
    metrics: [countMetric('candles', 'Hourly candles', cs.length), metric('low_price', 'Lowest price', lo, fmtPrice(lo)), metric('high_price', 'Highest price', hi, fmtPrice(hi)), pctMetric('range', 'High-to-low range', range)],
    sources: [i.candles.value.source],
    confidence: 0.8,
    action: 'Use position sizes you can tolerate losing a large part of over a day, and avoid market orders.',
  })
}

function holderConcentration(i: EngineInput): Outcome {
  if (!i.holders) return unavailable('holder_concentration', i, ['cg.holders'])
  const pcts = i.holders.data.holders.map((h) => h.pct).sort((a, b) => b - a)
  const top = (n: number) => sum(pcts.slice(0, n))
  const top1 = top(1)
  const top10 = top(10)
  const sev = maxSev(gradeHigh(top10, { low: 20, medium: 35, high: 50, critical: 70 }), gradeHigh(top1, { low: 10, medium: 20, high: 35, critical: 60 }))
  return finding('holder_concentration', i.now, {
    severity: sev,
    explanation: `The largest holder owns ${fmtPct(top1)} of supply and the top ${Math.min(10, pcts.length)} own ${fmtPct(top10)} (CoinGecko top-holder data, Beta). These balances can include liquidity-pool vaults, exchange or program-owned accounts, so this is a concentration signal, not proof of insider control.`,
    metrics: [pctMetric('top1', 'Largest holder', top1 / 100), pctMetric('top5', 'Top 5 holders', top(5) / 100), pctMetric('top10', 'Top 10 holders', top10 / 100), ...(pcts.length >= 20 ? [pctMetric('top20', 'Top 20 holders', top(20) / 100)] : []), countMetric('holders_returned', 'Holders returned', pcts.length)],
    sources: [i.holders.source],
    confidence: 0.55,
    action: 'Open the top holders on a block explorer and separate pool, exchange and program accounts from ordinary wallets.',
  })
}

function holderTrend(i: EngineInput): Outcome {
  const points = i.holdersChart?.data
  if (!points || points.length < 2) {
    return unavailable('holder_trend', i, ['cg.holders_chart'], i.holdersChart ? 'The holder history had fewer than two data points.' : undefined)
  }
  const first = points[0][1]
  const last = points[points.length - 1][1]
  const change = first > 0 ? (last - first) / first : null
  const days = (points[points.length - 1][0] - points[0][0]) / 86_400_000
  const sev = maxSev(change !== null ? gradeLow(change, { critical: -0.35, high: -0.2, medium: -0.1, low: -0.05 }) : null, gradeLow(last, { critical: 25, high: 100, medium: 500, low: 1000 }))
  return finding('holder_trend', i.now, {
    severity: sev,
    explanation: `The token has ${fmtNum(last)} holders${change !== null ? `, ${change >= 0 ? 'up' : 'down'} ${fmtPct(Math.abs(change) * 100)} over the last ${days.toFixed(1)} days (CoinGecko holders chart, Beta)` : ''}.${sev ? ' A small or shrinking holder base is a concentration and demand signal.' : ''}`,
    metrics: [countMetric('holders_now', 'Holders (latest)', last), countMetric('holders_start', 'Holders (window start)', first), ...(change !== null ? [pctMetric('holder_change', 'Change over window', change)] : [])],
    sources: [i.holdersChart!.source],
    confidence: 0.6,
    action: 'Check whether holder growth is organic and whether new wallets are actually trading.',
  })
}

function mintAuthority(i: EngineInput): Outcome {
  if (!i.mintInfo) return unavailable('mint_authority', i, ['sol.mint'])
  const auth = i.mintInfo.data.mintAuthority
  return finding('mint_authority', i.now, {
    severity: auth ? 'medium' : null,
    explanation: auth
      ? `A mint authority is still set (${auth}). Whoever controls that key can create additional supply, which would dilute existing holders.`
      : 'The mint authority has been revoked, so the token supply can no longer be increased.',
    metrics: [metric('mint_authority', 'Mint authority', auth, auth ?? 'Revoked'), metric('token_program', 'Token program', i.mintInfo.data.program, i.mintInfo.data.program)],
    sources: [i.mintInfo.source],
    confidence: 0.95,
    action: 'Find out who controls the mint authority (a single wallet, a multisig or a program) before relying on a fixed supply.',
  })
}

const EXTENSION_SEVERITY: Record<string, { severity: Severity; note: string }> = {
  permanentDelegate: { severity: 'high', note: 'a permanent delegate can move or burn any holder\'s tokens' },
  nonTransferable: { severity: 'high', note: 'tokens cannot be transferred' },
  transferHook: { severity: 'medium', note: 'a transfer hook runs custom program logic on every transfer' },
  transferFeeConfig: { severity: 'medium', note: 'a transfer fee is taken on transfers' },
}

function freezeAndExtensions(i: EngineInput): Outcome {
  if (!i.mintInfo) return unavailable('freeze_and_extensions', i, ['sol.mint'])
  const m = i.mintInfo.data
  const flags: Array<{ severity: Severity; text: string }> = []
  if (m.freezeAuthority) flags.push({ severity: 'medium', text: `a freeze authority is set (${m.freezeAuthority}), so token accounts can be frozen` })
  for (const ext of m.extensions) {
    const rule = EXTENSION_SEVERITY[ext]
    if (rule) flags.push({ severity: rule.severity, text: `${ext}: ${rule.note}${ext === 'transferFeeConfig' && m.transferFeeBps !== null ? ` (${m.transferFeeBps} bps)` : ''}` })
  }
  if (m.defaultAccountFrozen) flags.push({ severity: 'high', text: 'new token accounts are frozen by default' })
  const sev = maxSev(...flags.map((f) => f.severity))
  return finding('freeze_and_extensions', i.now, {
    severity: sev,
    explanation: flags.length
      ? `On-chain token controls: ${flags.map((f) => f.text).join('; ')}.`
      : `No freeze authority is set and no restrictive Token-2022 extensions were found (token program: ${m.program}).`,
    metrics: [metric('freeze_authority', 'Freeze authority', m.freezeAuthority, m.freezeAuthority ?? 'None'), metric('extensions', 'Token-2022 extensions', m.extensions.join(', ') || 'none', m.extensions.join(', ') || 'None')],
    sources: [i.mintInfo.source],
    confidence: 0.9,
    action: 'Confirm who holds these powers and whether they are documented by the project before holding a large balance.',
  })
}

function onchainActivity(i: EngineInput): Outcome {
  if (!i.signatures) return unavailable('onchain_activity', i, ['sol.signatures'])
  const s = i.signatures.data
  const newest = s.newestBlockTime ? new Date(s.newestBlockTime * 1000).toISOString() : null
  return finding('onchain_activity', i.now, {
    severity: null,
    explanation: s.count === 0
      ? 'The RPC returned no recent transactions that reference the mint account. This is background information and does not affect the score, because most transfers do not reference the mint account.'
      : `${s.count} recent transactions reference the mint account${newest ? `, the newest at ${fmtTime(newest)}` : ''}${s.failedCount ? ` (${s.failedCount} failed)` : ''}. This is background information and does not affect the score, because most transfers do not reference the mint account.`,
    metrics: [countMetric('recent_signatures', 'Recent signatures referencing the mint', s.count), ...(newest ? [metric('newest_signature_time', 'Newest signature', newest, fmtTime(newest))] : [])],
    sources: [i.signatures.source],
    confidence: 0.5,
    action: 'No action required.',
  })
}

function dataQuality(i: EngineInput): Outcome {
  const attempted = Object.entries(i.sourceStatus)
  const failed = attempted.filter(([, s]) => !s.ok)
  const allSources = uniqueSources([i.token, i.info, i.pools, i.trades?.value, i.candles?.value, i.holders, i.holdersChart, i.coin, i.tickers, i.mintInfo, i.signatures].map((x) => x?.source))
  const stale = allSources.filter((s) => s.dataTimestamp && (i.now.getTime() - Date.parse(s.dataTimestamp)) / 3_600_000 > STALE_AFTER_HOURS)
  const flagged = failed.length > 0 || stale.length > 0
  return finding('data_quality', i.now, {
    severity: flagged ? 'low' : null,
    explanation: `${attempted.length - failed.length} of ${attempted.length} data sources returned usable data${failed.length ? `; unavailable: ${failed.map(([k]) => SOURCE_LABELS[k] ?? k).join(', ')}` : ''}${stale.length ? `; older than ${STALE_AFTER_HOURS}h: ${stale.map((s) => SOURCE_LABELS[s.id] ?? s.id).join(', ')}` : ''}. Checks that depended on missing data are excluded from the score and lower confidence.`,
    metrics: [countMetric('sources_ok', 'Sources with usable data', attempted.length - failed.length), countMetric('sources_attempted', 'Sources attempted', attempted.length), countMetric('sources_stale', `Sources older than ${STALE_AFTER_HOURS}h`, stale.length)],
    sources: allSources,
    confidence: 0.95,
    action: 'Re-run the analysis later if key sources were unavailable.',
  })
}

const RUNNERS: Array<(i: EngineInput) => Outcome> = [
  liquidityDepth,
  liquidityVsValuation,
  poolConcentration,
  venueCoverage,
  priceConsistency,
  tradingActivity,
  volumeLiquidityRatio,
  tradeConcentration,
  volatility,
  holderConcentration,
  holderTrend,
  mintAuthority,
  freezeAndExtensions,
  onchainActivity,
  dataQuality,
]

// ---------------------------------------------------------------- scoring + verdict

const VERDICT_RANK: Record<Verdict, number> = { Monitor: 0, Caution: 1, Avoid: 2 }
const higher = (a: Verdict, b: Verdict): Verdict => (VERDICT_RANK[b] > VERDICT_RANK[a] ? b : a)

export function assessRisk(input: EngineInput): RiskAssessment {
  const outcomes = RUNNERS.map((run) => run(input))
  const findings = outcomes.flatMap((o) => (o.kind === 'finding' ? [o.finding] : []))
  const unavailableChecks = outcomes.flatMap((o) => (o.kind === 'unavailable' ? [o.unavailable] : []))
  const scored = findings.filter((f) => f.weight > 0)

  const evaluatedWeight = sum(scored.map((f) => f.weight))
  const coverage = evaluatedWeight / TOTAL_WEIGHT
  const meanConfidence = evaluatedWeight > 0 ? sum(scored.map((f) => f.weight * f.confidence)) / evaluatedWeight : 0
  const confidence = round2(coverage * meanConfidence)
  const riskScore = evaluatedWeight > 0 ? Math.round((100 * sum(scored.map((f) => f.riskPoints))) / evaluatedWeight) : null

  const insufficientReasons: string[] = []
  if (coverage < MIN_COVERAGE) insufficientReasons.push(`Only ${fmtPct(coverage * 100, 0)} of the risk checks (weighted by importance) could be evaluated; at least ${fmtPct(MIN_COVERAGE * 100, 0)} are needed.`)
  if (scored.length < MIN_EVALUATED_CHECKS) insufficientReasons.push(`Only ${scored.length} risk check${scored.length === 1 ? '' : 's'} could run; at least ${MIN_EVALUATED_CHECKS} are needed.`)
  if (!scored.some((f) => f.id === 'liquidity_depth')) insufficientReasons.push('Liquidity depth, the core measure, could not be evaluated.')

  const base: Verdict | null =
    riskScore === null ? null : riskScore < VERDICT_BANDS.monitorBelow ? 'Monitor' : riskScore < VERDICT_BANDS.cautionBelow ? 'Caution' : 'Avoid'

  const byId = (id: CheckId) => scored.find((f) => f.id === id)
  const atLeastHigh = (f?: Finding) => !!f && f.status === 'flagged' && sevRank(f.severity) >= sevRank('high')
  const rules: Array<{ id: string; description: string; minimumVerdict: Verdict; applies: boolean }> = [
    { id: 'critical_finding', description: 'At least one scored check is critical, so the verdict is at least Caution.', minimumVerdict: 'Caution', applies: scored.some((f) => f.status === 'flagged' && f.severity === 'critical') },
    { id: 'unexitable_liquidity', description: 'Measured liquidity is below the critical floor, so exits are unlikely to be practical: verdict is Avoid.', minimumVerdict: 'Avoid', applies: byId('liquidity_depth')?.status === 'flagged' && byId('liquidity_depth')?.severity === 'critical' },
    { id: 'mint_authority_with_thin_liquidity', description: 'An active mint authority combined with high-or-critical liquidity risk allows supply to grow while exits are constrained: verdict is Avoid.', minimumVerdict: 'Avoid', applies: byId('mint_authority')?.status === 'flagged' && atLeastHigh(byId('liquidity_depth')) },
    { id: 'multiple_high_findings', description: 'Three or more scored checks are high or critical: verdict is Avoid.', minimumVerdict: 'Avoid', applies: scored.filter((f) => atLeastHigh(f)).length >= 3 },
  ]

  let verdict: Verdict | null = base
  const escalations: EscalationResult[] = []
  if (base !== null && insufficientReasons.length === 0) {
    for (const r of rules) {
      if (!r.applies) continue
      const raised = VERDICT_RANK[r.minimumVerdict] > VERDICT_RANK[verdict as Verdict]
      verdict = higher(verdict as Verdict, r.minimumVerdict)
      escalations.push({ id: r.id, description: r.description, minimumVerdict: r.minimumVerdict, raisedVerdict: raised })
    }
  }

  const insufficient = insufficientReasons.length > 0
  return {
    verdict: insufficient || verdict === null ? 'Insufficient data' : verdict,
    riskScore,
    confidence,
    baseVerdict: insufficient ? null : base,
    findings,
    unavailable: unavailableChecks,
    escalations,
    insufficientReasons,
    method: { totalWeight: TOTAL_WEIGHT, evaluatedWeight, coverage: round2(coverage), meanConfidence: round2(meanConfidence), bands: { ...VERDICT_BANDS } },
  }
}
