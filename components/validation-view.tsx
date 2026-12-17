'use client'

import {
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
} from 'react'
import { useRouter } from 'next/navigation'
import {
  MapPin,
  CircleCheck,
  TriangleAlert,
  Search,
  Loader2,
  RotateCcw,
  CheckCheck,
  Sparkles,
  Check,
  X,
  ArrowDown,
  Plus,
  Ban,
} from 'lucide-react'
import { Card } from '@/components/ui/card'
import { ColumnResizeHandle, useColumnWidths } from '@/components/column-resize'
import { Button } from '@/components/ui/button'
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
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { cn } from '@/lib/utils'
import { formatNumber } from '@/lib/format'
import { isNotApplicableText } from '@/lib/not-applicable'
import {
  VALIDATION_ATTRIBUTE_KEYS,
  vocabularyFor,
  type AttributeKey,
  type ValidationAttributeKey,
} from '@/lib/attributes'
import {
  setRecordValidated,
  updateValidationAttribute,
  bulkSetValidated,
  suggestAttributesForLocation,
  acceptSuggestion,
  dismissSuggestion,
  setAttributeNotApplicable,
  type AccessibleLocation,
  type ValidationRecord,
  type ValidationProgress,
} from '@/app/actions/validation'

const NONE = '__none__'
// Sentinel for the "Add new…" row in a controlled-vocabulary select. The built
// in vocabularies are heuristic starting points, not an exhaustive list, so a
// champion must be able to enter a value the derivation rules never predicted.
const ADD_NEW = '__add_new__'
// Sentinel for "Not applicable": the attribute doesn't apply to this item, so
// its blank value is intentional and shouldn't be flagged as a gap.
const NOT_APPLICABLE = '__not_applicable__'

// Bucket key for collecting values already in use. Formulation ("subcategory")
// draws from a different vocabulary depending on the item's category — base-oil
// types for engine oils, additive chemistry for hydraulics — so its saved values
// must stay scoped per category or the two vocabularies would bleed together.
function savedValueBucket(key: ValidationAttributeKey, category: string | null): string {
  return key === 'subcategory' ? `subcategory::${category ?? ''}` : key
}

const EDITABLE_COLUMNS: {
  key: Extract<
    ValidationAttributeKey,
    'category' | 'application' | 'subcategory' | 'viscosity' | 'packageType'
  >
  label: string
}[] = [
  { key: 'category', label: 'Category' },
  { key: 'application', label: 'Application' },
  { key: 'subcategory', label: 'Formulation' },
  { key: 'viscosity', label: 'Viscosity' },
  { key: 'packageType', label: 'Packaging' },
]

const COLUMN_DEFAULTS = {
  vendorCode: 120,
  supplier: 180,
  description: 240,
  category: 170,
  application: 170,
  subcategory: 170,
  viscosity: 150,
  packageType: 170,
  volume: 140,
  partNo: 130,
  signOff: 150,
}
type ColumnKey = keyof typeof COLUMN_DEFAULTS

type Filter = 'all' | 'needs' | 'unvalidated' | 'validated'

// Rows are mounted in pages. Each row carries ~6 interactive editors, so
// mounting a large site's full list at once (1,800+ rows ≈ 11k controls) made
// typing, filtering and every edit re-render all of them.
const PAGE_SIZE = 100

