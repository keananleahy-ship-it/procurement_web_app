'use server'

import { db } from '@/lib/db'
import { locations } from '@/lib/db/schema'
import { requireUser, requireEditor } from '@/lib/roles'
import { asc, eq } from 'drizzle-orm'
import { revalidatePath } from 'next/cache'

export async function getLocations() {
  await requireUser()
  return db.select().from(locations).orderBy(asc(locations.name))
}

export async function createLocation(formData: FormData) {
  const { id: userId } = await requireEditor()
  const name = String(formData.get('name') ?? '').trim()
  if (!name) throw new Error('Location name is required')
  const region = String(formData.get('region') ?? '').trim() || null

  await db.insert(locations).values({ userId, name, region })
  revalidatePath('/locations')
  revalidatePath('/')
}

function parseFreightRate(raw: unknown, label: string): string | null {
  const text = String(raw ?? '').trim().replace(/^\$/, '')
  if (text === '') return null
  const value = Number(text)
  if (!Number.isFinite(value) || value < 0 || value > 50) {
    throw new Error(`${label} must be between $0 and $50 per gallon`)
  }
  return value === 0 ? null : value.toFixed(4)
}

export async function updateLocationFreight(
  id: number,
  input: { bulk: string; packaged: string },
) {
  await requireEditor()
  if (!Number.isInteger(id) || id <= 0) throw new Error('Invalid location')
  const bulkFreightPerGal = parseFreightRate(input.bulk, 'Bulk freight')
  const packagedFreightPerGal = parseFreightRate(input.packaged, 'Packaged freight')

  await db
    .update(locations)
    .set({ bulkFreightPerGal, packagedFreightPerGal })
    .where(eq(locations.id, id))
  revalidatePath('/', 'layout')
}

export async function deleteLocation(id: number) {
  await requireEditor()
  await db.delete(locations).where(eq(locations.id, id))
  revalidatePath('/locations')
  revalidatePath('/')
}
