'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  recordOpportunityDecision,
  recordRenegotiation,
  updateOpportunityDecision,
} from '@/app/actions/opportunity-decisions'
import { formatCurrency } from '@/lib/format'
import { cn } from '@/lib/utils'

export type DecisionDraft = {
  status: 'acted' | 'declined'
  decidedOn: string
  effectiveOn: string
  decisionMakers: string
  reason: string
  notes: string
}

export type DecisionTarget =
  | {
      mode: 'record'
      fromProductId: number
      fromProductName: string
      locationId: number | null
      locationName: string
      toPriceId: number
      toProductName: string
      toVendorName: string
      baselineUnitCost: number | null
      targetUnitCost: number
      annualVolume: number
      baseUnit: string | null
    }
  | {
      mode: 'renegotiate'
      productId: number
      productName: string
      locationId: number | null
      locationName: string
      baselineUnitCost: number | null
      annualVolume: number
      baseUnit: string | null
    }
  | {
      mode: 'edit'
      id: number
      kind: 'switch' | 'renegotiation'
      fromProductName: string
      locationName: string
      toProductName: string
      toVendorName: string
      initial: DecisionDraft
    }

function today() {
  return new Date().toISOString().slice(0, 10)
}

const money0 = (v: number) =>
  new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  }).format(v)

