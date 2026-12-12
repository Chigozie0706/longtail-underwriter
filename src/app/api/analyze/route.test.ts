import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ configured: true, analyze: vi.fn() }))
vi.mock('@/lib/coingecko', () => ({ getCoinGeckoClient: () => ({ configured: state.configured }) }))
vi.mock('@/lib/analyze', () => ({ analyzeToken: state.analyze }))

import { GET, POST } from './route'
import { __resetRateLimitForTests } from '@/lib/rate-limit'

// Full, valid mint-length addresses used only as inputs.
const M1 = 'Dfh5DzRgSvvCFDoYc2ciTkMrbDfRKybA4SoFbPmApump'
const M2 = 'So11111111111111111111111111111111111111112'
const M3 = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
const M4 = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'

let n = 0
const post = (body: unknown, ip = `10.0.0.${++n}`, raw?: string) =>
  POST(new Request('http://localhost/api/analyze', { method: 'POST', headers: { 'x-forwarded-for': ip, 'content-type': 'application/json' }, body: raw ?? JSON.stringify(body) }))

beforeEach(() => {
  __resetRateLimitForTests()
  state.configured = true
  state.analyze.mockReset()
})

describe('POST /api/analyze input handling', () => {
  it('rejects malformed JSON and wrong shapes with 400', async () => {
    expect((await post(null, undefined, '{not json')).status).toBe(400)
    expect((await post({})).status).toBe(400)
    expect((await post({ mint: 42 })).status).toBe(400)
    expect(state.analyze).not.toHaveBeenCalled()
  })
  it('rejects implausible mints before any upstream call', async () => {
    const res = await post({ mint: 'hello' })
    expect(res.status).toBe(400)
    expect((await res.json()).error.code).toBe('invalid_mint')
    expect(state.analyze).not.toHaveBeenCalled()
  })
  it('rejects oversized bodies', async () => {
    expect((await post({ mint: 'a'.repeat(5_000) })).status).toBe(413)
  })
  it('rejects GET', async () => {
    expect(GET().status).toBe(405)
  })
})

describe('POST /api/analyze behavior', () => {
  it('returns 503 with a safe message when CoinGecko is not configured', async () => {
    state.configured = false
    const res = await post({ mint: M1 })
    expect(res.status).toBe(503)
    const j = await res.json()
    expect(j.error.code).toBe('not_configured')
    expect(JSON.stringify(j)).not.toMatch(/api[_ -]?key|x-cg/i)
    expect(state.analyze).not.toHaveBeenCalled()
  })
  it('returns the analysis with no-store caching', async () => {
    state.analyze.mockResolvedValue({ ok: true, mint: M2, marker: 'analysis' })
    const res = await post({ mint: M2 })
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect((await res.json()).marker).toBe('analysis')
    expect(state.analyze).toHaveBeenCalledWith(M2)
  })
  it('maps domain errors to HTTP statuses', async () => {
    state.analyze.mockResolvedValueOnce({ ok: false, error: { code: 'mint_not_found', message: 'nope' } })
    expect((await post({ mint: M3 })).status).toBe(404)
    state.analyze.mockResolvedValueOnce({ ok: false, error: { code: 'not_a_token_mint', message: 'nope' } })
    expect((await post({ mint: M4 })).status).toBe(422)
  })
  it('hides internals when the analysis throws', async () => {
    state.analyze.mockRejectedValue(new Error('boom: secret upstream detail'))
    const res = await post({ mint: 'ComputeBudget111111111111111111111111111111' })
    expect(res.status).toBe(500)
    expect(JSON.stringify(await res.json())).not.toMatch(/secret upstream detail|boom/)
  })
  it('caches a successful result briefly per mint', async () => {
    state.analyze.mockResolvedValue({ ok: true, mint: 'cached', marker: 'x' })
    const mint = 'Vote111111111111111111111111111111111111111'
    await post({ mint }); await post({ mint })
    expect(state.analyze).toHaveBeenCalledTimes(1)
  })
  it('rate limits a client after 8 requests per minute and sets Retry-After', async () => {
    state.analyze.mockResolvedValue({ ok: true, mint: 'x' })
    const ip = '203.0.113.9'
    const mint = 'Stake11111111111111111111111111111111111111'
    for (let i = 0; i < 8; i++) expect((await post({ mint }, ip)).status).toBe(200)
    const res = await post({ mint }, ip)
    expect(res.status).toBe(429)
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0)
    expect((await res.json()).error.code).toBe('rate_limited')
    expect((await post({ mint }, '203.0.113.10')).status).toBe(200) // other clients unaffected
  })
})
