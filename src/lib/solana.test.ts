import { describe, expect, it, vi } from 'vitest'
import { createSolanaClient, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from './solana'

// Synthetic JSON-RPC responses shaped like Solana's documented getAccountInfo / getSignaturesForAddress results.
const MINT = 'Dfh5DzRgSvvCFDoYc2ciTkMrbDfRKybA4SoFbPmApump'
const rpc = (result: unknown) => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result }), { status: 200 })
const account = (owner: string, info: Record<string, unknown>, type = 'mint') => rpc({ context: { slot: 777 }, value: { owner, data: { program: 'spl-token', parsed: { type, info } } } })
const client = (f: unknown, over: Record<string, unknown> = {}) => createSolanaClient({ rpcUrl: 'https://rpc.test.example', fetchImpl: f as typeof fetch, sleep: async () => {}, ...over })

describe('getMintInfo', () => {
  it('reads supply, decimals and revoked authorities from a classic token mint', async () => {
    const f = vi.fn(async () => account(TOKEN_PROGRAM_ID, { decimals: 6, supply: '1000000000', isInitialized: true, mintAuthority: null, freezeAuthority: null }))
    const r = await client(f).getMintInfo(MINT)
    expect(r.status).toBe('ok')
    expect(r.data).toMatchObject({ program: 'spl-token', decimals: 6, supplyRaw: '1000000000', mintAuthority: null, freezeAuthority: null, extensions: [], slot: 777 })
    const body = JSON.parse((f.mock.calls[0] as unknown as [string, RequestInit])[1].body as string)
    expect(body.method).toBe('getAccountInfo')
    expect(body.params[0]).toBe(MINT)
  })
  it('reads active authorities and Token-2022 extensions', async () => {
    const f = async () => account(TOKEN_2022_PROGRAM_ID, { decimals: 9, supply: '5', mintAuthority: 'MintAuth', freezeAuthority: 'FreezeAuth', extensions: [{ extension: 'transferFeeConfig', state: { newerTransferFee: { transferFeeBasisPoints: 250 } } }, { extension: 'defaultAccountState', state: { accountState: 'frozen' } }, { extension: 'permanentDelegate', state: {} }] })
    const r = await client(f).getMintInfo(MINT)
    expect(r.data).toMatchObject({ program: 'spl-token-2022', mintAuthority: 'MintAuth', freezeAuthority: 'FreezeAuth', transferFeeBps: 250, defaultAccountFrozen: true })
    expect(r.data!.extensions).toEqual(['transferFeeConfig', 'defaultAccountState', 'permanentDelegate'])
  })
  it('distinguishes a missing account from a non-mint account', async () => {
    expect((await client(async () => rpc({ context: { slot: 1 }, value: null })).getMintInfo(MINT)).status).toBe('not_found')
    expect((await client(async () => account('11111111111111111111111111111111', { decimals: 0, supply: '0' })).getMintInfo(MINT)).status).toBe('not_a_mint')
    expect((await client(async () => account(TOKEN_PROGRAM_ID, { decimals: 0, supply: '0' }, 'account')).getMintInfo(MINT)).status).toBe('not_a_mint')
  })
  it('reports invalid only when the RPC envelope itself is malformed', async () => {
    expect((await client(async () => rpc({ unexpected: true })).getMintInfo(MINT)).status).toBe('invalid')
  })
  it('retries HTTP 429 then reports rate_limited without throwing', async () => {
    const f = vi.fn(async () => new Response('', { status: 429 }))
    const r = await client(f).getMintInfo(MINT)
    expect(f).toHaveBeenCalledTimes(3)
    expect(r.status).toBe('rate_limited')
  })
  it('maps JSON-RPC level errors (e.g. blocked method) to unavailable', async () => {
    const f = async () => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32601, message: 'Method not found' } }), { status: 200 })
    const r = await client(f).getMintInfo(MINT)
    expect(r.status).toBe('unavailable')
    expect(r.reason).toContain('-32601')
  })
  it('rejects a non-https RPC URL', async () => {
    const f = vi.fn()
    const r = await createSolanaClient({ rpcUrl: 'http://insecure.example', fetchImpl: f as unknown as typeof fetch }).getMintInfo(MINT)
    expect(f).not.toHaveBeenCalled()
    expect(r.status).toBe('unavailable')
  })
})

describe('non-mint accounts are never reported as mints', () => {
  const walletLike = () => rpc({ context: { slot: 5 }, value: { owner: '11111111111111111111111111111111', lamports: 1, executable: false, data: ['', 'base64'] } })
  it('a plain wallet (system-owned, unparsed data) is "not a recognized token mint"', async () => {
    const r = await client(async () => walletLike()).getMintInfo(MINT)
    expect(r.status).toBe('not_a_mint')
    expect(r.data).toBeNull()
    expect(r.reason).toMatch(/not a recognized token mint/)
    expect(r.reason).not.toMatch(/unexpected account data shape/)
  })
  it('a token-program account with unparsed data is not a recognized mint', async () => {
    const r = await client(async () => rpc({ context: { slot: 5 }, value: { owner: TOKEN_PROGRAM_ID, data: ['AAAA', 'base64'] } })).getMintInfo(MINT)
    expect(r.status).toBe('not_a_mint')
    expect(r.reason).toMatch(/not a recognized token mint/)
  })
  it('a token-program mint missing required fields is not a recognized mint', async () => {
    const r = await client(async () => account(TOKEN_PROGRAM_ID, { decimals: 6 })).getMintInfo(MINT)
    expect(r.status).toBe('not_a_mint')
    expect(r.data).toBeNull()
  })
  it('a Token-2022 token account (type "account") is not a mint', async () => {
    const r = await client(async () => account(TOKEN_2022_PROGRAM_ID, { decimals: 0, supply: '0' }, 'account')).getMintInfo(MINT)
    expect(r.status).toBe('not_a_mint')
  })
  it('an uninitialized mint is not a recognized mint', async () => {
    const r = await client(async () => account(TOKEN_PROGRAM_ID, { decimals: 6, supply: '0', isInitialized: false })).getMintInfo(MINT)
    expect(r.status).toBe('not_a_mint')
  })
})

describe('getRecentSignatures', () => {
  it('summarizes count, newest/oldest time and failures', async () => {
    const f = async () => rpc([{ blockTime: 1_700_000_100, err: null }, { blockTime: 1_700_000_000, err: { InstructionError: [0, 'x'] } }, { blockTime: null, err: null }])
    const r = await client(f).getRecentSignatures(MINT)
    expect(r.data).toEqual({ count: 3, newestBlockTime: 1_700_000_100, oldestBlockTime: 1_700_000_000, failedCount: 1 })
    expect(r.source.dataTimestamp).toBe(new Date(1_700_000_100 * 1000).toISOString())
  })
  it('handles an empty result', async () => {
    const r = await client(async () => rpc([])).getRecentSignatures(MINT)
    expect(r.data).toEqual({ count: 0, newestBlockTime: null, oldestBlockTime: null, failedCount: 0 })
  })
})
