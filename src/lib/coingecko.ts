import 'server-only'
import { z } from 'zod'
import type {
  Candle,
  CoinData,
  HolderPoint,
  HoldersData,
  Pool,
  SourceRef,
  Ticker,
  TokenData,
  TokenInfo,
  Trade,
} from '@/types/market'

/**
 * Server-only CoinGecko (Pro API) client.
 *
 * Only endpoints that returned valid data in coingecko-endpoint-check.md are used. Every response is validated
 * with Zod and normalized; rows that fail validation are dropped and counted, never guessed. Calls never throw:
 * each returns a CgResult whose status is ok | unavailable | rate_limited | invalid.
 */

export type CgStatus = 'ok' | 'unavailable' | 'rate_limited' | 'invalid'

export interface CgResult<T> {
  status: CgStatus
  data: T | null
  /** Short, fixed-vocabulary explanation. Never contains response bodies, headers or keys. */
  reason: string
  httpStatus: number | null
  source: SourceRef
  ms: number
  cached: boolean
  /** Number of rows discarded because they failed validation. */
  dropped: number
}

export interface CoinGeckoClientOptions {
  apiKey?: string
  baseUrl?: string
  fetchImpl?: typeof fetch
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  timeoutMs?: number
  maxConcurrency?: number
  maxRetries?: number
}

const DEFAULT_BASE_URL = 'https://pro-api.coingecko.com/api/v3'
const ALLOWED_HOSTS = new Set(['pro-api.coingecko.com', 'localhost', '127.0.0.1'])
const NETWORK = 'solana'

// ---------- Zod helpers ----------
const numeric = z
  .union([z.number(), z.string()])
  .refine((v) => (typeof v === 'number' ? Number.isFinite(v) : v.trim() !== '' && Number.isFinite(Number(v))), 'not numeric')
  .transform(Number)
const numOrNull = numeric.nullish().transform((v) => v ?? null)
const strOrNull = z.string().nullish().transform((v) => v ?? null)

const tokenSchema = z.object({
  data: z.object({
    attributes: z.object({
      name: strOrNull,
      symbol: strOrNull,
      decimals: numOrNull,
      coingecko_coin_id: strOrNull,
      price_usd: numeric,
      market_cap_usd: numOrNull,
      fdv_usd: numOrNull,
      total_reserve_in_usd: numOrNull,
      volume_usd: z.object({ h24: numOrNull }).nullish(),
    }),
  }),
})

const tokenInfoSchema = z.object({
  data: z.object({
    attributes: z.object({
      name: strOrNull,
      symbol: strOrNull,
      coingecko_coin_id: strOrNull,
      gt_score: numOrNull,
      holders: z.object({ count: numOrNull }).nullish(),
    }),
  }),
})

const idRef = z.object({ data: z.object({ id: z.string() }).nullish() }).nullish()
const poolRow = z.object({
  attributes: z.object({
    address: z.string().min(1),
    name: strOrNull,
    pool_created_at: strOrNull,
    reserve_in_usd: numOrNull,
    token_price_usd: numOrNull,
    base_token_price_usd: numOrNull,
    quote_token_price_usd: numOrNull,
    volume_usd: z.object({ h24: numOrNull }).nullish(),
    price_change_percentage: z.object({ h24: numOrNull }).nullish(),
    transactions: z
      .object({ h24: z.object({ buys: numOrNull, sells: numOrNull }).nullish() })
      .nullish(),
  }),
  relationships: z.object({ dex: idRef, base_token: idRef, quote_token: idRef }).nullish(),
})

const tradeRow = z.object({
  attributes: z.object({
    block_timestamp: z.string().min(1),
    kind: z.string().min(1),
    volume_in_usd: numOrNull,
    tx_from_address: strOrNull,
  }),
})

// Only `percentage` was confirmed by the endpoint check; everything else is optional so a row is never dropped for it.
const holderRow = z.object({
  rank: numOrNull,
  address: strOrNull,
  label: strOrNull,
  percentage: numeric,
  value: numOrNull,
})

