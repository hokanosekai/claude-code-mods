import { describe, expect, test } from 'bun:test'
import { mkdtempSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { configDir, ensureToken, sameToken } from './token'

describe('token', () => {
  test('created once with 0600 in a 0700 folder, then reused', () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'os-tok-')), 'openspace')
    const a = ensureToken(dir)
    expect(a).toMatch(/^[0-9a-f]{64}$/)
    expect(statSync(join(dir, 'token')).mode & 0o777).toBe(0o600)
    expect(statSync(dir).mode & 0o777).toBe(0o700)
    expect(ensureToken(dir)).toBe(a)
  })
  test('configDir follows CLAUDE_CONFIG_DIR, else ~/.claude', () => {
    expect(configDir({ CLAUDE_CONFIG_DIR: '/c', HOME: '/h' })).toBe('/c/openspace')
    expect(configDir({ HOME: '/h' })).toBe('/h/.claude/openspace')
  })
  test('sameToken refuses null, other lengths and other values', () => {
    const t = 'a'.repeat(64)
    expect(sameToken(t, t)).toBe(true)
    expect(sameToken(null, t)).toBe(false)
    expect(sameToken('a', t)).toBe(false)
    expect(sameToken('b'.repeat(64), t)).toBe(false)
  })
})
