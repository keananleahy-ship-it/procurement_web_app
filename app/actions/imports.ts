'use server'

import { db } from '@/lib/db'
import {
  imports,
  importRows,
  vendors,
  products,
  vendorPrices,
} from '@/lib/db/schema'
import { requireUser, requireEditor } from '@/lib/roles'
import { canonicalSku, normalizeSku } from '@/lib/volume-match'
import { refreshSupersededPrices } from '@/lib/price-supersede'
import { and, desc, eq, inArray, isNull } from 'drizzle-orm'
import { del } from '@vercel/blob'
import { revalidatePath } from 'next/cache'
import { vendorIdentityKey } from '@/lib/vendors-registry'
import { importLocationIds } from '@/lib/import-locations'
import { canonicalCategory, categoryImpliedAttributes, deriveViscosity } from '@/lib/attributes'

export async function getImports() {
  await requireUser()
  return db.select().from(imports).orderBy(desc(imports.createdAt))
}

export async function getImportWithRows(importId: number) {
  await requireUser()
  const [imp] = await db
    .select()
    .from(imports)
    .where(eq(imports.id, importId))
  if (!imp) return null
  const rows = await db
    .select()
    .from(importRows)
    .where(eq(importRows.importId, importId))
    .orderBy(importRows.id)
  return { import: imp, rows }
}

type RowPatch = {
  productName?: string
  vendorName?: string | null
  unitPrice?: string | null
  priceBasis?: string
  shippingCost?: string
  freightEstimated?: boolean
  freightTerms?: string
  deliveredPrice?: string | null
  minOrderQty?: number
  currency?: string
  unit?: string | null
  category?: string | null
  packSize?: string
  baseUnit?: string | null
  include?: boolean
}

export async function updateImportRow(rowId: number, patch: RowPatch) {
  await requireEditor()
  await db.update(importRows).set(patch).where(eq(importRows.id, rowId))
  revalidatePath('/imports')
}

// Apply one price-basis answer to many staged rows at once. Used by the
// sheet-level "priced per" prompt during import review, where a single
// consistent answer covers every ambiguous row on the sheet.
export async function setImportRowsBasis(
  rowIds: number[],
  basis: 'base' | 'pack',
) {
  await requireEditor()
  if (rowIds.length === 0) return
  await db
    .update(importRows)
    .set({ priceBasis: basis })
    .where(inArray(importRows.id, rowIds))
  revalidatePath('/imports')
}

export async function deleteImportRow(rowId: number) {
  await requireEditor()
  await db.delete(importRows).where(eq(importRows.id, rowId))
  revalidatePath('/imports')
}

export async function discardImport(importId: number) {
  await requireEditor()
  const [imp] = await db
    .select()
    .from(imports)
    .where(eq(imports.id, importId))
  if (!imp) throw new Error('Import not found')

  // Remove the stored original file and staging rows, mark discarded.
  try {
    await del(imp.blobPathname)
  } catch (err) {
    console.error('[v0] blob delete failed:', err)
  }
  await db.delete(importRows).where(eq(importRows.importId, importId))
  await db
    .update(imports)
    .set({ status: 'discarded' })
    .where(eq(imports.id, importId))
  revalidatePath('/imports')
}

// Resolve a vendor/product by name (case-insensitive), creating it if missing.
// New rows record the acting user as creator, but lookups span the workspace.
async function resolveVendorId(
  userId: string,
  name: string,
  cache: Map<string, number>,
) {
  const key = vendorIdentityKey(name)
  const existing = cache.get(key)
  if (existing) return existing
  const [created] = await db
    .insert(vendors)
    .values({ userId, name: name.trim() })
    .returning({ id: vendors.id })
  cache.set(key, created.id)
  return created.id
}

async function resolveProductId(
  userId: string,
  name: string,
  unit: string | null,
  category: string | null,
  packSize: string,
  baseUnit: string | null,
  sheetCode: string | null,
  cache: Map<string, number>,
  vendorCodeCache: Map<string, number>,
  partNumberCache: Map<string, number>,
): Promise<{ id: number; via: 'vendorCode' | 'partNumber' | 'name' | 'created' }> {
  const key = name.trim().toLowerCase()
  // A price sheet's item code is the vendor's own code.
  const code = canonicalSku(sheetCode)
  const codeKey = code ? normalizeSku(code) : ''
  const backfillVendorCode = async (id: number) => {
    if (!code) return
    await db
      .update(products)
      .set({ vendorPartNumber: code })
      .where(and(eq(products.id, id), isNull(products.vendorPartNumber)))
  }

  // Vendors rename lines between price lists, so a vendor code owned by
  // exactly one product wins over the name.
  const byVendorCode = codeKey ? vendorCodeCache.get(codeKey) : undefined
  if (byVendorCode !== undefined) return { id: byVendorCode, via: 'vendorCode' }

  // Fallback: the code equals one product's customer part number. Usually the
  // same item (the two codes agree ~90% of the time), but reported for review.
  const byPartNumber = codeKey ? partNumberCache.get(codeKey) : undefined
  if (byPartNumber !== undefined) {
    await backfillVendorCode(byPartNumber)
    vendorCodeCache.set(codeKey, byPartNumber)
    return { id: byPartNumber, via: 'partNumber' }
  }

  const existing = cache.get(key)
  if (existing) {
    await backfillVendorCode(existing)
    if (codeKey) vendorCodeCache.set(codeKey, existing)
    return { id: existing, via: 'name' }
  }
  const [created] = await db
    .insert(products)
    .values({
      userId,
      name: name.trim(),
      unit,
      category: canonicalCategory(category),
      application: categoryImpliedAttributes(category)?.application ?? null,
      subcategory: categoryImpliedAttributes(category)?.subcategory ?? null,
      viscosity: deriveViscosity(name, canonicalCategory(category)),
      // No customer part number is known yet; the vendor code stands in until
      // a purchase pull links the item.
      sku: code,
      vendorPartNumber: code,
      packSize: packSize && Number(packSize) > 0 ? packSize : '1',
      baseUnit: baseUnit?.trim() || unit,
    })
    .returning({ id: products.id })
  cache.set(key, created.id)
  if (codeKey && !vendorCodeCache.has(codeKey)) vendorCodeCache.set(codeKey, created.id)
  return { id: created.id, via: 'created' }
}

