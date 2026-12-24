'use server'

import { db } from '@/lib/db'
import { importRows, imports, vendorFreightRates, vendors } from '@/lib/db/schema'
import { requireEditor, requireUser } from '@/lib/roles'
import { importLocationIds } from '@/lib/import-locations'
import { gallonsPerUnit, packFamily } from '@/lib/pack-family'
import { resolveOrCreateVendor, vendorIdentityKey } from '@/lib/vendors-registry'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import { revalidatePath } from 'next/cache'

export type SheetVendorFreight = {
  vendorName: string
  rowCount: number
  bulk: string
  packaged: string
  // Where the pre-filled rate came from, if any.
  source: 'location' | 'all' | null
}

function parseRate(raw: unknown, label: string): number | null {
  const text = String(raw ?? '').trim().replace(/^\$/, '')
  if (text === '') return null
  const value = Number(text)
  if (!Number.isFinite(value) || value < 0 || value > 50) {
    throw new Error(`${label} must be between $0 and $50 per gallon`)
  }
  return value
}

async function loadPendingImport(importId: number) {
  if (!Number.isInteger(importId) || importId <= 0) throw new Error('Invalid import')
  const [imp] = await db.select().from(imports).where(eq(imports.id, importId))
  if (!imp) throw new Error('Import not found')
  if (imp.status !== 'pending') throw new Error('Import is no longer pending')
  return imp
}

// One entry per vendor on the sheet, pre-filled with that vendor's saved rate
// (this import's location first, then all locations).
export async function getSheetVendorFreight(
  importId: number,
): Promise<SheetVendorFreight[]> {
  await requireUser()
  const imp = await loadPendingImport(importId)
  const locIds = importLocationIds(imp)
  const locationId = locIds.length === 1 ? locIds[0] : null

  const rows = await db
    .select({ vendorName: importRows.vendorName })
    .from(importRows)
    .where(eq(importRows.importId, importId))

  const byKey = new Map<string, { name: string; count: number }>()
  for (const r of rows) {
    const name = r.vendorName?.trim()
    if (!name) continue
    const key = vendorIdentityKey(name)
    if (!key) continue
    const entry = byKey.get(key) ?? { name, count: 0 }
    entry.count += 1
    byKey.set(key, entry)
  }
  if (byKey.size === 0) return []

  const [allVendors, rates] = await Promise.all([
    db.select({ id: vendors.id, name: vendors.name }).from(vendors),
    db.select().from(vendorFreightRates),
  ])
  const vendorIdByKey = new Map<string, number>()
  for (const v of allVendors) {
    const key = vendorIdentityKey(v.name)
    if (!vendorIdByKey.has(key)) vendorIdByKey.set(key, v.id)
  }

  const fmt = (v: string | null) => (v == null ? '' : String(Number(v)))
  return [...byKey.entries()]
    .map(([key, { name, count }]) => {
      const vendorId = vendorIdByKey.get(key)
      const atLoc =
        vendorId != null && locationId != null
          ? rates.find((r) => r.vendorId === vendorId && r.locationId === locationId)
          : undefined
      const atAll =
        vendorId != null
          ? rates.find((r) => r.vendorId === vendorId && r.locationId == null)
          : undefined
      const rate = atLoc ?? atAll
      return {
        vendorName: name,
        rowCount: count,
        bulk: fmt(rate?.bulkFreightPerGal ?? null),
        packaged: fmt(rate?.packagedFreightPerGal ?? null),
        source: atLoc ? 'location' : atAll ? 'all' : null,
      } satisfies SheetVendorFreight
    })
    .sort((a, b) => b.rowCount - a.rowCount)
}

// Applies one bulk / packaged $/gal rate to every row from a vendor on this
// sheet (freight in the row's own price basis, marked estimated), and
// optionally saves it as that vendor's default for later sheets.
export async function applySheetVendorFreight(input: {
  importId: number
  vendorName: string
  bulk: string
  packaged: string
  scope: 'location' | 'all'
  saveAsDefault: boolean
}): Promise<{
  updated: { id: number; shippingCost: string }[]
  skipped: number
}> {
  const { id: userId } = await requireEditor()
  const imp = await loadPendingImport(Number(input.importId))
  const key = vendorIdentityKey(String(input.vendorName ?? ''))
  if (!key) throw new Error('Choose a vendor')
  const bulk = parseRate(input.bulk, 'Bulk freight')
  const packaged = parseRate(input.packaged, 'Packaged freight')
  if (bulk == null && packaged == null) {
    throw new Error('Enter a bulk or packaged rate')
  }

  const rows = await db
    .select({
      id: importRows.id,
      vendorName: importRows.vendorName,
      productName: importRows.productName,
      unit: importRows.unit,
      baseUnit: importRows.baseUnit,
      packSize: importRows.packSize,
      priceBasis: importRows.priceBasis,
      freightTerms: importRows.freightTerms,
    })
    .from(importRows)
    .where(eq(importRows.importId, imp.id))

  const idsByAmount = new Map<string, number[]>()
  let skipped = 0
  for (const r of rows) {
    if (!r.vendorName || vendorIdentityKey(r.vendorName) !== key) continue
    if (r.freightTerms === 'delivered') {
      skipped += 1
      continue
    }
    const baseUnit = r.baseUnit ?? r.unit
    const gal = gallonsPerUnit(baseUnit)
    const packSize = Number(r.packSize) > 0 ? Number(r.packSize) : 1
    const family = packFamily(packSize, baseUnit, { name: r.productName })
    const rate = family === 'other' ? null : family === 'bulk' ? bulk : packaged
    if (gal == null || rate == null) {
      skipped += 1
      continue
    }
    const perPricedUnit = rate * gal * (r.priceBasis === 'base' ? 1 : packSize)
    const amount = perPricedUnit.toFixed(2)
    const ids = idsByAmount.get(amount) ?? []
    ids.push(r.id)
    idsByAmount.set(amount, ids)
  }

  const updated: { id: number; shippingCost: string }[] = []
  await db.transaction(async (tx) => {
    for (const [amount, ids] of idsByAmount) {
      await tx
        .update(importRows)
        .set({ shippingCost: amount, freightEstimated: true })
        .where(and(eq(importRows.importId, imp.id), inArray(importRows.id, ids)))
      for (const id of ids) updated.push({ id, shippingCost: amount })
    }

    if (input.saveAsDefault) {
      const vendor = await resolveOrCreateVendor(userId, input.vendorName)
      if (!vendor) return
      const locIds = importLocationIds(imp)
      const locationId =
        input.scope === 'location' && locIds.length === 1 ? locIds[0] : null
      await tx
        .delete(vendorFreightRates)
        .where(
          and(
            eq(vendorFreightRates.vendorId, vendor.id),
            locationId == null
              ? isNull(vendorFreightRates.locationId)
              : eq(vendorFreightRates.locationId, locationId),
          ),
        )
      await tx.insert(vendorFreightRates).values({
        userId,
        vendorId: vendor.id,
        locationId,
        bulkFreightPerGal: bulk ? bulk.toFixed(4) : null,
        packagedFreightPerGal: packaged ? packaged.toFixed(4) : null,
      })
    }
  })

  revalidatePath('/imports')
  if (input.saveAsDefault) revalidatePath('/locations')
  return { updated, skipped }
}
