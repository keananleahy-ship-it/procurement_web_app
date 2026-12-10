import { db } from '@/lib/db'
import { sql } from 'drizzle-orm'

// A quote is replaced by the same vendor's newest later quote for the same
// product that applies to it: the same location, or network-wide (no
// location). A regional quote never replaces a network-wide one. Same-date
// quotes don't replace each other. Rows without an effective date fall back to
// their creation date, matching how every view dates them.
const NEWEST_REPLACEMENT = sql`
  with eff as (
    select id, "vendorId" v, "productId" p, "locationId" l,
           coalesce("effectiveDate", "createdAt"::date) d
    from vendor_prices
  )
  select distinct on (a.id) a.id, b.id as by_id
  from eff a
  join eff b
    on b.v = a.v and b.p = a.p
   and (b.l = a.l or b.l is null)
   and b.d > a.d
  order by a.id, b.d desc, b.id desc
`

export type SupersedeResult = { replaced: number; restored: number }

// Recomputes the whole table (a few thousand rows), so it stays correct when a
// back-dated list is loaded after a newer one or a newer quote is deleted.
export async function refreshSupersededPrices(): Promise<SupersedeResult> {
  const replaced = await db.execute(sql`
    update vendor_prices vp
       set "supersededAt" = coalesce(vp."supersededAt", now()),
           "supersededByPriceId" = n.by_id
      from (${NEWEST_REPLACEMENT}) n
     where n.id = vp.id
       and vp."supersededByPriceId" is distinct from n.by_id
  `)
  const restored = await db.execute(sql`
    update vendor_prices
       set "supersededAt" = null, "supersededByPriceId" = null
     where "supersededAt" is not null
       and id not in (select id from (${NEWEST_REPLACEMENT}) n)
  `)
  return { replaced: replaced.rowCount ?? 0, restored: restored.rowCount ?? 0 }
}
