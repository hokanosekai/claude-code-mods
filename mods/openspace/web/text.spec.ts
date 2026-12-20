import { describe, expect, test } from 'bun:test'

import { clip } from './text'

describe('clip', () => {
  test('short text is untouched', () => expect(clip('reading the router', 24)).toBe('reading the router'))
  test('long text is cut by code point with an ellipsis', () => {
    const c = clip('x'.repeat(40), 24)
    expect(Array.from(c).length).toBe(25)
    expect(c.endsWith('…')).toBe(true)
  })
  test('no trailing space before the ellipsis, and no split emoji', () => {
    expect(clip('abcdefghij klmnopqrstuvwx yz', 11)).toBe('abcdefghij…')
    expect(clip('😀'.repeat(30), 24)).toBe(`${'😀'.repeat(24)}…`)
  })
})
