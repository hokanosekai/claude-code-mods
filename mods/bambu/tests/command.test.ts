import { describe, expect, test } from 'claude-code/testing'

import { answer, notReady } from '../hooks/command'
import type { HelperStatus } from '../types'
import { NOW, printing } from './fixtures'

const idle: HelperStatus = { phase: 'unconfigured', detail: null, version: null, crashes: [] }

describe('/bambu', () => {
  test('status and ams answer the reports', () => {
    expect(answer('status', printing(), idle, NOW)).toContain('Tâche : impression')
    expect(answer('ams', printing(), idle, NOW)).toContain('AMS 1')
  })
  test('unknown subcommand gives usage', () => {
    expect(answer('foo', printing(), idle, NOW)).toBe('usage : /bambu [status|ams|panel]')
  })
  test('no printer yet: the helper phase explains why', () => {
    expect(answer('status', null, idle, NOW)).toBe(notReady(idle))
    expect(notReady(idle)).toContain('/plugin configure bambu')
    expect(notReady({ ...idle, phase: 'failed', detail: 'boom' })).toBe('Helper en échec : boom')
    expect(notReady({ ...idle, phase: 'incompatible', detail: 'protocole 2, attendu 1' })).toContain('mets à jour le mod')
  })
})
