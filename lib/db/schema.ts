import {
  pgTable,
  text,
  timestamp,
  boolean,
  serial,
  integer,
  numeric,
  date,
  jsonb,
  uniqueIndex,
} from 'drizzle-orm/pg-core'
import type { UnitShare } from '@/lib/unit-breakdown'

// --- Better Auth required tables -------------------------------------------
// Column names are camelCase to match Better Auth's defaults. Do not rename.

export const user = pgTable('user', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: boolean('emailVerified').notNull().default(false),
  image: text('image'),
  // App role for the shared workspace: 'viewer' | 'uploader' | 'admin'.
  // New signups default to 'viewer'; the very first user is promoted to admin.
  role: text('role').notNull().default('viewer'),
  createdAt: timestamp('createdAt').notNull().defaultNow(),
  updatedAt: timestamp('updatedAt').notNull().defaultNow(),
})

export const session = pgTable('session', {
  id: text('id').primaryKey(),
  expiresAt: timestamp('expiresAt').notNull(),
  token: text('token').notNull().unique(),
  createdAt: timestamp('createdAt').notNull().defaultNow(),
  updatedAt: timestamp('updatedAt').notNull().defaultNow(),
  ipAddress: text('ipAddress'),
  userAgent: text('userAgent'),
  userId: text('userId')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
})

export const account = pgTable('account', {
  id: text('id').primaryKey(),
  accountId: text('accountId').notNull(),
  providerId: text('providerId').notNull(),
  userId: text('userId')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  accessToken: text('accessToken'),
  refreshToken: text('refreshToken'),
  idToken: text('idToken'),
  accessTokenExpiresAt: timestamp('accessTokenExpiresAt'),
  refreshTokenExpiresAt: timestamp('refreshTokenExpiresAt'),
  scope: text('scope'),
  password: text('password'),
  createdAt: timestamp('createdAt').notNull().defaultNow(),
  updatedAt: timestamp('updatedAt').notNull().defaultNow(),
})

export const verification = pgTable('verification', {
  id: text('id').primaryKey(),
  identifier: text('identifier').notNull(),
  value: text('value').notNull(),
  expiresAt: timestamp('expiresAt').notNull(),
  createdAt: timestamp('createdAt').defaultNow(),
  updatedAt: timestamp('updatedAt').defaultNow(),
})

