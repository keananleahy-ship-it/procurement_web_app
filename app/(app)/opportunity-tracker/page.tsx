import { PageHeader } from '@/components/page-header'
import { OpportunityTrackerView } from '@/components/opportunity-tracker-view'
import { buildOpportunityTracker } from '@/lib/opportunity-tracker'

export default async function OpportunityTrackerPage() {
  const decisions = await buildOpportunityTracker()

  return (
    <>
      <PageHeader
        title="Opportunity Tracker"
        description="Opportunities acted on, with anticipated against realized savings; leakage where purchases continue on the worse offer; and opportunities investigated but not acted on, with the reason, date, and decision makers."
      />
      <OpportunityTrackerView decisions={decisions} />
    </>
  )
}
