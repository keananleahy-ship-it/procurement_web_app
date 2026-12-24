import 'server-only'
import { eq } from 'drizzle-orm'
import { db } from '@/lib/db'
import { locations, products, purchaseVolumes } from '@/lib/db/schema'
import { getAllRows } from '@/lib/comparison'

export type AuditKind = 'compared' | 'no_price' | 'no_purchase' | 'no_cost'

export type AuditRow = {
  key: string
  kind: AuditKind
  productId: number
  name: string
  sku: string | null
  category: string | null
  packageType: string | null
  baseUnit: string | null
  packSize: number
  locationId: number | null
  location: string
  // --- what was paid (per base unit) ---
  paid: number | null
  paidDate: string | null
  // 'last' = most recent invoice line, 'avg' = volume-weighted period average
  paidBasis: 'last' | 'avg' | null
  // the source reported cost per container and it was divided by pack size
  paidPerContainer: boolean
  annualVolume: number | null
  spend: number | null
  // --- the vendor's price sheet (per base unit, before freight) ---
  offer: number | null
  offerDate: string | null
  offerVendor: string | null
  offerNetworkWide: boolean
  offerCount: number
  // purchased here with no sheet for this location, but priced elsewhere
  elsewhere: { location: string; price: number } | null
  // paid / offer; 1 = billed exactly at the sheet price
  ratio: number | null
  // estimated annual dollars paid above (+) or below (-) the sheet
  impact: number | null
}

type Offer = {
  perBase: number
  date: string | null
  vendor: string
  locationId: number | null
  locationName: string | null
}

type Slot = {
  locationName: string | null
  volume: number
  paidWeighted: number
  paidVolume: number
  last: { cost: number; date: string } | null
}

const num = (v: unknown) => {
  const n = v == null ? NaN : Number(v)
  return Number.isFinite(n) ? n : NaN
}

function latest(offers: Offer[]): Offer {
  return offers.reduce((best, o) => {
    const d = o.date ?? ''
    const bd = best.date ?? ''
    if (d > bd) return o
    if (d === bd && o.perBase < best.perBase) return o
    return best
  })
}

// Packaged Snowflake lines report cost per container (a drum at $1,730)
// while the sheet is per gallon. When the paid figure sits much closer to
// sheet x pack than to the sheet itself, restate it per base unit.
function normalizePaid(paid: number, offer: number, pack: number) {
  if (pack > 1.5) {
    const perUnitGap = Math.abs(Math.log(paid / offer))
    const perPackGap = Math.abs(Math.log(paid / (offer * pack)))
    if (perPackGap < perUnitGap && perPackGap < Math.log(1.5)) {
      return { paid: paid / pack, perContainer: true }
    }
  }
  return { paid, perContainer: false }
}

