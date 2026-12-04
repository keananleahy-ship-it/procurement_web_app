import 'server-only'

import {
  buildComparisons,
  loadVolumeMaps,
  type LocationVolume,
  type PriceRow,
  type ProductComparison,
  type VolumeMaps,
} from '@/lib/comparison'

// All arithmetic for the Savings Assistant lives here so the model only has
// to choose a tool and explain its output, never add up tables itself.

const round = (n: number) => Math.round(n * 100) / 100
const MAX_ROWS = 40

export type AssistantContext = {
  comparisons: ProductComparison[]
  volumes: VolumeMaps
}

export async function loadAssistantContext(): Promise<AssistantContext> {
  const [comparisons, volumes] = await Promise.all([
    buildComparisons(),
    loadVolumeMaps(),
  ])
  return { comparisons, volumes }
}

// ---------- text matching ----------

const normalize = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9.]+/g, ' ')
    .trim()

// Words too generic to narrow a lubricant search ("gear oil" should also find
// "gear lube"); dropped unless they're the only words given.
const FILLER = new Set([
  'oil', 'oils', 'fluid', 'fluids', 'lube', 'lubes', 'lubricant', 'lubricants',
  'product', 'products', 'all', 'the', 'and', 'for', 'of', 'our', 'my',
])

const SYNONYMS: Record<string, string[]> = {
  hydraulic: ['hyd'],
  hyd: ['hydraulic'],
  transmission: ['atf', 'trans'],
  atf: ['transmission'],
  coolant: ['antifreeze'],
  antifreeze: ['coolant'],
  engine: ['motor', 'hdeo', 'pcmo'],
  motor: ['engine', 'pcmo', 'hdeo'],
  syn: ['synthetic'],
  synthetic: ['syn'],
}

function searchTerms(search: string): string[] {
  const words = normalize(search).split(' ').filter(Boolean)
  const meaningful = words.filter((w) => !FILLER.has(w))
  return meaningful.length > 0 ? meaningful : words
}

function termMatches(term: string, tokens: string[]): boolean {
  const synonyms = SYNONYMS[term] ?? []
  return tokens.some(
    (t) =>
      synonyms.includes(t) ||
      // numbers must match exactly so "46" doesn't also match "460"
      (/^\d/.test(term) ? t === term : t === term || (term.length >= 3 && t.startsWith(term))),
  )
}

const haystackCache = new WeakMap<ProductComparison, string[]>()
function haystack(c: ProductComparison): string[] {
  let tokens = haystackCache.get(c)
  if (!tokens) {
    const parts = [
      c.displayName,
      c.productName,
      c.category,
      c.subcategory,
      c.application,
      c.viscosity,
      ...c.offers.flatMap((o) => [o.productName, o.brand, o.performanceSpec]),
    ]
    tokens = [
      ...new Set(normalize(parts.filter(Boolean).join(' ')).split(' ')),
    ]
    haystackCache.set(c, tokens)
  }
  return tokens
}

function matchesSearch(c: ProductComparison, search: string | null): boolean {
  if (!search?.trim()) return true
  const tokens = haystack(c)
  return searchTerms(search).every((t) => termMatches(t, tokens))
}

// ---------- vendors & locations ----------

// Collapses spelling variants of the same supplier ("P66" / "Phillips66",
// the three Hutchens names) so a question about one finds all of them.
function vendorFamily(name: string): string {
  const n = normalize(name.replace(/\(.*?\)/g, '')).replace(/\s+/g, '')
  if (n === 'p66' || n.startsWith('phillips66')) return 'p66'
  if (n.startsWith('hutchens')) return 'hutchens'
  return n
}

function allVendorNames(ctx: AssistantContext): string[] {
  const names = new Set<string>()
  for (const c of ctx.comparisons) for (const o of c.offers) names.add(o.vendorName)
  return [...names]
}

export function resolveVendor(ctx: AssistantContext, query: string) {
  const q = normalize(query)
  const fam = vendorFamily(query)
  const matched = allVendorNames(ctx).filter(
    (n) => vendorFamily(n) === fam || normalize(n).includes(q),
  )
  return { matched, families: [...new Set(matched.map(vendorFamily))] }
}

function locationEntries(ctx: AssistantContext) {
  return [...ctx.volumes.locationNames.entries()].map(([id, name]) => ({
    id,
    name: name ?? 'Unassigned',
  }))
}

export function resolveLocation(ctx: AssistantContext, query: string) {
  const q = normalize(query)
  return locationEntries(ctx).filter((l) => normalize(l.name).includes(q))
}

// ---------- per-group view ----------

type Scope = { locationIds: (number | null)[] | null }

