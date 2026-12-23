'use client'

import { Suspense, use, useMemo, useState, useTransition } from 'react'
import { Check, CircleAlert, Loader2 } from 'lucide-react'
import {
  saveProductClassification,
  type ClassificationValues,
  type ProductClassification,
} from '@/app/actions/product-classification'
import {
  ALL_ATTRIBUTES,
  VALIDATION_ATTRIBUTE_KEYS,
  vocabularyFor,
  type ValidationAttributeKey,
} from '@/lib/attributes'
import { Badge } from '@/components/ui/badge'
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
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { formatDate, formatNumber } from '@/lib/format'

const NONE = '__none'

// Catalog Validation order: category first so formulation choices follow it.
const FIELD_ORDER: ValidationAttributeKey[] = [
  'category',
  'application',
  'subcategory',
  'viscosity',
  'packageType',
  'supplier',
  'brand',
]

const LABELS = Object.fromEntries(ALL_ATTRIBUTES.map((a) => [a.key, a.label]))

export function ProductClassificationSheet({
  request,
  onClose,
}: {
  request: { productId: number; promise: Promise<ProductClassification | null> } | null
  onClose: () => void
}) {
  return (
    <Sheet open={request !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-md">
        {request && (
          <Suspense fallback={<LoadingState />}>
            <ClassificationForm
              key={request.productId}
              promise={request.promise}
              onClose={onClose}
            />
          </Suspense>
        )}
      </SheetContent>
    </Sheet>
  )
}

function LoadingState() {
  return (
    <>
      <SheetHeader>
        <SheetTitle>Loading product</SheetTitle>
        <SheetDescription>Fetching classification and sign-offs.</SheetDescription>
      </SheetHeader>
      <div className="flex items-center justify-center py-12 text-muted-foreground">
        <Loader2 className="size-5 animate-spin" aria-hidden="true" />
      </div>
    </>
  )
}

function ClassificationForm({
  promise,
  onClose,
}: {
  promise: Promise<ProductClassification | null>
  onClose: () => void
}) {
  const product = use(promise)
  const [values, setValues] = useState<ClassificationValues | null>(
    product ? product.values : null,
  )
  const [signOff, setSignOff] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()

  const dirty = useMemo(() => {
    if (!product || !values) return []
    return VALIDATION_ATTRIBUTE_KEYS.filter(
      (k) => (values[k]?.trim() || null) !== product.values[k],
    )
  }, [product, values])

  if (!product || !values) {
    return (
      <SheetHeader>
        <SheetTitle>Product not found</SheetTitle>
        <SheetDescription>It may have been merged or deleted.</SheetDescription>
      </SheetHeader>
    )
  }

  const signedOffCount = product.signOffs.filter((s) => s.validatedAt).length
  const canSubmit = dirty.length > 0 || (signOff && product.signOffs.length > 0)

  function setField(key: ValidationAttributeKey, value: string | null) {
    setValues((prev) => (prev ? { ...prev, [key]: value } : prev))
    setError(null)
  }

  function submit() {
    if (!product || !values) return
    const changed: Partial<ClassificationValues> = {}
    for (const k of dirty) changed[k] = values[k]
    startTransition(async () => {
      const res = await saveProductClassification({
        productId: product.productId,
        values: changed,
        signOff,
      })
      if (!res.ok) {
        setError(res.error)
        return
      }
      onClose()
    })
  }

  return (
    <>
      <SheetHeader>
        <SheetTitle className="text-pretty">{product.name}</SheetTitle>
        <SheetDescription>
          {[
            product.sku && `Part no. ${product.sku}`,
            product.vendorPartNumber &&
              product.vendorPartNumber !== product.sku &&
              `Vendor code ${product.vendorPartNumber}`,
            `#${product.productId}`,
          ]
            .filter(Boolean)
            .join(' · ')}
        </SheetDescription>
      </SheetHeader>

      <form
        className="flex flex-col gap-4 px-4"
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        {FIELD_ORDER.map((key) => (
          <ClassificationField
            key={key}
            attr={key}
            value={values[key]}
            category={values.category}
            changed={dirty.includes(key)}
            onChange={(v) => setField(key, v)}
          />
        ))}

        <section
          aria-labelledby="signoff-heading"
          className="flex flex-col gap-2 rounded-md border border-border p-3"
        >
          <div className="flex items-center justify-between gap-2">
            <h3 id="signoff-heading" className="text-sm font-medium text-foreground">
              Sign-off
            </h3>
            <span className="text-xs text-muted-foreground">
              {signedOffCount} of {product.signOffs.length} locations
            </span>
          </div>
          {product.signOffs.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No location buys this product, so there is nothing to sign off.
            </p>
          ) : (
            <>
              <ul className="flex flex-col gap-1.5">
                {product.signOffs.map((s) => (
                  <li
                    key={s.purchaseId}
                    className="flex items-center justify-between gap-2 text-sm"
                  >
                    <span className="min-w-0 truncate text-foreground">
                      {s.locationName}
                      <span className="ml-1.5 text-xs text-muted-foreground">
                        {formatNumber(Math.round(s.annualVolume))} {s.baseUnit ?? 'units'}/yr
                      </span>
                    </span>
                    {s.validatedAt ? (
                      <Badge variant="secondary" className="gap-1 font-normal">
                        <Check className="size-3" aria-hidden="true" />
                        {s.validatedByName ?? 'Signed off'} · {formatDate(s.validatedAt)}
                      </Badge>
                    ) : (
                      <Badge variant="outline" className="font-normal text-muted-foreground">
                        Not signed off
                      </Badge>
                    )}
                  </li>
                ))}
              </ul>
              <label className="mt-1 flex items-start gap-2 text-sm text-foreground">
                <input
                  type="checkbox"
                  checked={signOff}
                  onChange={(e) => setSignOff(e.target.checked)}
                  className="mt-0.5 size-4 accent-primary"
                />
                <span className="leading-relaxed">
                  Revalidate: sign off at all {product.signOffs.length} location
                  {product.signOffs.length === 1 ? '' : 's'} as you
                </span>
              </label>
              {dirty.length > 0 && !signOff && signedOffCount > 0 && (
                <p className="text-xs leading-relaxed text-muted-foreground">
                  Saving changes clears the existing sign-offs so each site re-confirms.
                </p>
              )}
            </>
          )}
        </section>

        {error && (
          <p role="alert" className="flex items-start gap-1.5 text-sm text-destructive">
            <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            {error}
          </p>
        )}

        <SheetFooter className="flex-row justify-end gap-2 px-0">
          <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
            Cancel
          </Button>
          <Button type="submit" disabled={!canSubmit || pending}>
            {pending && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
            {dirty.length > 0
              ? signOff
                ? 'Save and revalidate'
                : 'Save changes'
              : 'Revalidate'}
          </Button>
        </SheetFooter>
      </form>
    </>
  )
}

function ClassificationField({
  attr,
  value,
  category,
  changed,
  onChange,
}: {
  attr: ValidationAttributeKey
  value: string | null
  category: string | null
  changed: boolean
  onChange: (value: string | null) => void
}) {
  const id = `classify-${attr}`
  const label = LABELS[attr] ?? attr
  const vocab = vocabularyFor(attr, category)

  const header = (
    <div className="flex items-center justify-between">
      <Label htmlFor={id}>{label}</Label>
      {changed && <span className="text-xs font-medium text-primary">Edited</span>}
    </div>
  )

  if (!vocab) {
    return (
      <div className="flex flex-col gap-1.5">
        {header}
        <Input
          id={id}
          value={value ?? ''}
          maxLength={200}
          placeholder={attr === 'viscosity' ? 'e.g. 15W-40, ISO 46' : undefined}
          onChange={(e) => onChange(e.target.value || null)}
        />
      </div>
    )
  }

  // Keep a legacy value selectable so opening the panel never silently drops it.
  const options = value && !vocab.includes(value) ? [value, ...vocab] : vocab
  const items: Record<string, string> = { [NONE]: 'None' }
  for (const o of options) items[o] = o

  return (
    <div className="flex flex-col gap-1.5">
      {header}
      <Select
        value={value ?? NONE}
        items={items}
        onValueChange={(v) => onChange(!v || v === NONE ? null : String(v))}
      >
        <SelectTrigger id={id} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={NONE}>None</SelectItem>
          {options.map((o) => (
            <SelectItem key={o} value={o}>
              {o}
              {value === o && !vocab.includes(o) && (
                <span className="ml-1 text-xs text-muted-foreground">(not standard)</span>
              )}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}
