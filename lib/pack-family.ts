// Pack-size "families" group physically similar containers so the Compare page
// can filter to like-for-like packaging. Families are measurement-aware: the
// liquid (gallon) families never absorb weight/count packs, since those aren't
// comparable containers.
//
// Rules (per product request):
//   - Bulk:  pack size exactly 1 (sold as a single unit) — overrides Cases.
//   - Liquid (volume base unit):
//       Cases  4 gal and under
//       Pails  ~5–6 gal
//       Kegs   ~15 gal
//       Drums  ~55 gal
//       Totes  ~275 gal (IBC)
//   - Other: weight/count packs not yet assigned to a family.

export type PackFamilyId =
  | 'bulk'
  | 'cases'
  | 'pails'
  | 'bib'
  | 'kegs'
  | 'drums'
  | 'totes'
  | 'other'

export const PACK_FAMILIES: {
  id: PackFamilyId
  label: string
  description: string
}[] = [
  {
    id: 'bulk',
    label: 'Bulk / Single',
    description: 'Sold as a single unit (pack size 1)',
  },
  {
    id: 'cases',
    label: 'Small packs',
    description: 'Liquid · under 5 gal (cases, jugs, quarts) — all comparable',
  },
  { id: 'pails', label: 'Pails', description: 'Liquid · 5 gal / 20 L' },
  { id: 'bib', label: 'Bag-in-box', description: 'Liquid · 6 gal bag-in-box' },
  { id: 'kegs', label: 'Kegs', description: 'Liquid · ~15 gal' },
  { id: 'drums', label: 'Drums', description: 'Liquid · ~55 gal' },
  { id: 'totes', label: 'Totes', description: 'Liquid · ~275 gal (IBC)' },
  {
    id: 'other',
    label: 'Other',
    description: 'Weight or count packs not yet grouped',
  },
]

// Liquid base units and how many US gallons one of them holds, so quart and
// litre packs can be sized against the 5 gal pail boundary.
const GALLONS_PER_UNIT: Record<string, number> = {
  gal: 1,
  gals: 1,
  gallon: 1,
  gallons: 1,
  usg: 1,
  ugl: 1,
  'us gal': 1,
  'us gallon': 1,
  'us gallons': 1,
  qt: 0.25,
  qts: 0.25,
  quart: 0.25,
  quarts: 0.25,
  l: 1 / 3.78541,
  ltr: 1 / 3.78541,
  liter: 1 / 3.78541,
  litre: 1 / 3.78541,
  liters: 1 / 3.78541,
  litres: 1 / 3.78541,
}

export function gallonsPerUnit(unit: string | null | undefined): number | null {
  if (!unit) return null
  return GALLONS_PER_UNIT[unit.trim().toLowerCase()] ?? null
}

// Bag-in-box markers seen in vendor descriptions: "1/6B", "1/6 BIB", P66
// PetroPak, Sunoco Epack, Citgo "6G".
const BIB_PATTERN =
  /(\b1\s*\/\s*6\s*B(IB)?\b|\bBIB\b|bag[\s-]*in[\s-]*(a[\s-]*)?box|petro\s*pak|\be-?pac?k\b|\b6\s*G\b)/i
// A case of several smaller containers: "6/1", "3/2G", "6x1ugl", "6*1ugl".
// The first number is the container count (2-24) and the second is under 5,
// so viscosity grades (15/40) and mixes (50/50) don't match.
const MULTI_CONTAINER_PATTERN =
  /(^|[^\d.])([2-9]|1\d|2[0-4])\s*[/x*]\s*[1-4](\.\d+)?\s*(g|gal|ugl|usg)?(?![\d.])/i

export type PackHint = {
  name?: string | null
  packageType?: string | null
}

// Classify a single offer into a pack family. Boundaries are set slightly wide
// so unit-conversion duplicates (e.g. 5.2834 USG = 20 L, 54.95 USG = 55 gal)
// land with their nominal container size. Everything under a 5 gal pail is one
// comparable "small pack" family; the 6 gal bag-in-box stays its own family.
// Container named by the package label, or by the description when there is
// no label (purchase lines read "DRUM-…", "PAIL-…", "275 TOTE-…", "6/1QT CASE-…").
const PACKAGE_TYPE_FAMILY: Record<string, PackFamilyId> = {
  case: 'cases',
  jug: 'cases',
  cartridge: 'cases',
  pail: 'pails',
  'bag-in-box': 'bib',
  keg: 'kegs',
  drum: 'drums',
  ibc: 'totes',
  tote: 'totes',
}

