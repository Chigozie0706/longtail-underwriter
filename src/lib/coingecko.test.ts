import { describe, expect, it, vi } from 'vitest'
import { createCoinGeckoClient } from './coingecko'

// All response bodies below are SYNTHETIC test data shaped like CoinGecko's documented responses.
const KEY = 'TESTKEY_not_a_real_key_123'
const MINT = 'Dfh5DzRgSvvCFDoYc2ciTkMrbDfRKybA4SoFbPmApump'
const BASE = 'https://pro-api.coingecko.com/api/v3'
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers })
const tokenBody = { data: { attributes: { name: 'Test', symbol: 'TST', decimals: 6, coingecko_coin_id: 'test-coin', price_usd: '0.5', market_cap_usd: null, fdv_usd: '1000', total_reserve_in_usd: '300.5', volume_usd: { h24: '50' } } } }
const poolRow = (address: string, extra: Record<string, unknown> = {}) => ({ attributes: { address, name: 'A / B', reserve_in_usd: '100', volume_usd: { h24: '10' }, ...extra }, relationships: { dex: { data: { id: 'raydium' } } } })
const make = (fetchImpl: typeof fetch, over: Record<string, unknown> = {}) => createCoinGeckoClient({ apiKey: KEY, baseUrl: BASE, fetchImpl, sleep: async () => {}, ...over })

describe('request safety', () => {
  it('sends the key only as the x-cg-pro-api-key header to the Pro host, and never returns it', async () => {
    const f = vi.fn(async () => json(tokenBody))
    const r = await make(f as unknown as typeof fetch).token(MINT)
    const [url, init] = f.mock.calls[0] as unknown as [URL, RequestInit]
    expect(url.host).toBe('pro-api.coingecko.com')
    expect(url.toString()).not.toContain(KEY)
    expect((init.headers as Record<string, string>)['x-cg-pro-api-key']).toBe(KEY)
    expect(init.redirect).toBe('error')
    expect(JSON.stringify(r)).not.toContain(KEY)
    expect(r.status).toBe('ok')
  })
  it('makes no request without a key', async () => {
    const f = vi.fn()
    const r = await createCoinGeckoClient({ apiKey: '', baseUrl: BASE, fetchImpl: f as unknown as typeof fetch }).token(MINT)
    expect(f).not.toHaveBeenCalled()
    expect(r.status).toBe('unavailable')
    expect(r.reason).toMatch(/not configured/)
  })
  it('refuses to send the key to a non-CoinGecko host', async () => {
    const f = vi.fn()
    const c = createCoinGeckoClient({ apiKey: KEY, baseUrl: 'https://evil.example/api/v3', fetchImpl: f as unknown as typeof fetch })
    expect(c.configured).toBe(false)
    expect((await c.token(MINT)).status).toBe('unavailable')
    expect(f).not.toHaveBeenCalled()
  })
})