// Admin-issued invitations. Access is invite-only: public sign-up is disabled,
// and an account can only be created by accepting a valid invite. Only a hash
// of the token is stored — the raw token exists solely in the link handed to
// the admin, so a database leak can't be used to accept invites.
// Single-row table holding the Snowflake key-pair connection. The private key
// is stored AES-256-GCM sealed (see lib/secret-box.ts) and never sent to the
// client; only its public-key fingerprint is displayed.
export const snowflakeConnection = pgTable('snowflake_connection', {
  id: integer('id').primaryKey().default(1),
  account: text('account').notNull(),
  username: text('username').notNull(),
  role: text('role'),
  warehouse: text('warehouse'),
  database: text('database'),
  schema: text('schema'),
  privateKeySealed: text('private_key_sealed').notNull(),
  publicKeyFingerprint: text('public_key_fingerprint').notNull(),
  publicKeyPem: text('public_key_pem').notNull(),
  updatedBy: text('updated_by'),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
  lastTestedAt: timestamp('last_tested_at'),
  lastTestOk: boolean('last_test_ok'),
  lastTestMessage: text('last_test_message'),
  // --- Purchasing source mapping -------------------------------------------
  // The view/table purchase lines are read from, and which of its columns map
  // to the fields a volume row needs. Column names are stored exactly as
  // Snowflake reports them and are re-validated against the live column list
  // before every query.
  sourceTable: text('source_table'),
  columnMap: jsonb('column_map').$type<Record<string, string>>(),
  // Rollup rules per level (region / business unit / warehouse value) ->
  // app location id or 'exclude'. The most specific level wins; warehouses
  // with no rule at any level are left out of pulls.
  // Platform groups (name -> business units) sit between region and business
  // unit. Warehouse rules are keyed by normalized business unit + name.
  siteRollup: jsonb('site_rollup').$type<
    Record<'region' | 'group' | 'businessUnit' | 'site', Record<string, number | 'exclude'>> & {
      groups?: Record<string, string[]>
    }
  >(),
  // Normalized product categories left out of pulls (e.g. fuel), and
  // normalized Snowflake vendor name -> app vendor id for part-number matching.
  pullOptions: jsonb('pull_options').$type<{
    excludedCategories?: string[]
    vendorMap?: Record<string, number>
    // GOLD.HUTCHENS purchase orders, all sent to one location when enabled.
    hutchens?: { enabled?: boolean; locationId?: number | null }
  }>(),
  lookbackMonths: integer('lookback_months').notNull().default(12),
  lastPulledAt: timestamp('last_pulled_at'),
  // Scheduled pull: 'off' | 'daily' | 'weekly' | 'monthly'. Weekday is 0=Sun.
  autoPullFrequency: text('auto_pull_frequency').notNull().default('off'),
  autoPullWeekday: integer('auto_pull_weekday').notNull().default(1),
  autoPullMonthDay: integer('auto_pull_month_day').notNull().default(1),
  // Admin whose catalog and crosswalk scheduled pulls run against.
  autoPullUserId: text('auto_pull_user_id'),
  autoPullStartedAt: timestamp('auto_pull_started_at'),
  lastAutoPullAt: timestamp('last_auto_pull_at'),
  lastAutoPullOk: boolean('last_auto_pull_ok'),
  lastAutoPullMessage: text('last_auto_pull_message'),
  })

export const invitations = pgTable('invitations', {
  id: text('id').primaryKey(),
  // The email the invite is locked to (lowercased). The recipient must
  // register with this exact address.
  email: text('email').notNull(),
  // Role granted on acceptance: 'viewer' | 'champion' | 'uploader' | 'admin'.
  role: text('role').notNull().default('viewer'),
  // For a 'champion' invite, the single location the new account is the site
  // champion for. Assigned to user_locations automatically on acceptance so a
  // champion is scoped to their site the moment they first sign in. Null for
  // non-champion invites.
  locationId: integer('locationId'),
  // SHA-256 hex of the raw token. Never store the raw token.
  tokenHash: text('tokenHash').notNull(),
  // 'pending' | 'accepted' | 'revoked'. Expiry is derived from expiresAt.
  status: text('status').notNull().default('pending'),
  invitedByUserId: text('invitedByUserId'),
  invitedByName: text('invitedByName'),
  expiresAt: timestamp('expiresAt').notNull(),
  acceptedAt: timestamp('acceptedAt'),
  acceptedByUserId: text('acceptedByUserId'),
  createdAt: timestamp('createdAt').notNull().defaultNow(),
})

// --- App tables ------------------------------------------------------------
// Per-user scoping via `userId`; no FKs on app tables by design.

export const locations = pgTable('locations', {
  id: serial('id').primaryKey(),
  userId: text('userId').notNull(),
  name: text('name').notNull(),
  region: text('region'),
  // Inbound freight estimates per US gallon, applied to FOB offers for this
  // location that arrive with no freight. Bulk = bulk / single-unit deliveries;
  // packaged = every container family (cases, pails, drums, totes, ...).
  bulkFreightPerGal: numeric('bulkFreightPerGal', { precision: 10, scale: 4 }),
  packagedFreightPerGal: numeric('packagedFreightPerGal', { precision: 10, scale: 4 }),
  createdAt: timestamp('createdAt').notNull().defaultNow(),
})

export const vendors = pgTable('vendors', {
  id: serial('id').primaryKey(),
  userId: text('userId').notNull(),
  name: text('name').notNull(),
  contactEmail: text('contactEmail'),
  notes: text('notes'),
  createdAt: timestamp('createdAt').notNull().defaultNow(),
})