const coinSchema = z.object({
  id: strOrNull,
  last_updated: strOrNull,
  market_data: z.object({
    current_price: z.object({ usd: numOrNull }).nullish(),
    market_cap: z.object({ usd: numOrNull }).nullish(),
    total_volume: z.object({ usd: numOrNull }).nullish(),
    fully_diluted_valuation: z.object({ usd: numOrNull }).nullish(),
    circulating_supply: numOrNull,
  }),
})

const tickerRow = z.object({
  base: strOrNull,
  target: strOrNull,
  market: z.object({ identifier: z.string().min(1), name: strOrNull }),
  converted_last: z.object({ usd: numeric }),
  converted_volume: z.object({ usd: numOrNull }).nullish(),
  is_stale: z.boolean().nullish(),
  is_anomaly: z.boolean().nullish(),
  trust_score: strOrNull,
  last_traded_at: strOrNull,
})

const arrayOf = (key: string) => z.object({ [key]: z.array(z.unknown()) })

/** Parse each row independently so one bad row doesn't discard a whole response. */
function parseRows<S extends z.ZodTypeAny>(schema: S, rows: unknown[]): { rows: z.output<S>[]; dropped: number } {
  const out: z.output<S>[] = []
  let dropped = 0
  for (const row of rows) {
    const r = schema.safeParse(row)
    if (r.success) out.push(r.data)
    else dropped++
  }
  return { rows: out, dropped }
}

const issuePath = (err: z.ZodError) => err.issues[0]?.path.join('.') || 'root'

// ---------- request machinery ----------
type ParseOutcome<T> =
  | { ok: true; data: T; dataTimestamp?: string | null; dropped?: number }
  | { ok: false; status: 'invalid' | 'unavailable'; reason: string }

interface Spec<T> {
  id: string
  endpoint: string
  path: string
  query?: Record<string, string>
  ttlMs: number
  parse: (json: unknown) => ParseOutcome<T>
}

class Semaphore {
  private active = 0
  private queue: Array<() => void> = []
  constructor(private readonly max: number) {}
  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.max) await new Promise<void>((resolve) => this.queue.push(resolve))
    this.active++
    try {
      return await fn()
    } finally {
      this.active--
      this.queue.shift()?.()
    }
  }
}

const MIN = 60_000
const TTL = { short: 60_000, medium: 5 * MIN, long: 10 * MIN }
const MAX_CACHE_ENTRIES = 500

