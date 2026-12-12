import { fmtTime } from '@/lib/format'
import type { SourceRef } from '@/types/market'

/** One data source: provider, endpoint template, and the as-of / fetch time. */
export function SourceChip({ source }: { source: SourceRef }) {
  const asOf = source.dataTimestamp ?? source.fetchedAt
  return (
    <span className="mm-chip" title={`${source.provider} · ${source.endpoint} · ${source.dataTimestamp ? 'data as of' : 'fetched'} ${fmtTime(asOf)}`}>
      <b>{source.provider}</b>
      <code>{source.endpoint}</code>
      <time dateTime={asOf}>{fmtTime(asOf)}</time>
    </span>
  )
}
