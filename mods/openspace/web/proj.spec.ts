import { describe, expect, test } from 'bun:test'

import { toScreen } from './iso'
import { ORIGIN } from './layout'
import { at } from './proj'
import * as sprites from './sprites'

describe('at', () => {
  test('is the grid to screen projection at the room origin', () => {
    for (const [gx, gy, z] of [[0, 0, 0], [3.5, 2, 9], [15, 12, 38]] as const) {
      const q = toScreen(gx, gy, z, ORIGIN)
      expect(at(gx, gy, z)).toEqual([q.x, q.y])
    }
    expect(at(2, 3)).toEqual(at(2, 3, 0))
  })
  test('sprites.ts still exports the same function', () => {
    expect(sprites.at(4, 5, 6)).toEqual(at(4, 5, 6))
  })
})
