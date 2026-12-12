/**
 * Best-effort in-memory sliding-window rate limiter.
 * On serverless hosts each instance has its own memory, so this limits bursts per instance, not globally.
 * It exists to protect the CoinGecko quota from accidental loops, not as abuse prevention.
 */
const hits = new Map<string, number[]>()
const MAX_KEYS = 2_000

export function rateLimit(key: string, limit: number, windowMs: number, now = Date.now()): { allowed: boolean; retryAfterSec: number } {
  const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs)
  if (recent.length >= limit) {
    hits.set(key, recent)
    return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((windowMs - (now - recent[0])) / 1000)) }
  }
  recent.push(now)
  hits.set(key, recent)
  if (hits.size > MAX_KEYS) {
    for (const [k, v] of hits) if (v.every((t) => now - t >= windowMs)) hits.delete(k)
  }
  return { allowed: true, retryAfterSec: 0 }
}

export function __resetRateLimitForTests() {
  hits.clear()
}
