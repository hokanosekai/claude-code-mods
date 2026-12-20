import { describe, expect, test } from 'bun:test'

import type { SessionView } from '../shared/wire'
import { CANVAS_H, CANVAS_W } from './layout'
import { Scene } from './scene'
import { drawFrame, drawRoom, glyphOf, lookOf, Painter } from './sprites'

const sv = (pid: number, seat: number, over: Partial<SessionView> = {}): SessionView => ({ pid, displayName: `s${pid}`, cwdName: '', model: '', status: 'working', seat, agents: [], ctxTokens: 0, ctxWindow: 0, cost: 0, arrivedAt: 0, recent: [], ...over })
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
