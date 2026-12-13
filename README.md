# LongTail Underwriter

A **deterministic, evidence-linked market-integrity agent for Solana tokens.** Before you trade a new or
illiquid token, it combines CoinGecko market data with Solana on-chain data to assess exchange coverage,
cross-venue price and volume consistency, liquidity quality, market activity, and concentration risk. It
produces a decision-ready risk memo with source-linked findings, a clear verdict (Monitor, Caution or Avoid),
and actionable pre-trade guardrails.

> **Decision support only. Not financial advice.**
> No LLM is used anywhere. Scores, findings and verdicts come from a transparent rules engine, and the memo is
> built from fixed templates filled with computed values. The signals are market-integrity, liquidity and
> concentration indicators from public data. They are not fraud detection and not rug-pull prediction.

**Live app:** [https://longtail-underwriter.vercel.app](https://longtail-underwriter.vercel.app)
**Demo video:** [https://youtu.be/A6L2ypsAQM4](https://youtu.be/A6L2ypsAQM4)

![LongTail Underwriter landing page: mint input and three pillars—cross-venue consistency, liquidity check, evidence-linked verdict](./docs/screenshots/landing.png)
_Paste any Solana token mint and get a read-only, evidence-linked risk analysis._

![LongTail Underwriter Monitor verdict for Pippin: risk score 17/100, 76% confidence, full data coverage](./docs/screenshots/memo-verdict.png)
_Pippin analyzed live: a Monitor verdict at 17/100 with 76% confidence—high top-holder concentration is the one high-severity flag._

![Top-holder concentration finding flagged High: largest holder 27.1%, top 10 hold 69.9%, sourced to CoinGecko top holders](./docs/screenshots/memo-findings.png)
_Top-holder concentration—the one High-severity flag: 27.1% in a single wallet, with its scoring weight and CoinGecko source line._

![Trading concentration finding flagged Medium: top wallet 40% of volume, top three 67%, sourced to CoinGecko trades](./docs/screenshots/memo-findings2.png)
_Trading concentration shows who's behind the volume—flagged Medium, with the metric table and CoinGecko source line._

Market data by [CoinGecko](https://www.coingecko.com/en/api).

## Status

| Area                                                                                             | Status                                   |
| ------------------------------------------------------------------------------------------------ | ---------------------------------------- |
| Enter a mint, server fetches CoinGecko + Solana data, deterministic engine, evidence-linked memo | **Working**                              |
| Real per-step statuses, loading / error / empty / insufficient-data states                       | **Working**                              |
| Saved analyses, guardrails/alerts, accounts, watchlists                                          | Not built (the UI is labeled "Upcoming") |
| Wallet connection, portfolio triage                                                              | Not built (labeled "Upcoming")           |
| Trading, swaps, any movement of funds                                                            | Deliberately out of scope                |

There is no database and no login. Nothing is stored beyond short-lived in-memory caches on the server.

## Run locally

```bash
pnpm install                  # or npm install
cp .env.example .env.local    # Windows PowerShell: copy .env.example .env.local
# edit .env.local and set COINGECKO_API_KEY
pnpm dev                      # http://localhost:3000
```

Other commands: `pnpm test`, `pnpm build`, `pnpm start`.

### Environment variables (server-side only)

| Variable                 | Required | Purpose                                                                                     |
| ------------------------ | -------- | ------------------------------------------------------------------------------------------- |
| `COINGECKO_API_KEY`      | yes      | Sent as `x-cg-pro-api-key` to `https://pro-api.coingecko.com` from the server only          |
| `COINGECKO_API_BASE_URL` | no       | Defaults to the Pro API. The client refuses any other host (localhost is allowed for tests) |
| `SOLANA_RPC_URL`         | no       | Defaults to the free public mainnet RPC (rate-limited). Must be https                       |

No variable is prefixed `NEXT_PUBLIC_`, so none can reach the browser. `.env*` is git-ignored except `.env.example`.
If `COINGECKO_API_KEY` is missing, `/api/analyze` returns a clear "not configured" error and no upstream call is made.

### Deploying (Vercel free tier)

Import the repo, add the env vars above in the project settings, deploy. The API route uses the Node.js runtime.
Free-tier function limits and cold starts apply; the in-memory caches and rate limiter are per instance.

## Architecture

```
Browser ──POST /api/analyze {mint}──▶ Next.js route (validate, rate-limit, 60 s result cache)
                                        │
                                        ▼
                                    lib/analyze.ts  (orchestration)
                       ┌────────────────┼──────────────────┐
                       ▼                ▼                  ▼
               lib/solana.ts     lib/coingecko.ts     lib/risk-engine.ts ─▶ lib/memo.ts
              (public RPC)      (Pro API, Zod, cache)  (pure, deterministic)  (templates)
```

- The browser only ever calls `/api/analyze`. It never calls CoinGecko or Solana RPC and never sees a key.
- Flow: verify on-chain that the address is a token mint (fail fast, before spending CoinGecko quota) → fetch independent
  sources in parallel → fetch dependent sources (most liquid pool, CoinGecko coin id) → run the engine → generate the memo.
- A failed, rate-limited, or invalid lower-priority source never blocks the analysis. The check that needed it is
  reported as **unavailable**, excluded from the score, and lowers confidence.

## How the CoinGecko API is used

Server-side only, Pro base URL, `x-cg-pro-api-key` header. Every endpoint below was confirmed to return valid data
in [`coingecko-endpoint-check.md`](./coingecko-endpoint-check.md) (14 of 15 available; wallet balances untested and unused).
Calls use an 8 s timeout, up to 2 retries with backoff on 429/5xx/network errors (honoring `Retry-After` up to 3 s),
Zod validation of every response, an in-memory TTL cache with in-flight de-duplication, and a cap of 4 concurrent requests.

| Priority | Endpoint                                                             | Used for                                                                                                |
| -------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| 1        | `/onchain/networks/solana/tokens/{mint}`                             | Price, market cap / FDV, 24h volume, aggregate liquidity                                                |
| 1        | `/onchain/networks/solana/tokens/{mint}/info`                        | Name, symbol, `coingecko_coin_id` (listing), holder count                                               |
| 2        | `/onchain/networks/solana/tokens/{mint}/pools`                       | Pools, reserves, DEX venues, per-pool token price, 24h buys/sells                                       |
| 3        | `/onchain/networks/solana/pools/{pool}/trades`                       | Trading concentration (most liquid pool)                                                                |
| 3        | `/onchain/networks/solana/pools/{pool}/ohlcv/hour`                   | Short-term volatility                                                                                   |
| 4        | `/onchain/networks/solana/tokens/{mint}/top_holders?holders=40`      | Holder concentration (Beta)                                                                             |
| 4        | `/onchain/networks/solana/tokens/{mint}/holders_chart?days=7`        | Holder count trend (Beta)                                                                               |
| 5        | `/coins/{id}` and `/coins/{id}/tickers`                              | Verified market cap, exchange coverage, cross-venue price (only when the token has a CoinGecko listing) |
| 6        | `/onchain/networks/solana/tokens/{mint}/trades` and `.../ohlcv/hour` | Fallbacks, called only if the pool-level call fails or is empty                                         |

Not used: wallet balances (reserved for portfolio triage) and pool megafilter (a market-wide filter with no
token-address filter, so it cannot analyze a single token).

## How Solana is used

Public Solana JSON-RPC (`SOLANA_RPC_URL`), read-only, server-side:

- `getAccountInfo(mint, jsonParsed)` verifies the address is an SPL token mint (Token or Token-2022 program) and reads
  supply, decimals, **mint authority**, **freeze authority**, and **Token-2022 extensions** (permanent delegate,
  transfer hook, transfer fee, default-frozen accounts, non-transferable).
- `getSignaturesForAddress(mint)` gives recent on-chain activity referencing the mint, shown as context only and not
  scored, because most transfers do not reference the mint account.
- On-chain pool, trade and holder data arrives through CoinGecko's on-chain endpoints (see above).

Nothing is signed and no transaction is built. The app cannot move funds.

## The risk engine

`src/lib/risk-engine.ts` is pure and deterministic; every threshold, weight and rule is a constant at the top of the file.

1. Each check reads only data that was fetched. Missing input → **unavailable** (excluded from the score).
2. An evaluated check yields a severity or "clear". Severity maps to a risk fraction: low 0.25, medium 0.5, high 0.8, critical 1.0.
3. `riskScore = 100 × Σ(weight × fraction) / Σ(weight of evaluated checks)`.
4. `confidence = coverage × weighted mean of per-check confidence`, where coverage = evaluated weight / 100. Per-check
   confidence is lower for Beta endpoints, heuristics, and data older than 24 h.
5. Verdict by score: **Monitor** below 35, **Caution** 35–64, **Avoid** 65+. Escalation rules can only raise it:
   a critical finding → at least Caution; liquidity below the critical floor → Avoid; active mint authority with high-or-critical
   liquidity risk → Avoid; three or more high-or-critical findings → Avoid.
6. **Insufficient data** (no verdict) if under 50% of the weight could be evaluated, fewer than 4 scored checks ran, or
   liquidity depth could not be measured.

| Check                         | Weight | Check                             | Weight      |
| ----------------------------- | ------ | --------------------------------- | ----------- |
| Liquidity depth               | 16     | Trading concentration             | 7           |
| Liquidity vs valuation        | 9      | Short-term volatility             | 7           |
| Liquidity spread across pools | 4      | Top-holder concentration          | 12          |
| Exchange / venue coverage     | 9      | Holder count and trend            | 3           |
| Cross-venue price consistency | 11     | Mint authority                    | 7           |
| Trading activity              | 7      | Freeze authority and extensions   | 4           |
| Volume relative to liquidity  | 4      | _On-chain activity, data quality_ | 0 (context) |

Every finding carries `id`, `severity`, `metrics`, `sources` (provider + endpoint template + timestamp),
`dataTimestamp`, `confidence` and `recommendedAction`. Thresholds are transparent heuristics for long-tail Solana
tokens, not statistical or legal findings.

### The memo

`src/lib/memo.ts` fills fixed templates with computed values. Every sentence carries the ids of the findings it
comes from (a test enforces that none is empty or points to an unknown id). Sections: executive summary, market-integrity
signals, liquidity reality check, cross-venue consistency, holder and security risks, data availability, recommended
action, computed pre-trade guardrails, methodology, and an evidence list (source, metric, timestamp, confidence).

## API

`POST /api/analyze` with `{"mint": "<full mint address>"}` returns `{ ok: true, snapshot, steps, sources, assessment, memo }`
or `{ ok: false, error: { code, message } }`. Codes: `invalid_mint` (400), `mint_not_found` (404), `not_a_token_mint`
(422), `rate_limited` (429, with `Retry-After`), `not_configured` (503), `bad_request` (400/405/413), `internal_error` (500).
Limits: 8 requests per minute per IP (best-effort, per instance) and a 60 s per-mint result cache to protect the CoinGecko quota.

## Tests and tooling

`pnpm test` runs 150+ tests: the engine (thresholds, boundaries, hand-computed scores, escalation, insufficient-data rule),
a **golden regression test** that pins the engine's numeric output (scores, verdicts, severities, confidence) for fixed
scenarios so copy or presentation changes cannot silently move a score, the memo (id mapping, wording, no raw ids in prose),
both clients (retries, cache, concurrency cap, validation, key handling, non-mint accounts), the orchestrator (fallbacks,
skips, partial failures), the route, and UI rendering. All fixtures are synthetic and labeled as such.

`pnpm run check:coingecko -- --mint <FULL_MINT>` is a dev-only connectivity check that logs only endpoint, HTTP status
and a validity flag, and writes `coingecko-endpoint-check.md`. It never prints the key.

## Known limitations

- **Real-API behavior is only partly verified.** The response schemas follow CoinGecko's docs and your connectivity check
  (field presence on one token). Automated tests use synthetic data and local mocks. If a real response differs, the step
  is shown as "Invalid response" and the affected checks are marked unavailable; nothing is guessed.
- **Long-tail coverage:** many unlisted tokens have no `coingecko_coin_id`, so tickers and CoinGecko market cap are
  unavailable; that is reported as a finding, not hidden.
- **Stablecoins and CEX-dominated assets are outside scope.** Volume and liquidity heuristics assume
  DEX-based price discovery, so assets like USDC show high concentration and low liquidity-to-valuation
  ratios. Pool OHLCV is also priced in the pool's quote asset, so on quote-side pairs (e.g. USDC/SOL)
  the volatility range reflects the other token; it is source-linked and timestamped so it can be verified.
- **Holder data (Beta)** can include liquidity-pool vaults, exchange and program-owned accounts, so concentration is a
  signal, not proof of insider control (confidence is set low for this reason).
- **Pools are limited to the first page (20)** returned by CoinGecko, so liquidity may be a lower bound.
- **Trade sample:** trading concentration uses up to 300 recent trades on the most liquid pool and can reflect market makers or bots.
- **No historical liquidity,** so "unstable liquidity depth" is not assessed.
- **Public Solana RPC is rate-limited;** a failure marks authority checks unavailable.
- **Responsive layout was checked in headless Chromium at 390, 834 and 1440 px against synthetic mock data** (no horizontal page overflow, verdict above the fold on mobile, sticky bar not covering content, axe WCAG A/AA: 0 violations). Axe could not auto-evaluate color contrast on the gradient card backgrounds; severity-chip and text contrast were verified numerically instead. It has not been tested on real devices or other browsers, and web fonts could not load in that sandbox.
- Thresholds and weights are judgment calls; they are documented in code and surfaced in every memo.
