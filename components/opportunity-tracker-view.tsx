'use client'

import { useMemo, useState, useTransition } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { AlertTriangle, Pencil, Trash2 } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useCanEdit } from '@/components/role-provider'
import {
  OpportunityDecisionDialog,
  type DecisionTarget,
} from '@/components/opportunity-decision-dialog'
import { deleteOpportunityDecision } from '@/app/actions/opportunity-decisions'
import { formatCurrency, formatDate } from '@/lib/format'
import { cn } from '@/lib/utils'
import type { AdoptionStatus, TrackedDecision } from '@/lib/opportunity-tracker'

const money0 = (v: number) =>
  new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  }).format(v)

const ADOPTION: Record<AdoptionStatus, { label: string; className: string }> = {
  scheduled: { label: 'Scheduled', className: 'border-border text-muted-foreground' },
  awaiting: { label: 'Awaiting purchases', className: 'border-border text-muted-foreground' },
  adopted: { label: 'Adopted', className: 'border-emerald-600/30 bg-emerald-50 text-emerald-800' },
  leaking: { label: 'Leakage', className: 'border-amber-600/30 bg-amber-50 text-amber-800' },
}

type Tab = 'acted' | 'leakage' | 'declined'

function Kpi({
  label,
  value,
  hint,
  tone,
}: {
  label: string
  value: string
  hint: string
  tone?: 'positive' | 'warning'
}) {
  return (
    <div className="flex flex-col gap-1 rounded-lg border border-border bg-card p-4">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      <span
        className={cn(
          'text-2xl font-semibold tabular-nums tracking-tight',
          tone === 'positive' && 'text-emerald-700',
          tone === 'warning' && 'text-amber-700',
        )}
      >
        {value}
      </span>
      <span className="text-xs text-muted-foreground">{hint}</span>
    </div>
  )
}

