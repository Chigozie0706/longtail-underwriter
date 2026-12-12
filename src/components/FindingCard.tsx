import { fmtTime } from '@/lib/format'
import type { Finding, UnavailableCheck } from '@/types/risk'
import { SourceChip } from './SourceChip'

/** Severity chip: always the severity WORD plus color, never color alone. */
export function chipFor(f: Pick<Finding, 'status' | 'severity' | 'weight'>): { label: string; tone: string } {
  if (f.weight === 0) return { label: 'Info', tone: 'info' }
  if (f.status === 'clear') return { label: 'None', tone: 'none' }
  return { label: f.severity.charAt(0).toUpperCase() + f.severity.slice(1), tone: f.severity }
}

/** One-line scan summary built from the finding's first metrics. */
const summaryLine = (f: Finding) => f.metrics.slice(0, 3).map((m) => `${m.label}: ${m.display}`).join('  ·  ')

export function FindingCard({ f }: { f: Finding }) {
  const chip = chipFor(f)
  return (
    <article className={`mm-finding tone-${chip.tone}`} id={`finding-${f.id}`}>
      <header>
        <span className={`mm-sev ${chip.tone}`}>{chip.label}</span>
        <h4>{f.title}</h4>
        <small>{Math.round(f.confidence * 100)}% confidence</small>
      </header>
      <p className="mm-keyline">{summaryLine(f)}</p>
      <p className="mm-explain">{f.explanation}</p>
      <details>
        <summary>Details, sources and recommended action</summary>
        <div className="mm-scroll">
          <table>
            <thead><tr><th>Metric</th><th>Value</th></tr></thead>
            <tbody>{f.metrics.map((m) => <tr key={m.key}><td>{m.label}</td><td>{m.display}</td></tr>)}</tbody>
          </table>
        </div>
        <div className="mm-chips">{f.sources.map((s) => <SourceChip key={s.id} source={s} />)}</div>
        <p className="mm-meta">Data as of {fmtTime(f.dataTimestamp)}{f.weight ? ` · scoring weight ${f.weight}, risk points ${f.riskPoints}` : ' · not part of the score'}</p>
        <p className="mm-action"><strong>Recommended action:</strong> {f.recommendedAction}</p>
      </details>
    </article>
  )
}

export function UnavailableCard({ u }: { u: UnavailableCheck }) {
  return (
    <article className="mm-finding tone-na" id={`finding-${u.id}`}>
      <header>
        <span className="mm-sev na">Unavailable</span>
        <h4>{u.title}</h4>
        <small>not scored</small>
      </header>
      <p className="mm-explain">{u.reason}</p>
    </article>
  )
}
