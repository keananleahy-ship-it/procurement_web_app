// Some vendor price lists are clean tables with one row per product and an
// explicit unit-of-measure column, e.g. the Phillips66 export:
//   Product Code | Product Family | Product Description | Packaging | Brand |
//   List Price | Your Price | UOM | Price Type | Currency | Start Date
// For these the AI extraction is both unnecessary and harmful: it truncates
// long sheets and guesses the pricing unit instead of reading the UOM column.
// This parser reads such sheets deterministically.
//
// UOM semantics on these sheets:
//   GAL / LB  -> price per gallon / pound; Packaging gives the container size.
//   EA        -> price per sellable item. When the description has an "N/size"
//                inner pack ("12/1 QT", "4/1 G", "12/16 OZ") the item is ONE
//                inner bottle/jug; otherwise it is the whole container.

import type { ExtractedRow } from './extract'

const CODE_HEADER =
  /^(product|material|item|part)\s*(code|no\.?|number|#|id)$|^(sku|code)$/i
const DESC_HEADER =
  /^(product|item|material)?\s*(description|desc\.?|name)$/i
const NET_PRICE_HEADER = /^(your|net|customer|contract|sell)\s*price$/i
const ANY_PRICE_HEADER = /^(unit\s*)?price$/i
const UOM_HEADER = /^(uom|u\/m|unit of measure|pricing unit|price unit)$/i
const PACKAGING_HEADER = /^(packaging|package|pack|pack size|container)$/i
const FAMILY_HEADER = /^(product\s*family|family|category|product\s*line)$/i
const BRAND_HEADER = /^brand$/i
const CURRENCY_HEADER = /^(currency|cur\.?)$/i
// Sheets that state a "Per" quantity or freight per row carry pricing terms this
// parser does not model; those stay on the AI path.
const UNSUPPORTED_HEADER = /^(per|price per|qty per|freight.*|total)$/i

// Descriptions prefixed "DN" are discontinued lines on vendor sheets.
export function isDiscontinuedName(name: string | null | undefined): boolean {
  return /^\s*DN[\s,]/i.test(name ?? '')
}

type Dimension = 'volume' | 'weight'
type Measure = { size: number; unit: 'gallon' | 'LB'; dim: Dimension }

// Size of one unit, expressed in gallons (volume) or pounds (weight).
const VOLUME_TO_GAL: Record<string, number> = {
  gal: 1, gals: 1, g: 1, usg: 1, ugl: 1,
  qt: 0.25, qts: 0.25,
  pt: 0.125,
  oz: 1 / 128, floz: 1 / 128,
  l: 0.264172, ltr: 0.264172, litre: 0.264172, liter: 0.264172,
  ml: 0.000264172, cc: 0.000264172,
}
const WEIGHT_TO_LB: Record<string, number> = {
  lb: 1, lbs: 1, oz: 1 / 16, kg: 2.20462, g: 0.00220462,
}

function sheetUomMeasure(uom: string): Measure | null {
  const u = uom.trim().toLowerCase()
  if (['gal', 'gals', 'gallon', 'gallons', 'usg', 'ugl', 'ug6'].includes(u)) {
    return { size: 1, unit: 'gallon', dim: 'volume' }
  }
  if (['lb', 'lbs', 'pound', 'pounds'].includes(u)) {
    return { size: 1, unit: 'LB', dim: 'weight' }
  }
  return null
}

// "55.00 GAL DRUM" -> 55 gal, "35.00 LB PAIL" -> 35 lb, "1900LB.00 LB 1/1900LB"
// -> 1900 lb, "GAL BULK" / ".00 LB CUSTOMER" -> null (no stated size).
function packagingMeasure(packaging: string): Measure | null {
  const m = packaging.trim().match(/^(\d*\.?\d+)\s*(GAL|LB)\b/i)
  if (!m) return null
  const size = Number(m[1])
  if (!(size > 0)) return null
  return m[2].toUpperCase() === 'GAL'
    ? { size, unit: 'gallon', dim: 'volume' }
    : { size, unit: 'LB', dim: 'weight' }
}

function packagingContainerWord(packaging: string): string | null {
  const word = packaging
    .trim()
    .toLowerCase()
    .match(/\b(drum|pail|keg|tote|case|bin|bag|bulk|kit)\b/)
  return word ? word[1] : null
}

// "12/1 QT" -> {count 12, inner 1 qt}; "1/55 G" -> {1, 55 gal}; "3/5" -> {3,
// no unit}; "4/KIT" -> {4}. Takes the last N/x group so a viscosity like
// "75W/90" earlier in the name is not mistaken for the pack.
function innerPack(name: string): { count: number; size: number | null; unit: string | null } | null {
  const re = /(?:^|[\s,])(\d{1,3})\s*\/\s*(\d*\.?\d+)?\s*(QTS?|GALS?|G|OZ|ML|LTR|L|LBS?|R)?(?=[\s,(]|$|[A-Z])/gi
  let last: RegExpExecArray | null = null
  for (let m = re.exec(name); m; m = re.exec(name)) last = m
  if (!last) return null
  const count = Number(last[1])
  if (!(count >= 1) || count > 96) return null
  return {
    count,
    size: last[2] ? Number(last[2]) : null,
    unit: last[3] ? last[3].toLowerCase().replace(/s$/, '') : null,
  }
}

function innerSizeIn(dim: Dimension, size: number, unit: string): number | null {
  const table = dim === 'volume' ? VOLUME_TO_GAL : WEIGHT_TO_LB
  const factor = table[unit === 'gal' || unit === 'g' ? (dim === 'volume' ? 'gal' : 'g') : unit]
  return factor ? size * factor : null
}

const round4 = (n: number) => Math.round(n * 10000) / 10000

type PackResult = Pick<ExtractedRow, 'unit' | 'packSize' | 'baseUnit' | 'priceBasis'>

function resolveRowPack(args: {
  uom: string
  packaging: string
  name: string
}): PackResult {
  const priced = sheetUomMeasure(args.uom)
  const pack = packagingMeasure(args.packaging)

  // Priced per gallon / pound: the price is already per base unit; the pack
  // size only describes the container.
  if (priced) {
    const packSize = pack && pack.dim === priced.dim ? pack.size : 1
    return {
      unit: args.uom.trim().toUpperCase(),
      baseUnit: priced.unit,
      packSize: round4(packSize),
      priceBasis: 'base',
    }
  }

  // Priced per each.
  if (!pack) {
    return { unit: 'EA', baseUnit: 'each', packSize: 1, priceBasis: 'base' }
  }
  const inner = innerPack(args.name)
  const count = inner?.count ?? 1
  let each = pack.size / count
  if (inner?.size && inner.unit && inner.unit !== 'r') {
    const stated = innerSizeIn(pack.dim, inner.size, inner.unit)
    // Prefer the exact stated inner size when it agrees with the packaging.
    if (stated && Math.abs(stated - each) / each <= 0.15) each = stated
  }
  // A whole container keeps its container word so the review screen knows the
  // price is for the full drum/pail rather than asking.
  const unit =
    count === 1 || each > 1
      ? packagingContainerWord(args.packaging) ?? 'case'
      : 'EA'
  return {
    unit,
    baseUnit: pack.unit,
    packSize: round4(each),
    priceBasis: 'pack',
  }
}

function toNumber(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  const s = String(v ?? '').replace(/[$,\s]/g, '')
  if (!s) return null
  const n = Number(s)
  return Number.isFinite(n) ? n : null
}

function cleanBrand(v: unknown): string | null {
  const s = String(v ?? '').trim()
  return !s || /^n\/?a$/i.test(s) ? null : s
}

export type StructuredSheetResult = {
  rows: ExtractedRow[]
  discontinued: number
  headerRowIndex: number
}

// Returns null unless the sheet has an explicit code, description, price and
// UOM column with recognisable UOM values; such sheets need no AI extraction.
export function parseStructuredSheet(
  sheets: unknown[][][],
): StructuredSheetResult | null {
  for (const rows of sheets) {
    for (let h = 0; h < Math.min(rows.length, 25); h++) {
      const cells = (rows[h] ?? []).map((c) => String(c ?? '').trim())
      const find = (re: RegExp) => cells.findIndex((c) => re.test(c))
      const codeCol = find(CODE_HEADER)
      const descCol = find(DESC_HEADER)
      const uomCol = find(UOM_HEADER)
      const netPriceCol = find(NET_PRICE_HEADER)
      const priceCol = netPriceCol >= 0 ? netPriceCol : find(ANY_PRICE_HEADER)
      if (codeCol < 0 || descCol < 0 || uomCol < 0 || priceCol < 0) continue
      if (find(UNSUPPORTED_HEADER) >= 0) return null

      const packagingCol = find(PACKAGING_HEADER)
      const familyCol = find(FAMILY_HEADER)
      const brandCol = find(BRAND_HEADER)
      const currencyCol = find(CURRENCY_HEADER)

      const out: ExtractedRow[] = []
      let discontinued = 0
      let unknownUom = 0
      for (const row of rows.slice(h + 1)) {
        const r = row ?? []
        const code = String(r[codeCol] ?? '').trim()
        const name = String(r[descCol] ?? '').trim()
        if (!code || !name) continue
        if (isDiscontinuedName(name)) {
          discontinued++
          continue
        }
        const price = toNumber(r[priceCol])
        if (price === null || price <= 0) continue
        const uom = String(r[uomCol] ?? '').trim()
        if (!sheetUomMeasure(uom) && !/^(ea|each)$/i.test(uom)) {
          unknownUom++
          continue
        }
        const packaging = packagingCol >= 0 ? String(r[packagingCol] ?? '') : ''
        out.push({
          productName: name,
          sku: code,
          ...resolveRowPack({ uom, packaging, name }),
          category:
            familyCol >= 0 ? String(r[familyCol] ?? '').trim() || null : null,
          vendorName: brandCol >= 0 ? cleanBrand(r[brandCol]) : null,
          unitPrice: price,
          shippingCost: null,
          freightTerms: null,
          deliveredPrice: null,
          minOrderQty: null,
          currency:
            currencyCol >= 0 ? String(r[currencyCol] ?? '').trim() || null : null,
        })
      }
      // Unrecognised UOMs mean this is not the sheet shape we understand.
      if (out.length === 0 || unknownUom > out.length * 0.05) return null
      return { rows: out, discontinued, headerRowIndex: h }
    }
  }
  return null
}
