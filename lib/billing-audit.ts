import 'server-only'
import { eq } from 'drizzle-orm'
import { db } from '@/lib/db'
import { locations, products, purchaseVolumes } from '@/lib/db/schema'
import { getAllRows } from '@/lib/comparison'
import { packFamily } from '@/lib/pack-family'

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
  // units per container used to restate whichever side was per container
  containerSize: number | null
  // the sheet listed a drum/pail price and it was divided to per unit
  offerPerContainer: boolean
  // cost was reported per quart on a gallon-based product and multiplied by 4
  paidPerQuart: boolean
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

// Snowflake drum and pail products carry pack size 1, so the container lives
// only in the label or name. One side is then often priced per container
// ($932 drum) and the other per gallon ($17.92). Weight-based greases are
// sold per pound or per keg and are left alone.
const WEIGHT_PATTERN = /GREASE|\bGRS\b|NLGI|\d\s*#|\bLBS?\b|POUND|\b1\s*\/\s*(?:120|400)\b/i
const WEIGHT_UNITS = new Set(['lb', 'lbs', 'pound', 'pounds', 'kg'])

function containerGallons(p: {
  name: string
  packageType: string | null
  category: string | null
  baseUnit: string | null
  packSize: number
}): { size: number; label: 'drum' | 'pail' } | null {
  if (/grease/i.test(p.category ?? '')) return null
  if (WEIGHT_UNITS.has((p.baseUnit ?? '').trim().toLowerCase())) return null
  if (WEIGHT_PATTERN.test(p.name)) return null
  // Name first: P66 "…,1/55" and "…,1/5P" lines carry a "Bulk" label.
  if (/\b205\s*L?\b|\b1\s*\/\s*205\b/i.test(p.name) || (p.packSize === 205 && !/gal|ugl|usg/i.test(p.baseUnit ?? '')))
    return { size: 54.16, label: 'drum' }
  if (/\b1\s*[/*]\s*55\b|(?<![\d.])55\s*-?\s*(?:GAL|GL|G|UGL|USG)\b|\bDRUM\b/i.test(p.name))
    return { size: 55, label: 'drum' }
  if (/\b20\s*L\b/i.test(p.name) || (p.packSize === 20 && !/gal|ugl|usg/i.test(p.baseUnit ?? '')))
    return { size: 5.2834, label: 'pail' }
  if (/\b1\s*[/*]\s*5\s*P\b|(?<![\d.\/*])5\s*-?\s*(?:GALL?(?:ONS?)?|GL|UGL|USG)\b|\bPAIL\b/i.test(p.name))
    return { size: 5, label: 'pail' }
  if (p.packSize > 1.5) return null
  const family = packFamily(1, p.baseUnit, { name: p.name, packageType: p.packageType })
  if (family === 'drums') return { size: 55, label: 'drum' }
  if (family === 'pails') return { size: 5, label: 'pail' }
  return null
}

function reconcileContainer(paid: number, offer: number, size: number) {
  const band = Math.log(size >= 20 ? 1.5 : 1.35)
  const r = Math.log(paid / offer)
  const toSize = Math.log(size)
  if (Math.abs(r - toSize) < band) return { paid: paid / size, offer, side: 'paid' as const }
  if (Math.abs(r + toSize) < band) return { paid, offer: offer / size, side: 'offer' as const }
  return null
}

// "6/1QT CASE-…" and "… 6*1qt" lines: a case of N one-quart bottles.
function quartsPerCase(name: string): number | null {
  const m = name.match(/(?<![\d.])(\d{1,2})\s*[/*]\s*1\s*-?\s*(?:QT|QUART)S?\b/i)
  const n = m ? Number(m[1]) : NaN
  return n >= 2 && n <= 48 ? n : null
}

const GALLON_UNITS = /^(?:gal|gallons?|ugl|usg|ug6)$/i

// Gallons in a multi-gallon case. "3/1 CASE-ROTELLA…", "…3/1GAL", "…3/1G" and
// "…6x1ugl" are N one-gallon jugs; P66's bare ",12/1" lines are 12 quarts.
const JUG_CASE = /(?<![\d.])(\d{1,2})\s*[/*xX]\s*1\s*-?\s*(?:CASE|GAL(?:LON)?S?|G|UGL|UG6|USG)\b/i

function gallonsPerCase(name: string): number | null {
  const jugs = name.match(JUG_CASE)
  if (jugs) {
    const n = Number(jugs[1])
    return n >= 2 && n <= 12 ? n : null
  }
  const quarts = bareQuartCase(name)
  return quarts ? quarts / 4 : null
}

// P66 names like "P66,SHIELD VALOR,5W30,12/1,GEN3": a case of N quarts.
function bareQuartCase(name: string): number | null {
  const m = name.match(/,\s*(6|12|24)\s*\/\s*1\s*(?:,|$)/)
  return m ? Number(m[1]) : null
}

// Snowflake reports these P66 lines per quart while the sheet is per gallon.
function isPaidPerQuartVsGallon(paid: number, offer: number) {
  return Math.abs(Math.log(paid / offer) + Math.log(4)) < Math.log(1.35)
}

// Snowflake reports quart-case cost per quart, while sheets price either the
// whole case (pack 1 products) or the gallon (pack 1.5 gal products).
function reconcileQuartCase(paid: number, offer: number, quarts: number, baseUnit: string | null, packSize: number) {
  const band = Math.log(1.35)
  const r = Math.log(paid / offer)
  if (Math.abs(r) < Math.log(1.5)) return null
  const gallonBased = GALLON_UNITS.test((baseUnit ?? '').trim()) && Math.abs(packSize - quarts / 4) < 0.01
  if (gallonBased) {
    if (Math.abs(r + Math.log(4)) < band) return { paid: paid * 4, offer, side: 'paid_per_quart' as const }
    return null
  }
  if (packSize > 1.5) return null
  if (Math.abs(r + Math.log(quarts)) < band) return { paid, offer: offer / quarts, side: 'offer' as const }
  if (Math.abs(r - Math.log(quarts)) < band) return { paid: paid / quarts, offer, side: 'paid' as const }
  return null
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
  // Offers carry the pack as resolved from the description; paid costs must
  // be read against the same pack or the restates below double-correct.
  const offerPack = new Map<number, { packSize: number; baseUnit: string | null }>()
  for (const p of priceRows) {
    if (!offerPack.has(p.productId)) {
      offerPack.set(p.productId, { packSize: p.packSize || 1, baseUnit: p.baseUnit })
    }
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
    const resolvedPack = offerPack.get(p.id)
    const packSize = resolvedPack?.packSize ?? (packRaw > 0 ? packRaw : 1)
    const base = {
      productId: p.id,
      name: p.name,
      sku: p.vendorPartNumber ?? p.sku,
      category: p.category,
      packageType: p.packageType,
      baseUnit: resolvedPack?.baseUnit ?? p.baseUnit ?? p.unit,
      packSize,
    }
    const container = containerGallons({ ...base, name: p.name })
    const quarts = container ? null : quartsPerCase(p.name)
    const caseGallons = container || quarts || packSize > 1.5 ? null : gallonsPerCase(p.name)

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
      let offerPrice = offer?.perBase ?? null
      let offerPerContainer = false
      let offerDivisor: number | null = null
      let paidPerQuart = false
      let volumeFactor = 1
      if (paid != null && offer) {
        const n = normalizePaid(paid, offer.perBase, packSize)
        paid = n.paid
        perContainer = n.perContainer
        if (perContainer) volumeFactor = packSize
        else if (container) {
          const c = reconcileContainer(paid, offer.perBase, container.size)
          if (c?.side === 'paid') {
            paid = c.paid
            perContainer = true
            volumeFactor = container.size
          } else if (c?.side === 'offer') {
            offerPrice = c.offer
            offerPerContainer = true
          }
        } else if (quarts) {
          const q = reconcileQuartCase(paid, offer.perBase, quarts, base.baseUnit, packSize)
          if (q?.side === 'offer') {
            offerPrice = q.offer
            offerPerContainer = true
            offerDivisor = quarts
          } else if (q?.side === 'paid') {
            paid = q.paid
            perContainer = true
            volumeFactor = quarts
          } else if (q?.side === 'paid_per_quart') {
            paid = q.paid
            paidPerQuart = true
            volumeFactor = 0.25
          }
        } else if (caseGallons) {
          let g = reconcileContainer(paid, offer.perBase, caseGallons)
          // Shell and Citgo price "3/1 CASE" lines per case. When paid is well
          // below the sheet and the per-gallon sheet is the closer reading,
          // treat the sheet as per case even if the result is not a match.
          const r = Math.log(paid / offer.perBase)
          if (!g && JUG_CASE.test(p.name) && r < -Math.log(1.35) && Math.abs(r + Math.log(caseGallons)) < Math.abs(r)) {
            g = { paid, offer: offer.perBase / caseGallons, side: 'offer' }
          }
          if (g?.side === 'offer') {
            offerPrice = g.offer
            offerPerContainer = true
            offerDivisor = caseGallons
          } else if (g?.side === 'paid') {
            paid = g.paid
            perContainer = true
            volumeFactor = caseGallons
          }
        }
        const untouched = !perContainer && !offerPerContainer && !paidPerQuart
        if (untouched && !quarts && bareQuartCase(p.name) && offerPrice != null && isPaidPerQuartVsGallon(paid, offerPrice)) {
          paid = paid * 4
          paidPerQuart = true
          volumeFactor = 0.25
        }
      }
      const volumeBase = slot.volume * volumeFactor

      let elsewhere: AuditRow['elsewhere'] = null
      if (!offer && offers) {
        const other = latest([...offers.values()].flat())
        elsewhere = { location: other.locationName ?? 'Network-wide', price: other.perBase }
      }

      const kind: AuditKind = !offer ? 'no_price' : paid == null ? 'no_cost' : 'compared'
      const ratio = offerPrice != null && paid != null ? paid / offerPrice : null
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
        containerSize: perContainer
          ? volumeFactor
          : offerPerContainer
            ? (offerDivisor ?? container?.size ?? null)
            : null,
        offerPerContainer,
        paidPerQuart,
        annualVolume: slot.volume,
        spend: paid != null ? paid * volumeBase : null,
        offer: offerPrice,
        offerDate: offer?.date ?? null,
        offerVendor: offer?.vendor ?? null,
        offerNetworkWide: !!offer && !local?.length,
        offerCount: pool?.length ?? 0,
        elsewhere,
        ratio,
        impact: offerPrice != null && paid != null ? (paid - offerPrice) * volumeBase : null,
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
        containerSize: null,
        offerPerContainer: false,
        paidPerQuart: false,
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
