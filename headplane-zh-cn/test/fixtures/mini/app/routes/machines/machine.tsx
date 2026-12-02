import { getTSVersion, isUpdateAvailable } from '~/utils/node-info'
import { Attribute, Section } from '~/components/attribute'

export function MachineDetail({ machine }: { machine: Machine }) {
  const version = getTSVersion(machine)
  return (
    <div>
      <Section title="Machine" onRemove={() => {}}>
        <Attribute name="Machine name" value={machine.name} />
        <Attribute name="OS hostname" value={machine.hostname} />
        <Attribute name="Version" value={version} />
      </Section>
      {isUpdateAvailable(version) ? (
        <p>{`Tailscale ${version} is available.`}</p>
      ) : null}
      <button
        type="button"
        aria-label="Dismiss"
        title="Close this panel"
        onClick={() => {}}
      >
        Close
      </button>
    </div>
  )
}
