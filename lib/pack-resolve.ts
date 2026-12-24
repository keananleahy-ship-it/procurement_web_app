import {
  isMeasureUom,
  normalizeUom,
  packFromName,
  pricePerUnitFactor,
} from './uom'

// Stored pack data is unreliable: AI extraction often stores pack 1 for
// "6/1QT CASE", a 975 L tote next to a per-gallon UG6 price, or flags a Red
// Line jug priced "EA" as per gallon. When the description states the pack,
// this restates the offer in gallons so every consumer divides correctly.
// Returns null when the name says nothing usable (stored data is kept).

export type ResolvedPack = {
  packSize: number
  baseUnit: 'gallon'
  perBaseUnit: boolean
}

type PackInput = {
  name: string | null
  category: string | null
  vendorName: string | null
  unit: string | null
  baseUnit: string | null
  packSize: number
  storedBasis: string | null
  unitPrice: number
}

const VOLUME = new Set(['gallon', 'quart', 'litre', 'millilitre'])
const isVolume = (u: string | null) => isMeasureUom(u) && VOLUME.has(normalizeUom(u))
const isWeight = (u: string | null) => isMeasureUom(u) && !VOLUME.has(normalizeUom(u))

// Packaged and bulk lubricants land well inside this $/gal range; a reading
// outside it is a unit mistake, not a price.
const PLAUSIBLE_MIN = 1.5
const PLAUSIBLE_MAX = 120
const plausible = (perGal: number) => perGal >= PLAUSIBLE_MIN && perGal <= PLAUSIBLE_MAX

// Red Line sheets price every pack "EA" = one bottle, jug, or pail, even when
// the line is a case ("12/1 QT", "4/1 G").
const PER_INNER_CONTAINER_VENDORS = /^RED\s*LINE/i
const COUNT_UNITS = /^(ea|each|gal case)$/i

export function resolvePack(p: PackInput): ResolvedPack | null {
  if (/grease/i.test(p.category ?? '') || isWeight(p.unit) || isWeight(p.baseUnit)) {
    return null
  }
  const fromName = packFromName(p.name)
  if (!fromName) return null
  const toGallon = pricePerUnitFactor(fromName.baseUnit, 'gallon')
  if (!toGallon) return null
  const gallons = fromName.packSize / toGallon
  if (!(gallons > 0)) return null

  const unit = (p.unit ?? '').trim()
  if (
    PER_INNER_CONTAINER_VENDORS.test(p.vendorName ?? '') &&
    fromName.containers > 1 &&
    COUNT_UNITS.test(unit)
  ) {
    return { packSize: round(gallons / fromName.containers), baseUnit: 'gallon', perBaseUnit: false }
  }

  // Quoted per a non-gallon volume (qt, L): only the gallon is expressible as
  // a per-base price here, so leave those rows as stored.
  if (isVolume(unit) && normalizeUom(unit) !== 'gallon') return null

  let perBaseUnit: boolean
  if (normalizeUom(unit) === 'gallon') perBaseUnit = true
  else if (unit !== '' && !isMeasureUom(unit)) perBaseUnit = false
  else perBaseUnit = p.storedBasis === 'base'

  const perGal = (base: boolean) => (base ? p.unitPrice : p.unitPrice / gallons)
  if (p.unitPrice > 0 && !plausible(perGal(perBaseUnit)) && plausible(perGal(!perBaseUnit))) {
    perBaseUnit = !perBaseUnit
  }
  return { packSize: round(gallons), baseUnit: 'gallon', perBaseUnit }
}

// Purchase feeds (Snowflake Midwest especially) sometimes report a container
// product in containers: "43" totes at $4,811 each instead of 11,814 gal at
// $17.51. When the paid cost is impossible per gallon but plausible per
// container, restate volume and costs in gallons.
type PurchaseInput = {
  name: string | null
  category: string | null
  productBaseUnit: string | null
  packSize: number | string | null
  annualVolume: number
  baselineUnitCost: number | null
  lastUnitCost?: number | null
}

export type ResolvedPurchase = {
  annualVolume: number
  baselineUnitCost: number | null
  lastUnitCost: number | null
  restated: boolean
}

const MIN_CONTAINER_GALLONS = 2

function containerGallons(p: PurchaseInput): number | null {
  const fromName = packFromName(p.name)
  if (fromName) {
    const toGallon = pricePerUnitFactor(fromName.baseUnit, 'gallon')
    if (toGallon) return fromName.packSize / toGallon
  }
  const stored = p.packSize != null ? Number(p.packSize) : NaN
  if (Number.isFinite(stored) && normalizeUom(p.productBaseUnit) === 'gallon') return stored
  return null
}

export function resolvePurchase(p: PurchaseInput): ResolvedPurchase {
  const asStored: ResolvedPurchase = {
    annualVolume: p.annualVolume,
    baselineUnitCost: p.baselineUnitCost,
    lastUnitCost: p.lastUnitCost ?? null,
    restated: false,
  }
  if (/grease/i.test(p.category ?? '') || isWeight(p.productBaseUnit)) return asStored
  const gallons = containerGallons(p)
  if (gallons == null || !(gallons >= MIN_CONTAINER_GALLONS)) return asStored

  const perContainer = (cost: number | null) =>
    cost != null && cost > 0 && !plausible(cost) && plausible(cost / gallons)
  const decider = p.baselineUnitCost ?? p.lastUnitCost ?? null
  if (!perContainer(decider)) return asStored

  const restate = (cost: number | null) => (perContainer(cost) ? cost! / gallons : cost)
  return {
    annualVolume: p.annualVolume * gallons,
    baselineUnitCost: restate(p.baselineUnitCost),
    lastUnitCost: restate(p.lastUnitCost ?? null),
    restated: true,
  }
}

function round(n: number) {
  return Math.round(n * 10000) / 10000
}
