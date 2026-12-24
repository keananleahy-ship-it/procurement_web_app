'use client'

import { useMemo, useState } from 'react'
import { Search } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { DataPagination } from '@/components/data-pagination'
import { PriceAgeBadge } from '@/components/price-age-badge'
import { formatCurrency, formatDate, formatNumber } from '@/lib/format'
import { cn } from '@/lib/utils'
import type { AuditRow } from '@/lib/billing-audit'

type Status = 'over' | 'under' | 'units' | 'match' | 'no_price' | 'no_purchase' | 'no_cost'

const PAGE_SIZE = 50
// Beyond 3x either way the gap is almost always a pack or unit data problem,
// not a mis-billed invoice.
const UNIT_SUSPECT = 3

const TABS: { id: Status; label: string; hint: string }[] = [
  { id: 'over', label: 'Overbilled', hint: 'Paid above the sheet' },
  { id: 'under', label: 'Underbilled', hint: 'Paid below the sheet' },
  { id: 'units', label: 'Check units', hint: 'Gap over 3x, likely pack or unit data' },
  { id: 'match', label: 'Matches sheet', hint: 'Within tolerance' },
  { id: 'no_price', label: 'Bought, no price sheet', hint: 'Purchased with no sheet here' },
  { id: 'no_purchase', label: 'Sheet, never bought', hint: 'Priced with no purchases here' },
  { id: 'no_cost', label: 'No paid cost', hint: 'Purchased, cost not reported' },
]

function statusOf(r: AuditRow, tolerance: number): Status {
  if (r.kind !== 'compared') return r.kind
  const ratio = r.ratio ?? 1
  if (ratio > UNIT_SUSPECT || ratio < 1 / UNIT_SUSPECT) return 'units'
  if (Math.abs(ratio - 1) <= tolerance) return 'match'
  return ratio > 1 ? 'over' : 'under'
}

function perUnit(value: number | null, unit: string | null) {
  if (value == null) return null
  return `${formatCurrency(value)}${unit ? ` / ${unit.toLowerCase()}` : ''}`
}

function compactCurrency(value: number) {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    notation: Math.abs(value) >= 100_000 ? 'compact' : 'standard',
    maximumFractionDigits: Math.abs(value) >= 100_000 ? 1 : 0,
  }).format(value)
}

