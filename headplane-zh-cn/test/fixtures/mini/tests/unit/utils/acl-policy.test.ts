import { describe, expect, it } from 'vitest'
import { parsePolicy } from '~/utils/acl-policy'

describe('parsePolicy', () => {
  it('requires an object', () => {
    expect(() => parsePolicy('[]')).toThrow('The policy must be a JSON object')
  })
})
