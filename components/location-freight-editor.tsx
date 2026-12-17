'use client'

import { useState, useTransition } from 'react'
import { updateLocationFreight } from '@/app/actions/locations'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

function toInput(value: string | null): string {
  if (value == null) return ''
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? String(n) : ''
}

export function LocationFreightEditor({
  locationId,
  locationName,
  bulk,
  packaged,
}: {
  locationId: number
  locationName: string
  bulk: string | null
  packaged: string | null
}) {
  const initial = { bulk: toInput(bulk), packaged: toInput(packaged) }
  const [values, setValues] = useState(initial)
  const [saved, setSaved] = useState(initial)
  const [error, setError] = useState<string | null>(null)
  const [isPending, startTransition] = useTransition()
  const dirty = values.bulk !== saved.bulk || values.packaged !== saved.packaged

  function save() {
    setError(null)
    startTransition(async () => {
      try {
        await updateLocationFreight(locationId, values)
        setSaved(values)
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Could not save')
      }
    })
  }

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <RateInput
          label={`Bulk freight per gallon for ${locationName}`}
          value={values.bulk}
          onChange={(bulk) => setValues((v) => ({ ...v, bulk }))}
        />
        <RateInput
          label={`Packaged freight per gallon for ${locationName}`}
          value={values.packaged}
          onChange={(packaged) => setValues((v) => ({ ...v, packaged }))}
        />
        <Button
          size="sm"
          variant={dirty ? 'default' : 'ghost'}
          disabled={!dirty || isPending}
          onClick={save}
        >
          {isPending ? 'Saving…' : 'Save'}
        </Button>
      </div>
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  )
}

function RateInput({
  label,
  value,
  onChange,
}: {
  label: string
  value: string
  onChange: (value: string) => void
}) {
  return (
    <div className="flex items-center gap-1">
      <span className="text-sm text-muted-foreground" aria-hidden="true">
        $
      </span>
      <Input
        aria-label={label}
        inputMode="decimal"
        placeholder="—"
        className="h-8 w-24 text-right tabular-nums"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  )
}