export function createCoinGeckoClient(opts: CoinGeckoClientOptions = {}) {
  const apiKey = opts.apiKey ?? process.env.COINGECKO_API_KEY ?? ''
  const baseUrl = (opts.baseUrl ?? process.env.COINGECKO_API_BASE_URL ?? DEFAULT_BASE_URL).replace(/\/+$/, '')
  const fetchImpl = opts.fetchImpl ?? fetch
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const now = opts.now ?? Date.now
  const timeoutMs = opts.timeoutMs ?? 8_000
  const maxRetries = opts.maxRetries ?? 2
  const semaphore = new Semaphore(opts.maxConcurrency ?? 4)

  let baseOk = false
  try {
    baseOk = ALLOWED_HOSTS.has(new URL(baseUrl).hostname)
  } catch {
    baseOk = false
  }

  const cache = new Map<string, { expires: number; result: CgResult<unknown> }>()
  const inflight = new Map<string, Promise<CgResult<unknown>>>()

  const failure = <T>(spec: Spec<T>, status: CgStatus, reason: string, httpStatus: number | null, ms: number): CgResult<T> => ({
    status,
    data: null,
    reason,
    httpStatus,
    source: { id: spec.id, provider: 'CoinGecko', endpoint: spec.endpoint, fetchedAt: new Date(now()).toISOString(), dataTimestamp: null },
    ms,
    cached: false,
    dropped: 0,
  })

  async function attempt<T>(spec: Spec<T>): Promise<CgResult<T>> {
    const url = new URL(baseUrl + spec.path)
    for (const [k, v] of Object.entries(spec.query ?? {})) url.searchParams.set(k, v)
    const started = now()

    for (let tryNo = 0; ; tryNo++) {
      const retryable = tryNo < maxRetries
      try {
        const res = await fetchImpl(url, {
          headers: { accept: 'application/json', 'x-cg-pro-api-key': apiKey },
          signal: AbortSignal.timeout(timeoutMs),
          redirect: 'error', // never forward the key header to another host
        })
        const status = res.status
        if (status === 429 || status >= 500) {
          if (retryable) {
            const ra = Number(res.headers.get('retry-after'))
            await sleep(Number.isFinite(ra) && ra > 0 && ra <= 3 ? ra * 1000 : 400 * 3 ** tryNo + Math.floor(Math.random() * 150))
            continue
          }
          return status === 429
            ? failure(spec, 'rate_limited', 'rate limited by CoinGecko (HTTP 429)', status, now() - started)
            : failure(spec, 'unavailable', 'CoinGecko server error', status, now() - started)
        }
        if (status === 401 || status === 403) return failure(spec, 'unavailable', 'auth or plan not permitted', status, now() - started)
        if (status === 404) return failure(spec, 'unavailable', 'not found on CoinGecko', status, now() - started)
        if (status === 400 || status === 422) return failure(spec, 'unavailable', 'request rejected (bad parameters)', status, now() - started)
        if (status !== 200) return failure(spec, 'unavailable', 'unexpected HTTP status', status, now() - started)

        let json: unknown
        try {
          json = JSON.parse(await res.text())
        } catch {
          return failure(spec, 'invalid', 'response body was not valid JSON', status, now() - started)
        }
        const parsed = spec.parse(json)
        const ms = now() - started
        if (!parsed.ok) return failure(spec, parsed.status, parsed.reason, status, ms)
        return {
          status: 'ok',
          data: parsed.data,
          reason: 'valid data returned',
          httpStatus: status,
          source: {
            id: spec.id,
            provider: 'CoinGecko',
            endpoint: spec.endpoint,
            fetchedAt: new Date(now()).toISOString(),
            dataTimestamp: parsed.dataTimestamp ?? null,
          },
          ms,
          cached: false,
          dropped: parsed.dropped ?? 0,
        }
      } catch (err) {
        const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')
        if (retryable && !timedOut) {
          await sleep(400 * 3 ** tryNo + Math.floor(Math.random() * 150))
          continue
        }
        return failure(spec, 'unavailable', timedOut ? `timed out after ${Math.round(timeoutMs / 1000)}s` : 'network error', null, now() - started)
      }
    }
  }

  async function call<T>(spec: Spec<T>): Promise<CgResult<T>> {
    if (!apiKey) return failure(spec, 'unavailable', 'CoinGecko API key is not configured on the server', null, 0)
    if (!baseOk) return failure(spec, 'unavailable', 'CoinGecko base URL is misconfigured', null, 0)

    const key = spec.path + '?' + new URLSearchParams(spec.query ?? {}).toString()
    const hit = cache.get(key)
    if (hit && hit.expires > now()) return { ...(hit.result as CgResult<T>), cached: true }
    const pending = inflight.get(key)
    if (pending) return { ...((await pending) as CgResult<T>), cached: true }

    const p = semaphore.run(() => attempt(spec)).then((result) => {
      // Cache successes and definitive "not found"; never cache rate limits, timeouts or server errors.
      const cacheable = result.status === 'ok' || (result.status === 'unavailable' && result.httpStatus === 404)
      if (cacheable) {
        if (cache.size >= MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value as string)
        cache.set(key, { expires: now() + (result.status === 'ok' ? spec.ttlMs : 30_000), result })
      }
      return result as CgResult<unknown>
    })
    inflight.set(key, p)
    try {
      return (await p) as CgResult<T>
    } finally {
      inflight.delete(key)
    }
  }

  const enc = encodeURIComponent
  const O = `/onchain/networks/${NETWORK}`

  // ---------- endpoints ----------
  function token(mint: string) {
    return call<TokenData>({
      id: 'cg.token',
      endpoint: `${O}/tokens/{mint}`,
      path: `${O}/tokens/${enc(mint)}`,
      ttlMs: TTL.short,
      parse: (json) => {
        const r = tokenSchema.safeParse(json)
        if (!r.success) return { ok: false, status: 'invalid', reason: `unexpected response shape (${issuePath(r.error)})` }
        const a = r.data.data.attributes
        return {
          ok: true,
          data: {
            priceUsd: a.price_usd,
            name: a.name,
            symbol: a.symbol,
            decimals: a.decimals,
            coinId: a.coingecko_coin_id,
            marketCapUsd: a.market_cap_usd,
            fdvUsd: a.fdv_usd,
            totalReserveUsd: a.total_reserve_in_usd,
            volume24hUsd: a.volume_usd?.h24 ?? null,
          },
        }
      },
    })
  }

  function tokenInfo(mint: string) {
    return call<TokenInfo>({
      id: 'cg.info',
      endpoint: `${O}/tokens/{mint}/info`,
      path: `${O}/tokens/${enc(mint)}/info`,
      ttlMs: TTL.long,
      parse: (json) => {
        const r = tokenInfoSchema.safeParse(json)
        if (!r.success) return { ok: false, status: 'invalid', reason: `unexpected response shape (${issuePath(r.error)})` }
        const a = r.data.data.attributes
        return {
          ok: true,
          data: { name: a.name, symbol: a.symbol, coinId: a.coingecko_coin_id, gtScore: a.gt_score, holderCount: a.holders?.count ?? null },
        }
      },
    })
  }

  function pools(mint: string) {
    const tokenId = `${NETWORK}_${mint}`
    return call<Pool[]>({
      id: 'cg.pools',
      endpoint: `${O}/tokens/{mint}/pools`,
      path: `${O}/tokens/${enc(mint)}/pools`,
      ttlMs: TTL.short,
      parse: (json) => {
        const env = arrayOf('data').safeParse(json)
        if (!env.success) return { ok: false, status: 'invalid', reason: 'unexpected response shape (data)' }
        const { rows, dropped } = parseRows(poolRow, env.data.data)
        if (rows.length === 0) return { ok: false, status: 'unavailable', reason: 'no pools returned for this token' }
        const data: Pool[] = rows.map((p) => {
          const a = p.attributes
          const baseId = p.relationships?.base_token?.data?.id
          const quoteId = p.relationships?.quote_token?.data?.id
          const tokenPriceUsd = a.token_price_usd ?? (baseId === tokenId ? a.base_token_price_usd : quoteId === tokenId ? a.quote_token_price_usd : null)
          return {
            address: a.address,
            name: a.name,
            dexId: p.relationships?.dex?.data?.id ?? null,
            createdAt: a.pool_created_at,
            reserveUsd: a.reserve_in_usd,
            volume24hUsd: a.volume_usd?.h24 ?? null,
            tokenPriceUsd: tokenPriceUsd !== null && tokenPriceUsd > 0 ? tokenPriceUsd : null,
            priceChange24hPct: a.price_change_percentage?.h24 ?? null,
            buys24h: a.transactions?.h24?.buys ?? null,
            sells24h: a.transactions?.h24?.sells ?? null,
          }
        })
        return { ok: true, data, dropped }
      },
    })
  }

  const tradesSpec = (id: string, endpoint: string, path: string): Spec<Trade[]> => ({
    id,
    endpoint,
    path,
    ttlMs: TTL.short,
    parse: (json) => {
      const env = arrayOf('data').safeParse(json)
      if (!env.success) return { ok: false, status: 'invalid', reason: 'unexpected response shape (data)' }
      const { rows, dropped } = parseRows(tradeRow, env.data.data)
      if (env.data.data.length > 0 && rows.length === 0) return { ok: false, status: 'invalid', reason: 'no trade rows matched the expected shape' }
      const data: Trade[] = rows.map((t) => ({
        timestamp: t.attributes.block_timestamp,
        kind: t.attributes.kind,
        volumeUsd: t.attributes.volume_in_usd,
        wallet: t.attributes.tx_from_address,
      }))
      const newest = data.map((t) => t.timestamp).sort().at(-1) ?? null
      return { ok: true, data, dataTimestamp: newest, dropped }
    },
  })

  const ohlcvSpec = (id: string, endpoint: string, path: string): Spec<Candle[]> => ({
    id,
    endpoint,
    path,
    query: { limit: '24' },
    ttlMs: TTL.short,
    parse: (json) => {
      const env = z.object({ data: z.object({ attributes: z.object({ ohlcv_list: z.array(z.unknown()) }) }) }).safeParse(json)
      if (!env.success) return { ok: false, status: 'invalid', reason: 'unexpected response shape (ohlcv_list)' }
      const candles: Candle[] = []
      let dropped = 0
      for (const row of env.data.data.attributes.ohlcv_list) {
        const r = z.array(numeric).min(6).safeParse(row)
        if (r.success) candles.push({ t: r.data[0], o: r.data[1], h: r.data[2], l: r.data[3], c: r.data[4], v: r.data[5] })
        else dropped++
      }
      if (candles.length === 0) return { ok: false, status: 'unavailable', reason: 'no candles returned' }
      candles.sort((a, b) => a.t - b.t)
      return { ok: true, data: candles, dataTimestamp: new Date(candles[candles.length - 1].t * 1000).toISOString(), dropped }
    },
  })

  function topHolders(mint: string) {
    return call<HoldersData>({
      id: 'cg.holders',
      endpoint: `${O}/tokens/{mint}/top_holders`,
      path: `${O}/tokens/${enc(mint)}/top_holders`,
      query: { holders: '40' },
      ttlMs: TTL.medium,
      parse: (json) => {
        const env = z
          .object({ data: z.object({ attributes: z.object({ last_updated_at: strOrNull, holders: z.array(z.unknown()) }) }) })
          .safeParse(json)
        if (!env.success) return { ok: false, status: 'invalid', reason: 'unexpected response shape (holders)' }
        const { rows, dropped } = parseRows(holderRow, env.data.data.attributes.holders)
        if (rows.length === 0) return { ok: false, status: 'unavailable', reason: 'no holders returned' }
        const lastUpdatedAt = env.data.data.attributes.last_updated_at
        return {
          ok: true,
          data: {
            lastUpdatedAt,
            holders: rows.map((h, i) => ({ rank: h.rank ?? i + 1, address: h.address ?? 'unknown', label: h.label, pct: h.percentage, valueUsd: h.value })),
          },
          dataTimestamp: lastUpdatedAt,
          dropped,
        }
      },
    })
  }

  function holdersChart(mint: string) {
    return call<HolderPoint[]>({
      id: 'cg.holders_chart',
      endpoint: `${O}/tokens/{mint}/holders_chart`,
      path: `${O}/tokens/${enc(mint)}/holders_chart`,
      query: { days: '7' },
      ttlMs: TTL.long,
      parse: (json) => {
        const env = z.object({ data: z.object({ attributes: z.object({ token_holders_list: z.array(z.unknown()) }) }) }).safeParse(json)
        if (!env.success) return { ok: false, status: 'invalid', reason: 'unexpected response shape (token_holders_list)' }
        const points: HolderPoint[] = []
        let dropped = 0
        for (const row of env.data.data.attributes.token_holders_list) {
          const r = z.tuple([z.string(), numeric]).safeParse(row)
          const ms = r.success ? Date.parse(r.data[0]) : NaN
          if (r.success && Number.isFinite(ms)) points.push([ms, r.data[1]])
          else dropped++
        }
        if (points.length === 0) return { ok: false, status: 'unavailable', reason: 'no holder history returned' }
        points.sort((a, b) => a[0] - b[0])
        return { ok: true, data: points, dataTimestamp: new Date(points[points.length - 1][0]).toISOString(), dropped }
      },
    })
  }

  function coin(coinId: string) {
    return call<CoinData>({
      id: 'cg.coin',
      endpoint: '/coins/{coingecko_coin_id}',
      path: `/coins/${enc(coinId)}`,
      query: { localization: 'false', tickers: 'false', community_data: 'false', developer_data: 'false', sparkline: 'false' },
      ttlMs: TTL.short,
      parse: (json) => {
        const r = coinSchema.safeParse(json)
        if (!r.success) return { ok: false, status: 'invalid', reason: `unexpected response shape (${issuePath(r.error)})` }
        const m = r.data.market_data
        return {
          ok: true,
          data: {
            id: r.data.id ?? coinId,
            priceUsd: m.current_price?.usd ?? null,
            marketCapUsd: m.market_cap?.usd ?? null,
            volume24hUsd: m.total_volume?.usd ?? null,
            fdvUsd: m.fully_diluted_valuation?.usd ?? null,
            circulatingSupply: m.circulating_supply,
            lastUpdated: r.data.last_updated,
          },
          dataTimestamp: r.data.last_updated,
        }
      },
    })
  }

  function coinTickers(coinId: string) {
    return call<Ticker[]>({
      id: 'cg.tickers',
      endpoint: '/coins/{coingecko_coin_id}/tickers',
      path: `/coins/${enc(coinId)}/tickers`,
      query: { include_exchange_logo: 'false', depth: 'false' },
      ttlMs: TTL.short,
      parse: (json) => {
        const env = arrayOf('tickers').safeParse(json)
        if (!env.success) return { ok: false, status: 'invalid', reason: 'unexpected response shape (tickers)' }
        const { rows, dropped } = parseRows(tickerRow, env.data.tickers)
        if (rows.length === 0) return { ok: false, status: 'unavailable', reason: 'no tickers returned' }
        const data: Ticker[] = rows.map((t) => ({
          venueId: t.market.identifier,
          venueName: t.market.name ?? t.market.identifier,
          pair: `${t.base ?? '?'}/${t.target ?? '?'}`,
          priceUsd: t.converted_last.usd,
          volumeUsd: t.converted_volume?.usd ?? null,
          stale: t.is_stale === true,
          anomaly: t.is_anomaly === true,
          trust: t.trust_score,
          lastTradedAt: t.last_traded_at,
        }))
        const newest = data.map((t) => t.lastTradedAt).filter((x): x is string => !!x).sort().at(-1) ?? null
        return { ok: true, data, dataTimestamp: newest, dropped }
      },
    })
  }

  return {
    configured: Boolean(apiKey) && baseOk,
    token,
    tokenInfo,
    pools,
    poolTrades: (pool: string) => call(tradesSpec('cg.pool_trades', `${O}/pools/{pool}/trades`, `${O}/pools/${enc(pool)}/trades`)),
    tokenTrades: (mint: string) => call(tradesSpec('cg.token_trades', `${O}/tokens/{mint}/trades`, `${O}/tokens/${enc(mint)}/trades`)),
    poolOhlcv: (pool: string) => call(ohlcvSpec('cg.pool_ohlcv', `${O}/pools/{pool}/ohlcv/hour`, `${O}/pools/${enc(pool)}/ohlcv/hour`)),
    tokenOhlcv: (mint: string) => call(ohlcvSpec('cg.token_ohlcv', `${O}/tokens/{mint}/ohlcv/hour`, `${O}/tokens/${enc(mint)}/ohlcv/hour`)),
    topHolders,
    holdersChart,
    coin,
    coinTickers,
  }
}

export type CoinGeckoClient = ReturnType<typeof createCoinGeckoClient>

let shared: CoinGeckoClient | null = null
/** Process-wide client so the cache, in-flight de-duplication and concurrency cap are shared across requests. */
export function getCoinGeckoClient(): CoinGeckoClient {
  return (shared ??= createCoinGeckoClient())
}
