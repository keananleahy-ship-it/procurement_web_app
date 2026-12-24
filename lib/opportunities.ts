import 'server-only'

import { db } from '@/lib/db'
import { locations, products, purchaseVolumes } from '@/lib/db/schema'
import { getAllRows, rankOffers, traitsOf } from '@/lib/comparison'
import { packFamily, packFamilyLabel, PACK_FAMILIES } from '@/lib/pack-family'
import {
  comparisonKey,
  groupLabel,
  missingTraits,
  type TraitKey,
  type Tightness,
} from '@/lib/traits'
import { normalizeUom } from '@/lib/uom'
import { resolvePurchase } from '@/lib/pack-resolve'
import { isNonSaleable } from '@/lib/non-saleable'
import { eq } from 'drizzle-orm'

// A buying opportunity: one supplier's price-sheet offer at one location.
export type OpportunityOffer = {
  priceId: number
  productId: number
  productName: string
  brand: string | null
  vendorId: number
  vendorName: string
  locationId: number | null
  locationName: string | null
  region: string | null
  packSize: number
  unit: string | null
  pricePerBaseUnit: number
  freightIncomplete: boolean
  effectiveDate: string | null
}

export type OpportunityGroup = {
  label: string
  baseUnit: string | null
  // comparable offers, cheapest first
  offers: OpportunityOffer[]
}

// What was actually bought: one product at one location.
export type Purchase = {
  id: string
  productId: number
  productName: string
  category: string | null
  packageType: string | null
  // comparison pack family label, e.g. "Small packs", "Bag-in-box", "Drums"
  packFamily: string
  locationId: number | null
  locationName: string
  region: string | null
  annualVolume: number
  baseUnit: string | null
  // paid $/base unit; falls back to the product's own offer at the location
  paidUnitCost: number | null
  paidEstimated: boolean
  groupKey: string | null
  // purchase unit differs from the group's offers, so no gap is computed
  unitMismatch: boolean
  missing: TraitKey[]
}

export type OpportunitiesData = {
  groups: Record<string, OpportunityGroup>
  purchases: Purchase[]
  unlinked: { rows: number; annualVolume: number }
  packFamilyOrder: string[]
}

function toOffer(o: Awaited<ReturnType<typeof getAllRows>>[number] & {
  comparablePricePerBaseUnit: number
}): OpportunityOffer {
  return {
    priceId: o.priceId,
    productId: o.productId,
    productName: o.productName,
    brand: o.brand,
    vendorId: o.vendorId,
    vendorName: o.vendorName,
    locationId: o.locationId,
    locationName: o.locationName,
    region: o.region,
    packSize: o.packSize,
    unit: o.unit,
    pricePerBaseUnit: o.comparablePricePerBaseUnit,
    freightIncomplete: o.freightIncomplete,
    effectiveDate: o.effectiveDate,
  }
}

type OfferRow = Awaited<ReturnType<typeof getAllRows>>[number]

// A vendor's newer quote for the same product retires its older ones wherever
// the newer quote applies: the same location, or everywhere when it has none.
// Without this, a stale cheaper quote keeps winning after a vendor reprices.
export function dropSupersededOffers<T extends OfferRow>(rows: T[]): T[] {
  const latest = new Map<string, string>()
  for (const r of rows) {
    if (!r.effectiveDate) continue
    for (const scope of [r.locationId, 'any']) {
      if (scope === 'any' && r.locationId !== null) continue
      const key = `${r.vendorId}:${r.productId}:${scope}`
      const prev = latest.get(key)
      if (!prev || r.effectiveDate > prev) latest.set(key, r.effectiveDate)
    }
  }
  return rows.filter((r) => {
    const date = r.effectiveDate ?? ''
    const sameScope = latest.get(`${r.vendorId}:${r.productId}:${r.locationId}`)
    const networkWide = latest.get(`${r.vendorId}:${r.productId}:any`)
    return !(sameScope && sameScope > date) && !(networkWide && networkWide > date)
  })
}

