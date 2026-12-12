import type { VerdictOrInsufficient } from '@/types/risk'

const cls: Record<VerdictOrInsufficient, string> = { Monitor: 'monitor', Caution: 'caution', Avoid: 'avoid', 'Insufficient data': 'insufficient' }

export function VerdictBadge({ verdict }: { verdict: VerdictOrInsufficient }) {
  return <span className={`mm-badge ${cls[verdict]}`}><i aria-hidden="true" />{verdict}</span>
}