// A 55 gal container named by size rather than the word "drum": "55 GAL …",
// "…55GAL", "1/55", SAP "1*55ugl". The lookbehind skips ranges like "15-55 GAL"
// and decimals like "5.55 gal".
const DRUM_SIZE_PATTERN =
  /(?<![\d.\-/*])55\s*-?\s*(?:GAL(?:LONS?|L)?|GL|G|UGL|USG)\b|\b1\s*[/*]\s*55(?:\s*(?:GAL|G|UGL|USG))?\b/i
const DRUM_UNIT_PATTERN = /^(?:DRM|DRUMS?|DR)$/i

function containerFromLabel(hint?: PackHint, baseUnit?: string | null): PackFamilyId | null {
  const label = hint?.packageType?.trim().toLowerCase()
  if (label && PACKAGE_TYPE_FAMILY[label]) return PACKAGE_TYPE_FAMILY[label]
  if (label) return null
  const unit = baseUnit?.trim() ?? ''
  if (DRUM_UNIT_PATTERN.test(unit) || DRUM_SIZE_PATTERN.test(unit)) return 'drums'
  const name = hint?.name ?? ''
  if (!name) return null
  if (BIB_PATTERN.test(name)) return 'bib'
  if (/\b(DRUM|DRM)\b/i.test(name) || DRUM_SIZE_PATTERN.test(name)) return 'drums'
  if (/\b(TOTE|IBC)\b/i.test(name)) return 'totes'
  if (/\bKEG\b/i.test(name)) return 'kegs'
  if (/\bPAIL\b/i.test(name)) return 'pails'
  if (/\bCASE\b/i.test(name) || MULTI_CONTAINER_PATTERN.test(name)) return 'cases'
  return null
}

export function packFamily(
  packSize: number,
  baseUnit: string | null | undefined,
  hint?: PackHint,
): PackFamilyId {
  // A pack size of 1 only means "one unit as priced"; purchase lines carry 1
  // for drums, pails and cases alike, so the container label decides.
  if (packSize === 1) return containerFromLabel(hint, baseUnit) ?? 'bulk'
  const perUnit = gallonsPerUnit(baseUnit)
  if (perUnit === null) return 'other'
  const gallons = packSize * perUnit
  if (gallons < 4.9) return 'cases'
  if (gallons <= 5.6) return 'pails'
  if (gallons <= 7) {
    const name = hint?.name ?? ''
    const packageType = hint?.packageType ?? ''
    if (BIB_PATTERN.test(name) || /petro\s*pak|e-?pak|bag-in-box/i.test(packageType)) return 'bib'
    if (MULTI_CONTAINER_PATTERN.test(name) || /^case$/i.test(packageType.trim()))
      return 'cases'
    return 'bib'
  }
  if (gallons <= 30) return 'kegs'
  if (gallons <= 120) return 'drums'
  return 'totes'
}

export function packFamilyLabel(id: PackFamilyId): string {
  return PACK_FAMILIES.find((f) => f.id === id)?.label ?? id
}

// Words that describe the CONTAINER/packaging rather than the product itself.
// CONSERVATIVE ON PURPOSE: this list holds only unambiguous container words. It
// deliberately excludes bare measures like "gal"/"lb"/"oz" on their own, because
// a lone number+measure is only packaging in context (see stripPackaging).
const PACK_WORDS = new Set([
  'bulk',
  'case',
  'cases',
  'cs',
  'drum',
  'drums',
  'drm',
  'pail',
  'pails',
  'keg',
  'kegs',
  'tote',
  'totes',
  'ibc',
  'each',
  'ea',
  'box',
  'bx',
  'bag',
  'bags',
  'bottle',
  'bottles',
  'btl',
  'jug',
  'jugs',
  'tt', // "T/T" = tank truck delivery, a logistics note
])

// Container measure units. A NUMBER immediately followed by one of these is a
// pack size ("55 GAL", "20 L", "205 L", "14 OZ"); the number alone is not.
const MEASURE_UNITS = new Set([
  'oz',
  'qt',
  'qts',
  'quart',
  'quarts',
  'gal',
  'gals',
  'gallon',
  'gallons',
  'l',
  'ltr',
  'liter',
  'liters',
  'lb',
  'lbs',
  'kg',
  'ml',
])

// Is this token a PACK-COUNT ratio like "3/1", "12/1", "1/55", "1/5", "1/120"?
// The tell is that one side is exactly "1" (one container, or N of one unit).
// Viscosity grades such as "15/40", "85/140", "0/16" have no "1" side, so they
// are NOT treated as packaging and keep their product identity.
function isPackRatio(tok: string): boolean {
  const m = tok.match(/^(\d+)\/(\d+)$/)
  if (!m) return false
  return m[1] === '1' || m[2] === '1'
}

// Is a single token clearly packaging on its own (a container word, a glued
// size like "10/14oz"/"55gal", or a 1-based pack ratio)? Bare numbers and
// viscosity grades are intentionally NOT packaging here — they carry product
// identity — so they are kept.
function isStandalonePackToken(tok: string): boolean {
  const t = tok.toLowerCase()
  if (PACK_WORDS.has(t)) return true
  if (t === 't/t') return true // tank-truck delivery note
  if (isPackRatio(t)) return true
  // number (optionally a ratio) glued to a measure unit: 55gal, 20l, 10/14oz
  if (/^[\d/.]+(oz|qt|qts|gal|gals|gallon|gallons|l|ltr|lb|lbs|kg|ml)$/.test(t))
    return true
  return false
}

// Remove packaging tokens from a token list WITHOUT touching product identity.
// Handles the two-token case "<number> <measure>" (e.g. "55 GAL", "20 L") by
// dropping both, while leaving lone numbers (product/ISO grades like 600, 68,
// 220) and viscosity grades (15/40, 85W140) intact.
function stripPackaging(tokens: string[]): string[] {
  const kept: string[] = []
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i].toLowerCase()
    // "<number> <measure>" → packaging, skip both tokens.
    if (
      /^\d+(\.\d+)?$/.test(t) &&
      i + 1 < tokens.length &&
      MEASURE_UNITS.has(tokens[i + 1].toLowerCase())
    ) {
      i++ // also skip the measure unit
      continue
    }
    if (isStandalonePackToken(t)) continue
    kept.push(tokens[i])
  }
  return kept
}

// Split a vendor label into an optional leading PACK PREFIX and the remainder.
// Many labels are "<pack prefix>-<product>" ("3/1 CASE-CITGARD 600 SAE 15/40").
// We only treat the pre-hyphen segment as a prefix when every one of its tokens
// is packaging, so a hyphenated product name is never truncated.
function splitPackPrefix(name: string): string {
  const dash = name.indexOf('-')
  if (dash > 0 && dash < name.length - 1) {
    const prefixTokens = name
      .slice(0, dash)
      .split(/[^A-Za-z0-9/.]+/)
      .filter(Boolean)
    const looksLikePack =
      prefixTokens.length > 0 &&
      prefixTokens.every(
        (t) => isStandalonePackToken(t) || /^\d+(\.\d+)?$/.test(t),
      )
    if (looksLikePack) return name.slice(dash + 1)
  }
  return name
}

// Derive the UNDERLYING PRODUCT KEY from a vendor item label by removing only
// the packaging description, so every pack form of ONE product collapses to the
// same key while DIFFERENT products stay apart. Vendor-agnostic: it keys off the
// label's own pack words / sizes, not any vendor's code layout. Suggestion-only
// callers use this to CLUSTER products; a human confirms every grouping, so the
// key is a strong hint, never authoritative.
//
// Same product, different packs → same key:
//   "BULK-CITGARD 600 SAE 15/40 T/T"  → "citgard 600 sae 15/40"
//   "3/1 CASE-CITGARD 600 SAE 15/40"  → "citgard 600 sae 15/40"
//   "DRUM-CITGARD 600 SAE 15/40"      → "citgard 600 sae 15/40"
// Different products → different keys (identity numbers/grades preserved):
//   "CITGARD 600 30W" → "citgard 600 30w"  ≠  "citgard 600 sae 15/40"
//   "SUNVIS 846" / "868" / "832" stay distinct
export function underlyingProductKey(name: string): string {
  if (!name) return ''
  const work = splitPackPrefix(name)
  const tokens = work.split(/[^A-Za-z0-9/]+/).filter(Boolean)
  return stripPackaging(tokens).join(' ').toLowerCase().trim()
}

// A readable product name for a cluster: strip only the leading pack prefix and
// tidy whitespace, keeping the rest of the label as-is for legibility.
export function displayProductName(name: string): string {
  if (!name) return name
  return splitPackPrefix(name).replace(/\s+/g, ' ').trim()
}
