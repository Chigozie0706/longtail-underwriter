#!/usr/bin/env node
/**
 * DEV-ONLY CoinGecko connectivity check. Not imported by the app and never bundled.
 *
 *   npm run check:coingecko -- --mint <FULL_MINT_ADDRESS> [--wallet <FULL_WALLET_ADDRESS>]
 *
 * - Reads COINGECKO_API_KEY (and optionally COINGECKO_API_BASE_URL) from .env.local only.
 * - Makes ONE real request per planned endpoint, sequentially.
 * - Logs/saves only: endpoint name, HTTP status, a result category, a short fixed-vocabulary reason,
 *   latency, and counts / field-presence flags drawn from a fixed list. Never the key, request headers,
 *   response bodies, or raw error text.
 * - Writes coingecko-endpoint-check.md.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

if (process.env.NODE_ENV === 'production') {
  console.error('check-coingecko is dev-only and refuses to run with NODE_ENV=production.')
  process.exit(2)
}

// ---------- args ----------
const argv = process.argv.slice(2)
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : fallback
}
const mint = arg('mint')
const wallet = arg('wallet')
const envFile = resolve(arg('env-file', '.env.local'))
const outFile = resolve(arg('out', 'coingecko-endpoint-check.md'))
const delayMs = Number(arg('delay', '400'))

const BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/
if (!mint || !BASE58_RE.test(mint)) {
  console.error('Missing or invalid --mint. Pass the FULL Solana mint address (32-44 base58 characters).')
  process.exit(2)
}
if (wallet && !BASE58_RE.test(wallet)) {
  console.error('Invalid --wallet. Pass the FULL wallet address, or omit it to skip the wallet check.')
  process.exit(2)
}

// ---------- env (.env.local only; never copied into process.env) ----------
if (!existsSync(envFile)) {
  console.error(`Env file not found: ${envFile}\nCreate .env.local with COINGECKO_API_KEY (see .env.example).`)
  process.exit(2)
}
function readEnv(path) {
  const out = {}
  for (const raw of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq < 1) continue
    let value = line.slice(eq + 1).trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1)
    out[line.slice(0, eq).trim()] = value
  }
  return out
}
const env = readEnv(envFile)
const key = env.COINGECKO_API_KEY
if (!key || /\s/.test(key) || key === 'your-coingecko-api-key') {
  console.error('COINGECKO_API_KEY is missing, contains whitespace, or is still the placeholder in .env.local.')
  process.exit(2)
}

const DEFAULT_BASE = 'https://pro-api.coingecko.com/api/v3'
const base = (env.COINGECKO_API_BASE_URL || DEFAULT_BASE).replace(/\/+$/, '')
{
  const u = new URL(base)
  const ok = u.hostname === 'pro-api.coingecko.com' || u.hostname === 'localhost' || u.hostname === '127.0.0.1'
  if (!ok) {
    console.error('Refusing to send the API key to a host other than pro-api.coingecko.com (or localhost for tests).')
    process.exit(2)
  }
}

// ---------- helpers ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x)
const numeric = (x) => (typeof x === 'number' && Number.isFinite(x)) || (typeof x === 'string' && x.trim() !== '' && Number.isFinite(Number(x)))
const get = (o, path) => path.split('.').reduce((a, k) => (a == null ? undefined : a[k]), o)
const presentList = (o, fields) => fields.filter((f) => get(o, f) !== undefined && get(o, f) !== null)
const SAFE_ID = /^[A-Za-z0-9_.-]{1,100}$/
const enc = encodeURIComponent

const O = '/onchain/networks/solana'

/** Each spec: validate(json) -> { ok, missing: string[], details: string } ; extract(json, ctx) fills ctx. */
const specs = [
  {
    id: 'onchain_token', group: '1. On-chain token info', path: () => `${O}/tokens/${enc(mint)}`, shown: `${O}/tokens/{mint}`,
    validate(j) {
      const a = j?.data?.attributes
      const missing = numeric(a?.price_usd) ? [] : ['price_usd']
      const opt = presentList(a, ['market_cap_usd', 'fdv_usd', 'total_reserve_in_usd', 'volume_usd.h24', 'total_supply', 'decimals'])
      return { ok: missing.length === 0, missing, details: `present: ${opt.join(', ') || 'none'}` }
    },
  },
  {
    id: 'onchain_token_info', group: '1. On-chain token info / security', path: () => `${O}/tokens/${enc(mint)}/info`, shown: `${O}/tokens/{mint}/info`,
    validate(j) {
      const a = j?.data?.attributes
      const missing = typeof a?.address === 'string' ? [] : ['address']
      const probe = presentList(a, ['coingecko_coin_id', 'gt_score', 'gt_score_details', 'holders', 'mint_authority', 'freeze_authority', 'is_honeypot'])
      return { ok: missing.length === 0, missing, details: `present: ${probe.join(', ') || 'none'}` }
    },
    extract(j, ctx) {
      const id = j?.data?.attributes?.coingecko_coin_id
      if (typeof id === 'string' && SAFE_ID.test(id)) ctx.coinId = id
    },
  },
  {
    id: 'onchain_token_pools', group: '2. Token pools', path: () => `${O}/tokens/${enc(mint)}/pools`, shown: `${O}/tokens/{mint}/pools`,
    validate(j) {
      const d = j?.data
      if (!Array.isArray(d) || d.length === 0) return { ok: false, missing: ['data[] (empty or not an array)'], details: 'pools=0' }
      const a = d[0]?.attributes
      const missing = []
      if (typeof a?.address !== 'string') missing.push('address')
      if (!numeric(a?.reserve_in_usd)) missing.push('reserve_in_usd')
      if (!numeric(a?.volume_usd?.h24)) missing.push('volume_usd.h24')
      const dex = d.filter((p) => typeof p?.relationships?.dex?.data?.id === 'string').length
      const opt = presentList(a, ['transactions', 'price_change_percentage', 'pool_created_at', 'fdv_usd', 'market_cap_usd'])
      return { ok: missing.length === 0, missing, details: `pools=${d.length}; with dex id=${dex}; present: ${opt.join(', ') || 'none'}` }
    },
    extract(j, ctx) {
      const addr = j?.data?.[0]?.attributes?.address
      if (typeof addr === 'string' && BASE58_RE.test(addr)) ctx.pool = addr
    },
  },
  {
    id: 'onchain_pool_trades', group: '3. Pool trades', needs: 'pool', path: (c) => `${O}/pools/${enc(c.pool)}/trades`, shown: `${O}/pools/{pool}/trades`,
    validate(j) {
      const d = j?.data
      if (!Array.isArray(d) || d.length === 0) return { ok: false, missing: ['data[] (empty or not an array)'], details: 'trades=0' }
      const a = d[0]?.attributes
      const missing = []
      if (typeof a?.block_timestamp !== 'string') missing.push('block_timestamp')
      if (typeof a?.kind !== 'string') missing.push('kind')
      const opt = presentList(a, ['volume_in_usd', 'tx_from_address', 'price_from_in_usd', 'price_to_in_usd'])
      return { ok: missing.length === 0, missing, details: `trades=${d.length}; present: ${opt.join(', ') || 'none'}` }
    },
  },
  {
    id: 'onchain_pool_ohlcv', group: '3. Pool OHLCV', needs: 'pool', path: (c) => `${O}/pools/${enc(c.pool)}/ohlcv/hour`, query: { limit: '24' }, shown: `${O}/pools/{pool}/ohlcv/hour`,
    validate: ohlcv,
  },
  {
    id: 'onchain_token_ohlcv', group: '3. Token OHLCV (extra, Analyst+)', path: () => `${O}/tokens/${enc(mint)}/ohlcv/hour`, query: { limit: '24' }, shown: `${O}/tokens/{mint}/ohlcv/hour`,
    validate: ohlcv,
  },
  {
    id: 'onchain_token_trades', group: '3. Token trades (extra, Analyst+)', path: () => `${O}/tokens/${enc(mint)}/trades`, shown: `${O}/tokens/{mint}/trades`,
    validate(j) {
      const d = j?.data
      if (!Array.isArray(d) || d.length === 0) return { ok: false, missing: ['data[] (empty or not an array)'], details: 'trades=0' }
      const a = d[0]?.attributes
      const missing = []
      if (typeof a?.block_timestamp !== 'string') missing.push('block_timestamp')
      if (typeof a?.kind !== 'string') missing.push('kind')
      return { ok: missing.length === 0, missing, details: `trades=${d.length}` }
    },
  },
  {
    id: 'onchain_top_holders', group: '4. Top holders (holders=40)', path: () => `${O}/tokens/${enc(mint)}/top_holders`, query: { holders: '40' }, shown: `${O}/tokens/{mint}/top_holders`,
    validate(j) {
      const h = j?.data?.attributes?.holders
      if (!Array.isArray(h) || h.length === 0) return { ok: false, missing: ['attributes.holders[] (empty or not an array)'], details: 'holders=0' }
      const bad = h.filter((x) => !numeric(x?.percentage)).length
      const missing = bad === 0 ? [] : [`percentage (invalid on ${bad} rows)`]
      return { ok: missing.length === 0, missing, details: `holders=${h.length}; last_updated_at present: ${typeof j?.data?.attributes?.last_updated_at === 'string'}` }
    },
  },
  {
    id: 'onchain_holders_chart', group: '5. Holders over time (days=7)', path: () => `${O}/tokens/${enc(mint)}/holders_chart`, query: { days: '7' }, shown: `${O}/tokens/{mint}/holders_chart`,
    validate(j) {
      const l = j?.data?.attributes?.token_holders_list
      if (!Array.isArray(l) || l.length === 0) return { ok: false, missing: ['attributes.token_holders_list[] (empty or not an array)'], details: 'points=0' }
      const bad = l.filter((r) => !(Array.isArray(r) && typeof r[0] === 'string' && numeric(r[1]))).length
      return { ok: bad === 0, missing: bad ? [`[timestamp,count] shape (invalid on ${bad} rows)`] : [], details: `points=${l.length}` }
    },
  },
  {
    id: 'onchain_wallet_balances', group: '6. Wallet balances (later: portfolio triage)', skipIf: () => (wallet ? null : 'no --wallet provided'),
    path: () => `/onchain/wallets/${enc(wallet)}/balances`, shown: '/onchain/wallets/{wallet}/balances',
    validate(j) {
      // Response shape not verified against docs; validated loosely (a data array/object must exist).
      const d = j?.data
      const ok = Array.isArray(d) || isObj(d)
      return { ok, missing: ok ? [] : ['data'], details: `loosely validated; data is ${Array.isArray(d) ? `array(len ${d.length})` : isObj(d) ? 'object' : 'absent'}` }
    },
  },
  {
    id: 'onchain_pools_megafilter', group: '7. Pool megafilter', path: () => '/onchain/pools/megafilter', query: { networks: 'solana', sort: 'h24_volume_usd_desc' }, shown: '/onchain/pools/megafilter',
    validate(j) {
      const d = j?.data
      if (!Array.isArray(d) || d.length === 0) return { ok: false, missing: ['data[] (empty or not an array)'], details: 'pools=0' }
      const a = d[0]?.attributes
      const missing = []
      if (typeof a?.address !== 'string') missing.push('address')
      if (!numeric(a?.reserve_in_usd)) missing.push('reserve_in_usd')
      return { ok: missing.length === 0, missing, details: `pools=${d.length}` }
    },
  },
  {
    id: 'coin_by_id', group: '8. Coin metadata + market data', needs: 'coinId',
    path: (c) => `/coins/${enc(c.coinId)}`, query: { localization: 'false', tickers: 'false', community_data: 'false', developer_data: 'false', sparkline: 'false' }, shown: '/coins/{coingecko_coin_id}',
    validate(j) {
      const md = j?.market_data
      const missing = numeric(md?.current_price?.usd) ? [] : ['market_data.current_price.usd']
      const opt = presentList(md, ['market_cap.usd', 'total_volume.usd', 'fully_diluted_valuation.usd', 'circulating_supply'])
      return { ok: missing.length === 0, missing, details: `present: ${opt.join(', ') || 'none'}` }
    },
  },
  {
    id: 'coin_tickers', group: '9. Exchange tickers (CEX coverage)', needs: 'coinId',
    path: (c) => `/coins/${enc(c.coinId)}/tickers`, query: { include_exchange_logo: 'false', depth: 'false' }, shown: '/coins/{coingecko_coin_id}/tickers',
    validate(j) {
      const t = j?.tickers
      if (!Array.isArray(t) || t.length === 0) return { ok: false, missing: ['tickers[] (empty or not an array)'], details: 'tickers=0' }
      const bad = t.filter((x) => !(numeric(x?.converted_last?.usd) && typeof x?.market?.identifier === 'string')).length
      const venues = new Set(t.map((x) => x?.market?.identifier).filter((v) => typeof v === 'string')).size
      return { ok: bad === 0, missing: bad ? [`converted_last.usd / market.identifier (invalid on ${bad} rows)`] : [], details: `tickers=${t.length}; distinct venues=${venues}` }
    },
  },
  {
    id: 'simple_token_price', group: '10. Simple price (fallback)', path: () => '/simple/token_price/solana',
    query: () => ({ contract_addresses: mint, vs_currencies: 'usd', include_market_cap: 'true', include_24hr_vol: 'true' }), shown: '/simple/token_price/solana',
    validate(j) {
      const ok = isObj(j) && Object.values(j).some((v) => numeric(v?.usd))
      return { ok, missing: ok ? [] : ['<mint>.usd'], details: ok ? `present: ${presentList(Object.values(j)[0], ['usd', 'usd_market_cap', 'usd_24h_vol']).join(', ')}` : 'no price for this mint' }
    },
  },
  {
    id: 'onchain_simple_price', group: '10. On-chain simple price (fallback)', path: () => `/onchain/simple/networks/solana/token_price/${enc(mint)}`, shown: '/onchain/simple/networks/solana/token_price/{mint}',
    validate(j) {
      const p = j?.data?.attributes?.token_prices
      const ok = isObj(p) && Object.values(p).some(numeric)
      return { ok, missing: ok ? [] : ['attributes.token_prices'], details: ok ? 'price present' : 'no price for this mint' }
    },
  },
]

