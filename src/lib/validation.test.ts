import { describe, expect, it } from 'vitest'
import { isPlausibleSolanaMint, parseMintInput } from './validation'

const MINT = 'Dfh5DzRgSvvCFDoYc2ciTkMrbDfRKybA4SoFbPmApump'
const WSOL = 'So11111111111111111111111111111111111111112'

describe('isPlausibleSolanaMint', () => {
  it('accepts real 32-byte base58 addresses', () => {
    expect(isPlausibleSolanaMint(MINT)).toBe(true)
    expect(isPlausibleSolanaMint(WSOL)).toBe(true)
  })
  it('rejects wrong alphabet, wrong length, and wrong byte length', () => {
    expect(isPlausibleSolanaMint('0OIl' + MINT.slice(4))).toBe(false) // 0, O, I, l not in base58
    expect(isPlausibleSolanaMint(MINT.slice(0, 20))).toBe(false)
    expect(isPlausibleSolanaMint(MINT + 'AA')).toBe(false) // 45 chars: over the length limit
    expect(isPlausibleSolanaMint('z'.repeat(44))).toBe(false) // 44 chars but decodes to more than 32 bytes
    expect(isPlausibleSolanaMint('')).toBe(false)
  })
})

describe('parseMintInput', () => {
  it('parses a bare address and trims whitespace', () => {
    expect(parseMintInput(`  ${MINT}\n`)).toEqual({ ok: true, mint: MINT, source: 'address' })
  })
  it('extracts a mint from supported token URLs', () => {
    expect(parseMintInput(`https://solscan.io/token/${MINT}`)).toMatchObject({ ok: true, mint: MINT, source: 'url' })
    expect(parseMintInput(`birdeye.so/token/${MINT}?chain=solana`)).toMatchObject({ ok: true, mint: MINT })
    expect(parseMintInput(`https://www.pump.fun/coin/${MINT}`)).toMatchObject({ ok: true, mint: MINT })
  })
  it('rejects unsupported hosts and pool-style paths', () => {
    expect(parseMintInput(`https://dexscreener.com/solana/${MINT}`)).toMatchObject({ ok: false, reason: 'unsupported_url' })
    expect(parseMintInput('https://solscan.io/token/not-a-mint')).toMatchObject({ ok: false, reason: 'unsupported_url' })
    expect(parseMintInput('https://evil.example/token/' + MINT)).toMatchObject({ ok: false, reason: 'unsupported_url' })
  })
  it('reports empty, invalid and oversized input', () => {
    expect(parseMintInput('   ')).toMatchObject({ ok: false, reason: 'empty' })
    expect(parseMintInput('hello world')).toMatchObject({ ok: false, reason: 'invalid_address' })
    expect(parseMintInput('a'.repeat(400))).toMatchObject({ ok: false, reason: 'too_long' })
  })
})
