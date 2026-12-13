/**
 * Template-based memo generator. No LLM.
 *
 * Every sentence is a fixed template filled only with values computed by the risk engine, and every sentence
 * carries the ids of the findings / unavailable checks it is derived from (`findingIds` is never empty).
 */
import { DISCLAIMER } from './constants'
import { fmtPct, fmtTime, fmtUsd } from './format'
import { MIN_COVERAGE, STALE_AFTER_HOURS, VERDICT_BANDS } from './risk-engine'
import type { EvidenceItem, Finding, Memo, MemoSection, MemoSentence, RiskAssessment, Severity } from '@/types/risk'

const SEV_RANK: Record<Severity, number> = { low: 0, medium: 1, high: 2, critical: 3 }

const SECTION_DEFS: Array<{ id: MemoSection['id']; title: string; checks: string[] }> = [
  { id: 'market_integrity', title: 'Market-integrity signals', checks: ['trading_activity', 'volume_liquidity_ratio', 'trade_concentration', 'volatility', 'onchain_activity'] },
  { id: 'liquidity', title: 'Liquidity reality check', checks: ['liquidity_depth', 'liquidity_vs_valuation', 'pool_concentration'] },
  { id: 'cross_venue', title: 'Cross-venue consistency', checks: ['venue_coverage', 'price_consistency'] },
  { id: 'holders_security', title: 'Holder and security risks', checks: ['holder_concentration', 'holder_trend', 'mint_authority', 'freeze_and_extensions'] },
  { id: 'data_gaps', title: 'Data availability and freshness', checks: ['data_quality'] },
]

const TAGLINES: Record<string, string> = {
  Monitor: 'The checks that ran found no material risk signals. This is not a guarantee of safety.',
  Caution: 'Elevated risk signals were found. Verify the flagged items before trading.',
  Avoid: 'Conditions where exits may be difficult or the data cannot be relied on.',
  'Insufficient data': 'Missing data sources are listed below. This is not a sign that the token is safe.',
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many)

/**
 * One-line subtitle under the verdict. A Monitor verdict can still contain flagged checks (the score is weight-based),
 * so the "no material risk signals" wording is only used when no scored check is flagged medium or higher.
 */
export function verdictTagline(a: RiskAssessment): string {
  if (a.verdict === 'Monitor') {
    const flagged = a.findings.filter((f) => f.weight > 0 && f.status === 'flagged')
    const high = flagged.filter((f) => SEV_RANK[f.severity] >= SEV_RANK.high).length
    const medium = flagged.filter((f) => f.severity === 'medium').length
    if (high) return `Overall risk is low, but ${high} ${plural(high, 'check raised a high-severity flag', 'checks raised high-severity flags')}. Review ${plural(high, 'it', 'them')} below.`
    if (medium) return `Overall risk is low, but ${medium} ${plural(medium, 'check raised a medium-severity flag', 'checks raised medium-severity flags')}. Review ${plural(medium, 'it', 'them')} below.`
  }
  return TAGLINES[a.verdict]
}

const bySeverity = (a: Finding, b: Finding) => SEV_RANK[b.severity] - SEV_RANK[a.severity] || b.riskPoints - a.riskPoints

const sentence = (text: string, findingIds: string[], fallback: string[]): MemoSentence => ({
  text,
  findingIds: findingIds.length ? findingIds : fallback,
})