function ohlcv(j) {
  const l = j?.data?.attributes?.ohlcv_list
  if (!Array.isArray(l) || l.length === 0) return { ok: false, missing: ['attributes.ohlcv_list[] (empty or not an array)'], details: 'candles=0' }
  const bad = l.filter((r) => !(Array.isArray(r) && r.length >= 6 && r.slice(0, 6).every(numeric))).length
  return { ok: bad === 0, missing: bad ? [`[t,o,h,l,c,v] shape (invalid on ${bad} rows)`] : [], details: `candles=${l.length}` }
}

// ---------- request + classification (fixed vocabulary only) ----------
async function run(spec, ctx) {
  const skip = spec.skipIf?.() ?? (spec.needs && !ctx[spec.needs] ? `prerequisite "${spec.needs}" not obtained from an earlier step` : null)
  if (skip) return { spec, result: 'not tested', status: '-', reason: skip, ms: 0, details: '' }

  const url = new URL(base + spec.path(ctx))
  const q = typeof spec.query === 'function' ? spec.query() : spec.query ?? {}
  for (const [k, v] of Object.entries(q)) url.searchParams.set(k, v)

  const started = Date.now()
  try {
    const res = await fetch(url, {
      headers: { accept: 'application/json', 'x-cg-pro-api-key': key },
      signal: AbortSignal.timeout(10_000),
      redirect: 'error', // never forward the key header to another host
    })
    const ms = Date.now() - started
    const status = res.status
    if (res.headers.get('x-deny-reason')) return { spec, result: 'unavailable', status, reason: 'blocked by network egress policy', ms, details: '' }
    if (status === 429) return { spec, result: 'rate-limited', status, reason: 'HTTP 429', ms, details: '' }
    if (status === 401 || status === 403) return { spec, result: 'unavailable', status, reason: 'auth or plan not permitted', ms, details: '' }
    if (status === 404) return { spec, result: 'unavailable', status, reason: 'not found', ms, details: '' }
    if (status === 400 || status === 422) return { spec, result: 'unavailable', status, reason: 'request rejected (bad parameters)', ms, details: '' }
    if (status >= 500) return { spec, result: 'unavailable', status, reason: 'server error', ms, details: '' }
    if (status !== 200) return { spec, result: 'unavailable', status, reason: 'unexpected HTTP status', ms, details: '' }

    let json
    try {
      json = JSON.parse(await res.text())
    } catch {
      return { spec, result: 'invalid response', status, reason: 'body is not valid JSON', ms, details: '' }
    }
    const v = spec.validate(json)
    if (v.ok) {
      spec.extract?.(json, ctx)
      return { spec, result: 'available', status, reason: 'valid data returned', ms, details: v.details }
    }
    return { spec, result: 'invalid response', status, reason: `missing/invalid: ${v.missing.join('; ')}`, ms, details: v.details }
  } catch (err) {
    const ms = Date.now() - started
    const timedOut = err?.name === 'TimeoutError' || err?.name === 'AbortError'
    return { spec, result: 'unavailable', status: '-', reason: timedOut ? 'timeout (10s)' : 'network error', ms, details: '' }
  }
}