// Vendor-specific inbound freight per US gallon. locationId null = the vendor's
// rate for every location. Precedence: vendor+location > vendor (all) >
// location default; each family (bulk / packaged) falls back independently.
export const vendorFreightRates = pgTable('vendor_freight_rates', {
  id: serial('id').primaryKey(),
  userId: text('userId').notNull(),
  vendorId: integer('vendorId').notNull(),
  locationId: integer('locationId'),
  bulkFreightPerGal: numeric('bulkFreightPerGal', { precision: 10, scale: 4 }),
  packagedFreightPerGal: numeric('packagedFreightPerGal', { precision: 10, scale: 4 }),
  createdAt: timestamp('createdAt').notNull().defaultNow(),
})

// A buying opportunity a team investigated and either acted on (switched the
// purchase at a location to a better offer) or declined. Baseline, target, and
// volume are snapshotted at decision time so anticipated savings stay fixed;
// realized savings and leakage are recomputed from live purchase volumes.
export const opportunityDecisions = pgTable('opportunity_decisions', {
  id: serial('id').primaryKey(),
  // 'acted' | 'declined'
  status: text('status').notNull(),
  // 'switch' = move to another offer; 'renegotiation' = same product and
  // supplier at a negotiated price (no vendor offer, toPriceId null)
  kind: text('kind').notNull().default('switch'),
  // what was being bought
  fromProductId: integer('fromProductId').notNull(),
  fromProductName: text('fromProductName').notNull(),
  locationId: integer('locationId'),
  locationName: text('locationName'),
  // the offer chosen (acted) or considered (declined)
  toPriceId: integer('toPriceId'),
  toProductId: integer('toProductId').notNull(),
  toProductName: text('toProductName').notNull(),
  toVendorId: integer('toVendorId'),
  toVendorName: text('toVendorName'),
  baseUnit: text('baseUnit'),
  baselineUnitCost: numeric('baselineUnitCost', { precision: 12, scale: 4 }),
  targetUnitCost: numeric('targetUnitCost', { precision: 12, scale: 4 }).notNull(),
  annualVolume: numeric('annualVolume', { precision: 14, scale: 2 }).notNull(),
  anticipatedAnnualSavings: numeric('anticipatedAnnualSavings', { precision: 14, scale: 2 }),
  decidedOn: date('decidedOn').notNull(),
  // when purchases were expected to move to the new offer (acted only)
  effectiveOn: date('effectiveOn'),
  decisionMakers: text('decisionMakers').notNull(),
  reason: text('reason'),
  notes: text('notes'),
  createdByUserId: text('createdByUserId').notNull(),
  createdByName: text('createdByName'),
  createdAt: timestamp('createdAt').notNull().defaultNow(),
  updatedAt: timestamp('updatedAt').notNull().defaultNow(),
})

export const canonicalItems = pgTable('canonical_items', {
  id: serial('id').primaryKey(),
  userId: text('userId').notNull(),
  name: text('name').notNull(),
  category: text('category'),
  // Hierarchy attributes, mirroring products (minus supplier/packageType, which
  // don't apply to a canonical item that spans vendors and pack sizes). Derived
  // from the name and editable by reviewers. `application` is the end-use/duty
  // (Heavy Duty Diesel, Industrial, ...) and `subcategory` is the formulation /
  // base oil (Full Synthetic, Synthetic Blend, Conventional).
  application: text('application'),
  subcategory: text('subcategory'),
  viscosity: text('viscosity'),
  attributesEdited: boolean('attributesEdited').notNull().default(false),
  unit: text('unit'),
  // The base unit used to normalize prices across pack sizes for this item
  // (e.g. 'each', 'litre', 'kg'). Offers are compared per base unit.
  baseUnit: text('baseUnit'),
  createdAt: timestamp('createdAt').notNull().defaultNow(),
})

