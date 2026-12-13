import { describe, expect, test } from 'claude-code/testing'

import { colorDistance, matchFilaments } from '../hooks/match'
import { printing } from './fixtures'

// fixtures: slot 0 PLA #0A2989, slot 1 PLA #FFFFFF, slot 2 PETG #000000, slot 3 empty, external (254) TPU #FF0000
describe('match', () => {
  test('colorDistance', () => {
    expect(colorDistance('#000000', '#000000')).toBe(0)
    expect(Math.round(colorDistance('#000000', '#ffffff')!)).toBe(442)
    expect(colorDistance('', '#ffffff')).toBeNull()
  })
  test('exact colors map to their slots', () => {
    const m = matchFilaments([{ id: 1, type: 'PLA', color: '#0A2989' }, { id: 2, type: 'PLA', color: '#FFFFFF' }], printing())
    expect(m.picks.map(p => [p.slot, p.quality])).toEqual([[0, 'exact'], [1, 'exact']])
    expect(m.warnings).toEqual([])
    expect(m.amsMapping).toEqual([0, 1])
  })
  test('a close color is accepted without a warning', () => {
    const m = matchFilaments([{ id: 1, type: 'pla', color: '#0B2A8A' }], printing())
    expect(m.picks[0]).toMatchObject({ slot: 0, quality: 'close' })
    expect(m.warnings).toEqual([])
  })
  test('same type, far color: matched but warned; an unused slot is preferred to sharing', () => {
    const m = matchFilaments([{ id: 1, type: 'PLA', color: '#FF00FF' }, { id: 2, type: 'PLA', color: '#FF00FF' }], printing())
    expect(new Set(m.picks.map(p => p.slot)).size).toBe(2)
    expect(m.picks.every(p => p.quality === 'type_only')).toBe(true)
  })
  test('an exact color on a used slot beats an unused slot of the wrong color (shared, warned)', () => {
    const m = matchFilaments([{ id: 1, type: 'PLA', color: '#0A2989' }, { id: 2, type: 'PLA', color: '#0A2989' }], printing())
    expect(m.picks.map(p => [p.slot, p.quality])).toEqual([[0, 'exact'], [0, 'exact']])
    expect(m.warnings.some(w => w.includes('partage'))).toBe(true)
  })
  test('no printer, or one that is not online: the slot check is flagged as unverified', () => {
    const none = matchFilaments([{ id: 1, type: 'PLA', color: '#0A2989' }], null)
    expect(none.picks[0]).toMatchObject({ slot: null })
    expect(none.warnings).toEqual(['AMS inconnue, correspondance non vérifiée'])
    const stale = matchFilaments([{ id: 1, type: 'PLA', color: '#0A2989' }], printing({ connection: 'stale' }))
    expect(stale.picks[0]).toMatchObject({ slot: 0, quality: 'exact' })
    expect(stale.warnings).toContain('AMS inconnue, correspondance non vérifiée')
  })
  test('two filaments, one compatible slot: shared and warned (M4 criterion)', () => {
    const m = matchFilaments([{ id: 1, type: 'PETG', color: '#000000' }, { id: 2, type: 'PETG', color: '#111111' }], printing())
    expect(m.picks.map(p => p.slot)).toEqual([2, 2])
    expect(m.warnings.some(w => w.includes('partage'))).toBe(true)
  })
  test('no loaded slot of that type', () => {
    const m = matchFilaments([{ id: 1, type: 'PLA', color: '#0A2989' }, { id: 2, type: 'ABS', color: '#FFFFFF' }], printing())
    expect(m.picks[1]).toMatchObject({ slot: null, quality: 'none' })
    expect(m.amsMapping).toEqual([0, -1])
    expect(m.warnings[0]).toContain('aucun slot compatible')
  })
  test('the external spool counts, empty slots do not', () => {
    const m = matchFilaments([{ id: 1, type: 'TPU', color: '#FF0000' }], printing())
    expect(m.picks[0]).toMatchObject({ slot: 254, quality: 'exact' })
  })
})
