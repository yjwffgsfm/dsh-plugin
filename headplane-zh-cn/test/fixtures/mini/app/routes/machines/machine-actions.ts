'use server'

import { ActionError, ok } from '~/server/web/actions'
import { headscaleErrorMessage } from '~/server/headscale/api/error-client'
import { db } from '~/server/db'

export async function renameMachine(machineId: string, name: string) {
  if (name.trim() === '') {
    return { error: 'Enter a name.' }
  }
  const machine = await db.machine.findUnique({ where: { id: machineId } })
  if (machine === null) {
    throw new ActionError('This machine no longer exists.')
  }
  await db.machine.update({ where: { id: machineId }, data: { name } })
  return ok('Machine renamed')
}

export async function disableKeyExpiry(machineId: string) {
  const machine = await db.machine.findUnique({ where: { id: machineId } })
  if (machine === null) {
    throw new ActionError('Turning off key expiry needs Headscale 0.29 or newer.')
  }
  try {
    await headscale.disableKeyExpiry(machineId)
    return ok('Key expiry disabled')
  } catch (error) {
    throw new ActionError(headscaleErrorMessage(error))
  }
}

export async function removeMachine(machineId: string) {
  try {
    await db.machine.delete({ where: { id: machineId } })
  } catch (error) {
    console.error('failed to remove machine', error)
    throw new ActionError('Couldn\'t reach Headscale. Check that it\'s running and try again.')
  }
  return ok('Machine removed from your tailnet')
}