export function OpportunityTrackerView({ decisions }: { decisions: TrackedDecision[] }) {
  const [tab, setTab] = useState<Tab>('acted')
  const [location, setLocation] = useState('__all')
  const [kind, setKind] = useState<'__all' | TrackedDecision['kind']>('__all')
  const [editing, setEditing] = useState<DecisionTarget | null>(null)
  const canEdit = useCanEdit()

  const locations = useMemo(
    () => [...new Set(decisions.map((d) => d.locationName ?? 'All locations'))].sort(),
    [decisions],
  )
  const filtered = useMemo(
    () =>
      decisions.filter(
        (d) =>
          (location === '__all' || (d.locationName ?? 'All locations') === location) &&
          (kind === '__all' || d.kind === kind),
      ),
    [decisions, location, kind],
  )
  const acted = filtered.filter((d) => d.status === 'acted')
  const leaking = acted.filter((d) => d.adoption === 'leaking')
  const declined = filtered.filter((d) => d.status === 'declined')

  const kpis = {
    anticipated: acted.reduce((s, d) => s + d.anticipatedAnnualSavings, 0),
    runRate: acted.reduce((s, d) => s + d.realizedRunRate, 0),
    toDate: acted.reduce((s, d) => s + d.realizedToDate, 0),
    leakage: leaking.reduce((s, d) => s + d.leakageRunRate, 0),
    declinedValue: declined.reduce((s, d) => s + Math.max(0, d.anticipatedAnnualSavings), 0),
  }

  function edit(d: TrackedDecision) {
    setEditing({
      mode: 'edit',
      id: d.id,
      kind: d.kind,
      fromProductName: d.fromProductName,
      locationName: d.locationName ?? 'all locations',
      toProductName: d.toProductName,
      toVendorName: d.toVendorName ?? 'unknown vendor',
      initial: {
        status: d.status,
        decidedOn: d.decidedOn,
        effectiveOn: d.effectiveOn ?? '',
        decisionMakers: d.decisionMakers,
        reason: d.reason ?? '',
        notes: d.notes ?? '',
      },
    })
  }

  if (decisions.length === 0) {
    return (
      <div className="p-6">
        <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-border p-10 text-center">
          <p className="font-medium text-foreground">No decisions recorded yet</p>
          <p className="max-w-md text-sm text-muted-foreground text-pretty">
            Open a purchase in{' '}
            <Link href="/opportunities" className="font-medium text-primary underline-offset-2 hover:underline">
              Buying Opportunities
            </Link>
            , expand its offers, and choose Record decision on the offer you investigated, or Log renegotiation
            for a new price agreed with the current supplier.
          </p>
        </div>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-5 p-6">
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
          Location
          <select
            value={location}
            onChange={(e) => setLocation(e.target.value)}
            className="h-8 min-w-40 rounded-md border border-input bg-card px-2 text-sm text-foreground"
          >
            <option value="__all">All</option>
            {locations.map((l) => (
              <option key={l} value={l}>
                {l}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
          Type
          <select
            value={kind}
            onChange={(e) => setKind(e.target.value as typeof kind)}
            className="h-8 min-w-40 rounded-md border border-input bg-card px-2 text-sm text-foreground"
          >
            <option value="__all">All</option>
            <option value="switch">Supplier / product switch</option>
            <option value="renegotiation">Renegotiation</option>
          </select>
        </label>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi
          label="Anticipated savings / yr"
          value={money0(kpis.anticipated)}
          hint={`${acted.length} opportunities acted on`}
        />
        <Kpi
          label="Realized run-rate / yr"
          value={money0(kpis.runRate)}
          hint={`About ${money0(kpis.toDate)} realized since the switch dates`}
          tone="positive"
        />
        <Kpi
          label="Leakage / yr"
          value={money0(kpis.leakage)}
          hint={`${leaking.length} decisions still buying the worse offer`}
          tone="warning"
        />
        <Kpi
          label="Not acted on"
          value={money0(kpis.declinedValue)}
          hint={`${declined.length} investigated and declined`}
        />
      </div>

      <div role="tablist" aria-label="Decision views" className="flex gap-1 border-b border-border">
        {(
          [
            ['acted', `Acted on (${acted.length})`],
            ['leakage', `Leakage (${leaking.length})`],
            ['declined', `Not acted on (${declined.length})`],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            role="tab"
            type="button"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={cn(
              '-mb-px border-b-2 px-3 py-2 text-sm font-medium transition-colors',
              tab === id
                ? 'border-primary text-foreground'
                : 'border-transparent text-muted-foreground hover:text-foreground',
              id === 'leakage' && leaking.length > 0 && tab !== id && 'text-amber-700',
            )}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'acted' && <ActedTable rows={acted} canEdit={canEdit} onEdit={edit} />}
      {tab === 'leakage' && <LeakageTable rows={leaking} canEdit={canEdit} onEdit={edit} />}
      {tab === 'declined' && <DeclinedTable rows={declined} canEdit={canEdit} onEdit={edit} />}

      <p className="text-xs text-muted-foreground text-pretty">
        Realized savings compare the latest price paid for the new item with the paid baseline recorded at the
        decision, on the item&apos;s trailing-12-month volume. The to-date figure is prorated from the switch date.
        Leakage counts a dated purchase of the original item after the switch date, or a price more than 2% above the
        agreed offer. Renegotiations keep the same item, so only the price check applies: paying more than 2% above the
        negotiated price after it takes effect counts as leakage.
      </p>

      <OpportunityDecisionDialog target={editing} onClose={() => setEditing(null)} />
    </div>
  )
}

type TableProps = {
  rows: TrackedDecision[]
  canEdit: boolean
  onEdit: (d: TrackedDecision) => void
}

function Empty({ children }: { children: React.ReactNode }) {
  return (
    <p className="rounded-lg border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
      {children}
    </p>
  )
}

function SwitchCell({ d }: { d: TrackedDecision }) {
  if (d.kind === 'renegotiation') {
    return (
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="truncate font-medium text-foreground">{d.fromProductName}</span>
        <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <Badge variant="outline" className="h-5 px-1.5 text-[11px]">Renegotiated</Badge>
          {d.toVendorName ?? '—'}
        </span>
      </div>
    )
  }
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="truncate text-muted-foreground line-through decoration-muted-foreground/40">
        {d.fromProductName}
      </span>
      <span className="truncate font-medium text-foreground">{d.toProductName}</span>
      <span className="text-xs text-muted-foreground">{d.toVendorName ?? '—'}</span>
    </div>
  )
}

function Actions({ d, canEdit, onEdit }: { d: TrackedDecision; canEdit: boolean; onEdit: (d: TrackedDecision) => void }) {
  const router = useRouter()
  const [isPending, startTransition] = useTransition()
  if (!canEdit) return null
  return (
    <div className="flex justify-end gap-1">
      <Button variant="ghost" size="icon" aria-label={`Edit decision for ${d.fromProductName}`} onClick={() => onEdit(d)}>
        <Pencil className="size-4" />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        disabled={isPending}
        aria-label={`Delete decision for ${d.fromProductName}`}
        onClick={() => {
          if (!confirm('Delete this decision? This cannot be undone.')) return
          startTransition(async () => {
            await deleteOpportunityDecision(d.id)
            router.refresh()
          })
        }}
      >
        <Trash2 className="size-4" />
      </Button>
    </div>
  )
}

function unitPrice(v: number | null, unit: string | null) {
  if (v == null) return '—'
  return (
    <>
      {formatCurrency(v)}
      <span className="text-muted-foreground">/{unit ?? 'unit'}</span>
    </>
  )
}

function ActedTable({ rows, canEdit, onEdit }: TableProps) {
  if (rows.length === 0) return <Empty>No opportunities have been acted on yet.</Empty>
  return (
    <div className="overflow-x-auto rounded-lg border border-border bg-card">
      <table className="w-full text-sm">
        <thead className="border-b border-border bg-muted/50 text-left text-xs text-muted-foreground">
          <tr>
            <th className="px-3 py-2 font-medium">Switch</th>
            <th className="px-3 py-2 font-medium">Location</th>
            <th className="px-3 py-2 font-medium">Decided</th>
            <th className="px-3 py-2 text-right font-medium">Paid → offer</th>
            <th className="px-3 py-2 text-right font-medium">Now paying</th>
            <th className="px-3 py-2 text-right font-medium">Anticipated / yr</th>
            <th className="px-3 py-2 text-right font-medium">Realized / yr</th>
            <th className="px-3 py-2 font-medium">Status</th>
            <th className="w-20 px-3 py-2" />
          </tr>
        </thead>
        <tbody>
          {rows.map((d) => {
            const status = d.adoption ? ADOPTION[d.adoption] : null
            return (
              <tr key={d.id} className="border-b border-border align-top last:border-0 hover:bg-muted/30">
                <td className="max-w-72 px-3 py-2"><SwitchCell d={d} /></td>
                <td className="px-3 py-2">{d.locationName ?? 'All locations'}</td>
                <td className="px-3 py-2">
                  <div>{formatDate(d.decidedOn)}</div>
                  <div className="text-xs text-muted-foreground">{d.decisionMakers}</div>
                  {d.effectiveOn && d.effectiveOn !== d.decidedOn && (
                    <div className="text-xs text-muted-foreground">Switch {formatDate(d.effectiveOn)}</div>
                  )}
                </td>
                <td className="px-3 py-2 text-right tabular-nums">
                  <div>{unitPrice(d.baselineUnitCost, d.baseUnit)}</div>
                  <div className="text-xs text-muted-foreground">→ {formatCurrency(d.targetUnitCost)}</div>
                </td>
                <td className="px-3 py-2 text-right tabular-nums">
                  {d.toPurchases?.lastPurchaseDate ? (
                    <>
                      <div>{unitPrice(d.toPurchases.lastUnitCost, d.baseUnit)}</div>
                      <div className="text-xs text-muted-foreground">
                        last {formatDate(d.toPurchases.lastPurchaseDate)}
                      </div>
                    </>
                  ) : (
                    <span className="text-muted-foreground">No purchases</span>
                  )}
                </td>
                <td className="px-3 py-2 text-right tabular-nums">{money0(d.anticipatedAnnualSavings)}</td>
                <td
                  className={cn(
                    'px-3 py-2 text-right font-medium tabular-nums',
                    d.realizedRunRate > 0 ? 'text-emerald-700' : d.realizedRunRate < 0 ? 'text-destructive' : 'text-muted-foreground',
                  )}
                >
                  {d.realizedRunRate !== 0 ? money0(d.realizedRunRate) : '—'}
                  {d.realizedToDate !== 0 && (
                    <div className="text-xs font-normal text-muted-foreground">
                      {money0(d.realizedToDate)} to date
                    </div>
                  )}
                </td>
                <td className="px-3 py-2">
                  {status && (
                    <Badge variant="outline" className={status.className}>
                      {status.label}
                    </Badge>
                  )}
                </td>
                <td className="px-3 py-2"><Actions d={d} canEdit={canEdit} onEdit={onEdit} /></td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

function LeakageTable({ rows, canEdit, onEdit }: TableProps) {
  if (rows.length === 0) {
    return <Empty>No leakage. Every decision with purchases since its switch date is buying the chosen offer.</Empty>
  }
  const sorted = [...rows].sort((a, b) => b.leakageRunRate - a.leakageRunRate)
  return (
    <div className="overflow-x-auto rounded-lg border border-border bg-card">
      <table className="w-full text-sm">
        <thead className="border-b border-border bg-muted/50 text-left text-xs text-muted-foreground">
          <tr>
            <th className="px-3 py-2 font-medium">Switch</th>
            <th className="px-3 py-2 font-medium">Location</th>
            <th className="px-3 py-2 font-medium">Switch date</th>
            <th className="px-3 py-2 font-medium">What&apos;s happening</th>
            <th className="px-3 py-2 text-right font-medium">Original item</th>
            <th className="px-3 py-2 text-right font-medium">Agreed offer</th>
            <th className="px-3 py-2 text-right font-medium">Leakage / yr</th>
            <th className="w-20 px-3 py-2" />
          </tr>
        </thead>
        <tbody>
          {sorted.map((d) => (
            <tr key={d.id} className="border-b border-border align-top last:border-0 hover:bg-muted/30">
              <td className="max-w-72 px-3 py-2"><SwitchCell d={d} /></td>
              <td className="px-3 py-2">{d.locationName ?? 'All locations'}</td>
              <td className="px-3 py-2">{formatDate(d.effectiveOn ?? d.decidedOn)}</td>
              <td className="px-3 py-2">
                <ul className="flex flex-col gap-1">
                  {d.leakageReasons.map((r) => (
                    <li key={r} className="flex items-center gap-1.5 text-amber-800">
                      <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
                      {r}
                    </li>
                  ))}
                </ul>
              </td>
              <td className="px-3 py-2 text-right tabular-nums">
                {d.fromPurchases?.lastPurchaseDate ? (
                  <>
                    <div>{unitPrice(d.fromPurchases.lastUnitCost, d.baseUnit)}</div>
                    <div className="text-xs text-muted-foreground">
                      last {formatDate(d.fromPurchases.lastPurchaseDate)}
                    </div>
                  </>
                ) : (
                  '—'
                )}
              </td>
              <td className="px-3 py-2 text-right tabular-nums">{unitPrice(d.targetUnitCost, d.baseUnit)}</td>
              <td className="px-3 py-2 text-right font-medium tabular-nums text-amber-700">
                {money0(d.leakageRunRate)}
              </td>
              <td className="px-3 py-2"><Actions d={d} canEdit={canEdit} onEdit={onEdit} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function DeclinedTable({ rows, canEdit, onEdit }: TableProps) {
  if (rows.length === 0) return <Empty>No investigated opportunities have been declined.</Empty>
  return (
    <div className="overflow-x-auto rounded-lg border border-border bg-card">
      <table className="w-full text-sm">
        <thead className="border-b border-border bg-muted/50 text-left text-xs text-muted-foreground">
          <tr>
            <th className="px-3 py-2 font-medium">Considered</th>
            <th className="px-3 py-2 font-medium">Location</th>
            <th className="px-3 py-2 font-medium">Date</th>
            <th className="px-3 py-2 font-medium">Decision makers</th>
            <th className="px-3 py-2 font-medium">Reason</th>
            <th className="px-3 py-2 text-right font-medium">Forgone / yr</th>
            <th className="w-20 px-3 py-2" />
          </tr>
        </thead>
        <tbody>
          {rows.map((d) => (
            <tr key={d.id} className="border-b border-border align-top last:border-0 hover:bg-muted/30">
              <td className="max-w-64 px-3 py-2">
                <div className="truncate">{d.fromProductName}</div>
                <div className="truncate text-xs text-muted-foreground">
                  {d.kind === 'renegotiation'
                    ? `Renegotiation with ${d.toVendorName ?? '—'} at ${formatCurrency(d.targetUnitCost)}`
                    : `vs ${d.toProductName} · ${d.toVendorName ?? '—'}`}
                </div>
              </td>
              <td className="px-3 py-2">{d.locationName ?? 'All locations'}</td>
              <td className="whitespace-nowrap px-3 py-2">{formatDate(d.decidedOn)}</td>
              <td className="max-w-48 px-3 py-2">{d.decisionMakers}</td>
              <td className="max-w-96 px-3 py-2 text-pretty">
                {d.reason}
                {d.notes && <div className="mt-1 text-xs text-muted-foreground">{d.notes}</div>}
              </td>
              <td className="px-3 py-2 text-right tabular-nums">{money0(d.anticipatedAnnualSavings)}</td>
              <td className="px-3 py-2"><Actions d={d} canEdit={canEdit} onEdit={onEdit} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
