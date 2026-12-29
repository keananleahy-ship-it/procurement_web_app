'use server'

import { db } from '@/lib/db'
import {
  locations,
  opportunityDecisions,
  products,
  vendorPrices,
  vendors,
} from '@/lib/db/schema'
import { requireEditor } from '@/lib/roles'
import { eq } from 'drizzle-orm'
import { revalidatePath } from 'next/cache'

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

function text(raw: unknown, label: string, max: number, required = false) {
  const value = String(raw ?? '').trim()
  if (required && !value) throw new Error(`${label} is required`)
  if (value.length > max) throw new Error(`${label} must be ${max} characters or fewer`)
  return value || null
}

function isoDate(raw: unknown, label: string, required = false) {
  const value = String(raw ?? '').trim()
  if (!value) {
    if (required) throw new Error(`${label} is required`)
    return null
  }
  if (!ISO_DATE.test(value) || Number.isNaN(Date.parse(value))) {
    throw new Error(`${label} must be a valid date`)
  }
  return value
}

function money(raw: unknown, label: string, required = false) {
  if (raw == null || raw === '') {
    if (required) throw new Error(`${label} is required`)
    return null
  }
  const n = Number(raw)
  if (!Number.isFinite(n) || n < 0 || n > 100_000) {
    throw new Error(`${label} must be a positive amount`)
  }
  return n
}

function positiveId(raw: unknown, label: string) {
  const n = Number(raw)
  if (!Number.isInteger(n) || n <= 0) throw new Error(`Invalid ${label}`)
  return n
}

type DecisionFields = {
  status: 'acted' | 'declined'
  decidedOn: string
  effectiveOn: string | null
  decisionMakers: string
  reason: string | null
  notes: string | null
}

function parseFields(input: Record<string, unknown>): DecisionFields {
  const status = input.status === 'acted' ? 'acted' : input.status === 'declined' ? 'declined' : null
  if (!status) throw new Error('Choose acted on or not acted on')
  const decidedOn = isoDate(input.decidedOn, 'Decision date', true)!
  const effectiveOn = status === 'acted' ? isoDate(input.effectiveOn, 'Switch date') : null
  if (effectiveOn && effectiveOn < decidedOn) {
    throw new Error('Switch date cannot be before the decision date')
  }
  const reason = text(input.reason, 'Reason', 2000, status === 'declined')
  return {
    status,
    decidedOn,
    effectiveOn,
    decisionMakers: text(input.decisionMakers, 'Decision makers', 500, true)!,
    reason,
    notes: text(input.notes, 'Notes', 2000),
  }
}

// Records a decision on one purchase (product at a location) vs one offer.
// Product, offer, and vendor names are read from the database rather than
// trusted from the client; paid baseline and volume are snapshotted as shown.
export async function recordOpportunityDecision(input: {
  fromProductId: number
  locationId: number | null
  toPriceId: number
  baselineUnitCost: number | null
  targetUnitCost: number
  annualVolume: number
  baseUnit: string | null
  status: string
  decidedOn: string
  effectiveOn?: string
  decisionMakers: string
  reason?: string
  notes?: string
}) {
  const current = await requireEditor()
  const fields = parseFields(input)
  const fromProductId = positiveId(input.fromProductId, 'purchased product')
  const toPriceId = positiveId(input.toPriceId, 'offer')
  const locationId = input.locationId == null ? null : positiveId(input.locationId, 'location')
  const baseline = money(input.baselineUnitCost, 'Paid cost')
  const target = money(input.targetUnitCost, 'Offer cost', true)!
  const volume = Number(input.annualVolume)
  if (!Number.isFinite(volume) || volume < 0 || volume > 1e9) {
    throw new Error('Invalid annual volume')
  }

  const [[fromProduct], [offer], location] = await Promise.all([
    db.select({ name: products.name }).from(products).where(eq(products.id, fromProductId)).limit(1),
    db
      .select({
        productId: vendorPrices.productId,
        vendorId: vendorPrices.vendorId,
        productName: products.name,
        vendorName: vendors.name,
      })
      .from(vendorPrices)
      .innerJoin(products, eq(products.id, vendorPrices.productId))
      .leftJoin(vendors, eq(vendors.id, vendorPrices.vendorId))
      .where(eq(vendorPrices.id, toPriceId))
      .limit(1),
    locationId == null
      ? Promise.resolve([] as { name: string }[])
      : db.select({ name: locations.name }).from(locations).where(eq(locations.id, locationId)).limit(1),
  ])
  if (!fromProduct) throw new Error('Purchased product not found')
  if (!offer) throw new Error('Offer not found')
  if (locationId != null && !location[0]) throw new Error('Location not found')

  const anticipated = baseline != null ? (baseline - target) * volume : null

  await db.insert(opportunityDecisions).values({
    ...fields,
    fromProductId,
    fromProductName: fromProduct.name,
    locationId,
    locationName: location[0]?.name ?? null,
    toPriceId,
    toProductId: offer.productId,
    toProductName: offer.productName,
    toVendorId: offer.vendorId,
    toVendorName: offer.vendorName,
    baseUnit: text(input.baseUnit, 'Unit', 40),
    baselineUnitCost: baseline?.toFixed(4) ?? null,
    targetUnitCost: target.toFixed(4),
    annualVolume: volume.toFixed(2),
    anticipatedAnnualSavings: anticipated?.toFixed(2) ?? null,
    createdByUserId: current.id,
    createdByName: current.name,
  })
  revalidatePath('/opportunity-tracker')
  revalidatePath('/opportunities')
}

