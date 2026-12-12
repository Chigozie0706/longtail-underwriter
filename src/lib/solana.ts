import 'server-only'
import { z } from 'zod'
import type { MintInfo, SignatureSummary, SourceRef } from '@/types/market'

/**
 * Server-only Solana JSON-RPC client (public RPC by default).
 *
 * Reads token supply, decimals, mint/freeze authority, token program (+ Token-2022 extensions) from the mint
 * account, and a short window of recent signatures. Calls never throw; each returns a SolResult.
 */

export type SolStatus = 'ok' | 'not_found' | 'not_a_mint' | 'rate_limited' | 'unavailable' | 'invalid'

export interface SolResult<T> {
  status: SolStatus
  data: T | null
  reason: string
  source: SourceRef
  ms: number
}

export interface SolanaClientOptions {
  rpcUrl?: string
  fetchImpl?: typeof fetch
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  timeoutMs?: number
  maxRetries?: number
}

export const TOKEN_PROGRAM_ID = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
export const TOKEN_2022_PROGRAM_ID = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'
const DEFAULT_RPC_URL = 'https://api.mainnet-beta.solana.com'

const rpcEnvelope = z.object({
  result: z.unknown().optional(),
  error: z.object({ code: z.number().optional(), message: z.string().optional() }).optional(),
})

/** First pass: just enough to learn who owns the account. Wallets, programs and token accounts all fit this. */
const accountEnvelope = z.object({
  context: z.object({ slot: z.number() }),
  value: z.object({ owner: z.string(), data: z.unknown() }).nullable(),
})

/** Second pass: the jsonParsed shape of a token-program mint account. */
const mintData = z.object({
  program: z.string(),
  parsed: z.object({
    type: z.string(),
    info: z.object({
      decimals: z.number(),
      supply: z.string(),
      isInitialized: z.boolean().optional(),
      mintAuthority: z.string().nullish(),
      freezeAuthority: z.string().nullish(),
      extensions: z.array(z.object({ extension: z.string(), state: z.unknown().optional() })).optional(),
    }),
  }),
})

const signatureRow = z.object({ blockTime: z.number().nullish(), err: z.unknown().optional() })

