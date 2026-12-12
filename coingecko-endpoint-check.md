# CoinGecko endpoint check

Generated: 2026-12-10T03:21:28.049Z  
Base host: `pro-api.coingecko.com`  
Mint tested: `Dfh5DzRgSvvCFDoYc2ciTkMrbDfRKybA4SoFbPmApump`  
Wallet provided: no

Sanitized: contains only endpoint templates, HTTP status, a result category, a fixed-vocabulary reason, latency, and counts / field-presence flags. No keys, headers or response bodies.

Summary: 14 available, 1 not tested

| # | Group | Endpoint | HTTP | Result | Reason | Latency | Details |
|---|-------|----------|------|--------|--------|---------|---------|
| 1 | 1. On-chain token info | `/onchain/networks/solana/tokens/{mint}` | 200 | **available** | valid data returned | 1793 ms | present: market_cap_usd, fdv_usd, total_reserve_in_usd, volume_usd.h24, total_supply, decimals |
| 2 | 1. On-chain token info / security | `/onchain/networks/solana/tokens/{mint}/info` | 200 | **available** | valid data returned | 432 ms | present: coingecko_coin_id, gt_score, gt_score_details, holders, mint_authority, freeze_authority, is_honeypot |
| 3 | 2. Token pools | `/onchain/networks/solana/tokens/{mint}/pools` | 200 | **available** | valid data returned | 469 ms | pools=20; with dex id=20; present: transactions, price_change_percentage, pool_created_at, fdv_usd, market_cap_usd |
| 4 | 3. Pool trades | `/onchain/networks/solana/pools/{pool}/trades` | 200 | **available** | valid data returned | 619 ms | trades=300; present: volume_in_usd, tx_from_address, price_from_in_usd, price_to_in_usd |
| 5 | 3. Pool OHLCV | `/onchain/networks/solana/pools/{pool}/ohlcv/hour` | 200 | **available** | valid data returned | 624 ms | candles=24 |
| 6 | 3. Token OHLCV (extra, Analyst+) | `/onchain/networks/solana/tokens/{mint}/ohlcv/hour` | 200 | **available** | valid data returned | 715 ms | candles=24 |
| 7 | 3. Token trades (extra, Analyst+) | `/onchain/networks/solana/tokens/{mint}/trades` | 200 | **available** | valid data returned | 731 ms | trades=300 |
| 8 | 4. Top holders (holders=40) | `/onchain/networks/solana/tokens/{mint}/top_holders` | 200 | **available** | valid data returned | 332 ms | holders=40; last_updated_at present: true |
| 9 | 5. Holders over time (days=7) | `/onchain/networks/solana/tokens/{mint}/holders_chart` | 200 | **available** | valid data returned | 368 ms | points=603 |
| 10 | 6. Wallet balances (later: portfolio triage) | `/onchain/wallets/{wallet}/balances` | - | **not tested** | no --wallet provided | - |  |
| 11 | 7. Pool megafilter | `/onchain/pools/megafilter` | 200 | **available** | valid data returned | 769 ms | pools=20 |
| 12 | 8. Coin metadata + market data | `/coins/{coingecko_coin_id}` | 200 | **available** | valid data returned | 568 ms | present: market_cap.usd, total_volume.usd, fully_diluted_valuation.usd, circulating_supply |
| 13 | 9. Exchange tickers (CEX coverage) | `/coins/{coingecko_coin_id}/tickers` | 200 | **available** | valid data returned | 546 ms | tickers=20; distinct venues=17 |
| 14 | 10. Simple price (fallback) | `/simple/token_price/solana` | 200 | **available** | valid data returned | 405 ms | present: usd, usd_market_cap, usd_24h_vol |
| 15 | 10. On-chain simple price (fallback) | `/onchain/simple/networks/solana/token_price/{mint}` | 200 | **available** | valid data returned | 414 ms | price present |

Result categories: **available** (HTTP 200 and the fields the app needs were present), **unavailable** (auth/plan, not found, bad request, server error, timeout, network), **rate-limited** (HTTP 429), **invalid response** (HTTP 200 but required fields missing or malformed), **not tested** (a prerequisite value was not obtained, or an optional input was not provided).
