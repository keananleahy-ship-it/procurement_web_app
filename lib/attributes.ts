// Shared definitions and derivation logic for the item hierarchy attributes.
//
// The compare/products/canonical screens organize items into a roll-up /
// expand hierarchy by nesting them under an ordered, user-chosen subset of
// these attributes (a pivot-style grouping). Values are first *derived* from
// the item name + pack size by scripts/derive-attributes.mjs, then may be
// corrected by reviewers in the UI.
//
// This file is intentionally free of server-only imports so it can be shared
// by the batch script (Node) and client components alike.

export type AttributeKey =
  | 'supplier'
  | 'brand'
  | 'category'
  | 'application'
  | 'subcategory'
  | 'viscosity'
  | 'packageType'
  | 'performanceSpec'

export type AttributeDef = {
  key: AttributeKey
  label: string
}

// Shared attribute defs, in the canonical drill-down order:
// category > application > subcategory (formulation) > viscosity > package,
// with vendor and brand as the outer product-only levels. "Application" is
// the end-use / duty (Heavy Duty Diesel, Industrial, ...); "Subcategory" is the
// formulation / base oil (Full Synthetic, Synthetic Blend, Conventional).
//
// "Vendor" and "supplier" mean the same thing in this domain. The user-facing
// label is always "Vendor" (matching the Vendors page and the `vendors` table);
// the `supplier` key stays as-is because it's the products column name.
export const ALL_ATTRIBUTES: AttributeDef[] = [
  { key: 'supplier', label: 'Vendor' },
  { key: 'brand', label: 'Brand' },
  { key: 'category', label: 'Category' },
  { key: 'application', label: 'Application' },
  { key: 'subcategory', label: 'Formulation' },
  { key: 'viscosity', label: 'Viscosity' },
  { key: 'packageType', label: 'Packaging' },
  { key: 'performanceSpec', label: 'Performance spec' },
]

// Attributes available on the Products screen. Each product has exactly one
// supplier, brand, and pack size, so all apply.
export const PRODUCT_ATTRIBUTES: AttributeDef[] = ALL_ATTRIBUTES

// The default Products grouping: category > application > subcategory >
// viscosity > package (supplier and brand stay available as optional levels).
export const PRODUCT_DEFAULT_GROUP_BY: AttributeKey[] = [
  'category',
  'application',
  'subcategory',
  'viscosity',
  'packageType',
]

// Compare compares suppliers side-by-side *inside* each card, and a comparison
// row can span several brands, so both are excluded here. A card's packaging is
// its majority package label (see classifyGroup in lib/comparison.ts).
export const COMPARE_ATTRIBUTES: AttributeDef[] = ALL_ATTRIBUTES.filter(
  (a) => a.key !== 'supplier' && a.key !== 'brand',
)

// Compare's default drill-down: the full Catalog Validation hierarchy.
export const COMPARE_DEFAULT_GROUP_BY: AttributeKey[] = [
  'category',
  'application',
  'subcategory',
  'viscosity',
  'packageType',
]

// Label shown for items missing a value for the grouping attribute.
export function emptyLabelFor(key: AttributeKey): string {
  switch (key) {
    case 'supplier':
      return 'No vendor'
    case 'brand':
      return 'No brand'
    case 'category':
      return 'Uncategorized'
    case 'application':
      return 'No application'
    case 'subcategory':
      return 'No formulation'
    case 'viscosity':
      return 'No viscosity'
    case 'packageType':
      return 'No package size'
    case 'performanceSpec':
      return 'No spec'
  }
}

// ---------------------------------------------------------------------------
// Derivation
// ---------------------------------------------------------------------------

import { viscosityFromName } from './viscosity'

// Package descriptors, checked in priority order (most specific first). The
// label is the normalized bucket; the test matches against the UPPERCASED name.
const PACKAGE_PATTERNS: { label: string; test: RegExp }[] = [
  { label: 'Decant', test: /\bDECANT\b/ },
  { label: 'Bulk', test: /\bBULK\b/ },
  { label: 'IBC', test: /\bIBC\b|\bTOTE\b/ },
  { label: 'Drum', test: /\bDRUMS?\b|\bDRM\b/ },
  { label: 'Pail', test: /\bPAILS?\b/ },
  { label: 'Keg', test: /\bKEG\b/ },
  {
    label: 'Bag-in-box',
    test: /PETRO\s*-?\s*PAK|\bE-?PAC?K\b|\bBIB\b|BAG[\s-]*IN[\s-]*(A[\s-]*)?BOX/,
  },
  { label: 'Case', test: /\bCASE\b|\d+\s*X\s*\d+|\bCS\b/ },
  { label: 'Jug', test: /\bJUGS?\b/ },
  { label: 'Cartridge', test: /\bCART(RIDGE)?\b|\bTUBE\b/ },
]

