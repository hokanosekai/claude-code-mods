import { describe, expect, test } from 'bun:test'

import { KEEP, clampPanel, parsePos, posText, startPos } from './drag'

const size = { w: 340, head: 44 }
const view = { w: 1280, h: 800 }

describe('clampPanel', () => {
  test('a position inside the screen is kept', () => expect(clampPanel({ x: 100, y: 120 }, size, view)).toEqual({ x: 100, y: 120 }))
  test('the title bar never leaves the top or the bottom', () => {
    expect(clampPanel({ x: 100, y: -50 }, size, view).y).toBe(0)
    expect(clampPanel({ x: 100, y: 5000 }, size, view).y).toBe(view.h - size.head)
  })
  test('at least KEEP pixels of the title bar stay on screen sideways', () => {
    expect(clampPanel({ x: -9999, y: 10 }, size, view).x).toBe(KEEP - size.w)
    expect(clampPanel({ x: 9999, y: 10 }, size, view).x).toBe(view.w - KEEP)
  })
  test('a smaller window pulls the panel back', () => {
    expect(clampPanel({ x: 1000, y: 700 }, size, { w: 600, h: 400 })).toEqual({ x: 600 - KEEP, y: 400 - size.head })
  })
  test('the result is whole pixels', () => expect(clampPanel({ x: 10.6, y: 20.4 }, size, view)).toEqual({ x: 11, y: 20 }))
})

describe('stored position', () => {
  test('a saved position reads back', () => expect(parsePos(posText({ x: 12, y: 34 }))).toEqual({ x: 12, y: 34 }))
  test('missing or corrupt values give null', () => {
    for (const raw of [null, '', 'nope', '{"x":"a","y":1}', '{"x":1}', 'null', '[1,2]', '{"x":null,"y":2}']) expect(parsePos(raw)).toBeNull()
  })
  test('startPos falls back to the default, and clamps what it reads', () => {
    const dflt = { x: 16, y: 80 }
    expect(startPos(null, dflt, size, view)).toEqual(dflt)
    expect(startPos('garbage', dflt, size, view)).toEqual(dflt)
    expect(startPos(posText({ x: 400, y: 300 }), dflt, size, view)).toEqual({ x: 400, y: 300 })
    expect(startPos(posText({ x: 99999, y: 99999 }), dflt, size, view)).toEqual({ x: view.w - KEEP, y: view.h - size.head })
  })
})
