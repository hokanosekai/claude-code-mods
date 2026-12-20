import { describe, expect, test } from 'bun:test'

import { GAITS } from './anim'
import { _maps, AH, avatarRows, AW, MH, miniRows, MW, type View } from './art'
import { ACCESSORIES, HAIR_STYLES, TOP_STYLES } from './look'

const PALETTE = new Set([...'OEHhSsmTtPBAaKWUDL._'])
const VIEWS: View[] = ['front', 'back']
const values = <T>(m: Record<string, T>): T[] => Object.values(m)
const everyLook = () => HAIR_STYLES.flatMap((style) => TOP_STYLES.flatMap((top) => ACCESSORIES.map((acc) => ({ style, top, acc }))))

describe('maps', () => {
  test('every head is 12 rows, every body 14, every row 14 characters, only palette letters', () => {
    const rows = (m: Record<string, string[]>) => Object.values(m).flat()
    for (const head of [...values(_maps.HEAD_FRONT), ...values(_maps.HEAD_BACK)]) expect(head.length).toBe(12)
    for (const body of values(_maps.BODY)) expect(body.length).toBe(14)
    for (const r of [...rows(_maps.HEAD_FRONT), ...rows(_maps.HEAD_BACK), ...rows(_maps.BODY), ...rows(_maps.TOP_FRONT), ...rows(_maps.TOP_BACK), ...rows(_maps.HAIR_EXTRA_FRONT as never), ...rows(_maps.HAIR_EXTRA_BACK as never), ...rows(_maps.ACC_FRONT), ...rows(_maps.ACC_BACK)]) {
      expect(r.length).toBe(AW)
      for (const ch of r) expect(PALETTE.has(ch)).toBe(true)
    }
  })
  test('the mini maps are 8 rows of 10 for the head and for the body', () => {
    for (const m of [_maps.MINI_HEAD_FRONT, _maps.MINI_HEAD_BACK, ...values(_maps.MINI_BODY)]) {
      expect(m.length).toBe(8)
      for (const r of m) expect(r.length).toBe(MW)
    }
  })
})
describe('avatarRows', () => {
  test('every combination of style, top, accessory, view and gait is 26 rows of 14', () => {
    for (const look of everyLook()) for (const view of VIEWS) for (const gait of GAITS) {
      const rows = avatarRows(look, view, gait)
      expect(rows.length).toBe(AH)
      for (const r of rows) expect(r.length).toBe(AW)
    }
  })
  test('the result is cached', () => {
    const l = { style: 'curly', top: 'hoodie', acc: 'beard' } as const
    expect(avatarRows(l, 'front', 'stand')).toBe(avatarRows(l, 'front', 'stand'))
  })
  test('the eyes stay where the blink and the sideways look expect them, whatever the style or accessory', () => {
    for (const look of everyLook()) {
      const rows = avatarRows(look, 'front', 'stand')
      for (const [x, y] of [[4, 6], [9, 6], [4, 7], [9, 7]] as const) if (look.acc !== 'beanie') expect(rows[y]![x]).toBe('E')
    }
  })
  test('the back view has no eyes and no mouth', () => {
    for (const look of everyLook()) expect(avatarRows(look, 'back', 'stand').join('')).not.toMatch(/[Em]/)
  })
  test('the legs and arms differ across the walk, the head and the torso do not', () => {
    const l = { style: 'short', top: 'tee', acc: 'none' } as const
    const [stand, left, right] = [avatarRows(l, 'front', 'stand'), avatarRows(l, 'front', 'stepL'), avatarRows(l, 'front', 'stepR')]
    expect(new Set([stand.join(), left.join(), right.join()]).size).toBe(3)
    for (const rows of [left, right]) expect(rows.slice(0, 15)).toEqual(stand.slice(0, 15))
    expect(GAITS).toEqual(['stand', 'stepL', 'stand', 'stepR'])
  })
  test('accessories: glasses and beard only from the front, headphones and beanie from both sides', () => {
    const at = (acc: (typeof ACCESSORIES)[number], view: View) => avatarRows({ style: 'short', top: 'tee', acc }, view, 'stand').join('')
    expect(at('glasses', 'front')).toContain('K')
    expect(at('glasses', 'back')).toBe(at('none', 'back'))
    expect(at('beard', 'front')).toContain('D')
    expect(at('beard', 'back')).toBe(at('none', 'back'))
    expect(at('headphones', 'back')).toContain('K')
    expect(at('beanie', 'front')).toContain('A')
    expect(at('beanie', 'back')).toContain('A')
    expect(at('none', 'front')).not.toMatch(/[AKD]/)
  })
  test('tops: the hoodie has strings and a pocket, the shirt a collar and buttons, the tee nothing', () => {
    const at = (top: (typeof TOP_STYLES)[number], view: View) => avatarRows({ style: 'short', top, acc: 'none' }, view, 'stand').join('')
    expect(at('hoodie', 'front')).toContain('U')
    expect(at('shirt', 'front')).toContain('W')
    expect(at('tee', 'front')).not.toMatch(/[UW]/)
    expect(at('hoodie', 'back')).not.toBe(at('tee', 'back'))
    expect(at('shirt', 'back')).not.toBe(at('tee', 'back'))
  })
  test('long hair hangs over the shoulders on both sides', () => {
    for (const view of VIEWS) expect(avatarRows({ style: 'long', top: 'tee', acc: 'none' }, view, 'stand').slice(12, 16).join('')).toContain('H')
    expect(avatarRows({ style: 'short', top: 'tee', acc: 'none' }, 'front', 'stand').slice(12).join('')).not.toContain('H')
  })
})

describe('miniRows', () => {
  test('16 rows of 10 in every view and gait, belt of pants on row 11', () => {
    for (const view of VIEWS) for (const gait of GAITS) {
      const rows = miniRows(view, gait)
      expect(rows.length).toBe(MH)
      for (const r of rows) expect(r.length).toBe(MW)
      expect(rows[11]).toBe('.OPPPPPPO.')
    }
  })
  test('the lifted foot is the walk', () => {
    expect(new Set(GAITS.map((g) => miniRows('front', g).join())).size).toBe(3)
  })
})

describe('cache keys', () => {
  test('every combination has its own rows and the mini does not collide with an avatar', () => {
    const seen = new Set<string[]>()
    let n = 0
    for (const look of everyLook()) for (const view of VIEWS) for (const gait of ['stand', 'stepL', 'stepR'] as const) { seen.add(avatarRows(look, view, gait)); n++ }
    expect(seen.size).toBe(n)
    expect(miniRows('front', 'stand').length).toBe(MH)
    expect(miniRows('back', 'stepR')).not.toBe(miniRows('back', 'stepL'))
  })
})