// Annualized purchase volume for an item at a location, expressed in the item's
// BASE UNIT (e.g. gallons/year). This is what turns a per-unit price advantage
// into a real, rankable dollar opportunity: savings/unit * annualVolume.
// Volume is keyed to a canonical item when the item is matched (so it follows
// the product across vendors) or to a standalone product otherwise. `source`
// records provenance ('manual' hand-entered; 'import' from a spreadsheet
// upload; 'snowflake' once a purchasing-system sync is wired up) so imported
// volumes can be refreshed without clobbering hand-entered ones.
export const purchaseVolumes = pgTable('purchase_volumes', {
  id: serial('id').primaryKey(),
  userId: text('userId').notNull(),
  canonicalItemId: integer('canonicalItemId'),
  productId: integer('productId'),
  locationId: integer('locationId'),
  // annual volume in base units (e.g. USG/year)
  annualVolume: numeric('annualVolume', { precision: 14, scale: 2 }).notNull(),
  baseUnit: text('baseUnit'),
  // The historical average unit cost actually paid, expressed PER BASE UNIT and
  // in the same base unit as annualVolume (e.g. $/gallon). Null when unknown.
  // When present, the comparison engine uses it as the savings baseline
  // (baselineUnitCost - best available price) instead of the vendor-to-vendor
  // price-sheet spread, so savings reflect what you pay today vs. the best quote.
  baselineUnitCost: numeric('baselineUnitCost', { precision: 12, scale: 4 }),
  // Unit cost (per base unit) and invoice date of the most recent costed
  // purchase. Only line-level sources (Snowflake) can supply these.
  lastUnitCost: numeric('lastUnitCost', { precision: 12, scale: 4 }),
  lastPurchaseDate: date('lastPurchaseDate'),
  // human label for the period the volume covers, e.g. 'TTM' or '2025'
  period: text('period'),
  // 'manual' | 'import' | 'snowflake'
  source: text('source').notNull().default('manual'),
  // Snowflake only: how this regional volume splits across business units.
  unitBreakdown: jsonb('unitBreakdown').$type<UnitShare[]>(),
  // --- Catalog validation sign-off ------------------------------------------
  // A site champion reviews each purchase record for their location and signs
  // off that its resolved product's catalog attributes are correct. Sign-off is
  // per purchase record (so it's scoped to a location) but the attributes it
  // confirms live on the shared product; editing those attributes clears the
  // sign-off on every record pointing at that product so each site re-confirms.
  validatedAt: timestamp('validatedAt'),
  validatedByUserId: text('validatedByUserId'),
  validatedByName: text('validatedByName'),
  createdAt: timestamp('createdAt').notNull().defaultNow(),
})

// --- Catalog validation: site-champion assignments -------------------------
// Which locations a user is the "site champion" for. A champion may review,
// correct, and sign off catalog data for their assigned location(s) only.
// Admins implicitly have access to every location and don't need rows here.
// (id, userId) plus a unique (userId, locationId) guard prevent duplicates.
export const userLocations = pgTable('user_locations', {
  id: serial('id').primaryKey(),
  userId: text('userId').notNull(),
  locationId: integer('locationId').notNull(),
  // snapshot of who granted the assignment, for display/audit
  assignedByUserId: text('assignedByUserId'),
  assignedByName: text('assignedByName'),
  createdAt: timestamp('createdAt').notNull().defaultNow(),
})

// Captures why a user rejected a suggested match. Persisted independently of
// the product row so the feedback survives re-matching, and so the AI pass can
// learn from past rejections instead of re-proposing the same wrong pairings.
// NOTE: uses its own table (not `match_feedback`, which is a separate, broader
// feedback/support system) to avoid a schema collision on the shared database.
export const matchRejectionFeedback = pgTable('match_rejection_feedback', {
  id: serial('id').primaryKey(),
  userId: text('userId').notNull(),
  productId: integer('productId').notNull(),
  productName: text('productName').notNull(),
  // The canonical item that was wrongly suggested (null if it was unmatched).
  canonicalItemId: integer('canonicalItemId'),
  canonicalItemName: text('canonicalItemName'),
  note: text('note').notNull(),
  createdAt: timestamp('createdAt').notNull().defaultNow(),
})

