/** Deterministic (locale-independent) formatters shared by the engine, memo and UI. */

export function fmtUsd(n: number): string {
  const a = Math.abs(n)
  if (a >= 1e9) return `$${(n / 1e9).toFixed(2)}B`
  if (a >= 1e6) return `$${(n / 1e6).toFixed(2)}M`
  if (a >= 1e3) return `$${Math.round(n).toLocaleString('en-US')}`
  return `$${n.toFixed(2)}`
}

export function fmtPrice(n: number): string {
  if (n === 0) return '$0'
  if (n >= 1) return `$${n.toFixed(n >= 100 ? 2 : 4)}`
  if (n >= 1e-6) return `$${n.toPrecision(4)}`
  return `$${n.toExponential(3)}`
}

/** Percent. Default: 1 decimal, or 2 when the value is below 1% (so 0.6% never prints as "0.6%" in one place and "0.60%" in another). */
export function fmtPct(n: number, digits?: number): string {
  const d = digits ?? (n !== 0 && Math.abs(n) < 1 ? 2 : 1)
  return `${n.toFixed(d)}%`
}

export function fmtNum(n: number): string {
  return Math.round(n).toLocaleString('en-US')
}

export function fmtMultiple(n: number): string {
  return `${n.toFixed(n >= 100 ? 0 : 1)}x`
}

/** ISO string -> "2026-12-10 03:21 UTC" */
export function fmtTime(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC`
}
