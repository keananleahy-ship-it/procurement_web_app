// Age thresholds (days since the quote's effective date).
export const PRICE_AGING_DAYS = 90
export const PRICE_STALE_DAYS = 180

export type PriceFreshness = 'current' | 'aging' | 'stale' | 'unknown'

const DAY_MS = 86_400_000

export function priceAgeDays(
  effectiveDate: string | null,
  today: Date = new Date(),
): number | null {
  if (!effectiveDate) return null
  const then = Date.parse(`${effectiveDate.slice(0, 10)}T00:00:00Z`)
  if (Number.isNaN(then)) return null
  const now = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate())
  return Math.max(0, Math.floor((now - then) / DAY_MS))
}

export function priceFreshness(
  effectiveDate: string | null,
  today?: Date,
): PriceFreshness {
  const age = priceAgeDays(effectiveDate, today)
  if (age === null) return 'unknown'
  if (age > PRICE_STALE_DAYS) return 'stale'
  if (age > PRICE_AGING_DAYS) return 'aging'
  return 'current'
}