// Category keyword map, checked in order (FIRST MATCH WINS). Order is
// deliberate: specific brand names and multi-word terms come before generic
// keywords so, e.g., a "CALFLO AF" heat-transfer fluid isn't grabbed by the
// loose antifreeze "AF" token. These are heuristics — reviewers correct the
// misses in the UI.
const CATEGORY_PATTERNS: { label: string; test: RegExp }[] = [
  {
    label: 'Food Grade Lubricant',
    test: /FOOD\s*(GRADE|MACHINERY)|PURITY\s*FG|\bFG\s|WHITE\s*OIL/,
  },
  {
    label: 'Heat Transfer Fluid',
    test: /HEAT\s*TRANSFER|\bHTF\b|CALFLO|PARAFLEX|THERMAL|PARATHERM/,
  },
  {
    label: 'Way & Slideway Oil',
    test: /SLIDEWAY|MULTI-?\s*WAY|\bWAY\s*OIL|\bTCS\b/,
  },
  {
    label: 'Grease',
    test: /GREASE|\bNLGI\b|#\s*\d{1,2}\b|MULTIPLEX|DYNALIFE|OMNIGUARD|DUOLEC|\bMOLY\b|LITHIUM|POLYUREA|\bGADUS\b|ALVANIA|RETINAX|\bPEERLESS\b|\bPRECISION\b|\bGREASI/,
  },
  {
    label: 'Compressor Fluid',
    test: /COMPRESSOR|COMPRO|PAG\s*COMP|\bCOMP\b|SYNDURO|\bPZA\b|AIR\s*COMP|\bCORENA\b/,
  },
  {
    label: 'Antifreeze & Coolant',
    // Checked before Transmission Fluid so "SHELLZONE 50/50 MV AF" is not
    // read as an MV transmission fluid. Only real coolant mix ratios: a bare NN/NN also matches oil grades
    // ("10/30", "15/40"), gear grades ("75/90") and case counts ("10/14OZ").
    test: /ANT[I]?\s*-?FRE?E?ZE|ANTFRZ|COOLANT|\bAF\b|AF\/CL|\b(?:50\/50|60\/40|40\/60|55\/45|45\/55)\b|SHELLZONE|DEX-?COOL|PRESTONE|\bZEREX\b|FLEET\s*(CHARGE|COOL)|\bELC\b|\bOAT\b/,
  },
  {
    label: 'Transmission Fluid',
    test: /\bATF\b|ATF\s*\+?\s*4|ATF\s*D|TRANSMISSION|TRANSOIL|POWERTRAN|POWERDRIVE|DURATRAN|\bTRANS\b|\bMV\b|DEXRON|MERCON|DURADRIVE/,
  },
  { label: 'Turbine Oil', test: /TURBINE|\bTURBO\b|TURBOFLO|SUNVIS/ },
  {
    label: 'Circulating / R&O Oil',
    test: /R\s*&\s*O|\bR\s+O\b|RUST.*OXID|CIRCULAT|\bARDEE\b|\bMORLINA\b/,
  },
  {
    label: 'Hydraulic Fluid',
    test: /HYDRAULIC|HYDREX|\bHVI\b|\bAW\s*\d|\bHYD\b|POWERFLOW|TELLUS|HYDRO|\bHARMONY\b/,
  },
  {
    label: 'Gear Oil',
    test: /\bGEAR\b|\bEP\s*\d|\b80W|\b85W|\b75W|\b(?:75|80|85)\/(?:90|140)\b|\bGL-?\d|OMALA|\bSPIRAX\b|\bTRAXON\b|\bMEROPA\b/,
  },
  { label: 'Rock Drill Oil', test: /ROCK\s*DRILL/ },
  {
    label: 'Engine Oil',
    test: /ENGINE|MOTOR\s*OIL|\bDURON\b|\b\d{1,2}W-?\d{2}\b|\b(?:0|5|10|15|20|25)\/(?:20|30|40|50|60)\b|\bSAE\b|DIESEL|\bCF\b|\bCK-?4\b|ROTELLA|RIMULA|MYSELLA|ARGINA|SENTRON|\bDELO\b|DELVAC|\bRUBIA\b/,
  },
  { label: 'Metalworking Fluid', test: /METALWORK|CUTTING|SOLUBLE/ },
  { label: 'Solvent & Cleaner', test: /SOLVENT|CLEAN(ING|ER)?|FLUSH(ING)?|DEGREAS/ },
  { label: 'Chain & Bar Oil', test: /\bCHAIN\b|\bBAR\b\s*OIL|CHAINSAW/ },
]