// Records a renegotiation with the current supplier on an existing purchase:
// same product, a negotiated price entered by hand, no vendor offer needed.
export async function recordRenegotiation(input: {
  productId: number
  locationId: number | null
  supplierName: string
  baselineUnitCost: number | null
  negotiatedUnitCost: number
  annualVolume: number
  baseUnit: string | null
  status: string
  decidedOn: string
  effectiveOn?: string
  decisionMakers: string
  reason?: string
  notes?: string
}) {
  const current = await requireEditor()
  const fields = parseFields(input)
  const productId = positiveId(input.productId, 'purchased product')
  const locationId = input.locationId == null ? null : positiveId(input.locationId, 'location')
  const supplierName = text(input.supplierName, 'Supplier', 200, true)!
  const baseline = money(input.baselineUnitCost, 'Paid cost')
  const negotiated = money(input.negotiatedUnitCost, 'Negotiated price', true)!
  const volume = Number(input.annualVolume)
  if (!Number.isFinite(volume) || volume < 0 || volume > 1e9) {
    throw new Error('Invalid annual volume')
  }

  const [[product], location] = await Promise.all([
    db.select({ name: products.name }).from(products).where(eq(products.id, productId)).limit(1),
    locationId == null
      ? Promise.resolve([] as { name: string }[])
      : db.select({ name: locations.name }).from(locations).where(eq(locations.id, locationId)).limit(1),
  ])
  if (!product) throw new Error('Purchased product not found')
  if (locationId != null && !location[0]) throw new Error('Location not found')

  const anticipated = baseline != null ? (baseline - negotiated) * volume : null

  await db.insert(opportunityDecisions).values({
    ...fields,
    kind: 'renegotiation',
    fromProductId: productId,
    fromProductName: product.name,
    locationId,
    locationName: location[0]?.name ?? null,
    toPriceId: null,
    toProductId: productId,
    toProductName: product.name,
    toVendorId: null,
    toVendorName: supplierName,
    baseUnit: text(input.baseUnit, 'Unit', 40),
    baselineUnitCost: baseline?.toFixed(4) ?? null,
    targetUnitCost: negotiated.toFixed(4),
    annualVolume: volume.toFixed(2),
    anticipatedAnnualSavings: anticipated?.toFixed(2) ?? null,
    createdByUserId: current.id,
    createdByName: current.name,
  })
  revalidatePath('/opportunity-tracker')
  revalidatePath('/opportunities')
}

export async function updateOpportunityDecision(
  id: number,
  input: {
    status: string
    decidedOn: string
    effectiveOn?: string
    decisionMakers: string
    reason?: string
    notes?: string
  },
) {
  await requireEditor()
  const decisionId = positiveId(id, 'decision')
  const fields = parseFields(input)
  const updated = await db
    .update(opportunityDecisions)
    .set({ ...fields, updatedAt: new Date() })
    .where(eq(opportunityDecisions.id, decisionId))
    .returning({ id: opportunityDecisions.id })
  if (updated.length === 0) throw new Error('Decision not found')
  revalidatePath('/opportunity-tracker')
  revalidatePath('/opportunities')
}

export async function deleteOpportunityDecision(id: number) {
  await requireEditor()
  const decisionId = positiveId(id, 'decision')
  await db.delete(opportunityDecisions).where(eq(opportunityDecisions.id, decisionId))
  revalidatePath('/opportunity-tracker')
  revalidatePath('/opportunities')
}
