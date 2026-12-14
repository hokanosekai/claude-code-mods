import { describe, expect, test } from 'claude-code/testing'

import { MODELS, PRINTER_ID, STALE_MS, asModel, emptyPrinter, shownConnection } from '../hooks/model'
import { NOW, printing } from './fixtures'

describe('model', () => {
  test('emptyPrinter is connecting, unknown job, no secrets', () => {
    const p = emptyPrinter('A1')
    expect(p.id).toBe(PRINTER_ID)
    expect(p.model).toBe('A1')
    expect(p.connection).toBe('connecting')
    expect(p.job.state).toBe('UNKNOWN')
    expect(p.serial4).toBe('')
  })
  test('online with a recent message stays online', () => {
    expect(shownConnection(printing(), NOW)).toBe('online')
  })
  test('online without a message for STALE_MS is shown stale', () => {
    expect(shownConnection(printing({ lastMessageAt: NOW - STALE_MS - 1 }), NOW)).toBe('stale')
    expect(shownConnection(printing({ lastMessageAt: null }), NOW)).toBe('stale')
  })
  test('other connections are shown as they are', () => {
    expect(shownConnection(printing({ connection: 'offline', lastMessageAt: null }), NOW)).toBe('offline')
    expect(shownConnection(printing({ connection: 'auth_failed' }), NOW)).toBe('auth_failed')
    expect(shownConnection(printing({ connection: 'bad_serial' }), NOW)).toBe('bad_serial')
  })
})

// The test runner only loads code files, so plugin.json cannot be imported or read here: this is a copy of
// userConfig.model.options. Keep it identical to plugin.json when a model is added.
const MANIFEST_MODEL_OPTIONS = ['P1S', 'P1P', 'X1C', 'X1', 'A1', 'A1M']

describe('manifest', () => {
  test('the model options of plugin.json are exactly MODELS, and the default is one of them', () => {
    expect([...MANIFEST_MODEL_OPTIONS].sort()).toEqual([...MODELS].sort())
    expect(MODELS).toContain(asModel('P1S'))
    expect(asModel('nope')).toBe('P1S')
  })
})
