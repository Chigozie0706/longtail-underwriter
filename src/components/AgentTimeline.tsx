import type { StepResult } from '@/types/risk'

const icon: Record<StepResult['status'], string> = { ok: '✓', unavailable: '!', rate_limited: '!', invalid: '!', skipped: '–' }
const word: Record<StepResult['status'], string> = { ok: 'OK', unavailable: 'Unavailable', rate_limited: 'Rate-limited', invalid: 'Invalid response', skipped: 'Skipped' }

/** Real step statuses, taken from the actual upstream calls the server made. */
export function AgentTimeline({ steps }: { steps: StepResult[] }) {
  return (
    <ol className="mm-steps" aria-label="Analysis steps">
      {steps.map((s) => (
        <li key={s.id} className={s.status}>
          <span className="mm-step-icon" aria-hidden="true">{icon[s.status]}</span>
          <div>
            <strong>{s.label}</strong>
            <span>{s.provider}{s.cached ? ' · cached' : ''}{s.ms ? ` · ${s.ms} ms` : ''}</span>
            <em>{word[s.status]}{s.httpStatus ? ` (HTTP ${s.httpStatus})` : ''}: {s.reason}</em>
          </div>
        </li>
      ))}
    </ol>
  )
}