// ---------- main ----------
const ctx = {}
const rows = []
console.log(`CoinGecko endpoint check (${new URL(base).host}), ${specs.length} endpoints, mint provided: yes, wallet provided: ${wallet ? 'yes' : 'no'}\n`)
for (const spec of specs) {
  const r = await run(spec, ctx)
  rows.push(r)
  console.log(`${r.result.padEnd(15)} ${String(r.status).padEnd(4)} ${spec.id.padEnd(26)} ${r.ms ? `${r.ms}ms` : ''}`)
  if (r.result !== 'not tested') await sleep(delayMs)
}

const counts = rows.reduce((m, r) => ((m[r.result] = (m[r.result] ?? 0) + 1), m), {})
const esc = (s) => String(s).replace(/\|/g, '\\|')
const md = [
  '# CoinGecko endpoint check',
  '',
  `Generated: ${new Date().toISOString()}  `,
  `Base host: \`${new URL(base).host}\`  `,
  `Mint tested: \`${mint}\`  `,
  `Wallet provided: ${wallet ? 'yes (address not recorded)' : 'no'}`,
  '',
  'Sanitized: contains only endpoint templates, HTTP status, a result category, a fixed-vocabulary reason, latency, and counts / field-presence flags. No keys, headers or response bodies.',
  '',
  `Summary: ${Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(', ')}`,
  '',
  '| # | Group | Endpoint | HTTP | Result | Reason | Latency | Details |',
  '|---|-------|----------|------|--------|--------|---------|---------|',
  ...rows.map((r, i) => `| ${i + 1} | ${esc(r.spec.group)} | \`${esc(r.spec.shown)}\` | ${r.status} | **${r.result}** | ${esc(r.reason)} | ${r.ms ? `${r.ms} ms` : '-'} | ${esc(r.details)} |`),
  '',
  'Result categories: **available** (HTTP 200 and the fields the app needs were present), **unavailable** (auth/plan, not found, bad request, server error, timeout, network), **rate-limited** (HTTP 429), **invalid response** (HTTP 200 but required fields missing or malformed), **not tested** (a prerequisite value was not obtained, or an optional input was not provided).',
  '',
].join('\n')

// final guard: never write the key
if (md.includes(key)) {
  console.error('Internal safety check failed: output contained the API key. Nothing was written.')
  process.exit(3)
}
writeFileSync(outFile, md)
console.log(`\nSummary: ${Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(', ')}\nSaved sanitized results to ${outFile}`)
