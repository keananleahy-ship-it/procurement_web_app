// Second Snowflake source: Hutchens purchase orders in GOLD.HUTCHENS. Its
// shape differs from the consolidated view (numeric vendor ids, no unit or
// category columns, pack size encoded as a description suffix), so it has a
// fixed query instead of a column mapping. Every line goes to one location.
// Kept free of server-only imports so the SQL and parsing can be unit-checked.

import { type PulledRow, normalizeName } from '@/lib/snowflake-source'
import { canonicalSku } from '@/lib/volume-match'

export const HUTCHENS_SCHEMA = 'GOLD.HUTCHENS'
export const HUTCHENS_ITEMS = `${HUTCHENS_SCHEMA}.PURCHASE_ORDERS_ITEMS`
export const HUTCHENS_HEADER = `${HUTCHENS_SCHEMA}.PURCHASE_ORDERS_HEADER`
export const HUTCHENS_UNIT = 'Hutchens'

// vendorNames: Hutchens numeric VENDORID -> vendor name. No vendor lookup is
// shared with us, so names are reviewed in settings; unmapped ids stay
// "Hutchens vendor <id>".
export type HutchensOptions = {
  enabled: boolean
  locationId: number | null
  vendorNames: Record<string, string>
}

export const MAX_HUTCHENS_VENDOR_NAMES = 500

export function hutchensVendorLabel(
  vendorId: string | null | undefined,
  vendorNames: Record<string, string>,
): string | null {
  const id = vendorId?.trim()
  if (!id) return null
  return vendorNames[id] ?? `Hutchens vendor ${id}`
}

// "10918 = Phillips66" per line. Returns the map plus any lines it couldn't read.
export function parseVendorNameLines(text: string): {
  vendorNames: Record<string, string>
  invalid: string[]
} {
  const vendorNames: Record<string, string> = {}
  const invalid: string[] = []
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line) continue
    const m = line.match(/^(\d{1,12})\s*[=:,\t]\s*(.{1,120})$/)
    if (m && m[2].trim()) vendorNames[m[1]] = m[2].trim()
    else invalid.push(line)
  }
  return { vendorNames, invalid }
}

export function formatVendorNameLines(vendorNames: Record<string, string>): string {
  return Object.entries(vendorNames)
    .sort(([a], [b]) => Number(a) - Number(b))
    .map(([id, name]) => `${id} = ${name}`)
    .join('\n')
}

// Pack codes seen at the end of descriptions ("..._55"). Anything else after
// an underscore is an equipment part number (hoses, card readers) and is left
// out unless the line carries a supplier SKU.
export const PACK_SUFFIXES = [
  'B', 'BT', 'T', '55', '5', '2.5', 'D', '3', '4', '6', '10', '12', '16', '24',
  '35', '35M', '120', '400', '410', '420', 'C', 'EA', 'Q', 'BG',
] as const

// Packs whose line quantity is gallons: median price per line on these is
// $5-14, a per-gallon price, not a per-drum or per-pail one.
const GALLON_PACKS = new Set(['B', 'BT', 'T', '55', '5', '2.5'])
const PACKS = new Set<string>(PACK_SUFFIXES)

const packPattern = PACK_SUFFIXES.map((p) => p.replace('.', '[.]')).join('|')
const SKU = `nullif(trim(i.supplier_product_id), '')`

export type HutchensRawRow = {
  description: string | null
  sku: string | null
  vendorId: string | null
  qty: number | string | null
  spend: number | string | null
  costedQty: number | string | null
  lines: number | string
  firstDate: Date | string | null
  lastDate: Date | string | null
  lastUnitCost: number | string | null
  lastCostDate: Date | string | null
}

