// Some price sheets state the pricing unit explicitly per row, e.g. the
// Petro-Canada "Price Notification" export: "Price | Freight | Total | Currency
// | Per | UoM" with "$1 | USG" on every line. That column is authoritative, but
// the AI extraction tends to ignore it and treat "$13.20 ... 205L DRUM" as a
// per-drum price. This reads those columns deterministically, keyed by product
// code, so the import can override the AI's basis and pack.

import {
  isMeasureUom,
  normalizeUom,
  packFromName,
  pricePerUnitFactor,
} from './uom'

export type SheetPricingUnit = { per: number; uom: string }

const CODE_HEADER =
  /^(product|material|item|part)\s*(code|no\.?|number|#|id)$|^(sku|code)$/i
const UOM_HEADER = /^(uom|u\/m|unit of measure|pricing unit|price unit)$/i
const PER_HEADER = /^(per|price per|qty per)$/i

export function sheetSkuKey(raw: string | null | undefined): string {
  return (raw ?? '').trim().toUpperCase().replace(/^0+(?=\d+$)/, '')
}

export function sheetPricingUnits(
  sheets: unknown[][][],
): Map<string, SheetPricingUnit> {
  const out = new Map<string, SheetPricingUnit>()
  for (const rows of sheets) {
    let codeCol = -1
    let perCol = -1
    let uomCol = -1
    for (const row of rows) {
      const cells = (row ?? []).map((c) => String(c ?? '').trim())
      if (codeCol < 0) {
        const u = cells.findIndex((c) => UOM_HEADER.test(c))
        const k = cells.findIndex((c) => CODE_HEADER.test(c))
        if (u >= 0 && k >= 0) {
          codeCol = k
          uomCol = u
          perCol = cells.findIndex((c) => PER_HEADER.test(c))
        }
        continue
      }
      const code = cells[codeCol]
      const uom = cells[uomCol]
      if (!code || !uom) continue
      const perRaw = perCol >= 0 ? cells[perCol].replace(/[$,\s]/g, '') : ''
      const per = perRaw === '' ? 1 : Number(perRaw)
      if (!Number.isFinite(per) || per <= 0) continue
      out.set(sheetSkuKey(code), { per, uom })
    }
  }
  return out
}

type Measure = { size: number; unit: string }

// "30X400G TUBES", "17KG PAIL", "54 KG KEG", "175KGLINEDDRM", "35 LB PAIL"
const WEIGHT_MULTI_RE = /(\d+)\s*X\s*(\d+(?:\.\d+)?)\s*(KG|G|LBS?|OZ)(?![A-Z])/i
const WEIGHT_SINGLE_RE = /(?:^|[^\w.])(\d+(?:\.\d+)?)\s*(KG|LBS?)(?=[A-Z\s_]|$)/i
// "1040LIBC", "205LDRM": litres glued to a container word, which the general
// name parser skips because the unit is followed by letters.
const GLUED_LITRE_RE = /(?:^|[^\w.])(\d+(?:\.\d+)?)\s*L(?=IBC|DRM|DRUM|PAIL|TOTE|KEG)/i

function weightFromName(name: string): Measure | null {
  const multi = name.match(WEIGHT_MULTI_RE)
  if (multi) {
    return { size: Number(multi[1]) * Number(multi[2]), unit: multi[3].toLowerCase() }
  }
  const single = name.match(WEIGHT_SINGLE_RE)
  if (single) return { size: Number(single[1]), unit: single[2].toLowerCase() }
  return null
}

function volumeFromName(name: string): Measure | null {
  const glued = name.match(GLUED_LITRE_RE)
  if (glued) return { size: Number(glued[1]), unit: 'litre' }
  const pack = packFromName(name)
  return pack ? { size: pack.packSize, unit: pack.baseUnit } : null
}

function inUnit(m: Measure | null, pricing: string): number | null {
  if (!m || !(m.size > 0)) return null
  const factor = pricePerUnitFactor(m.unit, pricing)
  if (!factor) return null
  return Math.round((m.size / factor) * 10000) / 10000
}

// When the sheet says a row is priced per 1 of a real measure, the price is per
// base unit; restate the pack in that same unit so per-container math works.
export function applySheetPricingUnit(args: {
  productName: string
  baseUnit: string | null
  packSize: number
  sheet: SheetPricingUnit | undefined
}): { unit: string; baseUnit: string; packSize: number } | null {
  const { sheet } = args
  if (!sheet || sheet.per !== 1 || !isMeasureUom(sheet.uom)) return null
  const pricing = normalizeUom(sheet.uom)
  const isWeight = pricePerUnitFactor('kg', pricing) !== null
  const fromName = isWeight
    ? weightFromName(args.productName)
    : volumeFromName(args.productName)
  const fromRow =
    args.baseUnit && isMeasureUom(args.baseUnit)
      ? { size: args.packSize, unit: args.baseUnit }
      : null
  const packSize = inUnit(fromName, pricing) ?? inUnit(fromRow, pricing) ?? 1
  return {
    unit: sheet.uom.trim(),
    baseUnit: isWeight ? sheet.uom.trim().toUpperCase() : pricing,
    packSize,
  }
}