export function BillingAuditView({ rows }: { rows: AuditRow[] }) {
  const [tab, setTab] = useState<Status>('over')
  const [tolerance, setTolerance] = useState('0.02')
  const [location, setLocation] = useState('all')
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)

  const tol = Number(tolerance)
  const locations = useMemo(
    () => Array.from(new Set(rows.map((r) => r.location))).sort(),
    [rows],
  )

  const scoped = useMemo(() => {
    const q = query.trim().toLowerCase()
    return rows
      .filter((r) => location === 'all' || r.location === location)
      .filter(
        (r) =>
          !q ||
          r.name.toLowerCase().includes(q) ||
          (r.sku ?? '').toLowerCase().includes(q) ||
          (r.offerVendor ?? '').toLowerCase().includes(q),
      )
      .map((r) => ({ row: r, status: statusOf(r, tol) }))
  }, [rows, location, query, tol])

  const summary = useMemo(() => {
    const s = Object.fromEntries(
      TABS.map((t) => [t.id, { count: 0, dollars: 0 }]),
    ) as Record<Status, { count: number; dollars: number }>
    for (const { row, status } of scoped) {
      s[status].count += 1
      if (status === 'no_price') s[status].dollars += row.spend ?? 0
      else if (status !== 'no_purchase') s[status].dollars += row.impact ?? 0
    }
    return s
  }, [scoped])

  const visible = useMemo(() => {
    const list = scoped.filter((x) => x.status === tab).map((x) => x.row)
    if (tab === 'no_price') return list.sort((a, b) => (b.spend ?? 0) - (a.spend ?? 0))
    if (tab === 'no_purchase')
      return list.sort((a, b) => (b.offerDate ?? '').localeCompare(a.offerDate ?? ''))
    if (tab === 'no_cost')
      return list.sort((a, b) => (b.annualVolume ?? 0) - (a.annualVolume ?? 0))
    return list.sort((a, b) => Math.abs(b.impact ?? 0) - Math.abs(a.impact ?? 0))
  }, [scoped, tab])

  const pageRows = visible.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)
  const reset = () => setPage(1)

  return (
    <div className="flex flex-col gap-6 p-6">
      <section aria-label="Audit summary" className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-border bg-border md:grid-cols-4">
        <SummaryCell
          label="Overbilled"
          value={compactCurrency(summary.over.dollars)}
          detail={`${formatNumber(summary.over.count)} items · est. per year`}
          tone="bad"
          active={tab === 'over'}
          onClick={() => { setTab('over'); reset() }}
        />
        <SummaryCell
          label="Underbilled"
          value={compactCurrency(Math.abs(summary.under.dollars))}
          detail={`${formatNumber(summary.under.count)} items · est. per year`}
          tone="neutral"
          active={tab === 'under'}
          onClick={() => { setTab('under'); reset() }}
        />
        <SummaryCell
          label="Bought, no price sheet"
          value={compactCurrency(summary.no_price.dollars)}
          detail={`${formatNumber(summary.no_price.count)} items · annual spend`}
          tone="warn"
          active={tab === 'no_price'}
          onClick={() => { setTab('no_price'); reset() }}
        />
        <SummaryCell
          label="Sheet, never bought"
          value={formatNumber(summary.no_purchase.count)}
          detail="priced items with no purchases"
          tone="neutral"
          active={tab === 'no_purchase'}
          onClick={() => { setTab('no_purchase'); reset() }}
        />
      </section>

      <div className="flex flex-col gap-3">
        <div role="tablist" aria-label="Audit status" className="flex flex-wrap gap-2">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              title={t.hint}
              onClick={() => { setTab(t.id); reset() }}
              className={cn(
                'inline-flex items-center gap-2 rounded-md border px-3 py-1.5 text-sm transition-colors',
                tab === t.id
                  ? 'border-primary bg-primary text-primary-foreground'
                  : 'border-border bg-card text-foreground hover:bg-muted',
              )}
            >
              {t.label}
              <span className={cn('tabular-nums text-xs', tab === t.id ? 'opacity-80' : 'text-muted-foreground')}>
                {formatNumber(summary[t.id].count)}
              </span>
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="relative min-w-64 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input
              value={query}
              onChange={(e) => { setQuery(e.target.value); reset() }}
              placeholder="Search product, part no., or vendor"
              aria-label="Search"
              className="pl-9"
            />
          </div>
          <Select value={location} onValueChange={(v) => { if (v) setLocation(v); reset() }}>
            <SelectTrigger className="w-48" aria-label="Location">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All locations</SelectItem>
              {locations.map((l) => (
                <SelectItem key={l} value={l}>{l}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={tolerance} onValueChange={(v) => { if (v) setTolerance(v); reset() }}>
            <SelectTrigger className="w-44" aria-label="Match tolerance">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="0.005">Tolerance ±0.5%</SelectItem>
              <SelectItem value="0.02">Tolerance ±2%</SelectItem>
              <SelectItem value="0.05">Tolerance ±5%</SelectItem>
              <SelectItem value="0.1">Tolerance ±10%</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="overflow-hidden rounded-lg border border-border bg-card">
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="min-w-72">Product</TableHead>
                <TableHead>Location</TableHead>
                <TableHead className="text-right">Paid</TableHead>
                <TableHead className="text-right">Price sheet</TableHead>
                <TableHead className="text-right">Variance</TableHead>
                <TableHead className="text-right">Annual volume</TableHead>
                <TableHead className="text-right">
                  {tab === 'no_price' ? 'Annual spend' : 'Est. annual impact'}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {pageRows.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={7} className="py-12 text-center text-sm text-muted-foreground">
                    Nothing in this group for the current filters.
                  </TableCell>
                </TableRow>
              ) : (
                pageRows.map((r) => <AuditTableRow key={r.key} row={r} />)
              )}
            </TableBody>
          </Table>
        </div>
        <DataPagination
          page={page}
          pageSize={PAGE_SIZE}
          total={visible.length}
          onPageChange={setPage}
          label="items"
        />
      </div>

      <p className="text-xs leading-relaxed text-muted-foreground text-pretty">
        Paid is the most recent invoice cost when the source reports it, otherwise the period average. The sheet is the
        latest active quote for the same product at that location (or network-wide), before freight. Costs reported per
        drum, pail, or case are restated per unit automatically. Impact = (paid - sheet) x annual volume, an estimate.
      </p>
    </div>
  )
}

function SummaryCell({
  label,
  value,
  detail,
  tone,
  active,
  onClick,
}: {
  label: string
  value: string
  detail: string
  tone: 'bad' | 'warn' | 'neutral'
  active: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        'flex flex-col items-start gap-1 bg-card px-5 py-4 text-left transition-colors hover:bg-muted',
        active && 'bg-muted',
      )}
    >
      <span className="text-sm text-muted-foreground">{label}</span>
      <span
        className={cn(
          'text-2xl font-semibold tabular-nums tracking-tight',
          tone === 'bad' && 'text-destructive',
          tone === 'warn' && 'text-warning-foreground',
          tone === 'neutral' && 'text-foreground',
        )}
      >
        {value}
      </span>
      <span className="text-xs text-muted-foreground">{detail}</span>
    </button>
  )
}

