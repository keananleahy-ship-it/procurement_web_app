'use client'

import { useState } from 'react'
import { Truck, Loader2 } from 'lucide-react'
import {
  applySheetVendorFreight,
  type SheetVendorFreight,
} from '@/app/actions/import-freight'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

export function ImportFreightPanel({
  importId,
  locationName,
  singleLocation,
  vendors,
  onApplied,
}: {
  importId: number
  locationName: string | null
  singleLocation: boolean
  vendors: SheetVendorFreight[]
  onApplied: (updated: { id: number; shippingCost: string }[]) => void
}) {
  if (vendors.length === 0) return null
  return (
    <section
      aria-labelledby="sheet-freight-heading"
      className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4"
    >
      <div className="flex items-start gap-2">
        <Truck className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <div className="flex flex-col gap-1">
          <h2 id="sheet-freight-heading" className="text-sm font-medium text-foreground">
            Freight for this sheet
          </h2>
          <p className="text-sm leading-relaxed text-pretty text-muted-foreground">
            Enter each vendor&apos;s $/gal freight once. It fills every row from that
            vendor (bulk vs. drums, pails and packs), marked as estimated, and is saved as
            the vendor&apos;s default so the next sheet comes pre-filled. Delivered and
            non-liquid rows are left alone.
          </p>
        </div>
      </div>
      <div className="flex flex-col divide-y divide-border">
        {vendors.map((v) => (
          <VendorFreightRow
            key={v.vendorName}
            importId={importId}
            locationName={locationName}
            singleLocation={singleLocation}
            vendor={v}
            onApplied={onApplied}
          />
        ))}
      </div>
    </section>
  )
}

function VendorFreightRow({
  importId,
  locationName,
  singleLocation,
  vendor,
  onApplied,
}: {
  importId: number
  locationName: string | null
  singleLocation: boolean
  vendor: SheetVendorFreight
  onApplied: (updated: { id: number; shippingCost: string }[]) => void
}) {
  const [bulk, setBulk] = useState(vendor.bulk)
  const [packaged, setPackaged] = useState(vendor.packaged)
  const [scope, setScope] = useState<'location' | 'all'>(
    singleLocation && vendor.source !== 'all' ? 'location' : 'all',
  )
  const [saveAsDefault, setSaveAsDefault] = useState(true)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(
    vendor.source ? 'Pre-filled from saved vendor rate' : null,
  )
  const [error, setError] = useState<string | null>(null)
  const idBase = `freight-${vendor.vendorName.replace(/\W+/g, '-')}`

  async function apply() {
    setBusy(true)
    setError(null)
    try {
      const result = await applySheetVendorFreight({
        importId,
        vendorName: vendor.vendorName,
        bulk,
        packaged,
        scope,
        saveAsDefault,
      })
      onApplied(result.updated)
      setMessage(
        `Applied to ${result.updated.length} row${result.updated.length === 1 ? '' : 's'}` +
          (result.skipped ? ` · ${result.skipped} skipped` : '') +
          (saveAsDefault ? ' · saved as default' : ''),
      )
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not apply freight')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-3 py-3 first:pt-0 last:pb-0 lg:flex-row lg:items-end">
      <div className="flex min-w-48 flex-col gap-0.5">
        <span className="text-sm font-medium text-foreground">{vendor.vendorName}</span>
        <span className="text-xs text-muted-foreground">
          {vendor.rowCount} row{vendor.rowCount === 1 ? '' : 's'}
        </span>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex flex-col gap-1">
          <Label htmlFor={`${idBase}-bulk`} className="text-xs">
            Bulk $/gal
          </Label>
          <Input
            id={`${idBase}-bulk`}
            inputMode="decimal"
            placeholder="0.00"
            className="w-24 text-right tabular-nums"
            value={bulk}
            onChange={(e) => setBulk(e.target.value)}
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor={`${idBase}-packaged`} className="text-xs">
            Packaged $/gal
          </Label>
          <Input
            id={`${idBase}-packaged`}
            inputMode="decimal"
            placeholder="0.00"
            className="w-24 text-right tabular-nums"
            value={packaged}
            onChange={(e) => setPackaged(e.target.value)}
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor={`${idBase}-scope`} className="text-xs">
            Save default for
          </Label>
          <Select
            value={scope}
            onValueChange={(v) => setScope(v as 'location' | 'all')}
            disabled={!saveAsDefault}
          >
            <SelectTrigger id={`${idBase}-scope`} className="w-44">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {singleLocation && (
                <SelectItem value="location">{locationName ?? 'This location'}</SelectItem>
              )}
              <SelectItem value="all">All locations</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <label className="flex h-9 items-center gap-2 text-sm text-foreground">
          <input
            type="checkbox"
            className="size-4 accent-primary"
            checked={saveAsDefault}
            onChange={(e) => setSaveAsDefault(e.target.checked)}
          />
          Save as vendor default
        </label>
        <Button size="sm" onClick={apply} disabled={busy}>
          {busy && <Loader2 className="size-4 animate-spin" />}
          Apply to rows
        </Button>
      </div>
      <p
        className={`text-xs lg:ml-auto lg:self-center ${error ? 'text-destructive' : 'text-muted-foreground'}`}
        role={error ? 'alert' : 'status'}
      >
        {error ?? message}
      </p>
    </div>
  )
}
