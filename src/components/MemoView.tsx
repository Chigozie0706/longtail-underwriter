"use client";

import { Fragment, type ReactNode } from "react";
import { Attribution } from "./Attribution";
import { AgentTimeline } from "./AgentTimeline";
import { ConfidenceMeter } from "./ConfidenceMeter";
import { FindingCard, UnavailableCard } from "./FindingCard";
import { Icon } from "./Icon";
import { SourceChip } from "./SourceChip";
import { fmtPrice, fmtTime, fmtUsd } from "@/lib/format";
import { memoToText, verdictTagline } from "@/lib/memo";
import type {
  AnalysisResponse,
  MemoSentence,
  RiskAssessment,
} from "@/types/risk";

type Ok = Extract<AnalysisResponse, { ok: true }>;

/** Human-readable titles for the checks a sentence is based on. Raw ids are never shown. */
function BasedOn({ ids, a }: { ids: string[]; a: RiskAssessment }) {
  const titles = new Map([
    ...a.findings.map((f) => [f.id, f.title] as const),
    ...a.unavailable.map((u) => [u.id, u.title] as const),
  ]);
  const uniq = [...new Set(ids)].filter((id) => titles.has(id));
  if (!uniq.length) return null;
  const scored = a.findings.filter((f) => f.weight > 0).length;
  if (uniq.length > 4)
    return (
      <p className="mm-basis">
        Based on{" "}
        {uniq.length >= scored
          ? "all evaluated checks"
          : `${uniq.length} checks`}
      </p>
    );
  return (
    <p className="mm-basis">
      Based on:{" "}
      {uniq.map((id, i) => (
        <Fragment key={id}>
          {i > 0 && ", "}
          <a href={`#finding-${id}`}>{titles.get(id)}</a>
        </Fragment>
      ))}
    </p>
  );
}

function Prose({ items, a }: { items: MemoSentence[]; a: RiskAssessment }) {
  return (
    <div className="mm-prose">
      {items.map((s, i) => (
        <div key={i}>
          <p>{s.text}</p>
          <BasedOn ids={s.findingIds} a={a} />
        </div>
      ))}
    </div>
  );
}

/** "Title: advice" sentences render as a bold title followed by the advice. */
function ActionList({
  items,
  a,
  icon,
}: {
  items: MemoSentence[];
  a: RiskAssessment;
  icon: "check" | "arrow";
}) {
  const ids = items.flatMap((s) => s.findingIds);
  return (
    <>
      <ul className="mm-list">
        {items.map((s, i) => {
          const cut = s.text.indexOf(": ");
          const titled = cut > 0 && cut < 60;
          return (
            <li key={i}>
              <span aria-hidden="true">
                <Icon name={icon} size={14} />
              </span>
              <div>
                {titled ? (
                  <>
                    <strong>{s.text.slice(0, cut)}.</strong>{" "}
                    {s.text.slice(cut + 2)}
                  </>
                ) : (
                  s.text
                )}
              </div>
            </li>
          );
        })}
      </ul>
      <BasedOn ids={ids} a={a} />
    </>
  );
}

function Callout({
  tone,
  title,
  children,
}: {
  tone: "info" | "notice" | "action" | "guard";
  title: string;
  children: ReactNode;
}) {
  return (
    <section className={`mm-callout ${tone}`}>
      <h3>{title}</h3>
      {children}
    </section>
  );
}

function Stat({
  label,
  value,
  note,
}: {
  label: string;
  value: string | null;
  note?: string | null;
}) {
  return (
    <div>
      <span>{label}</span>
      {value ? (
        <strong>{value}</strong>
      ) : (
        <strong className="unavailable">Unavailable</strong>
      )}
      {note ? <small>{note}</small> : null}
    </div>
  );
}

