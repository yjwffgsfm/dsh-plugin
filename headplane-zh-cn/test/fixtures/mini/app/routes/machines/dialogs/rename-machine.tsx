import { ActionDialog } from '~/components/action-dialog'
import { renameMachine } from '../machine-actions'

export function RenameMachineDialog({ machine }: { machine: Machine }) {
  return (
    <ActionDialog
      title={`Rename ${machine.name}`}
      description="Pick a new name for this machine."
      submitLabel="Rename"
      onSubmit={async (form) => renameMachine(machine.id, String(form.get('name') ?? ''))}
    >
      <label htmlFor="name">Machine name</label>
      <input id="name" name="name" placeholder="my-new-user" defaultValue={machine.name} />
    </ActionDialog>
  )
}
