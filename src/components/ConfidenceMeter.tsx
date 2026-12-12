export function ConfidenceMeter({ value, label = 'Confidence' }: { value: number; label?: string }) {
  const pct = Math.round(value * 100)
  return (
    <div className="mm-confidence">
      <div><span>{label}</span><strong>{pct}%</strong></div>
      <div className="mm-meter" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}><span style={{ width: `${pct}%` }} /></div>
    </div>
  )
}