// A request, raised by any signed-in user from the compare page, to remove a
// product from its confirmed match. It is queued for an admin to approve (which
// unlinks the product and all its pack sizes from the canonical item, exactly
// like a Match Verification reject) or deny. The reason is captured up front so
// admins have context and so approval can feed it into the rejection feedback.
export const matchRemovalRequests = pgTable('match_removal_requests', {
  id: serial('id').primaryKey(),
  // who asked for the removal (snapshot of name for display stability)
  requestedByUserId: text('requestedByUserId').notNull(),
  requestedByName: text('requestedByName'),
  productId: integer('productId').notNull(),
  productName: text('productName').notNull(),
  // the canonical item the product is currently matched to, if any
  canonicalItemId: integer('canonicalItemId'),
  canonicalItemName: text('canonicalItemName'),
  reason: text('reason').notNull(),
  // 'pending' | 'approved' | 'denied'
  status: text('status').notNull().default('pending'),
  resolvedByUserId: text('resolvedByUserId'),
  resolvedByName: text('resolvedByName'),
  resolvedAt: timestamp('resolvedAt'),
  createdAt: timestamp('createdAt').notNull().defaultNow(),
})

export const products = pgTable('products', {
  id: serial('id').primaryKey(),
  userId: text('userId').notNull(),
  name: text('name').notNull(),
  category: text('category'),
  // --- Hierarchy attributes (for the roll-up / expand grouping views) -------
  // These are derived from the product name + pack size by a batch script and
  // then editable by reviewers. The grouping UI nests products by an ordered,
  // user-chosen subset of: supplier > brand > category > application >
  // subcategory > viscosity > packageType. `supplier` mirrors the product's
  // single vendor (each product has exactly one) so it can be grouped without a
  // join. `brand` is the manufacturer/product-line brand parsed from the name
  // (e.g. Phillips 66, Petro-Canada). `application` is the end-use / duty (e.g.
  // Heavy Duty Diesel, Industrial). `subcategory` is the formulation / base oil
  // (Full Synthetic, Synthetic Blend, Conventional). `attributesEdited` guards a
  // value a human corrected so the derivation script won't overwrite it.
  brand: text('brand'),
  application: text('application'),
  subcategory: text('subcategory'),
  viscosity: text('viscosity'),
  packageType: text('packageType'),
  // Normalized performance spec set parsed from the name (e.g. "CK-4 / SN",
  // "GL-5", "AW"). Null when the name states no recognizable spec.
  performanceSpec: text('performanceSpec'),
  supplier: text('supplier'),
  attributesEdited: boolean('attributesEdited').notNull().default(false),
  // Attribute keys a reviewer marked "not applicable" for this item (e.g. no
  // viscosity on a grease or DEF). The attribute itself stays null; this list
  // only stops Catalog Validation flagging the blank as a gap.
  naAttributes: text('naAttributes').array().notNull().default([]),
  // Customer (purchasing-system) part number, e.g. Snowflake PART_NUMBER.
  sku: text('sku'),
  // The vendor's own item code (price-sheet SKU, Snowflake VENDOR_PART_NUMBER,
  // Hutchens SUPPLIER_PRODUCT_ID). Price sheets match on this first; it often
  // equals sku but not always (e.g. most Phillips66 items differ).
  vendorPartNumber: text('vendorPartNumber'),
  unit: text('unit'),
  // Fuzzy-matching to a canonical item. matchStatus is one of:
  // 'unmatched' | 'suggested' | 'confirmed' | 'rejected' | 'excluded'.
  // 'excluded' = a reviewer rule marked the product irrelevant (e.g. OEM-
  // specific); it is removed from price comparison and skipped by match passes.
  canonicalItemId: integer('canonicalItemId'),
  matchStatus: text('matchStatus').notNull().default('unmatched'),
  matchScore: numeric('matchScore', { precision: 5, scale: 4 }),
  // How the current suggestion was produced: 'fuzzy' | 'ai' | 'manual'.
  matchMethod: text('matchMethod'),
  // Short human-readable explanation for an AI-suggested match.
  matchReason: text('matchReason'),
  // Number of base units contained in one selling unit (e.g. a box of 100 =>
  // 100; a 5 L jug => 5). Used to normalize price per base unit.
  packSize: numeric('packSize', { precision: 12, scale: 4 })
    .notNull()
    .default('1'),
  // The base unit of measure for packSize (e.g. 'each', 'litre', 'kg').
  baseUnit: text('baseUnit'),
  createdAt: timestamp('createdAt').notNull().defaultNow(),
})