// Application / duty ("subcategory"). Ordered, first match wins, so the more
// specific end use is checked before the generic industrial fallback. These
// key off end-use signals in the name (API service categories, product
// families, application words), NOT brand names. Left null when nothing
// clearly indicates an application, so a reviewer can assign it.
const APPLICATION_PATTERNS: { label: string; test: RegExp }[] = [
  { label: 'Aviation', test: /AVIATION|\bAERO\b|\b5606\b/ },
  { label: 'Marine', test: /\bMARINE\b|OUTBOARD/ },
  { label: 'Railroad', test: /RAILROAD|LOCOMOTIVE/ },
  { label: 'Natural Gas Engine', test: /\bNGEO\b|NATURAL\s*GAS/ },
  { label: 'Small Engine 2-Stroke', test: /\b2T\b|2-?\s*CYCLE|2-?\s*STROKE/ },
  { label: 'Small Engine 4-Stroke', test: /\b4T\b|4-?\s*CYCLE|4-?\s*STROKE/ },
  {
    label: 'Food Grade',
    test: /FOOD\s*GRADE|\bFG\b|PURITY|WHITE\s*OIL|\bH1\b|\bNSF\b/,
  },
  {
    // Diesel / fleet engine oils. Checked before Passenger Car so dual-rated
    // oils (e.g. "CK-4/SN") land under the heavier duty.
    label: 'Heavy Duty Diesel',
    test: /HEAVY\s*DUTY\s*DIESEL|\bHDD\b|\bDIESEL\b|\bC[IJKF]-?4\b|\bCH-?4\b|DURON|GUARDOL|\bFLEET\b|SUPER-?\s*D\b|\bT5X\b|SUPER\s*C\b/,
  },
  {
    // Gasoline passenger-car engine oils, signalled by ILSAC GF-x or API S*.
    label: 'Passenger Car',
    test: /\bGF-?\d\b|\bILSAC\b|\bPCMO\b|PASSENGER|GASOLINE|\bS[NPMLJ]\/GF|\bAPI\s*S[NPMLJ]\b|\bS[NP]\b/,
  },
  {
    // Off-highway / heavy-equipment drivetrain & transmission oils.
    label: 'Off-Highway & Drivetrain',
    test: /\bTO-?4\b|PRODURO|POWERDRIVE|POWERTRAN|DURATRAN|\bUTTO\b|\bSTOU\b|TRACTOR|AGRICULT|HYDROSTATIC/,
  },
  {
    // Industrial plant lubricants: hydraulics, gears, turbines, compressors,
    // circulating / R&O, rock drill, metalworking, way/slideway oils.
    label: 'Industrial',
    test: /HYDRAULIC|\bHVI\b|\bAW\s*\d|TURBINE|COMPRESSOR|R\s*&\s*O|\bR\s+O\b|RUST.*OXID|CIRCULAT|ROCK\s*DRILL|METALWORK|CUTTING|SOLUBLE|SLIDEWAY|\bWAY\s*OIL\b|HEAT\s*TRANSFER|SYNDUSTRIAL/,
  },
]

// Formulation ("subcategory") is a single hierarchy level whose *vocabulary is
// category-dependent*. For most categories (engine/gear/transmission oils) the
// meaningful axis is base-oil type — Conventional / Synthetic Blend / Full
// Synthetic — captured by FORMULATION_PATTERNS below. For hydraulic fluids the
// base-oil type is not the distinguishing characteristic; the additive / spec
// chemistry is (AW, MV/HVI, zinc-free/ashless, R&O), so hydraulics use their
// own HYDRAULIC_FORMULATION_PATTERNS instead. deriveSubcategory() picks the
// right vocabulary from the item's category.