export type PartNumberMatch = {
  sheetName: string
  code: string
  productId: number
  productName: string
}

export type CommitResult = {
  committed: number
  skipped: number
  // older quotes from the same vendor that this import replaced
  replaced: number
  // rows matched only because their code equals a customer part number
  partNumberMatches: PartNumberMatch[]
}

function uniqueOwners(
  list: { id: number; code: string | null }[],
): Map<string, number> {
  const owners = new Map<string, number[]>()
  for (const p of list) {
    const k = p.code?.trim() ? normalizeSku(p.code) : ''
    if (!k) continue
    owners.set(k, [...(owners.get(k) ?? []), p.id])
  }
  const unique = new Map<string, number>()
  for (const [k, ids] of owners) if (ids.length === 1) unique.set(k, ids[0])
  return unique
}

export async function commitImport(importId: number): Promise<CommitResult> {
  const { id: userId } = await requireEditor()

  const [imp] = await db
    .select()
    .from(imports)
    .where(eq(imports.id, importId))
  if (!imp) throw new Error('Import not found')
  if (imp.status === 'committed') {
    throw new Error('This import has already been committed')
  }

  const rows = await db
    .select()
    .from(importRows)
    .where(eq(importRows.importId, importId))

  // Preload existing vendors/products for case-insensitive matching across the
  // shared workspace (not scoped to the acting user).
  const existingVendors = await db
    .select({ id: vendors.id, name: vendors.name })
    .from(vendors)
  const existingProducts = await db
    .select({
      id: products.id,
      name: products.name,
      sku: products.sku,
      vendorPartNumber: products.vendorPartNumber,
    })
    .from(products)

  const vendorCache = new Map<string, number>()
  for (const v of [...existingVendors].sort((a, b) => b.id - a.id)) {
    vendorCache.set(vendorIdentityKey(v.name), v.id)
  }
  const productCache = new Map<string, number>()
  for (const p of existingProducts) productCache.set(p.name.toLowerCase(), p.id)
  // Only codes owned by a single product are trusted as a match key; an
  // ambiguous code falls back to the next rule rather than guessing.
  const vendorCodeCache = uniqueOwners(
    existingProducts.map((p) => ({ id: p.id, code: p.vendorPartNumber })),
  )
  const partNumberCache = uniqueOwners(
    existingProducts.map((p) => ({ id: p.id, code: p.sku })),
  )
  const productNames = new Map(existingProducts.map((p) => [p.id, p.name]))
  const partNumberMatches: PartNumberMatch[] = []

  const selectedLocationIds = importLocationIds(imp)
  const targetLocationIds: (number | null)[] =
    selectedLocationIds.length > 0 ? selectedLocationIds : [null]

  let committed = 0
  let skipped = 0

  for (const r of rows) {
    // Need an includable row with a price and a vendor to create an offer.
    if (!r.include || r.unitPrice === null || !r.vendorName?.trim()) {
      skipped++
      continue
    }
    const vendorId = await resolveVendorId(userId, r.vendorName, vendorCache)
    const { id: productId, via } = await resolveProductId(
      userId,
      r.productName,
      r.unit,
      r.category,
      r.packSize,
      r.baseUnit,
      r.sku,
      productCache,
      vendorCodeCache,
      partNumberCache,
    )
    if (via === 'partNumber') {
      partNumberMatches.push({
        sheetName: r.productName,
        code: canonicalSku(r.sku) ?? '',
        productId,
        productName: productNames.get(productId) ?? '',
      })
    }

    const unitPrice = r.unitPrice
    await db.insert(vendorPrices).values(
      targetLocationIds.map((locationId) => ({
        userId,
        productId,
        vendorId,
        locationId,
        unitPrice,
        priceBasis: r.priceBasis === 'base' ? 'base' : 'pack',
        shippingCost: r.shippingCost,
        freightEstimated: r.freightEstimated,
        freightTerms: r.freightTerms,
        deliveredPrice: r.deliveredPrice,
        minOrderQty: r.minOrderQty,
        currency: r.currency,
        effectiveDate: imp.effectiveDate,
        importId: imp.id,
      })),
    )
    committed++
  }

  await db
    .update(imports)
    .set({
      status: 'committed',
      committedAt: new Date(),
      rowCount: committed,
    })
    .where(eq(imports.id, importId))

  const { replaced } = await refreshSupersededPrices()

  revalidatePath('/imports')
  revalidatePath('/prices')
  revalidatePath('/')
  return { committed, skipped, replaced, partNumberMatches }
}
