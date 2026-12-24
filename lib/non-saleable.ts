// OEM-branded lines that arrive on a distributor's price sheet but can't be
// resold (e.g. Acura / Honda genuine fluids on the Phillips66 sheet). They stay
// in the catalog and price history but are kept out of Comparisons, savings
// and Buying Opportunities.
// HRC is Honda Racing Corporation, sold under the Honda program.
export const NON_SALEABLE_BRANDS = ['Acura', 'Honda', 'HRC'] as const

// Many of these lines are imported with no brand set, so the product name is
// checked too ("DN,ACURA,ULTIMATE FS..." / "PRO HONDA HP4S ...").
const NAME_PATTERN = new RegExp(`\\b(${NON_SALEABLE_BRANDS.join('|')})\\b`, 'i')
const BRAND_KEYS = new Set(NON_SALEABLE_BRANDS.map((b) => b.toLowerCase()))

export function isNonSaleable(item: {
  brand?: string | null
  productName?: string | null
}): boolean {
  const brand = item.brand?.trim().toLowerCase()
  if (brand && BRAND_KEYS.has(brand)) return true
  return item.productName ? NAME_PATTERN.test(item.productName) : false
}
