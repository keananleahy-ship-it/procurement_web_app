'use server'

import { and, asc, eq, sql } from 'drizzle-orm'
import { revalidatePath } from 'next/cache'
import { db } from '@/lib/db'
import { locations, products, purchaseVolumes } from '@/lib/db/schema'
import { requireAdmin } from '@/lib/roles'
import {
  VALIDATION_ATTRIBUTE_KEYS,
  canonicalApplication,
  canonicalCategory,
  type ValidationAttributeKey,
} from '@/lib/attributes'
import { canonicalViscosityOrThrow } from '@/lib/viscosity'
import { resolveOrCreateVendor } from '@/lib/vendors-registry'

export type ClassificationValues = Record<ValidationAttributeKey, string | null>

export type ProductSignOff = {
  purchaseId: number
  locationName: string
  annualVolume: number
  baseUnit: string | null
  validatedAt: string | null
  validatedByName: string | null
}

export type ProductClassification = {
  productId: number
  name: string
  sku: string | null
  vendorPartNumber: string | null
  values: ClassificationValues
  signOffs: ProductSignOff[]
}

export type SaveClassificationResult =
  | { ok: true; changed: ValidationAttributeKey[]; signedOff: number; cleared: number }
  | { ok: false; error: string }

const EDITABLE = new Set<string>(VALIDATION_ATTRIBUTE_KEYS)

export async function getProductClassification(
  productId: number,
): Promise<ProductClassification | null> {
  await requireAdmin()
  if (!Number.isInteger(productId) || productId <= 0) return null

  const [p] = await db
    .select({
      id: products.id,
      name: products.name,
      sku: products.sku,
      vendorPartNumber: products.vendorPartNumber,
      supplier: products.supplier,
      brand: products.brand,
      category: products.category,
      application: products.application,
      subcategory: products.subcategory,
      viscosity: products.viscosity,
      packageType: products.packageType,
    })
    .from(products)
    .where(eq(products.id, productId))
    .limit(1)
  if (!p) return null

  const rows = await db
    .select({
      purchaseId: purchaseVolumes.id,
      locationName: locations.name,
      annualVolume: purchaseVolumes.annualVolume,
      baseUnit: purchaseVolumes.baseUnit,
      validatedAt: purchaseVolumes.validatedAt,
      validatedByName: purchaseVolumes.validatedByName,
    })
    .from(purchaseVolumes)
    .leftJoin(locations, eq(locations.id, purchaseVolumes.locationId))
    .where(eq(purchaseVolumes.productId, productId))
    .orderBy(asc(locations.name))

  return {
    productId: p.id,
    name: p.name,
    sku: p.sku,
    vendorPartNumber: p.vendorPartNumber,
    values: {
      supplier: p.supplier,
      brand: p.brand,
      category: p.category,
      application: p.application,
      subcategory: p.subcategory,
      viscosity: p.viscosity,
      packageType: p.packageType,
    },
    signOffs: rows.map((r) => ({
      purchaseId: r.purchaseId,
      locationName: r.locationName ?? 'Unassigned',
      annualVolume: Number(r.annualVolume),
      baseUnit: r.baseUnit,
      validatedAt: r.validatedAt ? r.validatedAt.toISOString() : null,
      validatedByName: r.validatedByName,
    })),
  }
}

// Admin correction from the Compare view. Same rules as a Catalog Validation
// edit (canonical names, global to the shared product, a changed value clears
// existing sign-offs), plus an optional admin sign-off on every location that
// buys the product so it is revalidated in one step.
export async function saveProductClassification(input: {
  productId: number
  values: Partial<ClassificationValues>
  signOff: boolean
}): Promise<SaveClassificationResult> {
  const u = await requireAdmin()
  if (!Number.isInteger(input.productId) || input.productId <= 0) {
    return { ok: false, error: 'Invalid product.' }
  }

  const [before] = await db
    .select({
      supplier: products.supplier,
      brand: products.brand,
      category: products.category,
      application: products.application,
      subcategory: products.subcategory,
      viscosity: products.viscosity,
      packageType: products.packageType,
    })
    .from(products)
    .where(eq(products.id, input.productId))
    .limit(1)
  if (!before) return { ok: false, error: 'Product not found.' }

  const next: Partial<ClassificationValues> = {}
  for (const [key, raw] of Object.entries(input.values ?? {})) {
    if (!EDITABLE.has(key)) continue
    if (raw !== null && typeof raw !== 'string') continue
    if (typeof raw === 'string' && raw.length > 200) {
      return { ok: false, error: 'Values must be 200 characters or fewer.' }
    }
    const k = key as ValidationAttributeKey
    const clean = raw?.trim() ? raw.trim() : null
    let stored: string | null
    try {
      stored =
        k === 'viscosity'
          ? canonicalViscosityOrThrow(clean)
          : k === 'application'
            ? canonicalApplication(clean)
            : k === 'category'
              ? canonicalCategory(clean)
              : clean
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : 'Invalid value.' }
    }
    if (k === 'supplier' && clean) {
      const resolved = await resolveOrCreateVendor(u.id, clean)
      if (resolved) stored = resolved.name
    }
    if (stored !== before[k]) next[k] = stored
  }

  const changed = Object.keys(next) as ValidationAttributeKey[]
  let cleared = 0
  if (changed.length > 0) {
    const setValues = changed.filter((k) => next[k])
    const naWithoutSet = setValues.reduce(
      (expr, k) => sql`array_remove(${expr}, ${k})`,
      sql`${products.naAttributes}`,
    )
    await db
      .update(products)
      .set({
        ...next,
        attributesEdited: true,
        ...(setValues.length > 0 ? { naAttributes: naWithoutSet } : {}),
      })
      .where(eq(products.id, input.productId))

    const rows = await db
      .update(purchaseVolumes)
      .set({ validatedAt: null, validatedByUserId: null, validatedByName: null })
      .where(
        and(
          eq(purchaseVolumes.productId, input.productId),
          sql`${purchaseVolumes.validatedAt} is not null`,
        ),
      )
      .returning({ id: purchaseVolumes.id })
    cleared = rows.length
  }

  let signedOff = 0
  if (input.signOff) {
    const rows = await db
      .update(purchaseVolumes)
      .set({ validatedAt: new Date(), validatedByUserId: u.id, validatedByName: u.name })
      .where(eq(purchaseVolumes.productId, input.productId))
      .returning({ id: purchaseVolumes.id })
    signedOff = rows.length
  }

  if (changed.length > 0 || signedOff > 0) {
    revalidatePath('/compare')
    revalidatePath('/validation')
    revalidatePath('/products')
    revalidatePath('/opportunities')
    revalidatePath('/vendors')
    revalidatePath('/')
  }
  return { ok: true, changed, signedOff, cleared }
}