function inScope(scope: Scope, locationId: number | null) {
  return scope.locationIds === null || scope.locationIds.includes(locationId)
}

const sameUnit = (a: string | null, b: string | null) =>
  !a || !b || normalize(a) === normalize(b)

// Lowest comparable price per vendor. A location-specific quote only counts
// for that location; quotes with no location apply everywhere.
function vendorPrices(c: ProductComparison, scope: Scope) {
  const best = new Map<string, PriceRow>()
  for (const o of c.offers) {
    if (!o.comparable) continue
    if (o.locationId !== null && !inScope(scope, o.locationId)) continue
    const prev = best.get(o.vendorName)
    if (!prev || o.comparablePricePerBaseUnit < prev.comparablePricePerBaseUnit) {
      best.set(o.vendorName, o)
    }
  }
  return [...best.values()].sort(
    (a, b) => a.comparablePricePerBaseUnit - b.comparablePricePerBaseUnit,
  )
}

function groupView(ctx: AssistantContext, c: ProductComparison, scope: Scope) {
  const perLoc: Map<number | null, LocationVolume> =
    ctx.volumes.byGroup.get(c.groupKey) ?? new Map()

  let volume = 0
  let paidVolume = 0
  let paidSpend = 0
  for (const [locId, lv] of perLoc) {
    if (!inScope(scope, locId)) continue
    volume += lv.annualVolume
    if (lv.baselineUnitCost !== null && sameUnit(lv.baseUnit, c.baseUnit)) {
      paidVolume += lv.annualVolume
      paidSpend += lv.baselineUnitCost * lv.annualVolume
    }
  }

  const realizable = c.volumeByLocation
    .filter((v) => inScope(scope, v.locationId))
    .reduce((s, v) => s + v.realizableSavings, 0)

  const offers = vendorPrices(c, scope)
  const flags: string[] = []
  if (offers.some((o) => o.unitConverted)) flags.push('some prices unit-converted')
  if (c.hasIncompleteFreight) flags.push('some FOB quotes missing freight')
  if (c.hasUnitMismatch) flags.push('some quotes in a different unit were excluded')
  if (c.mixedPackSizes) flags.push('mixed pack sizes')

  return {
    key: c.key,
    product: c.displayName,
    category: c.category,
    baseUnit: c.baseUnit ?? 'unit',
    annualVolume: round(volume),
    paidPerUnit: paidVolume > 0 ? round(paidSpend / paidVolume) : null,
    paidPriceCoverage:
      volume > 0 ? `${Math.round((paidVolume / volume) * 100)}% of volume` : null,
    vendors: offers.map((o) => ({
      vendor: o.vendorName,
      pricePerUnit: round(o.comparablePricePerBaseUnit),
    })),
    cheapestVendor: offers[0]?.vendorName ?? null,
    realizableAnnualSavings: round(realizable),
    flags,
    _offers: offers,
    _paidVolume: paidVolume,
    _paidSpend: paidSpend,
  }
}

type GroupView = ReturnType<typeof groupView>
const publicView = ({ _offers, _paidVolume, _paidSpend, ...rest }: GroupView) => rest

function scopeFor(ctx: AssistantContext, location: string | null) {
  if (!location?.trim()) return { scope: { locationIds: null } as Scope, matched: null }
  const matched = resolveLocation(ctx, location)
  return { scope: { locationIds: matched.map((l) => l.id) } as Scope, matched }
}

function unknownLocation(ctx: AssistantContext, location: string) {
  return {
    error: `No location matches "${location}".`,
    knownLocations: locationEntries(ctx).map((l) => l.name),
  }
}

// ---------- tools ----------