// Base-oil formulation (default vocabulary). Ordered, first match wins.
// Synthetic Blend MUST be checked before Full Synthetic because a blend is
// often written as "SYN BLEND" / "SYN BLD" and would otherwise match the bare
// "SYN" in the Full Synthetic rule (this was the "SYN BLD -> Full Synthetic"
// mislabel bug). Left null when the name gives no formulation signal.
const FORMULATION_PATTERNS: { label: string; test: RegExp }[] = [
  {
    label: 'Synthetic Blend',
    // Covers SYN BLEND, SYNBLEND, SYN-BLEND, SYN BLD, SYNBLD, SEMI SYN, and the
    // standalone BLEND / BLD / SB / S/B abbreviations suppliers use.
    test: /SYN(THETIC)?\s*-?\s*(BLEND|BLD)|SEMI-?\s*SYN(THETIC)?|\bBLEND\b|\bBLD\b|\bS\/?B\b/,
  },
  {
    label: 'Full Synthetic',
    test: /FULL(Y)?\s*SYN(THETIC)?|100%\s*SYN(THETIC)?|\bSYNTHETIC\b|\bSYN\b|\bFS\b|\bPAO\b|\bESTER\b/,
  },
  {
    label: 'Conventional',
    test: /CONVENTIONAL|\bMINERAL\b|\bCONV\b|PARAFFINIC|GROUP\s*[I1]\b/,
  },
]

// Hydraulic-fluid formulation vocabulary, keyed off additive / spec chemistry
// rather than base oil. Ordered, FIRST MATCH WINS, most specific first:
//   1. Zinc-Free HVI  — ashless AND high-VI (needs both signals), so it must be
//      checked before both plain Zinc-Free and MV/HVI.
//   2. Zinc-Free      — ashless / no-zinc AW (P66 NZ, Shell Tellus S3).
//   3. Full Synthetic — genuine synthetic industrial hydraulics (SYNCON,
//      SYNDUSTRIAL, HYDREX EXTREME); checked before MV/HVI so a synthetic line
//      isn't grabbed by a stray multigrade token.
//   4. MV/HVI         — high viscosity index / multigrade (HVI, MV, VX, HE,
//      All-Season, Arctic, Hyken/Glacial).
//   5. R&O            — rust & oxidation / non-AW circulating (turbine-type).
//   6. AW             — anti-wear (the workhorse HM default), matched last so
//      the more specific formulations win.
// Left null when the name gives no usable signal (reviewer assigns).
const HYDRAULIC_FORMULATION_PATTERNS: { label: string; test: RegExp }[] = [
  {
    label: 'Zinc-Free HVI',
    // Ashless + high-VI. Either the NZ line's HE/high-VI variant, or Tellus S3
    // "V" (the HVI grade of the ashless S3 line).
    test: /\bNZ\b[\s-]*HE\b|\bHE\b[\s-]*NZ\b|\bS3\s*V\b/,
  },
  {
    label: 'Zinc-Free',
    // Ashless / zinc-free anti-wear. NZ (P66 zinc-free line), Tellus S3,
    // explicit ashless / zinc-free wording.
    test: /\bNZ\b|\bS3\b|ASHLESS|ZINC[\s-]*FREE|ZINC-?LESS/,
  },
  {
    label: 'Full Synthetic',
    test: /SYNCON|SYNDUSTRIAL|\bEXTREME\b|FULL(Y)?\s*SYN(THETIC)?|100%\s*SYN(THETIC)?|\bPAO\b|\bESTER\b/,
  },
  {
    label: 'MV/HVI',
    // High viscosity index / multigrade hydraulic. HE (high-efficiency, high
    // VI) is included per the product line's positioning.
    test: /\bHVI\b|\bMV\b|MULTI-?\s*GRADE|MULTI-?\s*VIS|\bVX\b|\bHE\b|ALL[\s-]*SEASON|\bARCTIC\b|HYKEN|GLACIAL/,
  },
  {
    label: 'R&O',
    test: /R\s*&\s*O|\bR\s+O\b|RUST.*OXID|CIRCULAT/,
  },
  {
    label: 'AW',
    test: /\bAW\b|\bAW\d|ANTI-?\s*WEAR|\bHM\b/,
  },
]