// --- AI catalog-attribute suggestions --------------------------------------
// The AI Catalog Validation pass proposes values for a product's MISSING
// attributes (category, application, subcategory, viscosity, packageType,
// supplier). Proposals are staged here as PENDING and never written to the
// product until a champion accepts one, so nothing is auto-applied. Attributes
// live on the shared product, so a suggestion is keyed by product+attribute
// (one pending suggestion per pair) and shows wherever that product appears.
// A row exists only while pending: accepting applies the value to the product
// and deletes the row; dismissing (or a manual edit of that cell) deletes it.
export const attributeSuggestions = pgTable('attribute_suggestions', {
  id: serial('id').primaryKey(),
  userId: text('userId').notNull(),
  productId: integer('productId').notNull(),
  // One of the validation attribute keys.
  attribute: text('attribute').notNull(),
  // The AI-proposed value (already validated against the controlled vocabulary
  // for select attributes; free text for viscosity/supplier).
  value: text('value').notNull(),
  // Model confidence 0..1 and a short human-readable justification.
  confidence: numeric('confidence', { precision: 3, scale: 2 }),
  rationale: text('rationale'),
  model: text('model'),
  createdAt: timestamp('createdAt').notNull().defaultNow(),
})

export const vendorPrices = pgTable('vendor_prices', {
  id: serial('id').primaryKey(),
  userId: text('userId').notNull(),
  productId: integer('productId').notNull(),
  vendorId: integer('vendorId').notNull(),
  locationId: integer('locationId'),
  unitPrice: numeric('unitPrice', { precision: 12, scale: 2 }).notNull(),
  // What unitPrice is quoted per:
  //  'pack' -> price is per SELLING UNIT (a drum/case/jug); normalize to a
  //            per-base-unit cost by dividing by packSize.
  //  'base' -> price is ALREADY per BASE UNIT (e.g. $/gallon); it must NOT be
  //            divided by packSize again.
  priceBasis: text('priceBasis').notNull().default('pack'),
  // Inbound freight expressed PER SELLING UNIT (same basis as a 'pack' price).
  // Per-order/per-shipment freight is converted to per-unit at import or entry.
  shippingCost: numeric('shippingCost', { precision: 12, scale: 2 })
    .notNull()
    .default('0'),
  // True when shippingCost is a user-supplied estimate rather than a quoted
  // figure (used to rationalize FOB offers that arrive without freight).
  freightEstimated: boolean('freightEstimated').notNull().default(false),
  // Freight basis for this quote:
  //  'fob'       -> unitPrice is FOB origin; buyer adds shippingCost per unit
  //  'delivered' -> unitPrice is the all-in delivered price; freight included
  //  'both'      -> vendor offers FOB (unitPrice + shippingCost) AND a
  //                 delivered alternative stored in deliveredPrice
  freightTerms: text('freightTerms').notNull().default('fob'),
  deliveredPrice: numeric('deliveredPrice', { precision: 12, scale: 2 }),
  minOrderQty: integer('minOrderQty').notNull().default(1),
  currency: text('currency').notNull().default('USD'),
  // The date this pricing is effective (chosen by the uploader). Falls back to
  // createdAt for rows entered before file imports existed.
  effectiveDate: date('effectiveDate'),
  // Provenance: the file import this price came from, if any.
  importId: integer('importId'),
  // Set when the same vendor later quotes the same product with a newer
  // effective date, at this location or network-wide. Replaced quotes are
  // kept for history but excluded from comparisons. Recomputed by
  // refreshSupersededPrices(), so deleting the newer quote restores this one.
  supersededAt: timestamp('supersededAt'),
  supersededByPriceId: integer('supersededByPriceId'),
  createdAt: timestamp('createdAt').notNull().defaultNow(),
})

