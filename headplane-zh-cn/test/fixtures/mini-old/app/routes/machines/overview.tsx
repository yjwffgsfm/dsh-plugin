import { PageHeader } from '~/components/page-header'

export function MachinesOverview({ machines }: { machines: Machine[] }) {
  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="Machines"
        description="Devices connected to your tailnet."
      />
      <p className="text-muted">No machines match the current filters</p>
    </div>
  )
}
