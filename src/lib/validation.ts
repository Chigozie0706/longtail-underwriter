/**
 * Input validation for Solana token mint addresses.
 *
 * This is a *plausibility* check only (base58 alphabet + decodes to exactly 32 bytes).
 * It cannot tell whether the address is actually a token mint; the on-chain lookup
 * (Phase 2) is what verifies that, and reports "unsupported" if it is not.
 */

const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
const BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/
const MAX_INPUT_LENGTH = 300

function base58ByteLength(value: string): number | null {
  let n = 0n
  for (const ch of value) {
    const idx = BASE58_ALPHABET.indexOf(ch)
    if (idx < 0) return null
    n = n * 58n + BigInt(idx)
  }
  let leadingZeros = 0
  while (leadingZeros < value.length && value[leadingZeros] === '1') leadingZeros++
  let bytes = 0
  while (n > 0n) {
    bytes++
    n >>= 8n
  }
  return leadingZeros + bytes
}

export function isPlausibleSolanaMint(value: string): boolean {
  return BASE58_RE.test(value) && base58ByteLength(value) === 32
}

/**
 * Token-page URL shapes we can safely read a mint from. Pool/pair URLs
 * (e.g. DexScreener, GeckoTerminal pools) are deliberately NOT supported:
 * a pool address is not a mint and would be misread as one.
 */
const TOKEN_URL_PATTERNS: Record<string, string> = {
  'solscan.io': 'token',
  'birdeye.so': 'token',
  'explorer.solana.com': 'address',
  'solana.fm': 'address',
  'pump.fun': 'coin',
}

export type MintParseResult =
  | { ok: true; mint: string; source: 'address' | 'url' }
  | { ok: false; reason: 'empty' | 'too_long' | 'invalid_address' | 'unsupported_url'; message: string }

const fail = (reason: Extract<MintParseResult, { ok: false }>['reason'], message: string): MintParseResult => ({
  ok: false,
  reason,
  message,
})

export function parseMintInput(input: string): MintParseResult {
  const value = (input ?? '').trim()
  if (!value) return fail('empty', 'Enter a Solana token mint address.')
  if (value.length > MAX_INPUT_LENGTH) return fail('too_long', 'That input is too long to be a mint address or token link.')

  if (isPlausibleSolanaMint(value)) return { ok: true, mint: value, source: 'address' }

  const looksLikeUrl = /^https?:\/\//i.test(value) || value.includes('/')
  if (!looksLikeUrl) {
    return fail('invalid_address', 'That doesn’t look like a Solana mint address. Mint addresses are 32–44 base58 characters.')
  }

  const unsupported = fail(
    'unsupported_url',
    'That link isn’t supported. Paste the token’s mint address, or a token link from Solscan, Birdeye, Solana Explorer, SolanaFM or pump.fun.',
  )

  let url: URL
  try {
    url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`)
  } catch {
    return unsupported
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return unsupported

  const host = url.hostname.toLowerCase().replace(/^www\./, '')
  const keyword = TOKEN_URL_PATTERNS[host]
  if (!keyword) return unsupported

  const segments = url.pathname.split('/').filter(Boolean)
  const idx = segments.indexOf(keyword)
  const candidate = idx >= 0 ? segments[idx + 1] : undefined
  if (candidate && isPlausibleSolanaMint(candidate)) return { ok: true, mint: candidate, source: 'url' }

  return unsupported
}
