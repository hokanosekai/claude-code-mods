import { describe, expect, test } from 'bun:test'

import { facingOf } from './facing'
import { SPOTS, meetingSpot } from './spots'

const at = (gx: number, gy: number) => ({ gx, gy })

describe('facingOf', () => {
  test('walking away from the viewer shows the back, towards it the front', () => {
    expect(facingOf({ pos: at(5, 5), path: [at(5, 4)], spot: null }).back).toBe(true)
    expect(facingOf({ pos: at(5, 5), path: [at(4, 5)], spot: null }).back).toBe(true)
    expect(facingOf({ pos: at(5, 5), path: [at(5, 6)], spot: null }).back).toBe(false)
    expect(facingOf({ pos: at(5, 5), path: [at(6, 5)], spot: null }).back).toBe(false)
  })
  test('left on the screen mirrors, right does not', () => {
    expect(facingOf({ pos: at(5, 5), path: [at(4, 5)], spot: null }).flip).toBe(true) // gx down: screen left
    expect(facingOf({ pos: at(5, 5), path: [at(5, 6)], spot: null }).flip).toBe(true) // gy up: screen left
    expect(facingOf({ pos: at(5, 5), path: [at(6, 5)], spot: null }).flip).toBe(false)
    expect(facingOf({ pos: at(5, 5), path: [at(5, 4)], spot: null }).flip).toBe(false)
  })
  test('a step along the screen row (gx and gy move opposite ways) keeps the front', () => {
    expect(facingOf({ pos: at(5, 5), path: [at(6, 4)], spot: null }).back).toBe(false)
    expect(facingOf({ pos: at(5, 5), path: [at(4, 6)], spot: null })).toEqual({ flip: true, back: false })
  })
  test('standing at the shelf, a window or the board faces the furniture: back view, flip from the spot', () => {
    for (const kind of ['read', 'web', 'plan'] as const) {
      const i = SPOTS.findIndex((s) => s.kind === kind)
      expect(facingOf({ pos: SPOTS[i]!.at, path: [], spot: i })).toEqual({ flip: SPOTS[i]!.flip, back: true })
    }
  })
  test('at the coffee machine and at the desk it shows its front', () => {
    const i = SPOTS.findIndex((s) => s.kind === 'coffee')
    expect(facingOf({ pos: SPOTS[i]!.at, path: [], spot: i })).toEqual({ flip: false, back: false })
    expect(facingOf({ pos: at(3, 3), path: [], spot: null })).toEqual({ flip: false, back: false })
  })
  test('on its way to a spot it faces its path, not the furniture', () => {
    const i = SPOTS.findIndex((s) => s.kind === 'read')
    expect(facingOf({ pos: at(8, 6), path: [at(8, 7)], spot: i }).back).toBe(false)
  })
})

describe('meeting facing', () => {
  test('a seat can override the default back view: the south and east seats show their back, the head and north seats their front', () => {
    expect(facingOf({ pos: { gx: 0, gy: 0 }, path: [], spot: meetingSpot(0, 3) })).toEqual({ flip: false, back: true })
    expect(facingOf({ pos: { gx: 0, gy: 0 }, path: [], spot: meetingSpot(0, 0) })).toEqual({ flip: false, back: false })
    expect(facingOf({ pos: { gx: 0, gy: 0 }, path: [], spot: meetingSpot(0, 5) })).toEqual({ flip: true, back: true })
  })
})