export function portfolioOverview(ctx: AssistantContext, topN = 10) {
  const byLoc = new Map<string, { annualVolume: number; realizableSavings: number }>()
  let paidVolume = 0
  let totalVolume = 0
  for (const c of ctx.comparisons) {
    for (const v of c.volumeByLocation) {
      const acc = byLoc.get(v.locationName) ?? { annualVolume: 0, realizableSavings: 0 }
      acc.annualVolume += v.annualVolume
      acc.realizableSavings += v.realizableSavings
      byLoc.set(v.locationName, acc)
    }
    const g = groupView(ctx, c, { locationIds: null })
    totalVolume += g.annualVolume
    paidVolume += g._paidVolume
  }

  const vendorCounts = new Map<string, number>()
  for (const c of ctx.comparisons)
    for (const o of c.offers) vendorCounts.set(o.vendorName, (vendorCounts.get(o.vendorName) ?? 0) + 1)
  const families = new Map<string, string[]>()
  for (const name of vendorCounts.keys()) {
    const f = vendorFamily(name)
    families.set(f, [...(families.get(f) ?? []), name])
  }

  const top = ctx.comparisons
    .filter((c) => c.realizableSavings > 0)
    .sort((a, b) => b.realizableSavings - a.realizableSavings)
    .slice(0, Math.min(topN, MAX_ROWS))
    .map((c) => publicView(groupView(ctx, c, { locationIds: null })))

  return {
    productGroups: ctx.comparisons.length,
    groupsWithPurchaseVolume: ctx.comparisons.filter((c) => c.annualVolume > 0).length,
    groupsWithMultipleVendors: ctx.comparisons.filter((c) => c.vendorCount > 1).length,
    totalAnnualVolume: round(totalVolume),
    totalRealizableAnnualSavings: round(
      ctx.comparisons.reduce((s, c) => s + c.realizableSavings, 0),
    ),
    paidPriceCoverage:
      totalVolume > 0 ? `${Math.round((paidVolume / totalVolume) * 100)}% of volume` : null,
    locations: [...byLoc.entries()]
      .map(([location, v]) => ({
        location,
        annualVolume: round(v.annualVolume),
        realizableAnnualSavings: round(v.realizableSavings),
      }))
      .sort((a, b) => b.realizableAnnualSavings - a.realizableAnnualSavings),
    vendors: [...vendorCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([vendor, priceCount]) => ({ vendor, priceCount })),
    vendorNameVariants: [...families.values()].filter((names) => names.length > 1),
    topOpportunities: top,
  }
}

export function findProducts(
  ctx: AssistantContext,
  input: {
    search: string | null
    vendor: string | null
    location: string | null
    onlyWithVolume: boolean
    sortBy: 'savings' | 'volume'
    limit: number | null
  },
) {
  const { scope, matched: locations } = scopeFor(ctx, input.location)
  if (locations && locations.length === 0) return unknownLocation(ctx, input.location!)

  let vendorNames: string[] | null = null
  if (input.vendor?.trim()) {
    vendorNames = resolveVendor(ctx, input.vendor).matched
    if (vendorNames.length === 0)
      return { error: `No vendor matches "${input.vendor}".`, knownVendors: allVendorNames(ctx) }
  }

  const views = ctx.comparisons
    .filter((c) => matchesSearch(c, input.search))
    .map((c) => groupView(ctx, c, scope))
    .filter((g) => !vendorNames || g._offers.some((o) => vendorNames!.includes(o.vendorName)))

  const withVolume = views.filter((g) => g.annualVolume > 0)
  const pool = input.onlyWithVolume ? withVolume : views
  pool.sort((a, b) =>
    input.sortBy === 'volume'
      ? b.annualVolume - a.annualVolume
      : b.realizableAnnualSavings - a.realizableAnnualSavings || b.annualVolume - a.annualVolume,
  )
  const limit = Math.min(Math.max(input.limit ?? 15, 1), MAX_ROWS)

  return {
    search: input.search,
    searchTermsUsed: input.search ? searchTerms(input.search) : [],
    locationsMatched: locations?.map((l) => l.name) ?? 'all',
    vendorNamesMatched: vendorNames ?? 'all',
    matchedGroups: views.length,
    matchedGroupsWithVolume: withVolume.length,
    totals: {
      annualVolume: round(pool.reduce((s, g) => s + g.annualVolume, 0)),
      realizableAnnualSavings: round(pool.reduce((s, g) => s + g.realizableAnnualSavings, 0)),
    },
    showing: Math.min(limit, pool.length),
    truncated: pool.length > limit,
    products: pool.slice(0, limit).map(publicView),
  }
}

export function productDetail(ctx: AssistantContext, key: string) {
  const c = ctx.comparisons.find((x) => x.key === key || x.groupKey === key)
  if (!c) return { error: `No product group with key "${key}". Use findProducts first.` }
  const overall = publicView(groupView(ctx, c, { locationIds: null }))
  const perLoc = ctx.volumes.byGroup.get(c.groupKey) ?? new Map()
  return {
    ...overall,
    byLocation: [...perLoc.entries()].map(([locId, lv]) => {
      const v = c.volumeByLocation.find((x) => x.locationId === locId)
      return {
        location: ctx.volumes.locationNames.get(locId) ?? 'Unassigned',
        annualVolume: round(lv.annualVolume),
        paidPerUnit:
          lv.baselineUnitCost !== null && sameUnit(lv.baseUnit, c.baseUnit)
            ? round(lv.baselineUnitCost)
            : null,
        realizableAnnualSavings: round(v?.realizableSavings ?? 0),
      }
    }),
    quotes: c.offers.map((o) => ({
      vendor: o.vendorName,
      product: o.productName,
      location: o.locationName ?? 'all locations',
      pricePerUnit: round(o.comparablePricePerBaseUnit),
      comparable: o.comparable,
      packSize: o.packSize,
      freightTerms: o.freightTerms,
      freightMissing: o.freightIncomplete,
      effectiveDate: o.effectiveDate,
    })),
  }
}

