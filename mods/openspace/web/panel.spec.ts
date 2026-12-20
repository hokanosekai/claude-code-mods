import { describe, expect, test } from 'bun:test'

import { headingOf } from './panel'

describe('headingOf', () => {
  test('the session name when it has a folder or a label, else the pseudo', () => {
    expect(headingOf({ cwdName: 'infra', displayName: 'lead' }, 'amber otter')).toBe('lead')
    expect(headingOf({ cwdName: '', displayName: 'pid 42' }, 'amber otter')).toBe('amber otter')
  })
})
