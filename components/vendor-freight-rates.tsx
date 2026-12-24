'use client'

import { useMemo, useState, useTransition } from 'react'
import {
  deleteVendorFreightRate,
  saveVendorFreightRate,
} from '@/app/actions/vendor-freight'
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Trash2 } from 'lucide-react'
import { useCanEdit } from '@/components/role-provider'

export type VendorFreightRate = {
  id: number
  vendorId: number
  locationId: number | null
  vendorName: string | null
  locationName: string | null
  bulkFreightPerGal: string | null
  packagedFreightPerGal: string | null
}

type Option = { id: number; name: string }

const ALL = 'all'

function formatRate(value: string | null): string {
  const n = Number(value)
  return value != null && n > 0 ? `$${n.toFixed(2)}` : '—'
}

export function VendorFreightRates({
  rates,
  vendors,
  locations,
}: {
  rates: VendorFreightRate[]
  vendors: Option[]
  locations: Option[]
}) {
  const canEdit = useCanEdit()
  const [vendorId, setVendorId] = useState<string>('')
  const [locationId, setLocationId] = useState<string>(ALL)
  const [bulk, setBulk] = useState('')
  const [packaged, setPackaged] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [isPending, startTransition] = useTransition()

  const vendorItems = useMemo(
    () => vendors.map((v) => ({ value: String(v.id), label: v.name })),
    [vendors],
  )
  const locationItems = useMemo(
    () => [
      { value: ALL, label: 'All locations' },
      ...locations.map((l) => ({ value: String(l.id), label: l.name })),
    ],
    [locations],
  )

  const sorted = useMemo(
    () =>
      [...rates].sort(
        (a, b) =>
          (a.vendorName ?? '').localeCompare(b.vendorName ?? '') ||
          (a.locationId == null ? -1 : b.locationId == null ? 1 : 0) ||
          (a.locationName ?? '').localeCompare(b.locationName ?? ''),
      ),
    [rates],
  )

  function save() {
    setError(null)
    startTransition(async () => {
      try {
        await saveVendorFreightRate({
          vendorId: Number(vendorId),
          locationId: locationId === ALL ? null : Number(locationId),
          bulk,
          packaged,
        })
        setBulk('')
        setPackaged('')
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Could not save')
      }
    })
  }

  function edit(r: VendorFreightRate) {
    setVendorId(String(r.vendorId))
    setLocationId(r.locationId == null ? ALL : String(r.locationId))
    setBulk(r.bulkFreightPerGal ? String(Number(r.bulkFreightPerGal)) : '')
    setPackaged(
      r.packagedFreightPerGal ? String(Number(r.packagedFreightPerGal)) : '',
    )
  }

  return (
    <section aria-labelledby="vendor-freight-heading" className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2
          id="vendor-freight-heading"
          className="text-base font-semibold text-foreground"
        >
          Vendor freight rates ($/gal)
        </h2>
        <p className="text-sm leading-relaxed text-muted-foreground text-pretty">
          Override the location estimate for a specific vendor. The most specific
          rate wins: vendor at a location, then vendor at all locations, then the
          location default. Bulk and packaged fall back separately, and freight a
          vendor quotes on the sheet is always kept.
        </p>
      </div>

      {canEdit && (
        <div className="flex flex-col gap-2 rounded-lg border border-border bg-card p-4">
          <div className="flex flex-wrap items-end gap-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="vf-vendor">Vendor</Label>
              <Select
                value={vendorId || null}
                onValueChange={(v) => setVendorId(v ?? '')}
                items={vendorItems}
              >
                <SelectTrigger id="vf-vendor" size="sm" className="w-56">
                  <SelectValue placeholder="Choose vendor" />
                </SelectTrigger>
                <SelectContent>
                  {vendorItems.map((v) => (
                    <SelectItem key={v.value} value={v.value}>
                      {v.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="vf-location">Location</Label>
              <Select
                value={locationId}
                onValueChange={(v) => setLocationId(v ?? ALL)}
                items={locationItems}
              >
                <SelectTrigger id="vf-location" size="sm" className="w-44">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {locationItems.map((l) => (
                    <SelectItem key={l.value} value={l.value}>
                      {l.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="vf-bulk">Bulk</Label>
              <Input
                id="vf-bulk"
                inputMode="decimal"
                placeholder="0.00"
                value={bulk}
                onChange={(e) => setBulk(e.target.value)}
                className="h-8 w-24 text-right tabular-nums"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="vf-packaged">Packaged</Label>
              <Input
                id="vf-packaged"
                inputMode="decimal"
                placeholder="0.00"
                value={packaged}
                onChange={(e) => setPackaged(e.target.value)}
                className="h-8 w-24 text-right tabular-nums"
              />
            </div>
            <Button
              size="sm"
              onClick={save}
              disabled={isPending || !vendorId || (!bulk && !packaged)}
            >
              {isPending ? 'Saving…' : 'Save rate'}
            </Button>
          </div>
          {error && <p className="text-xs text-destructive">{error}</p>}
        </div>
      )}

      <div className="rounded-lg border border-border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Vendor</TableHead>
              <TableHead>Location</TableHead>
              <TableHead className="text-right">Bulk</TableHead>
              <TableHead className="text-right">Packaged</TableHead>
              {canEdit && <TableHead className="w-28" />}
            </TableRow>
          </TableHeader>
          <TableBody>
            {sorted.length === 0 ? (
              <TableRow>
                <TableCell
                  colSpan={canEdit ? 5 : 4}
                  className="py-6 text-center text-sm text-muted-foreground"
                >
                  No vendor rates yet. Location defaults apply to every vendor.
                </TableCell>
              </TableRow>
            ) : (
              sorted.map((r) => (
                <TableRow key={r.id}>
                  <TableCell className="font-medium text-foreground">
                    {r.vendorName ?? `Vendor #${r.vendorId}`}
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {r.locationId == null
                      ? 'All locations'
                      : (r.locationName ?? `Location #${r.locationId}`)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatRate(r.bulkFreightPerGal)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatRate(r.packagedFreightPerGal)}
                  </TableCell>
                  {canEdit && (
                    <TableCell>
                      <div className="flex justify-end gap-1">
                        <Button variant="ghost" size="sm" onClick={() => edit(r)}>
                          Edit
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={`Delete ${r.vendorName ?? 'vendor'} freight rate`}
                          disabled={isPending}
                          onClick={() =>
                            startTransition(async () => {
                              await deleteVendorFreightRate(r.id)
                            })
                          }
                        >
                          <Trash2 className="size-4 text-muted-foreground" />
                        </Button>
                      </div>
                    </TableCell>
                  )}
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>
    </section>
  )
}
