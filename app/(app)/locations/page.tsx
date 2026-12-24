import { PageHeader } from '@/components/page-header'
import { LocationsView } from '@/components/locations-view'
import { VendorFreightRates } from '@/components/vendor-freight-rates'
import { getLocations } from '@/app/actions/locations'
import { getVendors } from '@/app/actions/vendors'
import { getVendorFreightRates } from '@/app/actions/vendor-freight'

export default async function LocationsPage() {
  const [locations, vendors, rates] = await Promise.all([
    getLocations(),
    getVendors(),
    getVendorFreightRates(),
  ])

  return (
    <>
      <PageHeader
        title="Locations"
        description="Sites you buy for — compare acquisition costs across them."
      />
      <LocationsView
        locations={locations.map((l) => ({
          id: l.id,
          name: l.name,
          region: l.region,
          bulkFreightPerGal: l.bulkFreightPerGal,
          packagedFreightPerGal: l.packagedFreightPerGal,
        }))}
      />
      <div className="px-6 pb-6">
        <VendorFreightRates
          rates={rates}
          vendors={vendors.map((v) => ({ id: v.id, name: v.name }))}
          locations={locations.map((l) => ({ id: l.id, name: l.name }))}
        />
      </div>
    </>
  )
}