// Brand / product-line mapping. Ordered, first match wins. Product-line names
// map to their parent brand (e.g. Duron/Hydrex/Turboflo -> Petro-Canada).
// Left null when the brand can't be identified, so a reviewer can assign it.
const BRAND_PATTERNS: { label: string; test: RegExp }[] = [
  { label: 'Phillips 66', test: /\bP66\b|PHILLIPS\s*66/ },
  { label: 'Kendall', test: /\bKENDALL\b/ },
  { label: 'Pennzoil', test: /\bPZL\b|PENNZOIL/ },
  { label: 'Quaker State', test: /QUAKER\s*STATE|\bQS\b/ },
  { label: 'Sunoco', test: /\bSUNOCO\b|\bSUNVIS\b|\bSUNEP\b/ },
  {
    label: 'Petro-Canada',
    test: /PETRO\s*-?\s*CANADA|\bDURON\b|\bSUPREME\b|\bHYDREX\b|\bTURBOFLO\b|\bPURITY\b|\bPRODURO\b|\bENDURATEX\b|\bENVIRON\b|\bSYNDURO\b|\bTRAXON\b|\bDURADRIVE\b|\bSENTRON\b|\bARDEE\b|\bCOMPRO\b|\bHARMONY\b|\bPEERLESS\b|\bPC\b/,
  },
  {
    label: 'Shell',
    test: /\bSHELL\b|\bTELLUS\b|\bOMALA\b|\bRIMULA\b|\bCORENA\b|\bMORLINA\b|\bGADUS\b|\bROTELLA\b|\bSPIRAX\b|\bMYSELLA\b|\bARGINA\b|\bALVANIA\b|\bRETINAX\b|SHELLZONE|\bTURBO\s*[ST]\d?\b/,
  },
  { label: 'Chevron', test: /\bCHEVRON\b|\bDELO\b|\bMEROPA\b|\bRANDO\b|\bHDAX\b/ },
  { label: 'Mobil', test: /\bMOBIL\b|DELVAC|MOBILUBE|MOBILGARD/ },
  { label: 'Total', test: /\bTOTAL\b|\bRUBIA\b|\bAZOLLA\b|\bCARTER\b/ },
  { label: 'Performax', test: /PERFORMAX|\bPERF\b/ },
  { label: 'Honda', test: /\bHONDA\b/ },
  { label: 'JCB', test: /\bJCB\b/ },
  { label: 'Mesa', test: /\bMESA\b/ },
  { label: 'Black Bear', test: /BLACK\s*BEAR/ },
  { label: 'HRC', test: /\bHRC\b/ },
]

// Controlled vocabularies exposed for the LLM fallback classifier so it emits
// exactly the same category/application labels the deterministic rules use
// (keeping grouping buckets consistent). Brand is intentionally open-ended:
// the model may return a known brand or a new one it recognizes.
export const CATEGORY_LABELS: string[] = CATEGORY_PATTERNS.map((p) => p.label)
export const APPLICATION_LABELS: string[] = APPLICATION_PATTERNS.map(
  (p) => p.label,
)
export const FORMULATION_LABELS: string[] = FORMULATION_PATTERNS.map(
  (p) => p.label,
)
// Hydraulic-fluid formulation vocabulary (additive/spec chemistry).
export const HYDRAULIC_FORMULATION_LABELS: string[] =
  HYDRAULIC_FORMULATION_PATTERNS.map((p) => p.label)
// Categories whose formulation level uses the hydraulic (additive-chemistry)
// vocabulary instead of the base-oil vocabulary.
const HYDRAULIC_FORMULATION_CATEGORIES = new Set(['Hydraulic Fluid'])

// The formulation vocabulary that applies to a given category. Exposed so the
// UI/LLM can offer exactly the values valid for the item's category.
export function formulationLabelsForCategory(
  category?: string | null,
): string[] {
  return category && HYDRAULIC_FORMULATION_CATEGORIES.has(category)
    ? HYDRAULIC_FORMULATION_LABELS
    : FORMULATION_LABELS
}
export const KNOWN_BRAND_LABELS: string[] = BRAND_PATTERNS.map((p) => p.label)
// Package-size vocabulary (drum/pail/bulk/…), for inline package-size selects.
export const PACKAGE_LABELS: string[] = PACKAGE_PATTERNS.map((p) => p.label)

// The catalog attributes a site champion may correct on the Catalog Validation
// screen. Vendor code (sku) and description (name) identify the product and are
// read-only there. Defined here (not in the server action) so client and server
// share one list.
export type ValidationAttributeKey = Exclude<AttributeKey, 'performanceSpec'>

export const VALIDATION_ATTRIBUTE_KEYS: ValidationAttributeKey[] = [
  'supplier',
  'category',
  'application',
  'subcategory',
  'viscosity',
  'packageType',
]