export function generateMemo(a: RiskAssessment, label: string): Memo {
  const scored = a.findings.filter((f) => f.weight > 0)
  const flagged = scored.filter((f) => f.status === 'flagged').sort(bySeverity)
  const allIds = a.findings.map((f) => f.id)
  const scoredIds = scored.map((f) => f.id)
  const unavailableIds = a.unavailable.map((u) => u.id)
  const anyIds = scoredIds.length ? scoredIds : allIds
  const insufficient = a.verdict === 'Insufficient data'
  const pct = (x: number) => fmtPct(x * 100, 0)

  // ---------- executive summary
  const executiveSummary: MemoSentence[] = []
  if (insufficient) {
    executiveSummary.push(
      sentence(
        `The deterministic checks could not gather enough reliable data to issue a verdict for ${label}. ${a.insufficientReasons.join(' ')}`,
        unavailableIds,
        allIds,
      ),
    )
    executiveSummary.push(sentence('No verdict is shown, and the absence of a verdict should not be read as a sign that the token is safe.', unavailableIds, allIds))
  } else {
    executiveSummary.push(
      sentence(
        `${label}: the deterministic rules produced ${a.verdict === 'Avoid' ? 'an' : 'a'} ${a.verdict} verdict with a risk score of ${a.riskScore}/100 and ${pct(a.confidence)} confidence.`,
        anyIds,
        allIds,
      ),
    )
    executiveSummary.push(
      flagged.length
        ? sentence(
            `${flagged.length} of ${scored.length} evaluated checks raised a flag; the most significant were ${flagged
              .slice(0, 3)
              .map((f) => `${f.title.toLowerCase()} (${f.severity})`)
              .join(', ')}.`,
            flagged.slice(0, 3).map((f) => f.id),
            allIds,
          )
        : sentence(`None of the ${scored.length} evaluated checks raised a flag.`, anyIds, allIds),
    )
    for (const e of a.escalations.filter((x) => x.raisedVerdict)) {
      const ids =
        e.id === 'unexitable_liquidity' ? ['liquidity_depth']
        : e.id === 'mint_authority_with_thin_liquidity' ? ['mint_authority', 'liquidity_depth']
        : e.id === 'critical_finding' ? scored.filter((f) => f.status === 'flagged' && f.severity === 'critical').map((f) => f.id)
        : scored.filter((f) => f.status === 'flagged' && SEV_RANK[f.severity] >= SEV_RANK.high).map((f) => f.id)
      executiveSummary.push(sentence(`Escalation rule applied: ${e.description}`, ids, allIds))
    }
  }
  if (a.unavailable.length) {
    executiveSummary.push(
      sentence(
        `${a.unavailable.length} check${a.unavailable.length === 1 ? '' : 's'} could not be evaluated (${a.unavailable.map((u) => u.title.toLowerCase()).join(', ')}) and ${a.unavailable.length === 1 ? 'was' : 'were'} excluded from the score; confidence reflects ${pct(a.method.coverage)} data coverage.`,
        unavailableIds,
        allIds,
      ),
    )
  }

  // ---------- sections
  const sections: MemoSection[] = SECTION_DEFS.map((def) => {
    const sentences: MemoSentence[] = []
    for (const id of def.checks) {
      const f = a.findings.find((x) => x.id === id)
      const u = a.unavailable.find((x) => x.id === id)
      if (f) {
        const tag = f.weight === 0 ? 'for reference' : f.status === 'clear' ? 'no flag' : `${f.severity} severity`
        sentences.push({ text: `${f.title} (${tag}): ${f.explanation}`, findingIds: [f.id] })
      } else if (u) {
        sentences.push({ text: `${u.title} could not be evaluated and is excluded from the score. ${u.reason}`, findingIds: [u.id] })
      }
    }
    return { id: def.id, title: def.title, sentences }
  })

  // ---------- recommended actions
  const recommendedActions: MemoSentence[] = []
  if (insufficient) {
    recommendedActions.push(sentence('There is not enough reliable data for a verdict. Do not trade on the assumption that the token is clear; re-run the analysis later or verify the token independently.', unavailableIds, allIds))
  } else if (a.verdict === 'Avoid') {
    recommendedActions.push(sentence('The rules indicate conditions where exits may be difficult or where supply and market data cannot be relied on. Avoid opening a position unless you can independently verify the flagged items.', flagged.map((f) => f.id), anyIds))
  } else if (a.verdict === 'Caution') {
    recommendedActions.push(sentence('Treat this token as elevated risk: keep any position small and verify the flagged items independently before trading.', flagged.map((f) => f.id), anyIds))
  } else {
    const high = flagged.filter((f) => SEV_RANK[f.severity] >= SEV_RANK.high)
    recommendedActions.push(
      high.length
        ? sentence(`Overall risk is low, but ${high.length} ${plural(high.length, 'check raised a high-severity flag', 'checks raised high-severity flags')}. Verify ${plural(high.length, 'it', 'them')} independently before trading, and stay within the guardrails below.`, high.map((f) => f.id), anyIds)
        : sentence('No scored check raised a high-severity signal. If you trade, stay within the guardrails below and re-run this analysis before adding to a position.', anyIds, allIds),
    )
  }
  for (const f of flagged.slice(0, 5)) recommendedActions.push({ text: `${f.title}: ${f.recommendedAction}`, findingIds: [f.id] })

  // ---------- guardrails (pre-trade, computed from the findings)
  const guardrails: MemoSentence[] = []
  const metricNum = (f: Finding | undefined, key: string) => {
    const v = f?.metrics.find((m) => m.key === key)?.value
    return typeof v === 'number' ? v : null
  }
  const depth = a.findings.find((f) => f.id === 'liquidity_depth')
  const liq = metricNum(depth, 'liquidity_usd')
  const basisMetric = depth?.metrics.find((m) => m.key === 'liquidity_basis')?.value
  const basis = typeof basisMetric === 'string' ? basisMetric : null
  if (depth && liq !== null && liq > 0) {
    guardrails.push({ text: `Keep any single order below about ${fmtUsd(liq * 0.01)}, which is 1% of the ${fmtUsd(liq)} of total liquidity${basis ? ` (${basis.toLowerCase()})` : ''}. This is a rule of thumb: larger orders can move the price noticeably.`, findingIds: [depth.id] })
  }
  const price = a.findings.find((f) => f.id === 'price_consistency' && f.status === 'flagged')
  if (price) guardrails.push({ text: `Compare quotes on at least two venues before trading; the widest measured gap was ${price.metrics.find((m) => m.key === 'max_deviation')?.display}.`, findingIds: [price.id] })
  const mint = a.findings.find((f) => f.id === 'mint_authority' && f.status === 'flagged')
  if (mint) guardrails.push({ text: 'Do not assume a fixed supply while the mint authority is set.', findingIds: [mint.id] })
  const conc = flagged.filter((f) => f.id === 'holder_concentration' || f.id === 'trade_concentration')
  if (conc.length) guardrails.push({ text: 'Re-check holder and trading concentration before adding to the position.', findingIds: conc.map((f) => f.id) })
  const vol = a.findings.find((f) => f.id === 'volatility' && f.status === 'flagged')
  if (vol) guardrails.push({ text: 'Prefer limit orders over market orders given the recent price range.', findingIds: [vol.id] })
  guardrails.push({ text: 'Re-run this analysis immediately before trading; market data changes quickly.', findingIds: ['data_quality'] })

  // ---------- methodology
  const m = a.method
  const methodology: MemoSentence[] = [
    sentence(
      `The risk score is the weight-adjusted share of risk across the ${scored.length} checks that could be evaluated (${m.evaluatedWeight} of ${m.totalWeight} weight points)${a.riskScore !== null ? `: ${a.riskScore}/100` : ''}. Checks without data are excluded rather than assumed.`,
      anyIds,
      allIds,
    ),
    sentence(`Verdict bands are Monitor below ${VERDICT_BANDS.monitorBelow}, Caution from ${VERDICT_BANDS.monitorBelow} to ${VERDICT_BANDS.cautionBelow - 1}, and Avoid at ${VERDICT_BANDS.cautionBelow} or above. Escalation rules can raise a verdict but never lower it. Fewer than ${pct(MIN_COVERAGE)} coverage yields "Insufficient data".`, anyIds, allIds),
    sentence(`Confidence is ${pct(a.confidence)}: ${pct(m.coverage)} of the scoring weight was evaluated, with a weighted mean data confidence of ${pct(m.meanConfidence)} (lower for Beta endpoints, heuristics and data older than ${STALE_AFTER_HOURS} hours).`, anyIds, allIds),
    sentence('A Monitor verdict means these checks found no material signal; it does not mean the token is safe. The signals are market-integrity, liquidity and concentration indicators from public data, not fraud detection or rug-pull prediction.', anyIds, allIds),
  ]

  // ---------- evidence list: one row per metric
  const evidence: EvidenceItem[] = a.findings.flatMap((f) =>
    f.metrics.map((mt) => ({
      findingId: f.id,
      metric: mt.label,
      value: mt.display,
      source: [...new Set(f.sources.map((s) => s.provider))].join(' + '),
      endpoint: f.sources.map((s) => s.endpoint).join(' · '),
      timestamp: f.dataTimestamp,
      confidence: f.confidence,
    })),
  )

  return { verdict: a.verdict, riskScore: a.riskScore, confidence: a.confidence, executiveSummary, sections, recommendedActions, guardrails, evidence, methodology, disclaimer: DISCLAIMER }
}