export async function buildBillingAudit(): Promise<AuditRow[]> {
  const [prods, priceRows, volumeRows] = await Promise.all([
    db.select().from(products),
    getAllRows(),
    db
      .select({
        productId: purchaseVolumes.productId,
        locationId: purchaseVolumes.locationId,
        locationName: locations.name,
        annualVolume: purchaseVolumes.annualVolume,
        baselineUnitCost: purchaseVolumes.baselineUnitCost,
        lastUnitCost: purchaseVolumes.lastUnitCost,
        lastPurchaseDate: purchaseVolumes.lastPurchaseDate,
      })
      .from(purchaseVolumes)
      .leftJoin(locations, eq(locations.id, purchaseVolumes.locationId)),
  ])

  const offersByProduct = new Map<number, Map<number | null, Offer[]>>()
  for (const p of priceRows) {
    const perBase = p.unitPrice / (p.packSize || 1)
    if (!(perBase > 0)) continue
    let perLoc = offersByProduct.get(p.productId)
    if (!perLoc) offersByProduct.set(p.productId, (perLoc = new Map()))
    const list = perLoc.get(p.locationId) ?? []
    list.push({
      perBase,
      date: p.effectiveDate,
      vendor: p.vendorName,
      locationId: p.locationId,
      locationName: p.locationName,
    })
    perLoc.set(p.locationId, list)
  }

  const slotsByProduct = new Map<number, Map<number | null, Slot>>()
  for (const v of volumeRows) {
    if (v.productId == null) continue
    const vol = num(v.annualVolume)
    if (!(vol > 0)) continue
    let perLoc = slotsByProduct.get(v.productId)
    if (!perLoc) slotsByProduct.set(v.productId, (perLoc = new Map()))
    const slot = perLoc.get(v.locationId) ?? {
      locationName: v.locationName,
      volume: 0,
      paidWeighted: 0,
      paidVolume: 0,
      last: null,
    }
    slot.volume += vol
    const avg = num(v.baselineUnitCost)
    if (avg > 0) {
      slot.paidWeighted += avg * vol
      slot.paidVolume += vol
    }
    const last = num(v.lastUnitCost)
    const lastDate = v.lastPurchaseDate ? String(v.lastPurchaseDate).slice(0, 10) : null
    if (last > 0 && lastDate && (!slot.last || lastDate > slot.last.date)) {
      slot.last = { cost: last, date: lastDate }
    }
    perLoc.set(v.locationId, slot)
  }

  const rows: AuditRow[] = []
  for (const p of prods) {
    if (p.matchStatus === 'excluded') continue
    const offers = offersByProduct.get(p.id)
    const slots = slotsByProduct.get(p.id)
    if (!offers && !slots) continue

    const packRaw = num(p.packSize)
    const packSize = packRaw > 0 ? packRaw : 1
    const base = {
      productId: p.id,
      name: p.name,
      sku: p.vendorPartNumber ?? p.sku,
      category: p.category,
      packageType: p.packageType,
      baseUnit: p.baseUnit ?? p.unit,
      packSize,
    }

    for (const [locationId, slot] of slots ?? []) {
      const local = offers?.get(locationId)
      const network = offers?.get(null)
      const pool = local?.length ? local : network?.length ? network : null
      const offer = pool ? latest(pool) : null

      const rawPaid = slot.last?.cost ?? (slot.paidVolume > 0 ? slot.paidWeighted / slot.paidVolume : NaN)
      const paidBasis = slot.last ? 'last' : rawPaid > 0 ? 'avg' : null
      const location = slot.locationName ?? 'Unassigned'

      let paid: number | null = rawPaid > 0 ? rawPaid : null
      let perContainer = false
      if (paid != null && offer) {
        const n = normalizePaid(paid, offer.perBase, packSize)
        paid = n.paid
        perContainer = n.perContainer
      }
      const volumeBase = perContainer ? slot.volume * packSize : slot.volume

      let elsewhere: AuditRow['elsewhere'] = null
      if (!offer && offers) {
        const other = latest([...offers.values()].flat())
        elsewhere = { location: other.locationName ?? 'Network-wide', price: other.perBase }
      }

      const kind: AuditKind = !offer ? 'no_price' : paid == null ? 'no_cost' : 'compared'
      const ratio = offer && paid != null ? paid / offer.perBase : null
      rows.push({
        ...base,
        key: `${p.id}:${locationId ?? 'none'}`,
        kind,
        locationId,
        location,
        paid,
        paidDate: slot.last?.date ?? null,
        paidBasis,
        paidPerContainer: perContainer,
        annualVolume: slot.volume,
        spend: paid != null ? paid * volumeBase : null,
        offer: offer?.perBase ?? null,
        offerDate: offer?.date ?? null,
        offerVendor: offer?.vendor ?? null,
        offerNetworkWide: !!offer && !local?.length,
        offerCount: pool?.length ?? 0,
        elsewhere,
        ratio,
        impact: offer && paid != null ? (paid - offer.perBase) * volumeBase : null,
      })
    }

    // Priced but never bought: at a priced location with no purchases there,
    // or network-wide with no purchases anywhere.
    for (const [locationId, list] of offers ?? []) {
      const unbought = locationId == null ? !slots?.size : !slots?.has(locationId)
      if (!unbought) continue
      const offer = latest(list)
      rows.push({
        ...base,
        key: `${p.id}:${locationId ?? 'net'}:offer`,
        kind: 'no_purchase',
        locationId,
        location: locationId == null ? 'Network-wide' : (offer.locationName ?? 'Unassigned'),
        paid: null,
        paidDate: null,
        paidBasis: null,
        paidPerContainer: false,
        annualVolume: null,
        spend: null,
        offer: offer.perBase,
        offerDate: offer.date,
        offerVendor: offer.vendor,
        offerNetworkWide: locationId == null,
        offerCount: list.length,
        elsewhere: null,
        ratio: null,
        impact: null,
      })
    }
  }
  return rows
}