export function createSolanaClient(opts: SolanaClientOptions = {}) {
  const rpcUrl = opts.rpcUrl ?? process.env.SOLANA_RPC_URL ?? DEFAULT_RPC_URL
  const fetchImpl = opts.fetchImpl ?? fetch
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const now = opts.now ?? Date.now
  const timeoutMs = opts.timeoutMs ?? 8_000
  const maxRetries = opts.maxRetries ?? 2

  let urlOk = false
  try {
    urlOk = new URL(rpcUrl).protocol === 'https:' || new URL(rpcUrl).hostname === 'localhost' || new URL(rpcUrl).hostname === '127.0.0.1'
  } catch {
    urlOk = false
  }

  const src = (id: string, endpoint: string, dataTimestamp: string | null = null): SourceRef => ({
    id,
    provider: 'Solana RPC',
    endpoint,
    fetchedAt: new Date(now()).toISOString(),
    dataTimestamp,
  })

  /** One JSON-RPC call with timeout and retry/backoff. Returns the validated `result` or a classified failure. */
  async function rpc(method: string, params: unknown[]): Promise<{ ok: true; result: unknown } | { ok: false; status: SolStatus; reason: string }> {
    if (!urlOk) return { ok: false, status: 'unavailable', reason: 'Solana RPC URL is misconfigured' }
    for (let tryNo = 0; ; tryNo++) {
      const retryable = tryNo < maxRetries
      try {
        const res = await fetchImpl(rpcUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
          signal: AbortSignal.timeout(timeoutMs),
          redirect: 'error',
        })
        if (res.status === 429 || res.status >= 500) {
          if (retryable) {
            await sleep(400 * 3 ** tryNo + Math.floor(Math.random() * 150))
            continue
          }
          return res.status === 429
            ? { ok: false, status: 'rate_limited', reason: 'rate limited by the Solana RPC (HTTP 429)' }
            : { ok: false, status: 'unavailable', reason: 'Solana RPC server error' }
        }
        if (res.status === 401 || res.status === 403) return { ok: false, status: 'unavailable', reason: 'Solana RPC refused the request (access denied)' }
        if (res.status !== 200) return { ok: false, status: 'unavailable', reason: 'unexpected HTTP status from Solana RPC' }
        let json: unknown
        try {
          json = JSON.parse(await res.text())
        } catch {
          return { ok: false, status: 'invalid', reason: 'RPC response was not valid JSON' }
        }
        const env = rpcEnvelope.safeParse(json)
        if (!env.success) return { ok: false, status: 'invalid', reason: 'unexpected JSON-RPC envelope' }
        if (env.data.error) {
          // JSON-RPC level errors (e.g. method blocked or rate limited on public nodes).
          const code = env.data.error.code
          if (code === -32429 || code === 429) return { ok: false, status: 'rate_limited', reason: 'rate limited by the Solana RPC' }
          return { ok: false, status: 'unavailable', reason: `RPC returned an error${code !== undefined ? ` (code ${code})` : ''}` }
        }
        return { ok: true, result: env.data.result }
      } catch (err) {
        const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')
        if (retryable && !timedOut) {
          await sleep(400 * 3 ** tryNo + Math.floor(Math.random() * 150))
          continue
        }
        return { ok: false, status: 'unavailable', reason: timedOut ? `timed out after ${Math.round(timeoutMs / 1000)}s` : 'network error' }
      }
    }
  }

  async function getMintInfo(mint: string): Promise<SolResult<MintInfo>> {
    const started = now()
    const endpoint = 'getAccountInfo(mint, jsonParsed)'
    const fail = (status: SolStatus, reason: string): SolResult<MintInfo> => ({ status, data: null, reason, source: src('sol.mint', endpoint), ms: now() - started })

    const r = await rpc('getAccountInfo', [mint, { encoding: 'jsonParsed', commitment: 'confirmed' }])
    if (!r.ok) return fail(r.status, r.reason)
    const envelope = accountEnvelope.safeParse(r.result)
    if (!envelope.success) return fail('invalid', 'unexpected response shape from the Solana RPC')
    const { context, value } = envelope.data
    if (value === null) return fail('not_found', 'no account exists at this address on Solana mainnet')
    if (value.owner !== TOKEN_PROGRAM_ID && value.owner !== TOKEN_2022_PROGRAM_ID) return fail('not_a_mint', 'not a recognized token mint: the account is not owned by a token program')
    // Owned by a token program but not a readable mint (e.g. a token account, multisig or unparsed data): never treat it as a mint.
    const parsed = mintData.safeParse(value.data)
    if (!parsed.success || parsed.data.parsed.type !== 'mint') return fail('not_a_mint', 'not a recognized token mint: the account is owned by a token program but is not a readable mint')

    const info = parsed.data.parsed.info
    if (info.isInitialized === false) return fail('not_a_mint', 'not a recognized token mint: the mint account is not initialized')

    const extensions = info.extensions ?? []
    const fee = extensions.find((e) => e.extension === 'transferFeeConfig')?.state as { newerTransferFee?: { transferFeeBasisPoints?: unknown } } | undefined
    const bps = fee?.newerTransferFee?.transferFeeBasisPoints
    const defaultState = extensions.find((e) => e.extension === 'defaultAccountState')?.state as { accountState?: unknown } | undefined

    const data: MintInfo = {
      program: value.owner === TOKEN_2022_PROGRAM_ID ? 'spl-token-2022' : 'spl-token',
      decimals: info.decimals,
      supplyRaw: info.supply,
      mintAuthority: info.mintAuthority ?? null,
      freezeAuthority: info.freezeAuthority ?? null,
      extensions: extensions.map((e) => e.extension),
      transferFeeBps: typeof bps === 'number' ? bps : null,
      defaultAccountFrozen: defaultState?.accountState === 'frozen',
      slot: context.slot,
    }
    return { status: 'ok', data, reason: 'valid data returned', source: src('sol.mint', endpoint), ms: now() - started }
  }

  /** Recent signatures that reference the mint account. Informational only (see risk-engine). */
  async function getRecentSignatures(mint: string, limit = 25): Promise<SolResult<SignatureSummary>> {
    const started = now()
    const endpoint = 'getSignaturesForAddress(mint)'
    const fail = (status: SolStatus, reason: string): SolResult<SignatureSummary> => ({ status, data: null, reason, source: src('sol.signatures', endpoint), ms: now() - started })

    const r = await rpc('getSignaturesForAddress', [mint, { limit, commitment: 'confirmed' }])
    if (!r.ok) return fail(r.status, r.reason)
    const arr = z.array(z.unknown()).safeParse(r.result)
    if (!arr.success) return fail('invalid', 'unexpected signatures shape')
    const rows = arr.data.flatMap((x) => {
      const p = signatureRow.safeParse(x)
      return p.success ? [p.data] : []
    })
    const times = rows.map((x) => x.blockTime).filter((t): t is number => typeof t === 'number')
    const data: SignatureSummary = {
      count: rows.length,
      newestBlockTime: times.length ? Math.max(...times) : null,
      oldestBlockTime: times.length ? Math.min(...times) : null,
      failedCount: rows.filter((x) => x.err !== null && x.err !== undefined).length,
    }
    const asOf = data.newestBlockTime ? new Date(data.newestBlockTime * 1000).toISOString() : null
    return { status: 'ok', data, reason: 'valid data returned', source: src('sol.signatures', endpoint, asOf), ms: now() - started }
  }

  return { getMintInfo, getRecentSignatures }
}

export type SolanaClient = ReturnType<typeof createSolanaClient>

let shared: SolanaClient | null = null
export function getSolanaClient(): SolanaClient {
  return (shared ??= createSolanaClient())
}
