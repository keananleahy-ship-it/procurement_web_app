import 'server-only'

import { db } from '@/lib/db'
import { opportunityDecisions, products, purchaseVolumes } from '@/lib/db/schema'
import { resolvePurchase } from '@/lib/pack-resolve'
import { desc, eq, inArray } from 'drizzle-orm'

// Paying more than this over the agreed price counts as price creep.
const PRICE_CREEP_TOLERANCE = 0.02

export type AdoptionStatus =
  | 'scheduled' // effective date still in the future
  | 'awaiting' // no dated purchase of the new item since the switch
  | 'adopted' // buying the new item, old item stopped
  | 'leaking' // old item (or a higher price) still being bought

type PurchaseSnapshot = {
  annualVolume: number
  lastUnitCost: number | null
  lastPurchaseDate: string | null
}

export type TrackedDecision = {
  id: number
  status: 'acted' | 'declined'
  kind: 'switch' | 'renegotiation'
  fromProductId: number
  fromProductName: string
  locationId: number | null
  locationName: string | null
  toProductId: number
  toProductName: string
  toVendorName: string | null
  baseUnit: string | null
  baselineUnitCost: number | null
  targetUnitCost: number
  annualVolume: number
  anticipatedAnnualSavings: number
  decidedOn: string
  effectiveOn: string | null
  decisionMakers: string
  reason: string | null
  notes: string | null
  createdByName: string | null
  // acted only
  adoption: AdoptionStatus | null
  fromPurchases: PurchaseSnapshot | null
  toPurchases: PurchaseSnapshot | null
  realizedRunRate: number
  realizedToDate: number
  leakageRunRate: number
  leakageReasons: string[]
}

function num(v: unknown): number | null {
  if (v == null) return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

function daysBetween(from: string, to: Date): number {
  const start = Date.parse(`${from}T00:00:00Z`)
  return Math.floor((to.getTime() - start) / 86_400_000)
}

export async function buildOpportunityTracker(): Promise<TrackedDecision[]> {
  const decisions = await db
    .select()
    .from(opportunityDecisions)
    .orderBy(desc(opportunityDecisions.decidedOn), desc(opportunityDecisions.id))
  if (decisions.length === 0) return []

  const productIds = [
    ...new Set(decisions.flatMap((d) => [d.fromProductId, d.toProductId])),
  ]
  const volumeRows = await db
    .select({
      productId: purchaseVolumes.productId,
      locationId: purchaseVolumes.locationId,
      annualVolume: purchaseVolumes.annualVolume,
      baselineUnitCost: purchaseVolumes.baselineUnitCost,
      lastUnitCost: purchaseVolumes.lastUnitCost,
      lastPurchaseDate: purchaseVolumes.lastPurchaseDate,
      name: products.name,
      category: products.category,
      productBaseUnit: products.baseUnit,
      packSize: products.packSize,
    })
    .from(purchaseVolumes)
    .leftJoin(products, eq(products.id, purchaseVolumes.productId))
    .where(inArray(purchaseVolumes.productId, productIds))

  // product x location -> volume, latest dated cost (restated per base unit)
  const snapshots = new Map<string, PurchaseSnapshot>()
  for (const r of volumeRows) {
    const vol = num(r.annualVolume) ?? 0
    if (vol <= 0 || r.productId == null) continue
    const resolved = resolvePurchase({
      name: r.name,
      category: r.category,
      productBaseUnit: r.productBaseUnit,
      packSize: r.packSize,
      annualVolume: vol,
      baselineUnitCost: num(r.baselineUnitCost),
      lastUnitCost: num(r.lastUnitCost),
    })
    const key = `${r.productId}:${r.locationId}`
    const snap = snapshots.get(key) ?? {
      annualVolume: 0,
      lastUnitCost: null,
      lastPurchaseDate: null,
    }
    snap.annualVolume += resolved.annualVolume
    const date = r.lastPurchaseDate ? String(r.lastPurchaseDate).slice(0, 10) : null
    const cost = resolved.lastUnitCost ?? resolved.baselineUnitCost
    if (date && (!snap.lastPurchaseDate || date > snap.lastPurchaseDate)) {
      snap.lastPurchaseDate = date
      snap.lastUnitCost = cost
    } else if (snap.lastUnitCost == null) {
      snap.lastUnitCost = cost
    }
    snapshots.set(key, snap)
  }

  const today = new Date()
  const todayIso = today.toISOString().slice(0, 10)

  return decisions.map((d): TrackedDecision => {
    const baseline = num(d.baselineUnitCost)
    const target = num(d.targetUnitCost) ?? 0
    const volume = num(d.annualVolume) ?? 0
    const base: TrackedDecision = {
      id: d.id,
      status: d.status === 'acted' ? 'acted' : 'declined',
      kind: d.kind === 'renegotiation' ? 'renegotiation' : 'switch',
      fromProductId: d.fromProductId,
      fromProductName: d.fromProductName,
      locationId: d.locationId,
      locationName: d.locationName,
      toProductId: d.toProductId,
      toProductName: d.toProductName,
      toVendorName: d.toVendorName,
      baseUnit: d.baseUnit,
      baselineUnitCost: baseline,
      targetUnitCost: target,
      annualVolume: volume,
      anticipatedAnnualSavings: num(d.anticipatedAnnualSavings) ?? 0,
      decidedOn: String(d.decidedOn).slice(0, 10),
      effectiveOn: d.effectiveOn ? String(d.effectiveOn).slice(0, 10) : null,
      decisionMakers: d.decisionMakers,
      reason: d.reason,
      notes: d.notes,
      createdByName: d.createdByName,
      adoption: null,
      fromPurchases: null,
      toPurchases: null,
      realizedRunRate: 0,
      realizedToDate: 0,
      leakageRunRate: 0,
      leakageReasons: [],
    }
    if (base.status !== 'acted') return base

    const switchDate = base.effectiveOn ?? base.decidedOn
    const sameProduct = d.fromProductId === d.toProductId
    const from = snapshots.get(`${d.fromProductId}:${d.locationId}`) ?? null
    const to = snapshots.get(`${d.toProductId}:${d.locationId}`) ?? null
    base.fromPurchases = from
    base.toPurchases = to

    if (switchDate > todayIso) {
      base.adoption = 'scheduled'
      return base
    }

    const boughtAfter = (s: PurchaseSnapshot | null) =>
      Boolean(s?.lastPurchaseDate && s.lastPurchaseDate > switchDate)

    // Realized: what the new item now costs vs the pre-decision baseline,
    // on its trailing-12-month volume, prorated by time since the switch.
    if (boughtAfter(to) && to && baseline != null) {
      const paid = to.lastUnitCost ?? target
      base.realizedRunRate = (baseline - paid) * to.annualVolume
      const share = Math.min(1, Math.max(0, daysBetween(switchDate, today) / 365))
      base.realizedToDate = base.realizedRunRate * share
      if (paid > target * (1 + PRICE_CREEP_TOLERANCE)) {
        base.leakageReasons.push('Paying above the agreed price')
        base.leakageRunRate += (paid - target) * to.annualVolume
      }
    }

    if (!sameProduct && boughtAfter(from) && from) {
      base.leakageReasons.push('Still buying the original item')
      const paid = from.lastUnitCost ?? baseline ?? target
      base.leakageRunRate += Math.max(0, paid - target) * from.annualVolume
    }

    base.adoption =
      base.leakageReasons.length > 0
        ? 'leaking'
        : boughtAfter(to)
          ? 'adopted'
          : 'awaiting'
    return base
  })
}