export function ValidationView({
  locations,
  activeLocationId,
  records,
  progress,
}: {
  locations: AccessibleLocation[]
  activeLocationId: number | null
  records: ValidationRecord[]
  progress: ValidationProgress
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  // Separate transition for the AI pass so a long model call shows its own
  // spinner without freezing the per-cell edit affordances.
  const [aiPending, startAi] = useTransition()
  const [filter, setFilterState] = useState<Filter>('all')
  const [query, setQueryState] = useState('')
  const deferredQuery = useDeferredValue(query)
  const [status, setStatus] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE)
  const scrollRef = useRef<HTMLDivElement>(null)
  const columns = useColumnWidths<ColumnKey>(
    'catalog-validation-column-widths',
    COLUMN_DEFAULTS,
  )
  const resizeHandle = (key: ColumnKey, label: string) => (
    <ColumnResizeHandle
      label={label}
      width={columns.widths[key]}
      onResize={(w, save) => columns.setWidth(key, w, save)}
      onReset={() => columns.resetWidth(key)}
    />
  )
  const sentinelRef = useRef<HTMLTableRowElement>(null)

  function setFilter(next: Filter) {
    setFilterState(next)
    setVisibleCount(PAGE_SIZE)
    scrollRef.current?.scrollTo({ top: 0 })
  }
  function setQuery(next: string) {
    setQueryState(next)
    setVisibleCount(PAGE_SIZE)
  }

  function run(fn: () => Promise<void>) {
    setError(null)
    startTransition(async () => {
      try {
        await fn()
      } catch {
        setStatus(null)
        setError("Couldn't save that change. Please try again.")
        return
      }
      router.refresh()
    })
  }

  function reportSave(res: { clearedSignOffs: number; error?: string }) {
    if (res.error) {
      setStatus(null)
      setError(res.error)
      return
    }
    setStatus(
      res.clearedSignOffs > 0
        ? `Updated globally · cleared ${res.clearedSignOffs} prior sign-off(s) for re-confirmation.`
        : 'Updated globally across all sites.',
    )
  }

  function runAiSuggest() {
    if (!activeLocationId) return
    setStatus(null)
    startAi(async () => {
      const res = await suggestAttributesForLocation(activeLocationId)
      setStatus(
        res.suggestionsCreated > 0
          ? `AI proposed ${res.suggestionsCreated} value(s) across ${res.productsConsidered} high-volume item(s). Review the highlighted suggestions below — accept or edit each one.`
          : res.productsConsidered === 0
            ? 'No high-volume items here are missing attributes — nothing to suggest.'
            : `Reviewed ${res.productsConsidered} item(s); the AI wasn't confident enough to propose values.`,
      )
      router.refresh()
    })
  }

  const filtered = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase()
    return records.filter((r) => {
      if (
        filter === 'needs' &&
        !((r.hasGaps || r.unitIssue !== null) && !r.validated)
      )
        return false
      if (filter === 'unvalidated' && r.validated) return false
      if (filter === 'validated' && !r.validated) return false
      if (q) {
        const hay =
        `${r.vendorCode ?? ''} ${r.locationPartNumber ?? ''} ${r.supplier ?? ''} ${r.description}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [records, filter, deferredQuery])

  const visible = filtered.slice(0, visibleCount)
  const hasMore = filtered.length > visible.length

  // Mount the next page as the champion scrolls near the bottom of the table.
  useEffect(() => {
    const sentinel = sentinelRef.current
    if (!sentinel || !hasMore) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisibleCount((c) => c + PAGE_SIZE)
        }
      },
      { root: scrollRef.current, rootMargin: '400px 0px' },
    )
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [hasMore, visibleCount])

  // Values already saved on these records, so a custom value one champion adds
  // becomes a normal dropdown option on every other row instead of having to be
  // retyped. Keyed on the *unfiltered* records so searching never shrinks the
  // available options. Formulation's vocabulary is category-dependent, so those
  // are bucketed per category rather than pooled across all of them.
  const savedValues = useMemo(() => {
    const map = new Map<string, Set<string>>()
    for (const r of records) {
      for (const key of VALIDATION_ATTRIBUTE_KEYS) {
        const v = r[key] as string | null
        if (!v) continue
        const bucket = savedValueBucket(key, r.category)
        let set = map.get(bucket)
        if (!set) map.set(bucket, (set = new Set()))
        set.add(v)
      }
    }
    return map
  }, [records])

  const pct =
    progress.total > 0
      ? Math.round((progress.validated / progress.total) * 100)
      : 0

  // No locations assigned to this user.
  if (locations.length === 0) {
    return (
      <div className="p-6">
        <Card className="flex flex-col items-center gap-2 p-10 text-center">
          <MapPin className="size-6 text-muted-foreground" />
          <p className="text-sm font-medium text-foreground">
            No locations assigned
          </p>
          <p className="max-w-sm text-sm text-muted-foreground text-pretty">
            You haven&apos;t been assigned as the catalog champion for any
            location yet. Ask an admin to assign your site in User Management.
          </p>
        </Card>
      </div>
    )
  }

  const activeLocation = locations.find((l) => l.id === activeLocationId)
  const remainingIds = filtered.filter((r) => !r.validated).map((r) => r.purchaseId)

  return (
    <div className="flex flex-col gap-4 p-6">
      {/* Location switcher + progress */}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-stretch">
        <Card className="flex flex-col gap-3 p-4 lg:w-80">
          <div className="flex items-center gap-2 text-muted-foreground">
            <MapPin className="size-4" />
            <span className="text-xs font-semibold uppercase tracking-wide">
              Site
            </span>
          </div>
          <Select
            value={activeLocationId ? String(activeLocationId) : null}
            onValueChange={(v) => {
              if (v) router.push(`/validation?location=${v}`)
            }}
            items={Object.fromEntries(
              locations.map((l) => [String(l.id), l.name]),
            )}
          >
            <SelectTrigger className="w-full">
              <SelectValue placeholder="Select a location" />
            </SelectTrigger>
            <SelectContent>
              {locations.map((l) => (
                <SelectItem key={l.id} value={String(l.id)}>
                  {l.name}
                  {l.region ? ` · ${l.region}` : ''}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {locations.length > 1 && (
            <p className="text-xs text-muted-foreground">
              You champion {locations.length} sites. Each is validated
              separately.
            </p>
          )}
        </Card>

        <Card className="flex flex-1 flex-col justify-center gap-3 p-4">
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Validation progress
            </span>
            <span className="text-sm font-semibold tabular-nums text-foreground">
              {progress.validated} / {progress.total} ({pct}%)
            </span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
            <div
              className="h-full rounded-full bg-primary transition-all"
              style={{ width: `${pct}%` }}
            />
          </div>
          <div className="flex flex-wrap gap-4 text-xs">
            <span className="flex items-center gap-1.5 text-muted-foreground">
              <CircleCheck className="size-3.5 text-primary" />
              {progress.validated} validated
            </span>
            <span className="flex items-center gap-1.5 text-muted-foreground">
              <TriangleAlert className="size-3.5 text-amber-500" />
              {progress.needsAttention} need attention
            </span>
            <span className="text-muted-foreground/70">
              {progress.total - progress.validated} remaining
            </span>
          </div>
        </Card>
      </div>

      {/* Toolbar: filters, search, bulk */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="inline-flex rounded-full border border-border bg-muted p-0.5 text-xs">
          {(
            [
              ['all', 'All'],
              ['needs', 'Needs attention'],
              ['unvalidated', 'Unvalidated'],
              ['validated', 'Validated'],
            ] as [Filter, string][]
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setFilter(id)}
              className={cn(
                'rounded-full px-3 py-1 font-medium transition-colors',
                filter === id
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search code or description"
              className="h-8 w-56 pl-8"
            />
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={aiPending || pending || !activeLocationId}
            onClick={runAiSuggest}
            title="Fill missing attributes for this site's highest-volume items using AI. Results are staged for your review — nothing is applied automatically."
          >
            {aiPending ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <Sparkles className="size-3.5" />
            )}
            {aiPending ? 'Analyzing…' : 'Suggest with AI'}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={pending || remainingIds.length === 0}
            onClick={() =>
              run(async () => {
                if (!activeLocationId) return
                const res = await bulkSetValidated({
                  locationId: activeLocationId,
                  purchaseIds: remainingIds,
                  validated: true,
                })
                setStatus(`Signed off ${res.count} record(s).`)
              })
            }
          >
            {pending ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <CheckCheck className="size-3.5" />
            )}
            Validate all matching ({remainingIds.length})
          </Button>
        </div>
      </div>

      {status && (
        <p className="text-xs text-muted-foreground" role="status">
          {status}
        </p>
      )}
      {error && (
        <p className="text-xs font-medium text-destructive" role="alert">
          {error}
        </p>
      )}

      {/* Records table */}
      <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
        <span>Drag a column edge to widen it. Double-click an edge to reset.</span>
        {columns.isCustomized && (
          <Button
            variant="ghost"
            size="sm"
            className="h-7 gap-1 text-xs"
            onClick={columns.resetAll}
          >
            <RotateCcw className="size-3" />
            Reset column widths
          </Button>
        )}
      </div>
      <Card className="overflow-hidden p-0">
        <div
          ref={scrollRef}
          className="scrollbar-always-x max-h-[65svh] overflow-x-scroll overflow-y-auto overscroll-contain"
        >
          <table
            className="table-fixed border-collapse text-sm"
            style={{ width: columns.totalWidth, minWidth: '100%' }}
          >
            <colgroup>
              <col style={{ width: columns.widths.vendorCode }} />
              <col style={{ width: columns.widths.supplier }} />
              <col style={{ width: columns.widths.description }} />
              {EDITABLE_COLUMNS.map((c) => (
                <col key={c.key} style={{ width: columns.widths[c.key] }} />
              ))}
              <col style={{ width: columns.widths.volume }} />
              <col style={{ width: columns.widths.partNo }} />
              <col style={{ width: columns.widths.signOff }} />
            </colgroup>
            <thead className="sticky top-0 z-10">
              <tr className="border-b border-border bg-muted text-left text-xs uppercase tracking-wide text-muted-foreground">
                <th className="relative px-3 py-2 font-semibold">
                  Vendor code
                  {resizeHandle('vendorCode', 'Vendor code')}
                </th>
                <th className="relative px-3 py-2 font-semibold">
                  Vendor
                  {resizeHandle('supplier', 'Vendor')}
                </th>
                <th className="relative px-3 py-2 font-semibold">
                  Description
                  {resizeHandle('description', 'Description')}
                </th>
                {EDITABLE_COLUMNS.map((c) => (
                  <th key={c.key} className="relative px-3 py-2 font-semibold">
                    {c.label}
                    {resizeHandle(c.key, c.label)}
                  </th>
                ))}
                <th className="relative px-3 py-2 text-right font-semibold">
                  <span
                    className="inline-flex items-center gap-1 text-foreground"
                    title="Sorted by annual volume, highest first"
                  >
                    <ArrowDown className="size-3" aria-hidden="true" />
                    Volume/yr
                  </span>
                  {resizeHandle('volume', 'Volume per year')}
                </th>
                <th className="relative px-3 py-2 font-semibold">
                  Site part no.
                  {resizeHandle('partNo', 'Site part number')}
                </th>
                <th className="relative px-3 py-2 font-semibold">
                  Sign-off
                  {resizeHandle('signOff', 'Sign-off')}
                </th>
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 && (
                <tr>
                  <td
                    colSpan={EDITABLE_COLUMNS.length + 6}
                    className="px-3 py-10 text-center text-sm text-muted-foreground"
                  >
                    {activeLocation
                      ? 'No records match this filter.'
                      : 'Select a location to begin.'}
                  </td>
                </tr>
              )}
              {visible.map((r) => (
                <tr
                  key={r.purchaseId}
                  className={cn(
                    'border-b border-border/60 align-top transition-colors',
                    r.validated ? 'bg-primary/[0.03]' : 'hover:bg-muted/30',
                  )}
                >
                  <td className="px-3 py-2 font-mono text-xs break-all text-muted-foreground">
                    {r.vendorCode ?? '—'}
                  </td>
                  <td className="px-3 py-2">
                    <AttrCell
                      record={r}
                      attrKey="supplier"
                      disabled={pending}
                      onChange={(value) =>
                        run(async () => {
                          if (!activeLocationId) return
                          const res = await updateValidationAttribute({
                            productId: r.productId,
                            locationId: activeLocationId,
                            key: 'supplier',
                            value,
                          })
                          reportSave(res)
                        })
                      }
                      onAccept={() =>
                        run(async () => {
                          if (!activeLocationId) return
                          await acceptSuggestion({
                            productId: r.productId,
                            locationId: activeLocationId,
                            key: 'supplier',
                          })
                          setStatus('Applied AI suggestion globally.')
                        })
                      }
                      onDismiss={() =>
                        run(async () => {
                          if (!activeLocationId) return
                          await dismissSuggestion({
                            productId: r.productId,
                            locationId: activeLocationId,
                            key: 'supplier',
                          })
                        })
                      }
                      onNotApplicable={(notApplicable) =>
                        run(async () => {
                          if (!activeLocationId) return
                          const res = await setAttributeNotApplicable({
                            productId: r.productId,
                            locationId: activeLocationId,
                            key: 'supplier',
                            notApplicable,
                          })
                          setStatus(notApplicableStatus(notApplicable, res.clearedSignOffs))
                        })
                      }
                    />
                  </td>
                  <td className="px-3 py-2 break-words">
                    <span
                      className="line-clamp-3 font-medium text-foreground"
                      title={r.description}
                    >
                      {r.description}
                    </span>
                    {r.brand && (
                      <span className="text-xs text-muted-foreground">
                        {r.brand}
                      </span>
                    )}
                  </td>
                  {EDITABLE_COLUMNS.map((c) => (
                    <td key={c.key} className="px-3 py-2">
                    <AttrCell
                      record={r}
                      attrKey={c.key}
                      savedValues={savedValues}
                      disabled={pending}
                        onChange={(value) =>
                          run(async () => {
                            if (!activeLocationId) return
                            const res = await updateValidationAttribute({
                              productId: r.productId,
                              locationId: activeLocationId,
                              key: c.key,
                              value,
                            })
                            reportSave(res)
                          })
                        }
                        onAccept={() =>
                          run(async () => {
                            if (!activeLocationId) return
                            await acceptSuggestion({
                              productId: r.productId,
                              locationId: activeLocationId,
                              key: c.key,
                            })
                            setStatus('Applied AI suggestion globally.')
                          })
                        }
                        onDismiss={() =>
                          run(async () => {
                            if (!activeLocationId) return
                            await dismissSuggestion({
                              productId: r.productId,
                              locationId: activeLocationId,
                              key: c.key,
                            })
                          })
                        }
                        onNotApplicable={(notApplicable) =>
                          run(async () => {
                            if (!activeLocationId) return
                            const res = await setAttributeNotApplicable({
                              productId: r.productId,
                              locationId: activeLocationId,
                              key: c.key,
                              notApplicable,
                            })
                            setStatus(notApplicableStatus(notApplicable, res.clearedSignOffs))
                          })
                        }
                      />
                    </td>
                  ))}
                  <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums text-muted-foreground">
                    <span>{formatNumber(Math.round(r.annualVolume))}</span>
                    {r.unitIssue ? (
                      <span
                        title={r.unitIssue}
                        className="ml-1 inline-flex items-center gap-1 rounded bg-amber-500/10 px-1.5 py-0.5 text-xs font-medium text-amber-600"
                      >
                        <TriangleAlert className="size-3" />
                        {r.baseUnit}
                      </span>
                    ) : r.baseUnit ? (
                      ` ${r.baseUnit}`
                    ) : (
                      ''
                    )}
                  </td>
                  <td className="px-3 py-2 font-mono text-xs">
                    {r.locationPartNumber ? (
                      <span className="text-foreground">
                        {r.locationPartNumber}
                      </span>
                    ) : (
                      <span
                        className="text-muted-foreground/60"
                        title="This site's purchase file did not include a part number"
                      >
                        —
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2">
                    {r.validated ? (
                      <div className="flex flex-col gap-1">
                        <Badge className="w-fit gap-1 bg-primary/10 text-primary">
                          <CircleCheck className="size-3" />
                          Validated
                        </Badge>
                        {r.validatedByName && (
                          <span className="text-[0.625rem] text-muted-foreground">
                            by {r.validatedByName}
                          </span>
                        )}
                        <button
                          type="button"
                          disabled={pending}
                          onClick={() =>
                            run(async () => {
                              await setRecordValidated(r.purchaseId, false)
                            })
                          }
                          className="flex w-fit items-center gap-1 text-[0.625rem] text-muted-foreground hover:text-foreground"
                        >
                          <RotateCcw className="size-2.5" />
                          Reopen
                        </button>
                      </div>
                    ) : (
                      <Button
                        size="sm"
                        variant={r.hasGaps ? 'outline' : 'default'}
                        disabled={pending}
                        onClick={() =>
                          run(async () => {
                            await setRecordValidated(r.purchaseId, true)
                          })
                        }
                        className="h-7"
                      >
                        Mark validated
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
              {hasMore && (
                <tr ref={sentinelRef}>
                  <td
                    colSpan={EDITABLE_COLUMNS.length + 6}
                    className="px-3 py-3 text-center text-xs text-muted-foreground"
                  >
                    <span className="mr-2">
                      Showing {visible.length} of {filtered.length}
                    </span>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7"
                      onClick={() => setVisibleCount((c) => c + PAGE_SIZE)}
                    >
                      Load more
                    </Button>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  )
}

// A single editable catalog attribute cell. Renders a select over the
// controlled vocabulary (or a free-text input for viscosity). Missing values
// are highlighted so gaps stand out. Committing calls the parent's onChange,
// which applies the fix globally to the product.
function notApplicableStatus(notApplicable: boolean, clearedSignOffs: number) {
  if (!notApplicable) return 'Marked as applicable again across all sites.'
  return clearedSignOffs > 0
    ? `Marked not applicable globally · cleared ${clearedSignOffs} prior sign-off(s) for re-confirmation.`
    : 'Marked not applicable globally across all sites.'
}

function AttrCell({
  record,
  attrKey,
  disabled,
  onChange,
  onAccept,
  onDismiss,
  onNotApplicable,
  savedValues,
}: {
  record: ValidationRecord
  attrKey: ValidationAttributeKey
  disabled: boolean
  onChange: (value: string | null) => void
  onAccept: () => void
  onDismiss: () => void
  onNotApplicable: (notApplicable: boolean) => void
  savedValues?: Map<string, Set<string>>
}) {
  const current = (record[attrKey] as string | null) ?? null
  const builtInVocab = vocabularyFor(attrKey, record.category)
  // Offer the built-in vocabulary plus any custom values already in use for this
  // attribute, so previously added options are reusable across rows.
  const vocab = useMemo(() => {
    if (!builtInVocab) return null
    const saved = savedValues?.get(savedValueBucket(attrKey, record.category))
    if (!saved || saved.size === 0) return builtInVocab
    const extras = [...saved]
      .filter((v) => !builtInVocab.includes(v))
      .sort((a, b) => a.localeCompare(b))
    return extras.length > 0 ? [...builtInVocab, ...extras] : builtInVocab
  }, [builtInVocab, savedValues, attrKey, record.category])
  const notApplicable = !current && record.notApplicable.includes(attrKey)
  const missing = !current && !notApplicable
  // A pending AI suggestion only shows when the value is still missing — once a
  // champion sets a value, the suggestion for that cell is moot.
  const suggestion = missing ? record.suggestions[attrKey] : undefined

  if (notApplicable) {
    return (
      <div className="flex h-8 w-fit items-center gap-1 rounded-md border border-dashed border-border px-2 text-xs text-muted-foreground">
        <span title="Not applicable to this item">N/A</span>
        <button
          type="button"
          disabled={disabled}
          onClick={() => onNotApplicable(false)}
          aria-label="Undo not applicable"
          title="Undo not applicable"
          className="grid size-5 place-items-center rounded transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
        >
          <X className="size-3" />
        </button>
      </div>
    )
  }

  // When there's a pending suggestion for an empty cell, surface it as a
  // reviewable chip (accept / dismiss) sitting above the normal editor, so the
  // champion can accept in one click or still edit/enter their own value.
  if (suggestion) {
    return (
      <div className="flex flex-col gap-1.5">
        <SuggestionChip
          value={suggestion.value}
          confidence={suggestion.confidence}
          rationale={suggestion.rationale}
          disabled={disabled}
          onAccept={onAccept}
          onDismiss={onDismiss}
        />
        {!vocab ? (
          <TextAttr
            value={current}
            disabled={disabled}
            onCommit={onChange}
            onNotApplicable={() => onNotApplicable(true)}
            widthClass={attrKey === 'supplier' ? 'w-40' : 'w-24'}
          />
        ) : (
          <VocabSelect
            current={current}
            vocab={vocab}
            missing={missing}
            onChange={onChange}
            onNotApplicable={() => onNotApplicable(true)}
          />
        )}
      </div>
    )
  }

  // Free-text attribute (viscosity, supplier): inline input committing on
  // blur/Enter. Vendor names run longer than viscosity grades, so give them
  // more room.
  if (!vocab) {
    return (
      <TextAttr
        value={current}
        disabled={disabled}
        onCommit={onChange}
        onNotApplicable={() => onNotApplicable(true)}
        widthClass={attrKey === 'supplier' ? 'w-40' : 'w-24'}
      />
    )
  }

  return (
    <VocabSelect
      current={current}
      vocab={vocab}
      missing={missing}
      onChange={onChange}
      onNotApplicable={() => onNotApplicable(true)}
    />
  )
}

// The select over a controlled vocabulary, extracted so it can render both
// standalone and beneath a suggestion chip.
function VocabSelect({
  current,
  vocab,
  missing,
  onChange,
  onNotApplicable,
}: {
  current: string | null
  vocab: string[]
  missing: boolean
  onChange: (value: string | null) => void
  onNotApplicable: () => void
}) {
  // Merge an out-of-vocab current value so it still displays and is selectable.
  const options = current && !vocab.includes(current) ? [current, ...vocab] : vocab
  const items: Record<string, string> = { [NONE]: 'Not set' }
  for (const o of options) items[o] = o
  items[ADD_NEW] = 'Add new…'
  items[NOT_APPLICABLE] = 'Not applicable'

  // Choosing "Add new…" opens a small dialog. An earlier version swapped the
  // select for an inline autofocused input, but that depended on winning a focus
  // race against the select's own close-and-restore-focus behaviour, and a
  // stray blur silently discarded whatever had been typed. A portalled dialog
  // with explicit buttons has no such race and cannot fail invisibly.
  const [adding, setAdding] = useState(false)

  return (
    <>
      <Select
        value={current ?? NONE}
        onValueChange={(v) => {
          if (v === ADD_NEW) {
            // Let the select finish closing (and restoring focus) before the
            // dialog takes over, so the two don't fight over the focus target.
            setTimeout(() => setAdding(true), 0)
            return
          }
          if (v === NOT_APPLICABLE) {
            onNotApplicable()
            return
          }
          const next = !v || v === NONE ? null : v
          if (next !== current) onChange(next)
        }}
        items={items}
      >
        <SelectTrigger
          size="sm"
          className={cn(
            'w-full min-w-0',
            missing && 'border-amber-500/60 text-amber-600',
          )}
        >
          <SelectValue placeholder="Set…" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={NONE}>
            <span className="text-muted-foreground">Not set</span>
          </SelectItem>
          {options.map((o) => (
            <SelectItem key={o} value={o}>
              {o}
            </SelectItem>
          ))}
          <SelectItem value={ADD_NEW}>
            <span className="flex items-center gap-1.5 text-primary">
              <Plus className="size-3" />
              Add new…
            </span>
          </SelectItem>
          <SelectItem value={NOT_APPLICABLE}>
            <span className="flex items-center gap-1.5 text-muted-foreground">
              <Ban className="size-3" />
              Not applicable
            </span>
          </SelectItem>
        </SelectContent>
      </Select>

      <NewValueDialog
        open={adding}
        existing={options}
        onOpenChange={setAdding}
        onCommit={(value) => {
          setAdding(false)
          if (value && value !== current) onChange(value)
        }}
      />
    </>
  )
}

// Dialog for entering a vocabulary value that doesn't exist yet. Submitting the
// form (Enter or the Add button) saves; Cancel and Escape back out. Re-entering
// a value that already exists just selects it rather than creating a duplicate,
// matched case-insensitively so "mining" doesn't shadow an existing "Mining".
function NewValueDialog({
  open,
  existing,
  onOpenChange,
  onCommit,
}: {
  open: boolean
  existing: string[]
  onOpenChange: (open: boolean) => void
  onCommit: (value: string) => void
}) {
  const [draft, setDraft] = useState('')

  // Start from a clean field each time the dialog opens, so a previously
  // abandoned entry doesn't reappear on the next row.
  useEffect(() => {
    if (open) setDraft('')
  }, [open])

  const trimmed = draft.trim()
  const duplicate = existing.find(
    (o) => o.toLowerCase() === trimmed.toLowerCase(),
  )

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (!trimmed) return
            onCommit(duplicate ?? trimmed)
          }}
        >
          <DialogHeader>
            <DialogTitle>Add a new value</DialogTitle>
            <DialogDescription>
              This will be applied to the item and become available on every
              other row.
            </DialogDescription>
          </DialogHeader>

          <div className="py-4">
            <Input
              autoFocus
              value={draft}
              placeholder="e.g. Mining Fleet"
              aria-label="New value"
              onChange={(e) => setDraft(e.target.value)}
            />
            {duplicate && (
              <p className="pt-2 text-xs text-muted-foreground">
                {`"${duplicate}" already exists — it will be selected instead of
                creating a duplicate.`}
              </p>
            )}
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={!trimmed}>
              Add
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

// An AI-proposed value for an empty attribute cell, shown for the champion to
// review. Accept applies it (globally, like a manual edit); dismiss discards
// it. The proposal is never applied on its own. The distinct violet styling
// separates "AI suggested, unconfirmed" from the amber "missing" and the
// neutral confirmed states.
function SuggestionChip({
  value,
  confidence,
  rationale,
  disabled,
  onAccept,
  onDismiss,
}: {
  value: string
  confidence: number | null
  rationale: string | null
  disabled: boolean
  onAccept: () => void
  onDismiss: () => void
}) {
  const pct = confidence != null ? Math.round(confidence * 100) : null
  const title = rationale
    ? `AI suggestion: ${rationale}${pct != null ? ` (${pct}% confidence)` : ''}`
    : `AI suggestion${pct != null ? ` (${pct}% confidence)` : ''}`
  return (
    <div
      title={title}
      className="flex items-center gap-1 rounded-md border border-violet-500/40 bg-violet-500/10 px-1.5 py-1"
    >
      <Sparkles className="size-3 shrink-0 text-violet-500" />
      <span className="min-w-0 flex-1 truncate text-xs font-medium text-violet-700 dark:text-violet-300">
        {value}
      </span>
      <button
        type="button"
        disabled={disabled}
        onClick={onAccept}
        aria-label={`Accept suggestion ${value}`}
        className="grid size-5 place-items-center rounded text-violet-600 transition-colors hover:bg-violet-500/20 disabled:opacity-50 dark:text-violet-300"
      >
        <Check className="size-3.5" />
      </button>
      <button
        type="button"
        disabled={disabled}
        onClick={onDismiss}
        aria-label={`Dismiss suggestion ${value}`}
        className="grid size-5 place-items-center rounded text-muted-foreground transition-colors hover:bg-muted disabled:opacity-50"
      >
        <X className="size-3.5" />
      </button>
    </div>
  )
}

function TextAttr({
  value,
  disabled,
  onCommit,
  onNotApplicable,
  widthClass = 'w-24',
}: {
  value: string | null
  disabled: boolean
  onCommit: (value: string | null) => void
  onNotApplicable: () => void
  widthClass?: string
}) {
  const [draft, setDraft] = useState(value ?? '')
  const missing = !value
  function commit() {
    const next = draft.trim() ? draft.trim() : null
    if (isNotApplicableText(next)) {
      setDraft(value ?? '')
      onNotApplicable()
      return
    }
    if (next !== (value ?? null)) onCommit(next)
  }
  return (
    <div className="flex items-center gap-1">
      <Input
        value={draft}
        disabled={disabled}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.currentTarget.blur()
          }
        }}
        placeholder="Set…"
        className={cn(
          'h-8',
          widthClass,
          missing && 'border-amber-500/60 placeholder:text-amber-600/70',
        )}
      />
      {missing && !draft.trim() && (
        <button
          type="button"
          disabled={disabled}
          onClick={onNotApplicable}
          aria-label="Mark not applicable"
          title="Mark not applicable"
          className="grid size-6 shrink-0 place-items-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
        >
          <Ban className="size-3.5" />
        </button>
      )}
    </div>
  )
}