export async function buildOpportunities(
  tightness: Tightness,
): Promise<OpportunitiesData> {
  const [allOfferRows, volumeRows] = await Promise.all([
    getAllRows(),
    db
      .select({
        productId: purchaseVolumes.productId,
        locationId: purchaseVolumes.locationId,
        annualVolume: purchaseVolumes.annualVolume,
        baselineUnitCost: purchaseVolumes.baselineUnitCost,
        baseUnit: purchaseVolumes.baseUnit,
        locationName: locations.name,
        region: locations.region,
        productName: products.name,
        category: products.category,
        viscosity: products.viscosity,
        subcategory: products.subcategory,
        performanceSpec: products.performanceSpec,
        brand: products.brand,
        packSize: products.packSize,
        packageType: products.packageType,
        productBaseUnit: products.baseUnit,
        matchStatus: products.matchStatus,
      })
      .from(purchaseVolumes)
      .leftJoin(locations, eq(locations.id, purchaseVolumes.locationId))
      .leftJoin(products, eq(products.id, purchaseVolumes.productId)),
  ])

  const offerRows = dropSupersededOffers(allOfferRows).filter(
    (r) => !isNonSaleable(r),
  )

  // Group every offer by its comparison key; unkeyable offers can't be
  // compared with anything and are left out.
  const byKey = new Map<string, typeof offerRows>()
  const ownOffer = new Map<string, number>()
  for (const r of offerRows) {
    const ownKey = `${r.productId}:${r.locationId}`
    const prev = ownOffer.get(ownKey)
    if (prev === undefined || r.pricePerBaseUnit < prev) {
      ownOffer.set(ownKey, r.pricePerBaseUnit)
    }
    const key = comparisonKey(r.traits, tightness)
    if (!key) continue
    const list = byKey.get(key) ?? []
    list.push(r)
    byKey.set(key, list)
  }

  const groups: Record<string, OpportunityGroup> = {}
  const groupUnits = new Map<string, string | null>()
  for (const [key, list] of byKey) {
    const ranked = rankOffers(list, groupLabel(key))
    groupUnits.set(key, ranked.groupUnit)
    groups[key] = {
      label: groupLabel(key),
      baseUnit: ranked.baseUnit,
      offers: ranked.comparable.map((o) =>
        toOffer(o as (typeof list)[number] & typeof o),
      ),
    }
  }

  // Aggregate purchase rows to product x location, volume-weighting paid cost.
  type Acc = Purchase & { costVol: number; costWeight: number }
  const acc = new Map<string, Acc>()
  const unlinked = { rows: 0, annualVolume: 0 }
  for (const r of volumeRows) {
    const vol = Number(r.annualVolume ?? 0)
    if (!Number.isFinite(vol) || vol <= 0) continue
    if (r.productId === null || !r.productName) {
      unlinked.rows++
      unlinked.annualVolume += vol
      continue
    }
    if (r.matchStatus === 'excluded') continue
    if (isNonSaleable(r)) continue
    const id = `${r.productId}:${r.locationId}`
    let a = acc.get(id)
    if (!a) {
      const traits = traitsOf({ ...r, baseUnit: r.productBaseUnit })
      const groupKey = comparisonKey(traits, tightness)
      a = {
        id,
        productId: r.productId,
        productName: r.productName,
        category: r.category,
        packageType: r.packageType,
        packFamily:
          traits.packSize == null
            ? 'Not set'
            : packFamilyLabel(
                packFamily(traits.packSize, traits.baseUnit, {
                  name: r.productName,
                  packageType: r.packageType,
                }),
              ),
        locationId: r.locationId,
        locationName: r.locationName ?? 'Unassigned',
        region: r.region,
        annualVolume: 0,
        baseUnit: r.baseUnit ?? r.productBaseUnit,
        paidUnitCost: null,
        paidEstimated: false,
        groupKey,
        unitMismatch: false,
        missing: groupKey ? [] : missingTraits(traits, tightness),
        costVol: 0,
        costWeight: 0,
      }
      acc.set(id, a)
    }
    const resolved = resolvePurchase({
      name: r.productName,
      category: r.category,
      productBaseUnit: r.productBaseUnit,
      packSize: r.packSize,
      annualVolume: vol,
      baselineUnitCost: r.baselineUnitCost != null ? Number(r.baselineUnitCost) : null,
    })
    a.annualVolume += resolved.annualVolume
    const cost = resolved.baselineUnitCost ?? NaN
    if (Number.isFinite(cost) && cost > 0) {
      a.costVol += cost * resolved.annualVolume
      a.costWeight += resolved.annualVolume
    }
  }

  const purchases: Purchase[] = []
  for (const a of acc.values()) {
    const { costVol, costWeight, ...p } = a
    if (costWeight > 0) {
      p.paidUnitCost = costVol / costWeight
    } else {
      // A price with no location is network-wide, so it counts for every site.
      const candidates = [
        ownOffer.get(p.id),
        ownOffer.get(`${p.productId}:null`),
      ].filter((v): v is number => v !== undefined)
      const own = candidates.length > 0 ? Math.min(...candidates) : undefined
      if (own !== undefined) {
        p.paidUnitCost = own
        p.paidEstimated = true
      }
    }
    if (p.groupKey) {
      const gu = groupUnits.get(p.groupKey)
      const pu = normalizeUom(p.baseUnit)
      p.unitMismatch = Boolean(gu && pu && gu !== pu)
    }
    purchases.push(p)
  }
  purchases.sort((a, b) => b.annualVolume - a.annualVolume)

  return {
    groups,
    purchases,
    unlinked,
    packFamilyOrder: PACK_FAMILIES.map((f) => f.label),
  }
}