describe('validation and normalization', () => {
  it('normalizes numeric strings and nullable fields', async () => {
    const r = await make((async () => json(tokenBody)) as unknown as typeof fetch).token(MINT)
    expect(r.data).toEqual({ priceUsd: 0.5, name: 'Test', symbol: 'TST', decimals: 6, coinId: 'test-coin', marketCapUsd: null, fdvUsd: 1000, totalReserveUsd: 300.5, volume24hUsd: 50 })
  })
  it('reports an invalid response when a required field is missing or malformed', async () => {
    const bad = { data: { attributes: { price_usd: 'not-a-number' } } }
    const r = await make((async () => json(bad)) as unknown as typeof fetch).token(MINT)
    expect(r.status).toBe('invalid')
    expect(r.data).toBeNull()
    expect(r.reason).toContain('price_usd')
  })
  it('reports invalid (not a crash) for non-JSON bodies', async () => {
    const r = await make((async () => new Response('<html>oops</html>', { status: 200 })) as unknown as typeof fetch).token(MINT)
    expect(r.status).toBe('invalid')
  })
  it('drops malformed pool rows and counts them instead of discarding the response', async () => {
    const body = { data: [poolRow('poolA'), { attributes: { name: 'no address' } }, poolRow('poolB')] }
    const r = await make((async () => json(body)) as unknown as typeof fetch).pools(MINT)
    expect(r.status).toBe('ok')
    expect(r.data!.map((p) => p.address)).toEqual(['poolA', 'poolB'])
    expect(r.dropped).toBe(1)
  })
  it('derives the token price from the base or quote side using the pool relationships', async () => {
    const body = {
      data: [
        { ...poolRow('baseSide', { base_token_price_usd: '0.5', quote_token_price_usd: '150' }), relationships: { base_token: { data: { id: `solana_${MINT}` } }, quote_token: { data: { id: 'solana_other' } } } },
        { ...poolRow('quoteSide', { base_token_price_usd: '150', quote_token_price_usd: '0.51' }), relationships: { base_token: { data: { id: 'solana_other' } }, quote_token: { data: { id: `solana_${MINT}` } } } },
        poolRow('unknownSide', { base_token_price_usd: '9', quote_token_price_usd: '8' }),
      ],
    }
    const r = await make((async () => json(body)) as unknown as typeof fetch).pools(MINT)
    expect(r.data!.map((p) => p.tokenPriceUsd)).toEqual([0.5, 0.51, null])
  })
  it('treats an empty pools list as unavailable, not as data', async () => {
    const r = await make((async () => json({ data: [] })) as unknown as typeof fetch).pools(MINT)
    expect(r.status).toBe('unavailable')
  })
  it('sorts candles ascending and exposes the newest candle time as the data timestamp', async () => {
    const body = { data: { attributes: { ohlcv_list: [[1_700_003_600, 1, 2, 0.5, 1.5, 10], [1_700_000_000, 1, 2, 0.5, 1.5, 10], ['bad']] } } }
    const r = await make((async () => json(body)) as unknown as typeof fetch).poolOhlcv('poolA')
    expect(r.data!.map((c) => c.t)).toEqual([1_700_000_000, 1_700_003_600])
    expect(r.dropped).toBe(1)
    expect(r.source.dataTimestamp).toBe(new Date(1_700_003_600 * 1000).toISOString())
  })
})

describe('retries, rate limits and failures', () => {
  it('retries a 429 and then succeeds', async () => {
    const f = vi.fn().mockResolvedValueOnce(json({}, 429, { 'retry-after': '1' })).mockResolvedValueOnce(json(tokenBody))
    const r = await make(f as unknown as typeof fetch).token(MINT)
    expect(f).toHaveBeenCalledTimes(2)
    expect(r.status).toBe('ok')
  })
  it('gives up after the retry budget and reports rate_limited', async () => {
    const f = vi.fn(async () => json({}, 429))
    const r = await make(f as unknown as typeof fetch).token(MINT)
    expect(f).toHaveBeenCalledTimes(3) // 1 try + 2 retries
    expect(r.status).toBe('rate_limited')
  })
  it('retries server errors and network failures', async () => {
    const f = vi.fn().mockRejectedValueOnce(new Error('socket hang up')).mockResolvedValueOnce(json({}, 503)).mockResolvedValueOnce(json(tokenBody))
    expect((await make(f as unknown as typeof fetch).token(MINT)).status).toBe('ok')
    expect(f).toHaveBeenCalledTimes(3)
  })
  it.each([[401, 'auth or plan'], [403, 'auth or plan'], [404, 'not found'], [400, 'bad parameters']])('does not retry HTTP %i', async (status, text) => {
    const f = vi.fn(async () => json({ error: 'x' }, status))
    const r = await make(f as unknown as typeof fetch).token(MINT)
    expect(f).toHaveBeenCalledTimes(1)
    expect(r.status).toBe('unavailable')
    expect(r.reason).toContain(text)
    expect(r.httpStatus).toBe(status)
  })
  it('does not leak raw error text or response bodies into reasons', async () => {
    const f = vi.fn(async () => json({ message: 'SECRET-BODY-DETAIL', key: KEY }, 500))
    const r = await make(f as unknown as typeof fetch, { maxRetries: 0 }).token(MINT)
    expect(JSON.stringify(r)).not.toMatch(/SECRET-BODY-DETAIL/)
    expect(JSON.stringify(r)).not.toContain(KEY)
  })
  it('reports a timeout without retrying', async () => {
    const f = vi.fn(async () => { throw Object.assign(new Error('t'), { name: 'TimeoutError' }) })
    const r = await make(f as unknown as typeof fetch).token(MINT)
    expect(f).toHaveBeenCalledTimes(1)
    expect(r.reason).toMatch(/timed out/)
  })
})

