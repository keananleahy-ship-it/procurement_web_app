import { Badge } from '@/components/ui/badge'
import {
  PRICE_AGING_DAYS,
  PRICE_STALE_DAYS,
  priceAgeDays,
  priceFreshness,
} from '@/lib/price-freshness'
import { cn } from '@/lib/utils'

function monthsLabel(days: number) {
  const months = Math.floor(days / 30)
  return months >= 1 ? `${months} mo old` : `${days} days old`
}

// Renders nothing for current quotes so only questionable prices draw the eye.
export function PriceAgeBadge({
  effectiveDate,
  className,
}: {
  effectiveDate: string | null
  className?: string
}) {
  const freshness = priceFreshness(effectiveDate)
  const age = priceAgeDays(effectiveDate)
  if (freshness === 'current') return null

  if (freshness === 'unknown') {
    return (
      <Badge
        variant="outline"
        className={cn('font-normal text-muted-foreground', className)}
        title="No effective date recorded; confirm this price with the vendor"
      >
        Undated
      </Badge>
    )
  }

  const stale = freshness === 'stale'
  return (
    <Badge
      variant="outline"
      className={cn(
        'font-normal',
        stale
          ? 'border-destructive/40 text-destructive'
          : 'border-warning/50 text-warning-foreground',
        className,
      )}
      title={
        stale
          ? `Older than ${PRICE_STALE_DAYS} days. Treat this price as unreliable until the vendor confirms it.`
          : `Older than ${PRICE_AGING_DAYS} days. The vendor may have repriced since.`
      }
    >
      {stale ? 'Stale' : 'Aging'} · {age !== null ? monthsLabel(age) : ''}
    </Badge>
  )
}
