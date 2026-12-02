import { describe, expect, it } from 'vitest'
import { renameMachine, disableKeyExpiry, removeMachine } from '~/routes/machines/machine-actions'

describe('machines', () => {
  it('rejects a missing machine', async () => {
    await expect(renameMachine('missing', 'x')).rejects.toThrow('This machine no longer exists.')
  })

  it('refuses old headscale', async () => {
    await expect(disableKeyExpiry('old')).rejects.toThrow('Turning off key expiry needs Headscale 0.29 or newer.')
  })

  it('reports reachability', async () => {
    await expect(removeMachine('x')).rejects.toThrow("Couldn't reach Headscale. Check that it's running and try again.")
  })
})
