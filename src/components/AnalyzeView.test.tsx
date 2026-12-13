// @vitest-environment jsdom
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => "/",
}));
const app = vi.hoisted(() => ({
  go: vi.fn(),
  toast: vi.fn(),
  openWallet: vi.fn(),
}));
vi.mock("./AppShell", () => ({ useApp: () => app }));

import { AnalyzeView } from "./AnalyzeView";
import { generateMemo } from "@/lib/memo";
import { assessRisk, type EngineInput } from "@/lib/risk-engine";
import { healthyInput, markUnavailable, MINT } from "@/lib/__fixtures__/market";
import type { AnalysisResponse } from "@/types/risk";

// SYNTHETIC analysis responses built from synthetic fixtures; no network.
function response(input: EngineInput): Extract<AnalysisResponse, { ok: true }> {
  const assessment = assessRisk(input);
  return {
    ok: true,
    mint: MINT,
    generatedAt: "2026-12-10T12:00:00.000Z",
    snapshot: {
      name: "Test Token",
      symbol: "TEST",
      priceUsd: 0.5,
      marketCapUsd: 5_000_000,
      marketCapBasis: "CoinGecko coin market cap",
      fdvUsd: 5_000_000,
      volume24hUsd: 400_000,
      liquidityUsd: 1_500_000,
      liquidityBasis: "Reported aggregate",
      sourceIds: [],
    },
    steps: [
      {
        id: "cg.token",
        label: "Token price, market cap, volume, liquidity",
        provider: "CoinGecko",
        endpoint: "/x",
        status: "ok",
        httpStatus: 200,
        reason: "valid data returned",
        ms: 12,
        cached: false,
        at: "2026-12-10T12:00:00.000Z",
      },
      {
        id: "cg.holders",
        label: "Top holders (up to 40)",
        provider: "CoinGecko",
        endpoint: "/y",
        status: "rate_limited",
        httpStatus: 429,
        reason: "rate limited by CoinGecko (HTTP 429)",
        ms: 30,
        cached: false,
        at: "2026-12-10T12:00:00.000Z",
      },
    ],
    sources: [],
    assessment,
    memo: generateMemo(assessment, "Test Token (TEST)"),
  };
}
const jsonRes = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));
const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("AnalyzeView", () => {
  it("calls only /api/analyze (POST with the full mint) and renders the memo", async () => {
    fetchMock.mockReturnValue(jsonRes(response(healthyInput())));
    render(<AnalyzeView rawMint={MINT} />);
    expect(screen.getByText(/following the evidence/i)).toBeInTheDocument(); // loading state
    expect(
      await screen.findByRole("heading", { name: "Verdict: Monitor" }),
    ).toBeInTheDocument();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/analyze");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({ mint: MINT });
    expect(JSON.stringify(fetchMock.mock.calls)).not.toMatch(
      /coingecko\.com|mainnet-beta|x-cg-pro-api-key/,
    );

    expect(screen.getByText(new RegExp(MINT))).toBeInTheDocument(); // full mint, never abbreviated
    expect(
      screen.getAllByText(/Decision support only\. Not financial advice\./)
        .length,
    ).toBeGreaterThan(0);
    expect(
      screen.getAllByRole("link", { name: /market data by coingecko/i })[0],
    ).toHaveAttribute("href", "https://www.coingecko.com/en/api");
    expect(
      screen.getByRole("heading", { name: "Liquidity depth" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("meter", { name: "Confidence" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Analysis steps")).toBeInTheDocument();
  });

  it("shows real step statuses, including failures", async () => {
    fetchMock.mockReturnValue(jsonRes(response(healthyInput())));
    render(<AnalyzeView rawMint={MINT} />);
    const steps = within(
      await screen.findByRole("list", { name: "Analysis steps" }),
    );
    expect(steps.getByText(/OK \(HTTP 200\)/)).toBeInTheDocument();
    expect(steps.getByText(/Rate-limited \(HTTP 429\)/)).toBeInTheDocument();
  });

  it("shows an insufficient-data state with no verdict and no score", async () => {
    const h = healthyInput();
    const input: EngineInput = {
      ...h,
      token: null,
      info: null,
      pools: null,
      trades: null,
      candles: null,
      holders: null,
      holdersChart: null,
      coin: null,
      tickers: null,
      signatures: null,
      sourceStatus: {
        "cg.token": { ok: false, reason: "not found on CoinGecko" },
      },
    };
    fetchMock.mockReturnValue(jsonRes(response(input)));
    render(<AnalyzeView rawMint={MINT} />);
    expect(
      await screen.findByRole("heading", { name: /not enough reliable data/i }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/^Verdict:/)).not.toBeInTheDocument();
    expect(screen.getByText("no score issued")).toBeInTheDocument();
    expect(screen.getAllByText("Unavailable").length).toBeGreaterThan(0);
  });

  it("labels excluded checks as unavailable", async () => {
    fetchMock.mockReturnValue(
      jsonRes(
        response(
          markUnavailable(
            healthyInput(),
            "holders",
            "cg.holders",
            "rate limited by CoinGecko (HTTP 429)",
          ),
        ),
      ),
    );
    render(<AnalyzeView rawMint={MINT} />);
    expect(await screen.findByText(/not scored/i)).toBeInTheDocument();
    expect(
      screen.getByText(/CoinGecko top holders: rate limited/),
    ).toBeInTheDocument();
  });

  it("never shows raw finding ids anywhere in visible text", async () => {
    fetchMock.mockReturnValue(
      jsonRes(
        response(markUnavailable(healthyInput(), "holders", "cg.holders")),
      ),
    );
    const { container } = render(<AnalyzeView rawMint={MINT} />);
    await screen.findByRole("heading", { name: "Verdict: Monitor" });
    const ids = [
      "liquidity_depth",
      "liquidity_vs_valuation",
      "pool_concentration",
      "venue_coverage",
      "price_consistency",
      "trading_activity",
      "volume_liquidity_ratio",
      "trade_concentration",
      "holder_concentration",
      "holder_trend",
      "mint_authority",
      "freeze_and_extensions",
      "onchain_activity",
      "data_quality",
    ];
    const visible = container.textContent ?? "";
    for (const id of ids) expect(visible, id).not.toContain(id);
    expect(visible).not.toMatch(/\]\(|https?:\/\/(?!www\.coingecko)/); // no markdown-link remnants or stray URLs in prose
    // sentences cite human-readable check titles instead
    expect(screen.getAllByText(/Based on/).length).toBeGreaterThan(0);
    expect(
      screen.getAllByRole("link", { name: "Liquidity depth" }).length,
    ).toBeGreaterThan(0);
  });

  it("collapses the evidence list by default and keeps all rows in the DOM", async () => {
    fetchMock.mockReturnValue(jsonRes(response(healthyInput())));
    render(<AnalyzeView rawMint={MINT} />);
    const summary = await screen.findByText(/Show all metrics \(\d+\)/);
    const details = summary.closest("details")!;
    expect(details.open).toBe(false);
    expect(details.querySelectorAll("tbody tr").length).toBeGreaterThan(10);
  });

  it("pairs every severity chip with a word, never color alone", async () => {
    const i = healthyInput();
    i.token = {
      ...i.token!,
      data: { ...i.token!.data, totalReserveUsd: 30_000 },
    };
    fetchMock.mockReturnValue(jsonRes(response(i)));
    const { container } = render(<AnalyzeView rawMint={MINT} />);
    await screen.findByRole("heading", { name: /Verdict:/ });
    const chips = [...container.querySelectorAll(".mm-sev")].map(
      (c) => c.textContent,
    );
    expect(chips.length).toBeGreaterThan(5);
    for (const c of chips)
      expect([
        "None",
        "Low",
        "Medium",
        "High",
        "Critical",
        "Info",
        "Unavailable",
      ]).toContain(c);
    expect(chips).toEqual(expect.arrayContaining(["Medium", "None"]));
  });

  it("keeps developer wording out of the primary view", async () => {
    fetchMock.mockReturnValue(jsonRes(response(healthyInput())));
    const { container } = render(<AnalyzeView rawMint={MINT} />);
    await screen.findByRole("heading", { name: /Verdict:/ });
    const primary = [...container.querySelectorAll(".mm-page > *")].filter(
      (el) => !el.closest("details:not([open])"),
    );
    const text = primary
      .map((el) => {
        const c = el.cloneNode(true) as HTMLElement;
        c.querySelectorAll("details").forEach((d) => d.remove());
        return c.textContent;
      })
      .join(" ");
    expect(text).not.toMatch(
      /weight n\/a|risk points|context only|scoring weight/i,
    );
  });

  it('shows a calm "not listed on CoinGecko" callout with a next step', async () => {
    const h = healthyInput();
    const i: EngineInput = {
      ...h,
      token: { ...h.token!, data: { ...h.token!.data, coinId: null } },
      info: { ...h.info!, data: { ...h.info!.data, coinId: null } },
      coin: null,
      tickers: null,
    };
    fetchMock.mockReturnValue(jsonRes(response(i)));
    render(<AnalyzeView rawMint={MINT} />);
    expect(
      await screen.findByRole("heading", { name: "Not listed on CoinGecko" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/Next step: compare quotes/)).toBeInTheDocument();
  });

  it("explains why there is no verdict and offers a next step", async () => {
    const h = healthyInput();
    const input: EngineInput = {
      ...h,
      token: null,
      info: null,
      pools: null,
      trades: null,
      candles: null,
      holders: null,
      holdersChart: null,
      coin: null,
      tickers: null,
      signatures: null,
      sourceStatus: {
        "cg.token": { ok: false, reason: "not found on CoinGecko" },
      },
    };
    fetchMock.mockReturnValue(jsonRes(response(input)));
    render(<AnalyzeView rawMint={MINT} />);
    expect(
      await screen.findByRole("heading", { name: "Why there is no verdict" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Next step: some sources were unavailable/),
    ).toBeInTheDocument();
    expect(
      screen.getAllByRole("button", { name: /re-run analysis/i }).length,
    ).toBeGreaterThan(0);
  });

  it("does not tell the viewer there are no risk signals when a Monitor memo contains a high-severity flag", async () => {
    const i = healthyInput();
    i.holders!.data.holders[0].pct = 45;
    fetchMock.mockReturnValue(jsonRes(response(i)));
    const { container } = render(<AnalyzeView rawMint={MINT} />);
    expect(
      await screen.findByRole("heading", { name: "Verdict: Monitor" }),
    ).toBeInTheDocument();
    const page = container.textContent ?? "";
    expect(page).toContain(
      "Overall risk is low, but 1 check raised a high-severity flag. Review it below.",
    );
    expect(page).toContain("Verify it independently before trading");
    expect(page).not.toMatch(
      /found no material risk signals|No scored check raised a high-severity/,
    );
  });

  it("renders server errors as an alert with retry", async () => {
    fetchMock.mockReturnValue(
      jsonRes(
        {
          ok: false,
          error: {
            code: "not_configured",
            message: "This deployment is missing its CoinGecko configuration.",
          },
        },
        503,
      ),
    );
    render(<AnalyzeView rawMint={MINT} />);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/isn’t configured/i);
    expect(alert).toHaveTextContent(/missing its CoinGecko configuration/);
    expect(
      screen.getByRole("button", { name: /try again/i }),
    ).toBeInTheDocument();
  });

  it('says "not a recognized token mint" (and never "valid mint") for a non-mint account', async () => {
    fetchMock.mockReturnValue(
      jsonRes(
        {
          ok: false,
          error: {
            code: "not_a_token_mint",
            message:
              "This address is not a recognized SPL or Token-2022 token mint, so it cannot be analyzed.",
          },
        },
        422,
      ),
    );
    render(<AnalyzeView rawMint={MINT} />);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Not a recognized token mint");
    expect(alert).not.toHaveTextContent(/valid (token )?mint/i);
  });

  it("handles a network failure and retries on demand", async () => {
    fetchMock
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockReturnValueOnce(jsonRes(response(healthyInput())));
    render(<AnalyzeView rawMint={MINT} />);
    expect(
      await screen.findByText(/could not reach the server/i),
    ).toBeInTheDocument();
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: /try again/i }));
    expect(
      await screen.findByRole("heading", { name: "Verdict: Monitor" }),
    ).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not call the API at all for an invalid address", async () => {
    render(<AnalyzeView rawMint="not-a-mint" />);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /valid Solana mint address/i,
    );
    await waitFor(() => expect(fetchMock).not.toHaveBeenCalled());
  });
});

describe("AnalyzeView: empty and error state details", () => {
  it("does not claim the address is a mint when the on-chain check did not confirm it", async () => {
    const h = healthyInput();
    const none: EngineInput = {
      ...h,
      token: null,
      info: null,
      pools: null,
      trades: null,
      candles: null,
      holders: null,
      holdersChart: null,
      coin: null,
      tickers: null,
      signatures: null,
      mintInfo: null,
      sourceStatus: {},
    };
    const r = response(none);
    r.steps = [
      {
        id: "sol.mint",
        label: "Read mint account",
        provider: "Solana RPC",
        endpoint: "x",
        status: "unavailable",
        httpStatus: null,
        reason: "timed out after 8s",
        ms: 8000,
        cached: false,
        at: "2026-12-10T12:00:00.000Z",
      },
      {
        id: "cg.token",
        label: "Token",
        provider: "CoinGecko",
        endpoint: "x",
        status: "unavailable",
        httpStatus: 404,
        reason: "not found on CoinGecko",
        ms: 5,
        cached: false,
        at: "2026-12-10T12:00:00.000Z",
      },
      {
        id: "cg.pools",
        label: "Pools",
        provider: "CoinGecko",
        endpoint: "x",
        status: "unavailable",
        httpStatus: 404,
        reason: "not found on CoinGecko",
        ms: 5,
        cached: false,
        at: "2026-12-10T12:00:00.000Z",
      },
    ];
    fetchMock.mockReturnValue(jsonRes(r));
    render(<AnalyzeView rawMint={MINT} />);
    const callout = (
      await screen.findByRole("heading", { name: /no on-chain market data/i })
    ).closest("section")!;
    expect(callout).toHaveTextContent(
      /returned no market data or pools for it/,
    );
    expect(callout).not.toHaveTextContent(/is a token mint on Solana/);
    expect(
      screen.getByText("Not applicable without a verdict"),
    ).toBeInTheDocument();
  });

  it("keeps recovery actions on error states", async () => {
    fetchMock.mockReturnValue(
      jsonRes(
        {
          ok: false,
          error: {
            code: "mint_not_found",
            message: "No account exists at this address on Solana mainnet.",
          },
        },
        404,
      ),
    );
    render(<AnalyzeView rawMint={MINT} />);
    await screen.findByRole("alert");
    expect(
      screen.getByRole("button", { name: /try again/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /analyze another token/i }),
    ).toBeInTheDocument();
  });
});
