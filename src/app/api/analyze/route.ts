import { NextResponse } from 'next/server'
import { z } from 'zod'
import { analyzeToken } from '@/lib/analyze'
import { getCoinGeckoClient } from '@/lib/coingecko'
import { rateLimit } from '@/lib/rate-limit'
import { isPlausibleSolanaMint } from '@/lib/validation'
import type { AnalysisErrorCode, AnalysisResponse } from '@/types/risk'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

const bodySchema = z.object({ mint: z.string().trim().min(1).max(64) })
const MAX_BODY_BYTES = 2_048
const LIMIT = { requests: 8, windowMs: 60_000 }
const RESULT_TTL_MS = 60_000
const resultCache = new Map<string, { expires: number; value: AnalysisResponse }>()

function error(code: AnalysisErrorCode, message: string, status: number, extra: { retryAfterSec?: number } = {}) {
  const headers: Record<string, string> = { 'Cache-Control': 'no-store' }
  if (extra.retryAfterSec) headers['Retry-After'] = String(extra.retryAfterSec)
  return NextResponse.json<AnalysisResponse>({ ok: false, error: { code, message, ...extra } }, { status, headers })
}

/** The browser calls only this route. CoinGecko and Solana RPC are called here, on the server, with server-side secrets. */
export async function POST(request: Request) {
  const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown'
  const rl = rateLimit(`analyze:${ip}`, LIMIT.requests, LIMIT.windowMs)
  if (!rl.allowed) return error('rate_limited', 'Too many analyses in a short time. Please wait a moment and try again.', 429, { retryAfterSec: rl.retryAfterSec })

  let raw: string
  try {
    raw = await request.text()
  } catch {
    return error('bad_request', 'The request body could not be read.', 400)
  }
  if (raw.length > MAX_BODY_BYTES) return error('bad_request', 'The request body is too large.', 413)

  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch {
    return error('bad_request', 'The request body must be JSON like {"mint": "<address>"}.', 400)
  }
  const body = bodySchema.safeParse(json)
  if (!body.success) return error('bad_request', 'The request body must be JSON like {"mint": "<address>"}.', 400)

  const mint = body.data.mint
  if (!isPlausibleSolanaMint(mint)) return error('invalid_mint', 'That is not a valid Solana mint address. Mint addresses are 32–44 base58 characters.', 400)

  if (!getCoinGeckoClient().configured) {
    return error('not_configured', 'This deployment is missing its CoinGecko configuration, so market data cannot be fetched.', 503)
  }

  const hit = resultCache.get(mint)
  if (hit && hit.expires > Date.now()) return NextResponse.json(hit.value, { headers: { 'Cache-Control': 'no-store' } })

  try {
    const result = await analyzeToken(mint)
    if (!result.ok) {
      const status = result.error.code === 'mint_not_found' ? 404 : result.error.code === 'not_a_token_mint' ? 422 : 400
      return error(result.error.code, result.error.message, status)
    }
    if (resultCache.size > 200) resultCache.delete(resultCache.keys().next().value as string)
    resultCache.set(mint, { expires: Date.now() + RESULT_TTL_MS, value: result })
    return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } })
  } catch {
    // Never leak internals or upstream details.
    return error('internal_error', 'The analysis failed unexpectedly. Please try again.', 500)
  }
}

export function GET() {
  return error('bad_request', 'Use POST /api/analyze with a JSON body {"mint": "<address>"}.', 405)
}