// One row per description + SKU + vendor over the window. $0 lines count
// toward volume but not cost, so free/adjustment lines don't drag the
// average price down. Fuel lines (no SKU, no pack suffix) are left out.
export function buildHutchensPullQuery(lookbackMonths: number): {
  sql: string
  binds: number[]
} {
  const priced = `i.price > 0`
  const sql = `select i.description as "description",
       ${SKU} as "sku",
       to_varchar(h.vendorid) as "vendorId",
       sum(i.quantity) as "qty",
       sum(iff(${priced}, i.quantity * i.price, null)) as "spend",
       sum(iff(${priced}, i.quantity, null)) as "costedQty",
       count(*) as "lines",
       min(h.orderdate) as "firstDate",
       max(h.orderdate) as "lastDate",
       max_by(i.price, iff(${priced}, h.orderdate, null)) as "lastUnitCost",
       max(iff(${priced}, h.orderdate, null)) as "lastCostDate"
from ${HUTCHENS_ITEMS} i
join ${HUTCHENS_HEADER} h on h.purchaseorderid = i.purchaseorderid
where h.orderdate >= dateadd(month, -?, current_date())
  and i.quantity > 0
  and (${SKU} is not null or regexp_like(upper(trim(i.description)), '.*_(${packPattern})'))
group by 1, 2, 3`
  return { sql, binds: [lookbackMonths] }
}

export function splitPack(description: string): { name: string; pack: string | null } {
  const trimmed = description.trim()
  const m = trimmed.match(/^(.*\S)\s*_([A-Za-z0-9.]+)$/)
  if (!m || !PACKS.has(m[2].toUpperCase())) return { name: trimmed, pack: null }
  return { name: m[1].trim(), pack: m[2].toUpperCase() }
}

// Gallon packs share one product name and unit, so bulk and drum buys of the
// same oil add up. Other packs keep the pack in the name and unit, so a case
// count is never summed with gallons.
function itemAndUnit(description: string): { item: string; unit: string | null } {
  const { name, pack } = splitPack(description)
  if (!pack) return { item: name, unit: null }
  if (GALLON_PACKS.has(pack)) return { item: name, unit: 'GAL' }
  return { item: `${name} (pack ${pack})`, unit: pack }
}

// A SKU used for more than one product (e.g. "55-GAL" on four different
// items) can't identify a product, so it is dropped and those rows match by
// name instead of being merged onto one product.
export function toHutchensRows(
  raw: HutchensRawRow[],
  vendorNames: Record<string, string> = {},
): {
  rows: PulledRow[]
  ambiguousSkus: string[]
} {
  const parsed = raw.flatMap((r) => {
    const description = r.description?.trim()
    if (!description) return []
    return [{ r, ...itemAndUnit(description), sku: canonicalSku(r.sku) }]
  })
  const namesBySku = new Map<string, Set<string>>()
  for (const p of parsed) {
    if (!p.sku) continue
    const names = namesBySku.get(p.sku) ?? new Set<string>()
    names.add(normalizeName(p.item))
    namesBySku.set(p.sku, names)
  }
  const ambiguous = new Set(
    [...namesBySku].filter(([, names]) => names.size > 1).map(([sku]) => sku),
  )
  const rows = parsed.map(({ r, item, unit, sku }) => ({
    region: null,
    businessUnit: HUTCHENS_UNIT,
    site: HUTCHENS_UNIT,
    item,
    sku: sku && !ambiguous.has(sku) ? sku : null,
    // SUPPLIER_PRODUCT_ID is the supplier's own code, not a Hutchens one.
    vendorPartNumber: sku && !ambiguous.has(sku) ? sku : null,
    vendor: hutchensVendorLabel(r.vendorId, vendorNames),
    unit,
    qty: r.qty,
    spend: r.spend,
    costedQty: r.costedQty,
    lines: r.lines,
    firstDate: r.firstDate,
    lastDate: r.lastDate,
    lastUnitCost: r.lastUnitCost,
    lastCostDate: r.lastCostDate,
  }))
  return { rows, ambiguousSkus: [...ambiguous].sort() }
}

export function normalizeHutchensOptions(
  raw: Partial<HutchensOptions> | null | undefined,
): HutchensOptions {
  const id = raw?.locationId
  const locationId = typeof id === 'number' && Number.isInteger(id) && id > 0 ? id : null
  const vendorNames: Record<string, string> = {}
  const entries = Object.entries(raw?.vendorNames ?? {}).slice(0, MAX_HUTCHENS_VENDOR_NAMES)
  for (const [key, value] of entries) {
    const name = typeof value === 'string' ? value.trim().slice(0, 120) : ''
    if (/^\d{1,12}$/.test(key) && name) vendorNames[key] = name
  }
  return { enabled: raw?.enabled === true && locationId !== null, locationId, vendorNames }
}
