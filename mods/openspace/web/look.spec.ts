import { describe, expect, test } from 'bun:test'

import { ACCESSORIES, FAMILY_COLOR, HAIR_STYLES, lookKey, lookOf, modelFamily, TOP_STYLES } from './look'

describe('modelFamily', () => {
  test('opus, sonnet and haiku by name, anything else is other', () => {
    expect(modelFamily('claude-opus-4-1')).toBe('opus')
    expect(modelFamily('Claude-Sonnet-4-5-20250929')).toBe('sonnet')
    expect(modelFamily('claude-haiku-4-5')).toBe('haiku')
    expect(modelFamily('gpt-5')).toBe('other')
    expect(modelFamily('')).toBe('other')
    expect(modelFamily(undefined)).toBe('other')
  })
})

describe('lookOf', () => {
  test('the same key gives the same look, now and after the cache is cleared', () => {
    const a = lookOf('sid-1234', 'opus')
    expect(lookOf('sid-1234', 'opus')).toBe(a)
    for (let i = 0; i < 1100; i++) lookOf(`filler-${i}`)
    expect(lookOf('sid-1234', 'opus')).toEqual(a)
  })
  test('the model family only changes the top colour', () => {
    const o = lookOf('sid-7', 'opus')
    const s = lookOf('sid-7', 'sonnet')
    expect(o.shirt).toBe(FAMILY_COLOR.opus)
    expect(s.shirt).toBe(FAMILY_COLOR.sonnet)
    expect({ ...o, shirt: '' }).toEqual({ ...s, shirt: '' })
    expect(lookOf('sid-7').shirt).toBe(FAMILY_COLOR.other)
    expect(new Set(Object.values(FAMILY_COLOR)).size).toBe(4)
  })
  test('four hundred keys cover every hair style, accessory and top style', () => {
    const looks = Array.from({ length: 400 }, (_, i) => lookOf(`session-${i}`))
    expect(new Set(looks.map((l) => l.style))).toEqual(new Set(HAIR_STYLES))
    expect(new Set(looks.map((l) => l.acc))).toEqual(new Set(ACCESSORIES))
    expect(new Set(looks.map((l) => l.top))).toEqual(new Set(TOP_STYLES))
    for (const style of HAIR_STYLES) expect(looks.filter((l) => l.style === style).length).toBeGreaterThan(30)
  })
  test('the key is the session id, else the pid', () => {
    expect(lookKey({ sid: 'abc', pid: 4 })).toBe('abc')
    expect(lookKey({ sid: '', pid: 4 })).toBe('4')
  })
})

describe('lookOf cache', () => {
  test('families do not share entries and each keeps its own object', () => {
    const o = lookOf('shared-key', 'opus')
    const h = lookOf('shared-key', 'haiku')
    expect(o).not.toBe(h)
    expect(lookOf('shared-key', 'opus')).toBe(o)
    expect(lookOf('shared-key', 'haiku')).toBe(h)
  })
})