export function vendorSwitchScenario(
  ctx: AssistantContext,
  input: { vendor: string; search: string | null; location: string | null },
) {
  const { matched: vendorNames, families } = resolveVendor(ctx, input.vendor)
  if (vendorNames.length === 0)
    return { error: `No vendor matches "${input.vendor}".`, knownVendors: allVendorNames(ctx) }
  if (families.length > 1)
    return {
      error: `"${input.vendor}" matches more than one supplier. Ask the user which one they mean.`,
      candidates: vendorNames,
    }

  const { scope, matched: locations } = scopeFor(ctx, input.location)
  if (locations && locations.length === 0) return unknownLocation(ctx, input.location!)

  const isTarget = (o: PriceRow) => vendorNames.includes(o.vendorName)
  const supplied: {
    product: string
    baseUnit: string
    annualVolume: number
    vendorPricePerUnit: number
    paidPerUnit: number | null
    cheapestOtherVendor: string | null
    cheapestOtherPricePerUnit: number | null
    annualSavingsVsPaid: number | null
    annualSavingsVsCheapestOther: number | null
  }[] = []
  const notSupplied: { product: string; annualVolume: number }[] = []

  for (const c of ctx.comparisons) {
    if (!matchesSearch(c, input.search)) continue
    const g = groupView(ctx, c, scope)
    if (g.annualVolume <= 0) continue
    const target = g._offers.find(isTarget)
    if (!target) {
      notSupplied.push({ product: g.product, annualVolume: g.annualVolume })
      continue
    }
    const price = target.comparablePricePerBaseUnit
    const other = g._offers.find((o) => !isTarget(o)) ?? null
    const paid = g._paidVolume > 0 ? g._paidSpend / g._paidVolume : null
    supplied.push({
      product: g.product,
      baseUnit: g.baseUnit,
      annualVolume: g.annualVolume,
      vendorPricePerUnit: round(price),
      paidPerUnit: paid === null ? null : round(paid),
      cheapestOtherVendor: other?.vendorName ?? null,
      cheapestOtherPricePerUnit: other ? round(other.comparablePricePerBaseUnit) : null,
      // only volume with a known paid price counts toward savings vs. paid
      annualSavingsVsPaid: paid === null ? null : round((paid - price) * g._paidVolume),
      annualSavingsVsCheapestOther: other
        ? round((other.comparablePricePerBaseUnit - price) * g.annualVolume)
        : null,
    })
  }

  const sum = (xs: (number | null)[]) => round(xs.reduce<number>((s, x) => s + (x ?? 0), 0))
  supplied.sort(
    (a, b) =>
      Math.abs(b.annualSavingsVsPaid ?? b.annualSavingsVsCheapestOther ?? 0) -
      Math.abs(a.annualSavingsVsPaid ?? a.annualSavingsVsCheapestOther ?? 0),
  )
  notSupplied.sort((a, b) => b.annualVolume - a.annualVolume)

  return {
    vendorNamesMatched: vendorNames,
    search: input.search,
    searchTermsUsed: input.search ? searchTerms(input.search) : [],
    locationsMatched: locations?.map((l) => l.name) ?? 'all',
    signConvention: 'Positive = switching to this vendor saves money; negative = it costs more.',
    totals: {
      groupsVendorCanSupply: supplied.length,
      volumeVendorCanSupply: round(supplied.reduce((s, x) => s + x.annualVolume, 0)),
      annualSavingsVsPaid: sum(supplied.map((x) => x.annualSavingsVsPaid)),
      volumeWithoutPaidPrice: round(
        supplied
          .filter((x) => x.paidPerUnit === null)
          .reduce((s, x) => s + x.annualVolume, 0),
      ),
      annualSavingsVsCheapestOther: sum(supplied.map((x) => x.annualSavingsVsCheapestOther)),
      groupsWhereVendorIsCheapest: supplied.filter(
        (x) => x.cheapestOtherPricePerUnit === null || x.vendorPricePerUnit <= x.cheapestOtherPricePerUnit,
      ).length,
      groupsVendorCannotSupply: notSupplied.length,
      volumeVendorCannotSupply: round(notSupplied.reduce((s, x) => s + x.annualVolume, 0)),
    },
    showing: Math.min(supplied.length, MAX_ROWS),
    products: supplied.slice(0, MAX_ROWS),
    largestNotSupplied: notSupplied.slice(0, 10),
  }
}
