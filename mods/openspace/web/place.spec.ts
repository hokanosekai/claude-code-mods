import { describe, expect, test } from 'bun:test'

import { placeBubbles, type Rect } from './place'

const r = (x: number, y: number, w = 100, h = 20): Rect => ({ x, y, w, h })

describe('placeBubbles', () => {
  test('a free bubble stays where it is', () => expect(placeBubbles([r(0, 200)], [r(0, 100)])).toEqual([0]))
  test('a bubble on a tag moves up by its own height, and the tag is never moved', () => {
    expect(placeBubbles([r(10, 110)], [r(0, 100)])).toEqual([20])
  })
  test('two bubbles at the same spot stack', () => {
    expect(placeBubbles([], [r(0, 100), r(10, 100), r(20, 100)])).toEqual([0, 20, 40])
  })
  test('lifts past a tag and an earlier bubble together', () => {
    expect(placeBubbles([r(0, 80)], [r(0, 100), r(0, 100)])).toEqual([0, 40])
  })
  test('hidden after 3 steps', () => {
    expect(placeBubbles([], [r(0, 100), r(0, 100), r(0, 100), r(0, 100), r(0, 100)])).toEqual([0, 20, 40, 60, null])
  })
  test('edges that only touch do not overlap', () => expect(placeBubbles([r(0, 80)], [r(0, 100)])).toEqual([0]))
})
