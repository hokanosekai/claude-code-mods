import { describe, expect, test } from 'bun:test'

import type { SessionView } from '../shared/wire'
import { CANVAS_H, CANVAS_W } from './layout'
import { Scene } from './scene'
import { at, drawFrame, drawRoom, glyphOf, lookOf, Painter } from './sprites'

import { sv as fixture } from './fixtures'
const sv = (pid: number, seat: number, over: Partial<SessionView> = {}): SessionView => fixture(pid, seat, { status: 'working', ...over })
const opaque = (p: Painter) => { let n = 0; for (let i = 3; i < p.data.length; i += 4) if (p.data[i] > 0) n++; return n }

describe('sprites', () => {
  test('the room paints most of the canvas', () => {
    const p = new Painter(CANVAS_W, CANVAS_H)
    drawRoom(p)
    expect(opaque(p)).toBeGreaterThan(CANVAS_W * CANVAS_H * 0.4)
  })
  test('a frame gives one hit per avatar and one per subagent', () => {
    const p = new Painter(CANVAS_W, CANVAS_H)
    const sc = new Scene()
    const sessions = new Map([[1, sv(1, 0, { tool: 'Bash', agents: [{ id: 'a', type: 'Explore', desc: '', startedAt: 0 }] })], [2, sv(2, 4, { status: 'waiting_perm' })]])
    sc.sync(sessions.values(), true)
    const hits = drawFrame(p, sc, sessions, 0)
    expect(hits.filter((h) => h.kind === 'session').length).toBe(2)
    expect(hits.filter((h) => h.kind === 'agent').length).toBe(1)
  })
  test('looks are stable per pid', () => expect(lookOf(1234)).toEqual(lookOf(1234)))
  test('tools map to glyphs', () => {
    expect(glyphOf('Bash')).toBe('bash')
    expect(glyphOf('MultiEdit')).toBe('edit')
    expect(glyphOf('WebFetch')).toBe('web')
    expect(glyphOf('Glob')).toBe('grep')
    expect(glyphOf('mcp__x__y')).toBe('dots')
  })
})

describe('sprites fixes', () => {
  test('an expired flight draws nothing', () => {
    const mk = (withFlight: boolean) => {
      const p = new Painter(CANVAS_W, CANVAS_H)
      const sc = new Scene()
      if (withFlight) sc.addFlight({ gx: 3, gy: 6 }, { gx: 7, gy: 6 }, 0)
      drawFrame(p, sc, new Map(), 5000)
      return opaque(p)
    }
    expect(mk(true)).toBe(mk(false))
  })
  test('hit boxes cover the raised arm and the accessory', () => {
    const p = new Painter(CANVAS_W, CANVAS_H)
    const sc = new Scene()
    const sessions = new Map([[2, sv(2, 4, { status: 'waiting_perm', agents: [{ id: 'a', type: 'Explore', desc: '', startedAt: 0 }] })]])
    sc.sync(sessions.values(), true)
    const hits = drawFrame(p, sc, sessions, 0)
    expect(hits.find((h) => h.kind === 'session')!.box.w).toBe(16)
    expect(hits.find((h) => h.kind === 'agent')!.box.w).toBe(14)
  })
})

describe('rugs', () => {
  const centre = (repo: string | null): number[] => {
    const p = new Painter(CANVAS_W, CANVAS_H)
    drawFrame(p, new Scene(), new Map(repo === null ? [] : [[1, sv(1, 0, { repo })]]), 0)
    const [x, y] = at(4.2, 3.7)
    const i = (Math.round(y) * p.w + Math.round(x)) * 4
    return [p.data[i]!, p.data[i + 1]!, p.data[i + 2]!, p.data[i + 3]!]
  }
  test('an empty island has no rug, an occupied one has the colour of its repo', () => {
    expect(centre(null)).toEqual([0, 0, 0, 0])
    expect(centre('a')[3]).toBe(255)
    expect(centre('a')).not.toEqual(centre('b'))
    expect(centre('a')).toEqual(centre('a'))
  })
})
