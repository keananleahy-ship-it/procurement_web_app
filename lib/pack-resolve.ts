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

function round(n: number) {
  return Math.round(n * 10000) / 10000
}
