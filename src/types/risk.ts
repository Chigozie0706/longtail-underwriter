import type { Provider, SourceRef } from './market'

export type Severity = 'low' | 'medium' | 'high' | 'critical'
export type Verdict = 'Monitor' | 'Caution' | 'Avoid'
export type VerdictOrInsufficient = Verdict | 'Insufficient data'

export type CheckCategory =
  | 'liquidity'
  | 'cross_venue'
  | 'market_activity'
  | 'concentration'
  | 'token_controls'
  | 'volatility'
  | 'data_quality'

export interface Metric {
  key: string
  label: string
  value: number | string | boolean | null
  /** Human-readable rendering of the value, produced by the engine. */
  display: string
}

/**
 * One evaluated check.
 * `status: 'clear'` means the check ran and found nothing material (severity is then reported as 'low',
 * with zero risk points). `weight: 0` marks informational findings that are not part of the score.
 */
export interface Finding {
  id: string
  title: string
  category: CheckCategory
  status: 'flagged' | 'clear'
  severity: Severity
  explanation: string
  metrics: Metric[]
  sources: SourceRef[]
  /** Oldest as-of time among the sources used (data timestamp, else fetch time). */
  dataTimestamp: string
  confidence: number
  recommendedAction: string
  weight: number
  riskPoints: number
}

export interface UnavailableCheck {
  id: string
  title: string
  category: CheckCategory
  weight: number
  reason: string
  needs: string[]
}

export interface EscalationResult {
  id: string
  description: string
  minimumVerdict: Verdict
  raisedVerdict: boolean
}

export interface RiskAssessment {
  verdict: VerdictOrInsufficient
  riskScore: number | null
  confidence: number
  baseVerdict: Verdict | null
  findings: Finding[]
  unavailable: UnavailableCheck[]
  escalations: EscalationResult[]
  insufficientReasons: string[]
  method: {
    totalWeight: number
    evaluatedWeight: number
    coverage: number
    meanConfidence: number
    bands: { monitorBelow: number; cautionBelow: number }
  }
}

export interface MemoSentence {
  text: string
  /** Ids of the findings / unavailable checks this sentence is derived from. Never empty. */
  findingIds: string[]
}

export interface MemoSection {
  id: 'market_integrity' | 'liquidity' | 'cross_venue' | 'holders_security' | 'data_gaps'
  title: string
  sentences: MemoSentence[]
}

export interface EvidenceItem {
  findingId: string
  metric: string
  value: string
  source: string
  endpoint: string
  timestamp: string
  confidence: number
}

export interface Memo {
  verdict: VerdictOrInsufficient
  riskScore: number | null
  confidence: number
  executiveSummary: MemoSentence[]
  sections: MemoSection[]
  recommendedActions: MemoSentence[]
  guardrails: MemoSentence[]
  evidence: EvidenceItem[]
  methodology: MemoSentence[]
  disclaimer: string
}

export type StepStatus = 'ok' | 'unavailable' | 'rate_limited' | 'invalid' | 'skipped'

export interface StepResult {
  id: string
  label: string
  provider: Provider | 'Engine'
  endpoint: string
  status: StepStatus
  httpStatus: number | null
  reason: string
  ms: number
  cached: boolean
  at: string
}

export interface Snapshot {
  name: string | null
  symbol: string | null
  priceUsd: number | null
  marketCapUsd: number | null
  marketCapBasis: string | null
  fdvUsd: number | null
  volume24hUsd: number | null
  liquidityUsd: number | null
  /** Which figure `liquidityUsd` is: CoinGecko's reported aggregate, or summed pool reserves. */
  liquidityBasis: string | null
  sourceIds: string[]
}

export type AnalysisErrorCode =
  | 'invalid_mint'
  | 'mint_not_found'
  | 'not_a_token_mint'
  | 'rate_limited'
  | 'not_configured'
  | 'bad_request'
  | 'internal_error'

export type AnalysisResponse =
  | {
      ok: true
      mint: string
      generatedAt: string
      snapshot: Snapshot
      steps: StepResult[]
      sources: SourceRef[]
      assessment: RiskAssessment
      memo: Memo
    }
  | { ok: false; error: { code: AnalysisErrorCode; message: string; retryAfterSec?: number } }