describe('caching and concurrency', () => {
  it('serves repeat calls from cache and marks them cached', async () => {
    const f = vi.fn(async () => json(tokenBody))
    const c = make(f as unknown as typeof fetch)
    const a = await c.token(MINT)
    const b = await c.token(MINT)
    expect(f).toHaveBeenCalledTimes(1)
    expect(a.cached).toBe(false)
    expect(b.cached).toBe(true)
    expect(b.source.fetchedAt).toBe(a.source.fetchedAt) // as-of time stays honest
  })
  it('expires cache entries after their TTL', async () => {
    let t = 1_000_000
    const f = vi.fn(async () => json(tokenBody))
    const c = make(f as unknown as typeof fetch, { now: () => t })
    await c.token(MINT)
    t += 61_000
    await c.token(MINT)
    expect(f).toHaveBeenCalledTimes(2)
  })
  it('caches definitive 404s briefly but never caches rate limits or server errors', async () => {
    const f404 = vi.fn(async () => json({}, 404))
    const c1 = make(f404 as unknown as typeof fetch)
    await c1.token(MINT); await c1.token(MINT)
    expect(f404).toHaveBeenCalledTimes(1)
    const f429 = vi.fn(async () => json({}, 429))
    const c2 = make(f429 as unknown as typeof fetch, { maxRetries: 0 })
    await c2.token(MINT); await c2.token(MINT)
    expect(f429).toHaveBeenCalledTimes(2)
  })
  it('de-duplicates identical in-flight requests', async () => {
    const f = vi.fn(async () => { await new Promise((r) => setTimeout(r, 10)); return json(tokenBody) })
    const c = make(f as unknown as typeof fetch)
    await Promise.all([c.token(MINT), c.token(MINT), c.token(MINT)])
    expect(f).toHaveBeenCalledTimes(1)
  })
  it('caps concurrent upstream requests', async () => {
    let active = 0, peak = 0
    const f = vi.fn(async () => {
      active++; peak = Math.max(peak, active)
      await new Promise((r) => setTimeout(r, 15))
      active--
      return json({ data: { attributes: { ohlcv_list: [[1, 1, 2, 1, 1, 1]] } } })
    })
    const c = make(f as unknown as typeof fetch, { maxConcurrency: 2 })
    await Promise.all(Array.from({ length: 8 }, (_, i) => c.poolOhlcv(`pool${i}`)))
    expect(f).toHaveBeenCalledTimes(8)
    expect(peak).toBeLessThanOrEqual(2)
  })
})

describe('fields not confirmed by the endpoint check are optional', () => {
  it('keeps holder rows that lack rank, address, label or value', async () => {
    const body = { data: { attributes: { last_updated_at: '2026-12-10T00:00:00Z', holders: [{ percentage: '12.5' }, { percentage: 3, rank: 2, address: 'AddrTwo' }, { rank: 3 }] } } }
    const r = await make((async () => json(body)) as unknown as typeof fetch).topHolders(MINT)
    expect(r.status).toBe('ok')
    expect(r.data!.holders).toEqual([
      { rank: 1, address: 'unknown', label: null, pct: 12.5, valueUsd: null },
      { rank: 2, address: 'AddrTwo', label: null, pct: 3, valueUsd: null },
    ])
    expect(r.dropped).toBe(1) // the row without a percentage is the only one dropped
    expect(r.source.dataTimestamp).toBe('2026-12-10T00:00:00Z')
  })
  it('accepts a coin response without an id and falls back to the requested id', async () => {
    const body = { market_data: { current_price: { usd: 0.5 }, market_cap: { usd: 1000 }, total_volume: { usd: 10 }, fully_diluted_valuation: { usd: 2000 }, circulating_supply: 5 } }
    const r = await make((async () => json(body)) as unknown as typeof fetch).coin('test-coin')
    expect(r.status).toBe('ok')
    expect(r.data!.id).toBe('test-coin')
    expect(r.data!.marketCapUsd).toBe(1000)
  })
})
