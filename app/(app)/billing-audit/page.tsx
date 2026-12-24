import { PageHeader } from '@/components/page-header'
import { BillingAuditView } from '@/components/billing-audit-view'
import { buildBillingAudit } from '@/lib/billing-audit'

export default async function BillingAuditPage() {
  const rows = await buildBillingAudit()

  return (
    <>
      <PageHeader
        title="Billing Audit"
        description="What you paid against the vendor's own price sheet for the same product and location. Variances point to possible billing errors; items bought without a sheet, and sheets with no purchases, are listed with whatever values exist."
      />
      <BillingAuditView rows={rows} />
    </>
  )
}