function AuditTableRow({ row: r }: { row: AuditRow }) {
  const unit = r.baseUnit
  const variancePct = r.ratio != null ? (r.ratio - 1) * 100 : null
  const varianceAbs = r.paid != null && r.offer != null ? r.paid - r.offer : null

  return (
    <TableRow>
      <TableCell className="align-top">
        <div className="flex flex-col gap-0.5">
          <span className="font-medium text-foreground">{r.name}</span>
          <span className="text-xs text-muted-foreground">
            {[r.sku, r.category, r.packageType].filter(Boolean).join(' · ') || '—'}
          </span>
        </div>
      </TableCell>
      <TableCell className="align-top text-sm">{r.location}</TableCell>

      <TableCell className="align-top text-right">
        {r.paid != null ? (
          <div className="flex flex-col items-end gap-0.5">
            <span className="tabular-nums">{perUnit(r.paid, unit)}</span>
            <span className="text-xs text-muted-foreground">
              {r.paidBasis === 'last' ? `Last ${formatDate(r.paidDate)}` : 'Period avg'}
                  {r.paidPerContainer && ` · per ${r.packageType?.toLowerCase() ?? 'pack'} / ${formatNumber(Math.round((r.containerSize ?? r.packSize) * 100) / 100)}`}
                  {r.paidPerQuart && ' · per qt × 4'}
            </span>
          </div>
        ) : (
          <span className="text-sm text-muted-foreground">
            {r.kind === 'no_purchase' ? 'Not purchased' : 'No cost reported'}
          </span>
        )}
      </TableCell>

      <TableCell className="align-top text-right">
        {r.offer != null ? (
          <div className="flex flex-col items-end gap-1">
            <span className="tabular-nums">{perUnit(r.offer, unit)}</span>
            <span className="text-xs text-muted-foreground">
              {r.offerVendor}
                  {r.offerNetworkWide && r.kind !== 'no_purchase' ? ' · network-wide' : ''}
                  {r.offerPerContainer && r.containerSize ? ` · per ${r.packageType?.toLowerCase() ?? 'container'} / ${r.containerSize}` : ''}
              {' · '}
              {formatDate(r.offerDate)}
            </span>
            <PriceAgeBadge effectiveDate={r.offerDate} />
          </div>
        ) : (
          <div className="flex flex-col items-end gap-0.5">
            <span className="text-sm text-muted-foreground">No price sheet</span>
            {r.elsewhere && (
              <span className="text-xs text-muted-foreground">
                {`${perUnit(r.elsewhere.price, unit)} at ${r.elsewhere.location}`}
              </span>
            )}
          </div>
        )}
      </TableCell>

      <TableCell className="align-top text-right">
        {variancePct != null && varianceAbs != null ? (
          <div className="flex flex-col items-end gap-0.5">
            <Badge
              variant="outline"
              className={cn(
                'tabular-nums font-normal',
                variancePct > 0
                  ? 'border-destructive/40 text-destructive'
                  : 'border-border text-foreground',
              )}
            >
              {variancePct > 0 ? '+' : ''}
              {variancePct.toFixed(1)}%
            </Badge>
            <span className="text-xs tabular-nums text-muted-foreground">
              {varianceAbs > 0 ? '+' : ''}
              {formatCurrency(varianceAbs)}
            </span>
          </div>
        ) : (
          <span className="text-muted-foreground">—</span>
        )}
      </TableCell>

      <TableCell className="align-top text-right tabular-nums text-sm">
        {r.annualVolume != null ? formatNumber(Math.round(r.annualVolume)) : '—'}
      </TableCell>

      <TableCell className="align-top text-right tabular-nums">
        {r.kind === 'no_price'
          ? r.spend != null
            ? formatCurrency(r.spend)
            : '—'
          : r.impact != null
            ? (
              <span className={cn(r.impact > 0 && 'text-destructive')}>
                {r.impact > 0 ? '+' : ''}
                {formatCurrency(r.impact)}
              </span>
            )
            : '—'}
      </TableCell>
    </TableRow>
  )
}
