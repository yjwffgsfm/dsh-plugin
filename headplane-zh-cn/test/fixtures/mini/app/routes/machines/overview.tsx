import { useState } from 'react'
import { PageHeader } from '~/components/page-header'
import { Search } from '~/components/search'
import { MachineRow } from './machine-row'

const FILTERS = [
  { id: 'online', label: 'Online' },
  { id: 'offline', label: 'Offline' },
  { id: 'expired', label: 'Expired' },
  { id: 'exit', label: 'Exit node' },
  { id: 'subnet', label: 'Subnet router' },
]

export function MachinesOverview({ machines }: { machines: Machine[] }) {
  const [query, setQuery] = useState('')

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="Machines"
        description="Devices connected to your tailnet."
      />
      <Search
        value={query}
        onChange={setQuery}
        placeholder="Search by name or IP"
        aria-label="Search machines"
      />
      <span className="bg-line h-px flex-1" />
      or
      <span className="bg-line h-px flex-1" />
      {machines.length === 0 ? (
        <p className="text-muted">No machines match the current filters</p>
      ) : (
        machines.map(machine => <MachineRow key={machine.id} machine={machine} />)
      )}
      <span>{`Showing ${count} of ${total} machines`}</span>
    </div>
  )
}