// --- File imports ----------------------------------------------------------
// Each upload (XLS or PDF) from a location is staged here, AI-parsed into
// import_rows for review, then committed into vendor_prices.

export const imports = pgTable('imports', {
  id: serial('id').primaryKey(),
  userId: text('userId').notNull(),
  locationId: integer('locationId'),
  // Every location the price list applies to (uniform vendor pricing). When
  // set, commit writes one price per location; null/empty falls back to
  // `locationId`, and no location at all means network-wide.
  locationIds: jsonb('locationIds').$type<number[]>(),
  fileName: text('fileName').notNull(),
  blobPathname: text('blobPathname').notNull(),
  // 'xls' | 'pdf'
  fileType: text('fileType').notNull(),
  // The date the pricing is effective, chosen by the uploader.
  effectiveDate: date('effectiveDate').notNull(),
  // 'pending' | 'committed' | 'discarded'
  status: text('status').notNull().default('pending'),
  rowCount: integer('rowCount').notNull().default(0),
  note: text('note'),
  createdAt: timestamp('createdAt').notNull().defaultNow(),
  committedAt: timestamp('committedAt'),
})

// Staging rows parsed from an import, edited/approved before commit.
export const importRows = pgTable('import_rows', {
  id: serial('id').primaryKey(),
  userId: text('userId').notNull(),
  importId: integer('importId').notNull(),
  productName: text('productName').notNull(),
  vendorName: text('vendorName'),
  sku: text('sku'),
  unit: text('unit'),
  category: text('category'),
  unitPrice: numeric('unitPrice', { precision: 12, scale: 2 }),
  // What unitPrice is quoted per: 'pack' (per selling unit, divide by packSize)
  // or 'base' (already per base unit, e.g. $/gallon — do not divide again).
  priceBasis: text('priceBasis').notNull().default('pack'),
  // Inbound freight per selling unit (converted from per-order at extraction).
  shippingCost: numeric('shippingCost', { precision: 12, scale: 2 })
    .notNull()
    .default('0'),
  // True when shippingCost is an estimate rather than a quoted figure.
  freightEstimated: boolean('freightEstimated').notNull().default(false),
  freightTerms: text('freightTerms').notNull().default('fob'),
  deliveredPrice: numeric('deliveredPrice', { precision: 12, scale: 2 }),
  minOrderQty: integer('minOrderQty').notNull().default(1),
  currency: text('currency').notNull().default('USD'),
  // Inferred number of base units per selling unit, editable in review.
  packSize: numeric('packSize', { precision: 12, scale: 4 })
    .notNull()
    .default('1'),
  // Inferred base unit of measure (e.g. 'each', 'litre').
  baseUnit: text('baseUnit'),
  include: boolean('include').notNull().default(true),
  createdAt: timestamp('createdAt').notNull().defaultNow(),
})