// The controlled vocabulary a UI should offer for a given attribute, or null
// when the attribute is free-form (viscosity spans too many grades; supplier
// and brand are open-ended). `category` scopes the formulation vocabulary.
// Used by the catalog-validation inline editor to constrain corrections to
// exactly the labels the grouping/derivation logic recognizes.
export function vocabularyFor(
  key: AttributeKey,
  category?: string | null,
): string[] | null {
  switch (key) {
    case 'category':
      return CATEGORY_LABELS
    case 'application':
      return APPLICATION_LABELS
    case 'subcategory':
      return formulationLabelsForCategory(category)
    case 'packageType':
      return PACKAGE_LABELS
    case 'brand':
      return KNOWN_BRAND_LABELS
    case 'viscosity':
    case 'supplier':
    case 'performanceSpec':
      return null
  }
}

export function derivePackageType(name: string, packSize?: number): string | null {
  const upper = name.toUpperCase()
  for (const p of PACKAGE_PATTERNS) {
    if (p.test.test(upper)) return p.label
  }
  // Fall back to pack-size buckets when the name has no descriptor.
  if (packSize != null) {
    if (packSize <= 1.01) return 'Bulk'
    if (packSize < 8) return 'Case'
    if (packSize < 10) return 'Pail'
    if (packSize < 100) return 'Drum'
    return 'IBC'
  }
  return null
}

// Category spellings from vendor sheets / earlier extractions that mean the
// same thing as one of our CATEGORY_PATTERNS labels. Keys are lowercased with
// non-alphanumerics collapsed (see categoryKey).
const CATEGORY_ALIASES: Record<string, string> = {
  'antifreeze automotive coolants': 'Antifreeze & Coolant',
  'antifreeze automotive coolant': 'Antifreeze & Coolant',
  'antifreeze coolants': 'Antifreeze & Coolant',
  'antifreeze coolant': 'Antifreeze & Coolant',
  antifreeze: 'Antifreeze & Coolant',
  hydraulic: 'Hydraulic Fluid',
  hydraulics: 'Hydraulic Fluid',
  'hydraulic oil': 'Hydraulic Fluid',
  'hydraulic oils': 'Hydraulic Fluid',
  'hydraulic fluids': 'Hydraulic Fluid',
  'transmission fluids': 'Transmission Fluid',
  powertran: 'Transmission Fluid',
  atf: 'Transmission Fluid',
  'automatic transmission fluid': 'Transmission Fluid',
  'automatic transmission fluids': 'Transmission Fluid',
  'food grade': 'Food Grade Lubricant',
  'food grade lubricants': 'Food Grade Lubricant',
  compressor: 'Compressor Fluid',
  'compressor fluids': 'Compressor Fluid',
  'compressor oil': 'Compressor Fluid',
  }

type ImpliedAttributes = { application: string | null; subcategory: string | null }

// Vendor-sheet categories that are really an application or formulation of a
// broader category. Collapsing them keeps the detail as the lower hierarchy
// levels instead of losing it.
const IMPLYING_CATEGORY_ALIASES: Record<
  string,
  ImpliedAttributes & { category: string }
> = {}
for (const [prefix, subcategory] of [
  ['', null],
  ['syn blend ', 'Synthetic Blend'],
  ['synthetic ', 'Full Synthetic'],
] as const) {
  for (const [names, application] of [
    [['hdeo', 'hdeo transport'], 'Heavy Duty Diesel'],
    [['pcmo', 'pcmo consumer', 'passenger car motor oil'], 'Passenger Car'],
    [['ngeo'], 'Natural Gas Engine'],
    [['small engine 2t'], 'Small Engine 2-Stroke'],
    [['small engine 4t'], 'Small Engine 4-Stroke'],
    [['railroad'], 'Railroad'],
  ] as const) {
    for (const name of names) {
      IMPLYING_CATEGORY_ALIASES[prefix + name] = {
        category: 'Engine Oil',
        application,
        subcategory,
      }
    }
  }
}
for (const name of [
  'synthetic hydraulic',
  'synthetic hydraulic fluid',
  'synthetic hydraulic fluids',
  'synthetic hydraulic oil',
  'synthetic hydraulic oils',
]) {
  IMPLYING_CATEGORY_ALIASES[name] = {
    category: 'Hydraulic Fluid',
    application: null,
    subcategory: 'Full Synthetic',
  }
}
for (const name of [
  'aviation hydraulic',
  'aviation hydraulic fluid',
  'aviation hydraulic fluids',
  'aviation hydraulic oil',
  'aviation hydraulic oils',
]) {
  IMPLYING_CATEGORY_ALIASES[name] = {
    category: 'Aviation Oils',
    application: 'Hydraulic',
    subcategory: null,
  }
}
for (const [names, application] of [
  [['auto gear', 'auto gear oil', 'automotive gear', 'automotive gear oil'], 'Automotive'],
  [['industrial gear', 'industrial gear oil', 'industrial gear oils'], 'Industrial'],
] as const) {
  for (const name of names) {
    IMPLYING_CATEGORY_ALIASES[name] = {
      category: 'Gear Oil',
      application,
      subcategory: null,
    }
  }
}
for (const [names, application] of [
  [['auto grease', 'automotive grease', 'auto greases', 'automotive greases'], 'Automotive'],
  [['industrial grease', 'industrial greases'], 'Industrial'],
] as const) {
  for (const name of names) {
    IMPLYING_CATEGORY_ALIASES[name] = {
      category: 'Grease',
      application,
      subcategory: null,
    }
  }
}