export function OpportunityDecisionDialog({
  target,
  onClose,
}: {
  target: DecisionTarget | null
  onClose: () => void
}) {
  return (
    <Dialog open={target !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        {target && <DecisionForm key={keyOf(target)} target={target} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  )
}

function keyOf(t: DecisionTarget) {
  if (t.mode === 'edit') return `e${t.id}`
  if (t.mode === 'renegotiate') return `n${t.productId}:${t.locationId}`
  return `r${t.fromProductId}:${t.locationId}:${t.toPriceId}`
}

function DecisionForm({ target, onClose }: { target: DecisionTarget; onClose: () => void }) {
  const router = useRouter()
  const [isPending, startTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)
  const [draft, setDraft] = useState<DecisionDraft>(
    target.mode === 'edit'
      ? target.initial
      : {
          status: 'acted',
          decidedOn: today(),
          effectiveOn: today(),
          decisionMakers: '',
          reason: '',
          notes: '',
        },
  )
  const set = <K extends keyof DecisionDraft>(k: K, v: DecisionDraft[K]) =>
    setDraft((d) => ({ ...d, [k]: v }))

  const [supplierName, setSupplierName] = useState('')
  const [negotiatedPrice, setNegotiatedPrice] = useState('')
  const negotiated = negotiatedPrice.trim() === '' ? null : Number(negotiatedPrice)

  const renegotiation =
    target.mode === 'renegotiate' || (target.mode === 'edit' && target.kind === 'renegotiation')

  const anticipated =
    target.mode === 'record' && target.baselineUnitCost != null
      ? (target.baselineUnitCost - target.targetUnitCost) * target.annualVolume
      : target.mode === 'renegotiate' &&
          target.baselineUnitCost != null &&
          negotiated != null &&
          Number.isFinite(negotiated)
        ? (target.baselineUnitCost - negotiated) * target.annualVolume
        : null

  function submit(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    startTransition(async () => {
      try {
        if (target.mode === 'renegotiate') {
          if (negotiated == null || !Number.isFinite(negotiated)) {
            throw new Error('Enter the negotiated price')
          }
          await recordRenegotiation({
            productId: target.productId,
            locationId: target.locationId,
            supplierName,
            baselineUnitCost: target.baselineUnitCost,
            negotiatedUnitCost: negotiated,
            annualVolume: target.annualVolume,
            baseUnit: target.baseUnit,
            ...draft,
          })
        } else if (target.mode === 'record') {
          await recordOpportunityDecision({
            fromProductId: target.fromProductId,
            locationId: target.locationId,
            toPriceId: target.toPriceId,
            baselineUnitCost: target.baselineUnitCost,
            targetUnitCost: target.targetUnitCost,
            annualVolume: target.annualVolume,
            baseUnit: target.baseUnit,
            ...draft,
          })
        } else {
          await updateOpportunityDecision(target.id, draft)
        }
        router.refresh()
        onClose()
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not save the decision')
      }
    })
  }

  const acted = draft.status === 'acted'

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <DialogHeader>
        <DialogTitle>
          {target.mode === 'record'
            ? 'Record decision'
            : target.mode === 'renegotiate'
              ? 'Log renegotiation'
              : 'Edit decision'}
        </DialogTitle>
        <DialogDescription>
          {target.mode === 'renegotiate'
            ? `${target.productName} at ${target.locationName}: a new price negotiated with the current supplier.`
            : renegotiation
              ? `${target.fromProductName} at ${target.locationName}, renegotiated with ${target.toVendorName}.`
              : `${target.fromProductName} at ${target.locationName}, compared with ${target.toProductName} from ${target.toVendorName}.`}
        </DialogDescription>
      </DialogHeader>

      {target.mode === 'renegotiate' && (
        <>
          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="supplierName">Supplier</Label>
              <Input
                id="supplierName"
                required
                maxLength={200}
                placeholder="Current supplier"
                value={supplierName}
                onChange={(e) => setSupplierName(e.target.value)}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="negotiatedPrice">
                Negotiated price{target.baseUnit ? ` per ${target.baseUnit}` : ''}
              </Label>
              <Input
                id="negotiatedPrice"
                type="number"
                inputMode="decimal"
                step="0.0001"
                min="0"
                required
                value={negotiatedPrice}
                onChange={(e) => setNegotiatedPrice(e.target.value)}
              />
            </div>
          </div>
          <dl className="grid grid-cols-3 gap-3 rounded-md border border-border bg-muted/40 p-3 text-sm">
            <div>
              <dt className="text-xs text-muted-foreground">Paid now</dt>
              <dd className="tabular-nums">
                {target.baselineUnitCost != null ? formatCurrency(target.baselineUnitCost) : '—'}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Annual volume</dt>
              <dd className="tabular-nums">
                {Math.round(target.annualVolume).toLocaleString('en-US')} {target.baseUnit ?? ''}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Anticipated / yr</dt>
              <dd className={cn('font-medium tabular-nums', anticipated != null && anticipated > 0 && 'text-emerald-700')}>
                {anticipated != null ? money0(anticipated) : '—'}
              </dd>
            </div>
          </dl>
        </>
      )}

      {target.mode === 'record' && (
        <dl className="grid grid-cols-3 gap-3 rounded-md border border-border bg-muted/40 p-3 text-sm">
          <div>
            <dt className="text-xs text-muted-foreground">Paid</dt>
            <dd className="tabular-nums">
              {target.baselineUnitCost != null ? formatCurrency(target.baselineUnitCost) : '—'}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Offer</dt>
            <dd className="tabular-nums">{formatCurrency(target.targetUnitCost)}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Anticipated / yr</dt>
            <dd className={cn('font-medium tabular-nums', anticipated != null && anticipated > 0 && 'text-emerald-700')}>
              {anticipated != null ? money0(anticipated) : '—'}
            </dd>
          </div>
        </dl>
      )}

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-medium">Outcome</legend>
        <div className="grid grid-cols-2 gap-2">
          {(renegotiation
            ? ([
                ['acted', 'Price agreed', 'Supplier accepted the new price'],
                ['declined', 'Not agreed', 'Pursued, no price change'],
              ] as const)
            : ([
                ['acted', 'Acted on', 'Purchases move to this offer'],
                ['declined', 'Not acted on', 'Investigated, decided against'],
              ] as const)
          ).map(([value, label, hint]) => (
            <label
              key={value}
              className={cn(
                'flex cursor-pointer flex-col gap-0.5 rounded-md border p-3 text-sm transition-colors',
                draft.status === value ? 'border-primary bg-primary/5' : 'border-border hover:bg-muted/40',
              )}
            >
              <span className="flex items-center gap-2 font-medium">
                <input
                  type="radio"
                  name="status"
                  value={value}
                  checked={draft.status === value}
                  onChange={() => set('status', value)}
                  className="accent-primary"
                />
                {label}
              </span>
              <span className="text-xs text-muted-foreground">{hint}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <div className="grid grid-cols-2 gap-3">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="decidedOn">Decision date</Label>
          <Input id="decidedOn" type="date" required value={draft.decidedOn} onChange={(e) => set('decidedOn', e.target.value)} />
        </div>
        {acted && (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="effectiveOn">{renegotiation ? 'New price effective' : 'Switch date'}</Label>
            <Input id="effectiveOn" type="date" value={draft.effectiveOn} onChange={(e) => set('effectiveOn', e.target.value)} />
          </div>
        )}
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="decisionMakers">Decision makers</Label>
        <Input
          id="decisionMakers"
          required
          placeholder="e.g. J. Ramirez (Purchasing), T. Cole (Ops)"
          value={draft.decisionMakers}
          onChange={(e) => set('decisionMakers', e.target.value)}
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="reason">{acted ? 'Reason (optional)' : 'Reason not acted on'}</Label>
        <Textarea
          id="reason"
          required={!acted}
          rows={3}
          placeholder={
            renegotiation
              ? acted
                ? 'e.g. matched competing quote, volume commitment'
                : 'e.g. supplier declined, price locked by contract until renewal'
              : acted
                ? 'Why this offer was chosen'
                : 'e.g. OEM approval required, supplier reliability, minimum order too high'
          }
          value={draft.reason}
          onChange={(e) => set('reason', e.target.value)}
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="notes">Notes (optional)</Label>
        <Textarea id="notes" rows={2} value={draft.notes} onChange={(e) => set('notes', e.target.value)} />
      </div>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose} disabled={isPending}>
          Cancel
        </Button>
        <Button type="submit" disabled={isPending}>
          {isPending ? 'Saving…' : 'Save decision'}
        </Button>
      </DialogFooter>
    </form>
  )
}