// --- Volume imports --------------------------------------------------------
// A spreadsheet of actual purchasing history uploaded for ONE location. It is
// AI-parsed into volume_import_rows for review (each row matched to a product
// or canonical item), then committed into purchase_volumes as source='import'.
// Unlike price imports, a volume upload is always tied to a single location the
// uploader picks, and every row carries the quantity purchased plus the average
// unit cost actually paid (the savings baseline).
export const volumeImports = pgTable('volume_imports', {
  id: serial('id').primaryKey(),
  userId: text('userId').notNull(),
  // The location all rows in this upload belong to (required for volume data).
  locationId: integer('locationId').notNull(),
  fileName: text('fileName').notNull(),
  blobPathname: text('blobPathname').notNull(),
  // 'xls' | 'pdf' | 'snowflake' (a Snowflake pull; blobPathname is empty
  // because there is no uploaded file)
  fileType: text('fileType').notNull(),
  // Default period label applied to rows that don't specify their own, e.g.
  // 'TTM' or '2025'. Editable per row in review since periods can be mixed.
  defaultPeriod: text('defaultPeriod'),
  // 'pending' | 'committed' | 'discarded'
  status: text('status').notNull().default('pending'),
  rowCount: integer('rowCount').notNull().default(0),
  note: text('note'),
  createdAt: timestamp('createdAt').notNull().defaultNow(),
  committedAt: timestamp('committedAt'),
})

// Staging rows parsed from a volume upload, matched/edited before commit. Each
// row resolves to either a canonical item (preferred, so volume follows the
// product across vendors) or a standalone product. matchStatus is one of
// 'suggested' | 'confirmed' | 'unmatched'; unmatched/unconfirmed rows are
// skipped at commit until a reviewer picks the right item.
export const volumeImportRows = pgTable('volume_import_rows', {
  id: serial('id').primaryKey(),
  userId: text('userId').notNull(),
  volumeImportId: integer('volumeImportId').notNull(),
  // The item name exactly as printed in the uploaded sheet.
  itemName: text('itemName').notNull(),
  sku: text('sku'),
  // The vendor's own code for the item when the source has one; copied onto
  // products.vendorPartNumber when the import is applied.
  vendorPartNumber: text('vendorPartNumber'),
  // Vendor as the source system names it (Snowflake VENDOR_ID). Together with
  // sku it keys item_crosswalk, so a reviewer's match is reused next pull.
  sourceVendor: text('sourceVendor'),
  // Annual quantity in base units (e.g. gallons/year).
  annualVolume: numeric('annualVolume', { precision: 14, scale: 2 }),
  baseUnit: text('baseUnit'),
  // Average unit cost paid, per base unit (e.g. $/gallon). Null if not present.
  baselineUnitCost: numeric('baselineUnitCost', { precision: 12, scale: 4 }),
  lastUnitCost: numeric('lastUnitCost', { precision: 12, scale: 4 }),
  lastPurchaseDate: date('lastPurchaseDate'),
  // Period this row's volume covers; falls back to the import's defaultPeriod.
  period: text('period'),
  unitBreakdown: jsonb('unitBreakdown').$type<UnitShare[]>(),
  // Resolved match target. Exactly one of these is set once confirmed.
  canonicalItemId: integer('canonicalItemId'),
  productId: integer('productId'),
  // Display name of the currently-matched item, for the review table.
  matchName: text('matchName'),
  // 'suggested' | 'confirmed' | 'unmatched'
  matchStatus: text('matchStatus').notNull().default('unmatched'),
  matchScore: numeric('matchScore', { precision: 5, scale: 4 }),
  include: boolean('include').notNull().default(true),
  createdAt: timestamp('createdAt').notNull().defaultNow(),
})

// Reviewer-confirmed mapping from a purchasing system's (vendor, part number)
// to a catalog product. Purchasing codes often differ from price-sheet SKUs
// (e.g. LW's mnemonics vs P66 material numbers), so once a person links one,
// every later pull matches it automatically. Keys are stored normalized.
export const itemCrosswalk = pgTable(
  'item_crosswalk',
  {
    id: serial('id').primaryKey(),
    userId: text('userId').notNull(),
    vendorKey: text('vendorKey').notNull(),
    codeKey: text('codeKey').notNull(),
    productId: integer('productId').notNull(),
    vendorLabel: text('vendorLabel'),
    code: text('code'),
    createdBy: text('createdBy'),
    updatedAt: timestamp('updatedAt').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('item_crosswalk_key').on(t.userId, t.vendorKey, t.codeKey)],
)