function categoryKey(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

// Vendor categories like "Synthetic Auto Gear", "Syn Blend Open Gear Oil" or
// "Industrial Grease Syn" are a formulation of the master category, not a
// category of their own.
function splitFormulationWord(
  trimmed: string,
): { rest: string; subcategory: string } | null {
  const leading = /^(?:full\s+)?(?:synthetic|syn)(\s+blend)?[\s\-:,]+(.+)$/i.exec(
    trimmed,
  )
  const trailing = leading
    ? null
    : /^(.+?)[\s\-,(]+(?:synthetic|syn)(\s*blend)?\)?$/i.exec(trimmed)
  const blend = leading ? leading[1] : trailing?.[2]
  const rest = (leading ? leading[2] : trailing?.[1])?.trim()
  if (!rest || categoryKey(rest) === 'blend') return null
  return { rest, subcategory: blend ? 'Synthetic Blend' : 'Full Synthetic' }
}

/** Trim a category and map known alternate spellings to the canonical label. */
export function canonicalCategory(
  value: string | null | undefined,
): string | null {
  const trimmed = value?.trim()
  if (!trimmed) return null
  const key = categoryKey(trimmed)
  const implied = IMPLYING_CATEGORY_ALIASES[key]
  if (implied) return implied.category
  if (CATEGORY_ALIASES[key]) return CATEGORY_ALIASES[key]
  const split = splitFormulationWord(trimmed)
  return split ? canonicalCategory(split.rest) : trimmed
}

/** Application / formulation implied by a vendor category name, if any. */
export function categoryImpliedAttributes(
  value: string | null | undefined,
): ImpliedAttributes | null {
  const trimmed = value?.trim()
  if (!trimmed) return null
  const key = categoryKey(trimmed)
  const implied = IMPLYING_CATEGORY_ALIASES[key]
  if (implied) {
    return { application: implied.application, subcategory: implied.subcategory }
  }
  if (CATEGORY_ALIASES[key]) return null
  const split = splitFormulationWord(trimmed)
  if (!split) return null
  return {
    application: categoryImpliedAttributes(split.rest)?.application ?? null,
    subcategory: split.subcategory,
  }
}

const APPLICATION_ALIASES: Record<string, string> = {
  'natural gas': 'Natural Gas Engine',
  'natural gas engine oil': 'Natural Gas Engine',
  ngeo: 'Natural Gas Engine',
  'railroad engine oil': 'Railroad',
}

/** Trim an application and map known alternate spellings to the canonical label. */
export function canonicalApplication(
  value: string | null | undefined,
): string | null {
  const trimmed = value?.trim()
  if (!trimmed) return null
  return APPLICATION_ALIASES[categoryKey(trimmed)] ?? trimmed
}

export function deriveCategory(name: string): string | null {
  const upper = name.toUpperCase()
  for (const c of CATEGORY_PATTERNS) {
    if (c.test.test(upper)) return c.label
  }
  return null
}

// The category label used for NSF H1 food-grade lubricants.
export const FOOD_GRADE_CATEGORY = 'Food Grade Lubricant'

// Food-grade (NSF H1) lubricants are a distinct commercial segment: they are
// certified for incidental food contact and priced accordingly, so they must
// never be pooled with — or price-compared against — standard industrial
// product, even when the base type and viscosity grade line up. A food-grade
// "Purity FG AW Hydraulic 46" is NOT interchangeable with a standard AW
// hydraulic ISO 46. We trust the stored category when present (it is the
// classifier's authoritative output) and fall back to the name so the check
// also works before a record has been classified.
export function isFoodGrade(input: {
  category?: string | null
  name?: string | null
}): boolean {
  if (input.category != null && input.category !== '') {
    return input.category === FOOD_GRADE_CATEGORY
  }
  if (input.name) return deriveCategory(input.name) === FOOD_GRADE_CATEGORY
  return false
}

// Two lubricants may only be matched/compared when they sit on the same side of
// the food-grade divide: either both food-grade or both standard.
export function sameFoodGradeSegment(
  a: { category?: string | null; name?: string | null },
  b: { category?: string | null; name?: string | null },
): boolean {
  return isFoodGrade(a) === isFoodGrade(b)
}

// A number in a grease name (e.g. "MULTIPLEX 220", "FM 100 GRS #2") is the
// base-oil viscosity, not the product's grade, so greases are never filled.
const GREASE_NAME = /\b(GREASE|GRS|NLGI|MULTIPLEX|MOLY)\b/i

export const COOLANT_CATEGORY = 'Antifreeze & Coolant'

// Coolants have no viscosity grade or base-oil formulation; numbers in their
// names are concentrations ("100% AF") or part numbers ("PA 460").
export function isCoolant(name: string, category?: string | null): boolean {
  if (category) return category === COOLANT_CATEGORY
  return deriveCategory(name) === COOLANT_CATEGORY
}

export function deriveViscosity(name: string, category?: string | null): string | null {
  if (category === 'Grease' || GREASE_NAME.test(name)) return null
  if (isCoolant(name, category)) return null
  return viscosityFromName(name)
}

// Product categories that are inherently industrial-plant lubricants. When a
// name carries no more-specific application signal, membership in one of these
// categories is itself the application/duty.
const INDUSTRIAL_CATEGORIES = new Set([
  'Hydraulic Fluid',
  'Gear Oil',
  'Compressor Fluid',
  'Turbine Oil',
  'Circulating / R&O Oil',
  'Heat Transfer Fluid',
  'Rock Drill Oil',
  'Metalworking Fluid',
  'Grease',
  'Chain & Bar Oil',
])

// Application / duty (stored in the `application` column). Returns a value from
// a controlled set (Aviation, Heavy Duty Diesel, Industrial, ...) or null when
// nothing indicates an end use. Checks explicit name signals first, then falls
// back to the category for inherently-industrial product classes. This
// deliberately does NOT fall back to the brand/product-line name.
export function deriveApplication(
  name: string,
  category?: string | null,
): string | null {
  const upper = name.toUpperCase()
  for (const a of APPLICATION_PATTERNS) {
    if (a.test.test(upper)) return a.label
  }
  if (category && INDUSTRIAL_CATEGORIES.has(category)) return 'Industrial'
  return null
}

// Formulation (stored in the `subcategory` column). The vocabulary depends on
// the item's category: hydraulic fluids resolve to their additive-chemistry
// values (AW / MV-HVI / Zinc-Free / Zinc-Free HVI / R&O / Full Synthetic),
// everything else to base-oil values (Full Synthetic / Synthetic Blend /
// Conventional). Returns null when the name gives no formulation signal.
export function deriveSubcategory(
  name: string,
  category?: string | null,
): string | null {
  if (isCoolant(name, category)) return null
  const upper = name.toUpperCase()
  const patterns =
    category && HYDRAULIC_FORMULATION_CATEGORIES.has(category)
      ? HYDRAULIC_FORMULATION_PATTERNS
      : FORMULATION_PATTERNS
  for (const f of patterns) {
    if (f.test.test(upper)) return f.label
  }
  return null
}

// Manufacturer / product-line brand. Returns a known brand or null.
export function deriveBrand(name: string): string | null {
  const upper = name.toUpperCase()
  for (const b of BRAND_PATTERNS) {
    if (b.test.test(upper)) return b.label
  }
  return null
}

// Derive all name-based attributes for an item at once.
export function deriveAttributes(
  name: string,
  packSize?: number,
): {
  brand: string | null
  category: string | null
  application: string | null
  subcategory: string | null
  viscosity: string | null
  packageType: string | null
} {
  const category = deriveCategory(name)
  return {
    brand: deriveBrand(name),
    category,
    application: deriveApplication(name, category),
    subcategory: deriveSubcategory(name, category),
    viscosity: deriveViscosity(name, category),
    packageType: derivePackageType(name, packSize),
  }
}
