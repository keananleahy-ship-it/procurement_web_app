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
  sku: string | null,
  cache: Map<string, number>,
  skuCache: Map<string, number>,
) {
  const key = name.trim().toLowerCase()
  const cleanSku = canonicalSku(sku)
  const skuKey = cleanSku ? normalizeSku(cleanSku) : ''
  // Vendors rename lines between price lists (e.g. "QS FS 0W20 BULK A03Q" ->
  // "QS FS 0W20_BULK_A03Q"), so a SKU owned by exactly one product wins over
  // the name. Without this, each new list forks a duplicate product that has
  // no volumes or traits and never reaches savings opportunities.
  const skuMatch = skuKey ? skuCache.get(skuKey) : undefined
  if (skuMatch !== undefined) return skuMatch
  const existing = cache.get(key)
  if (existing) {
    // The product already exists (e.g. from an earlier import). Backfill its
    // SKU when it doesn't have one yet so the vendor SKU from the price file is
    // retained on the item record; never overwrite an existing SKU.
    if (cleanSku) {
      await db
        .update(products)
        .set({ sku: cleanSku })
        .where(and(eq(products.id, existing), isNull(products.sku)))
    }
    return existing
  }
  const [created] = await db
    .insert(products)
    .values({
      userId,
      name: name.trim(),
      unit,
      category,
      sku: cleanSku,
      packSize: packSize && Number(packSize) > 0 ? packSize : '1',
      baseUnit: baseUnit?.trim() || unit,
    })
    .returning({ id: products.id })
  cache.set(key, created.id)
  if (skuKey && !skuCache.has(skuKey)) {
    skuCache.set(skuKey, created.id)
  }
  return created.id
}

export type CommitResult = {
  committed: number
  skipped: number
  // older quotes from the same vendor that this import replaced
  replaced: number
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
    .select({ id: products.id, name: products.name, sku: products.sku })
    .from(products)

  const vendorCache = new Map<string, number>()
  for (const v of [...existingVendors].sort((a, b) => b.id - a.id)) {
    vendorCache.set(vendorIdentityKey(v.name), v.id)
  }
  const productCache = new Map<string, number>()
  for (const p of existingProducts) productCache.set(p.name.toLowerCase(), p.id)
  // Only SKUs owned by a single product are trusted as a match key; an
  // ambiguous SKU falls back to name matching rather than guessing.
  const skuOwners = new Map<string, number[]>()
  for (const p of existingProducts) {
    const sku = p.sku?.trim() ? normalizeSku(p.sku) : ''
    if (!sku) continue
    skuOwners.set(sku, [...(skuOwners.get(sku) ?? []), p.id])
  }
  const skuCache = new Map<string, number>()
  for (const [sku, ids] of skuOwners) if (ids.length === 1) skuCache.set(sku, ids[0])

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
    const productId = await resolveProductId(
      userId,
      r.productName,
      r.unit,
      r.category,
      r.packSize,
      r.baseUnit,
      r.sku,
      productCache,
      skuCache,
    )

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
  return { committed, skipped, replaced }
}