export function MemoView({
  data,
  onRerun,
  toast,
}: {
  data: Ok;
  onRerun: () => void;
  toast: (m: string) => void;
}) {
  const { snapshot: s, assessment: a, memo, steps, sources } = data;
  const label =
    s.name && s.symbol
      ? `${s.name} (${s.symbol})`
      : (s.name ?? s.symbol ?? "Unnamed token");
  const insufficient = a.verdict === "Insufficient data";
  const tone =
    a.verdict === "Insufficient data"
      ? "insufficient"
      : a.verdict.toLowerCase();
  const noMarketData = steps
    .filter((x) => x.id === "cg.token" || x.id === "cg.pools")
    .every((x) => x.status !== "ok" && x.httpStatus === 404);
  const mintVerified = steps.some(
    (x) => x.id === "sol.mint" && x.status === "ok",
  );
  const notListed =
    a.findings
      .find((f) => f.id === "venue_coverage")
      ?.metrics.some(
        (m) => m.key === "coingecko_listing" && m.value === false,
      ) ?? false;
  const titleOf = new Map([
    ...a.findings.map((f) => [f.id, f.title] as const),
    ...a.unavailable.map((u) => [u.id, u.title] as const),
  ]);
  const stepsOk = steps.filter((x) => x.status === "ok").length;
  const fdv = s.marketCapBasis?.startsWith("Fully diluted");

  const copyMint = () =>
    navigator.clipboard.writeText(data.mint).then(
      () => toast("Mint address copied"),
      () => toast("Could not copy the address"),
    );
  const copyMemo = () =>
    navigator.clipboard
      .writeText(
        memoToText(memo, {
          label,
          mint: data.mint,
          generatedAt: data.generatedAt,
        }),
      )
      .then(
        () => toast("Memo copied"),
        () => toast("Could not copy the memo"),
      );

  return (
    <div className="mm-page">
      <section
        className="token-header card"
        aria-label="Token identity and market snapshot"
      >
        <div className="token-identity">
          <div className="token-logo" aria-hidden="true">
            {(s.symbol ?? "?").slice(0, 1).toUpperCase()}
          </div>
          <div>
            <div className="token-title">
              <h2>{label}</h2>
              <span className="network">≋ Solana</span>
            </div>
            <button
              className="address mm-address"
              onClick={copyMint}
              aria-label="Copy mint address"
            >
              {data.mint} <Icon name="copy" size={13} />
            </button>
          </div>
        </div>
        <div className="token-metrics mm-stats">
          <Stat
            label="Price"
            value={s.priceUsd !== null ? fmtPrice(s.priceUsd) : null}
          />
          <Stat
            label={fdv ? "FDV" : "Market cap"}
            value={s.marketCapUsd !== null ? fmtUsd(s.marketCapUsd) : null}
            note={fdv ? "Market cap unavailable" : s.marketCapBasis}
          />
          <Stat
            label="24h volume"
            value={s.volume24hUsd !== null ? fmtUsd(s.volume24hUsd) : null}
          />
          <Stat
            label="Liquidity"
            value={s.liquidityUsd !== null ? fmtUsd(s.liquidityUsd) : null}
            note={s.liquidityBasis}
          />
        </div>
        <div className="token-action">
          <Attribution />
        </div>
      </section>

      <section className={`card mm-hero ${tone}`} aria-label="Verdict">
        <div className="mm-hero-main">
          <span className="mm-eyebrow">Risk verdict</span>
          {insufficient ? (
            <h1 className="mm-verdict-word small">
              Not enough reliable data for a verdict
            </h1>
          ) : (
            <h1 className="mm-verdict-word">
              <span className="sr-only">Verdict:</span> {a.verdict}
            </h1>
          )}
          <p>{verdictTagline(a)}</p>
        </div>
        <div className="mm-hero-score" role="group" aria-label="Risk score">
          <span className="mm-eyebrow">Risk score</span>
          {insufficient || a.riskScore === null ? (
            <>
              <strong>—</strong>
              <small>no score issued</small>
            </>
          ) : (
            <>
              <strong>
                {a.riskScore}
                <em>/100</em>
              </strong>
              <small>higher means more risk</small>
            </>
          )}
        </div>
        <div className="mm-hero-conf">
          {insufficient ? (
            <div className="mm-confidence">
              <div>
                <span>Confidence</span>
                <strong>—</strong>
              </div>
              <small>Not applicable without a verdict</small>
            </div>
          ) : (
            <ConfidenceMeter value={a.confidence} />
          )}
          <small>
            Data coverage {Math.round(a.method.coverage * 100)}%
            {a.unavailable.length
              ? ` · ${a.unavailable.length} check${a.unavailable.length === 1 ? "" : "s"} unavailable`
              : ""}
          </small>
          <small>Generated {fmtTime(data.generatedAt)}</small>
        </div>
      </section>

      {noMarketData && (
        <Callout
          tone="info"
          title="CoinGecko has no on-chain market data for this token"
        >
          <p>
            {mintVerified
              ? "The address is a token mint on Solana, but CoinGecko"
              : "CoinGecko"}{" "}
            returned no market data or pools for it. It may be brand new,
            untraded, or not indexed yet.
          </p>
          <p className="mm-next">
            Next step: try again later, since new tokens can take time to be
            indexed, or verify the token on a block explorer.
          </p>
        </Callout>
      )}

      {insufficient && (
        <Callout tone="notice" title="Why there is no verdict">
          <ul className="mm-list plain">
            {a.insufficientReasons.map((r) => (
              <li key={r}>
                <div>{r}</div>
              </li>
            ))}
          </ul>
          <p className="mm-next">
            Next step: some sources were unavailable. Re-run the analysis in a
            minute, or verify the token independently.
          </p>
          <div className="mm-actions">
            <button className="button secondary" onClick={onRerun}>
              <Icon name="spark" size={15} /> Re-run analysis
            </button>
          </div>
        </Callout>
      )}

      {notListed && !insufficient && (
        <Callout tone="info" title="Not listed on CoinGecko">
          <p>
            CoinGecko has no coin listing for this mint, so exchange tickers and
            a CoinGecko market cap are not available. Prices and volume rest on
            DEX data alone.
          </p>
          <p className="mm-next">
            Next step: compare quotes across several DEX aggregators before
            trading. <a href="#finding-venue_coverage">See venue coverage</a>
          </p>
        </Callout>
      )}

      <section className="card mm-card" aria-labelledby="exec-title">
        <h2 id="exec-title" className="mm-h">
          Executive summary
        </h2>
        <Prose items={memo.executiveSummary} a={a} />
      </section>

      <div className="mm-callouts">
        <Callout tone="action" title="Recommended action">
          <ActionList items={memo.recommendedActions} a={a} icon="arrow" />
        </Callout>
        <Callout tone="guard" title="Pre-trade guardrails">
          <ActionList items={memo.guardrails} a={a} icon="check" />
          <p className="mm-note">
            Saving guardrails and alerts is an upcoming feature.
          </p>
          <div className="mm-actions">
            <button className="button secondary" onClick={copyMemo}>
              <Icon name="copy" size={15} /> Copy memo
            </button>
            <button className="button secondary" onClick={onRerun}>
              <Icon name="spark" size={15} /> Re-run analysis
            </button>
          </div>
        </Callout>
      </div>

      <div className="mm-layout">
        <div className="mm-main">
          {memo.sections.map((sec) => (
            <details className="card mm-card mm-section" key={sec.id} open>
              <summary>
                <h3>{sec.title}</h3>
              </summary>
              {sec.sentences.map((sent) => {
                const id = sent.findingIds[0];
                const f = a.findings.find((x) => x.id === id);
                const u = a.unavailable.find((x) => x.id === id);
                return f ? (
                  <FindingCard key={id} f={f} />
                ) : u ? (
                  <UnavailableCard key={id} u={u} />
                ) : null;
              })}
            </details>
          ))}

          <details className="card mm-card">
            <summary>
              <h3>Show all metrics ({memo.evidence.length})</h3>
            </summary>
            <div className="mm-scroll">
              <table className="mm-evidence">
                <thead>
                  <tr>
                    <th>Check</th>
                    <th>Metric</th>
                    <th>Value</th>
                    <th>Source</th>
                    <th>As of</th>
                    <th>Confidence</th>
                  </tr>
                </thead>
                <tbody>
                  {memo.evidence.map((e, i) => (
                    <tr key={i}>
                      <td data-label="Check">
                        <a href={`#finding-${e.findingId}`}>
                          {titleOf.get(e.findingId) ?? "Related check"}
                        </a>
                      </td>
                      <td data-label="Metric">{e.metric}</td>
                      <td data-label="Value">{e.value}</td>
                      <td data-label="Source" title={e.endpoint}>
                        {e.source}
                      </td>
                      <td data-label="As of">{fmtTime(e.timestamp)}</td>
                      <td data-label="Confidence">
                        {Math.round(e.confidence * 100)}%
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <h4 className="mm-sub">Sources queried</h4>
            <div className="mm-chips">
              {sources.map((src) => (
                <SourceChip key={src.id} source={src} />
              ))}
            </div>
            <Attribution />
          </details>
        </div>

        <aside className="mm-aside">
          <details className="card mm-card">
            <summary>
              <h3>How this verdict is calculated</h3>
            </summary>
            <Prose items={memo.methodology} a={a} />
          </details>

          <details className="card mm-card" open>
            <summary>
              <h3>
                Analysis steps{" "}
                <span className="mm-count">
                  {stepsOk} of {steps.length} succeeded
                </span>
              </h3>
            </summary>
            <AgentTimeline steps={steps} />
          </details>
        </aside>
      </div>

      <p className="mm-foot">
        {memo.disclaimer} <Attribution />
      </p>

      <div className="mm-sticky" role="group" aria-label="Memo actions">
        <button className="button primary" onClick={copyMemo}>
          <Icon name="copy" size={15} /> Copy memo
        </button>
        <button className="button secondary" onClick={onRerun}>
          Re-run
        </button>
      </div>
    </div>
  );
}
