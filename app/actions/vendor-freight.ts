'use server'

import { db } from '@/lib/db'
import { locations, vendorFreightRates, vendors } from '@/lib/db/schema'
import { requireEditor, requireUser } from '@/lib/roles'
import { and, eq, isNull } from 'drizzle-orm'
import { revalidatePath } from 'next/cache'

function parseRate(raw: unknown, label: string): string | null {
  const text = String(raw ?? '').trim().replace(/^\$/, '')
  if (text === '') return null
  const value = Number(text)
  if (!Number.isFinite(value) || value < 0 || value > 50) {
    throw new Error(`${label} must be between $0 and $50 per gallon`)
  }
  return value === 0 ? null : value.toFixed(4)
}

function parseId(raw: unknown): number | null {
  const n = Number(raw)
  return Number.isInteger(n) && n > 0 ? n : null
}

export async function getVendorFreightRates() {
  await requireUser()
  return db
    .select({
      id: vendorFreightRates.id,
      vendorId: vendorFreightRates.vendorId,
      locationId: vendorFreightRates.locationId,
      bulkFreightPerGal: vendorFreightRates.bulkFreightPerGal,
      packagedFreightPerGal: vendorFreightRates.packagedFreightPerGal,
      vendorName: vendors.name,
      locationName: locations.name,
    })
    .from(vendorFreightRates)
    .leftJoin(vendors, eq(vendors.id, vendorFreightRates.vendorId))
    .leftJoin(locations, eq(locations.id, vendorFreightRates.locationId))
}

// Creates or replaces the rate for one vendor + location (or all locations).
export async function saveVendorFreightRate(input: {
  vendorId: number
  locationId: number | null
  bulk: string
  packaged: string
}) {
  const { id: userId } = await requireEditor()
  const vendorId = parseId(input.vendorId)
  if (vendorId == null) throw new Error('Choose a vendor')
  const locationId = input.locationId == null ? null : parseId(input.locationId)
  if (input.locationId != null && locationId == null) {
    throw new Error('Invalid location')
  }
  const bulkFreightPerGal = parseRate(input.bulk, 'Bulk freight')
  const packagedFreightPerGal = parseRate(input.packaged, 'Packaged freight')
  if (bulkFreightPerGal == null && packagedFreightPerGal == null) {
    throw new Error('Enter a bulk or packaged rate')
  }

  const [vendor] = await db
    .select({ id: vendors.id })
    .from(vendors)
    .where(eq(vendors.id, vendorId))
  if (!vendor) throw new Error('Vendor not found')
  if (locationId != null) {
    const [loc] = await db
      .select({ id: locations.id })
      .from(locations)
      .where(eq(locations.id, locationId))
    if (!loc) throw new Error('Location not found')
  }

  const scope = and(
    eq(vendorFreightRates.vendorId, vendorId),
    locationId == null
      ? isNull(vendorFreightRates.locationId)
      : eq(vendorFreightRates.locationId, locationId),
  )
  await db.transaction(async (tx) => {
    await tx.delete(vendorFreightRates).where(scope)
    await tx.insert(vendorFreightRates).values({
      userId,
      vendorId,
      locationId,
      bulkFreightPerGal,
      packagedFreightPerGal,
    })
  })
  revalidatePath('/', 'layout')
}

export async function deleteVendorFreightRate(id: number) {
  await requireEditor()
  const rateId = parseId(id)
  if (rateId == null) throw new Error('Invalid rate')
  await db.delete(vendorFreightRates).where(eq(vendorFreightRates.id, rateId))
  revalidatePath('/', 'layout')
}