/** Plain-text export for "Copy memo". Pure formatting of the structured memo. */
export function memoToText(memo: Memo, header: { label: string; mint: string; generatedAt: string }): string {
  const lines: string[] = [
    `LongTail Underwriter risk memo: ${header.label}`,
    `Mint: ${header.mint}`,
    `Generated: ${fmtTime(header.generatedAt)}`,
    `Verdict: ${memo.verdict}${memo.riskScore !== null ? ` | Risk score: ${memo.riskScore}/100` : ''} | Confidence: ${fmtPct(memo.confidence * 100, 0)}`,
    '',
    'EXECUTIVE SUMMARY',
    ...memo.executiveSummary.map((s) => `- ${s.text}`),
    '',
    ...memo.sections.flatMap((sec) => [sec.title.toUpperCase(), ...sec.sentences.map((s) => `- ${s.text}`), '']),
    'RECOMMENDED ACTION',
    ...memo.recommendedActions.map((s) => `- ${s.text}`),
    '',
    'GUARDRAILS',
    ...memo.guardrails.map((s) => `- ${s.text}`),
    '',
    `Sources: ${[...new Set(memo.evidence.map((e) => `${e.source} (${e.endpoint})`))].length} distinct source/endpoint entries; market data by CoinGecko.`,
    memo.disclaimer,
  ]
  return lines.join('\n')
}
