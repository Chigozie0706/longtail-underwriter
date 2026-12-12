import { COINGECKO_ATTRIBUTION_URL } from '@/lib/constants'

/** CoinGecko attribution. Render this next to every view that shows CoinGecko data. */
export function Attribution() {
  return (
    <a className="attribution" href={COINGECKO_ATTRIBUTION_URL} target="_blank" rel="noopener noreferrer">
      <span className="gecko-dot" /> Market data by CoinGecko
    </a>
  )
}
