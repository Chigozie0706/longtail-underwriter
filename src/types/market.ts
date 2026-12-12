/** Normalized market / on-chain data, produced by the server-side clients and consumed by the risk engine. */

export type Provider = 'CoinGecko' | 'Solana RPC'

/** Where a value came from. `dataTimestamp` is the as-of time of the data itself when the API provides one. */
export interface SourceRef {
  id: string
  provider: Provider
  /** Endpoint template. Never contains secrets or the full request URL. */
  endpoint: string
  fetchedAt: string
  dataTimestamp: string | null
}

export interface Sourced<T> {
  data: T
  source: SourceRef
}

export interface TokenData {
  priceUsd: number
  name: string | null
  symbol: string | null
  decimals: number | null
  coinId: string | null
  marketCapUsd: number | null
  fdvUsd: number | null
  totalReserveUsd: number | null
  volume24hUsd: number | null
}

export interface TokenInfo {
  name: string | null
  symbol: string | null
  coinId: string | null
  gtScore: number | null
  holderCount: number | null
}

export interface Pool {
  address: string
  name: string | null
  dexId: string | null
  createdAt: string | null
  reserveUsd: number | null
  volume24hUsd: number | null
  /** USD price of the analyzed token according to this pool, when determinable. */
  tokenPriceUsd: number | null
  priceChange24hPct: number | null
  buys24h: number | null
  sells24h: number | null
}

export interface Trade {
  timestamp: string
  kind: string
  volumeUsd: number | null
  wallet: string | null
}

export interface Candle {
  /** Unix seconds */
  t: number
  o: number
  h: number
  l: number
  c: number
  v: number
}

export interface Holder {
  rank: number
  address: string
  label: string | null
  /** Percent of total supply, 0-100 */
  pct: number
  valueUsd: number | null
}

export interface HoldersData {
  holders: Holder[]
  lastUpdatedAt: string | null
}

/** [unix ms, holder count], ascending by time */
export type HolderPoint = [number, number]

export interface CoinData {
  id: string
  priceUsd: number | null
  marketCapUsd: number | null
  volume24hUsd: number | null
  fdvUsd: number | null
  circulatingSupply: number | null
  lastUpdated: string | null
}

export interface Ticker {
  venueId: string
  venueName: string
  pair: string
  priceUsd: number
  volumeUsd: number | null
  stale: boolean
  anomaly: boolean
  trust: string | null
  lastTradedAt: string | null
}

export interface MintInfo {
  program: 'spl-token' | 'spl-token-2022'
  decimals: number
  supplyRaw: string
  mintAuthority: string | null
  freezeAuthority: string | null
  /** Token-2022 extension names, empty for the classic token program. */
  extensions: string[]
  transferFeeBps: number | null
  defaultAccountFrozen: boolean
  slot: number
}

export interface SignatureSummary {
  count: number
  newestBlockTime: number | null
  oldestBlockTime: number | null
  failedCount: number
}
