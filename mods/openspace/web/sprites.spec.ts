import { describe, expect, test } from 'bun:test'

import type { SessionView } from '../shared/wire'
import { CANVAS_H, CANVAS_W } from './layout'
import { Scene } from './scene'
import { phaseOf, type Pose } from './anim'
import { at, drawFrame, drawRoom, glyphOf, lookOf, overlay, Painter } from './sprites'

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

describe('hits', () => {
  test('two subagents of one type have their own hit, key and task, a session shows its given name', () => {
    const p = new Painter(CANVAS_W, CANVAS_H)
    const sc = new Scene()
    const agents = [
      { id: 'a', type: 'Explore', desc: 'd1', task: 't1', startedAt: 0 },
      { id: 'b', type: 'Explore', desc: 'd2', startedAt: 0 },
    ]
    const sessions = new Map([[1, sv(1, 0, { agents })]])
    sc.sync(sessions.values(), true)
    const hits = drawFrame(p, sc, sessions, 0, new Map([[1, 'amber otter']]))
    const ag = hits.filter((h) => h.kind === 'agent')
    expect(ag.map((h) => h.key)).toEqual(['agent:1:a', 'agent:1:b'])
    expect(ag.map((h) => h.task)).toEqual(['t1', 'd2'])
    expect(hits.find((h) => h.kind === 'session')).toMatchObject({ key: 'session:1', name: 'amber otter' })
    expect(drawFrame(new Painter(CANVAS_W, CANVAS_H), sc, sessions, 0).find((h) => h.kind === 'session')!.name).toBe('s1')
  })
})

describe('subagent depth', () => {
  test('a subagent left of its desk is drawn over the desk, not under it', () => {
    const p = new Painter(CANVAS_W, CANVAS_H)
    const sc = new Scene()
    const agents = [0, 1, 2].map((i) => ({ id: `a${i}`, type: 'Explore', desc: '', startedAt: 0 }))
    const sessions = new Map([[1, sv(1, 0, { agents })]])
    sc.sync(sessions.values(), true)
    const hits = drawFrame(p, sc, sessions, 0).filter((h) => h.kind === 'agent')
    expect(hits.length).toBe(3)
    // MINI row 11 is the belt of pants (#4a4f63): none of it may be hidden by the desk top
    for (const h of hits) {
      for (const col of [2, 3, 4, 5, 6, 7]) {
        const i = ((h.box.y + 11) * p.w + h.box.x + col) * 4
        expect([p.data[i], p.data[i + 1], p.data[i + 2]]).toEqual([0x4a, 0x4f, 0x63])
      }
    }
  })
})

const sig = (d: Uint8ClampedArray) => {
  let h = 0
  for (let i = 0; i < d.length; i += 3) h = (Math.imul(h, 31) + (d[i] as number)) | 0
  return h
}
const frameOf = (s: SessionView, now: number) => {
  const p = new Painter(CANVAS_W, CANVAS_H)
  const sc = new Scene()
  const m = new Map([[s.pid, s]])
  sc.sync(m.values(), true)
  drawFrame(p, sc, m, now)
  return p.data
}
const paint = (pose: Pose, t: number, flip = false) => {
  const p = new Painter(40, 40)
  overlay(p, pose, t, 10, 5, lookOf(1), flip)
  return p.data
}
const blank = (d: Uint8ClampedArray) => d.every((v) => v === 0)

describe('micro-animations', () => {
  test('idle: a blink paints the lids, open eyes paint nothing', () => {
    expect(blank(paint('idle', 0))).toBe(false)
    expect(blank(paint('idle', 1000))).toBe(true)
  })
  test('idle: a look left, a look right and a stretch each paint something different', () => {
    const left = sig(paint('idle', 10_100))
    const right = sig(paint('idle', 10_600))
    const stretch = sig(paint('idle', 8200))
    expect(new Set([left, right, stretch]).size).toBe(3)
    expect(blank(paint('idle', 10_100))).toBe(false)
  })
  test('type: the hands swap every 160 ms, and the picture is mirrored with the sprite', () => {
    expect(sig(paint('type', 0))).not.toBe(sig(paint('type', 160)))
    expect(sig(paint('type', 0))).not.toBe(sig(paint('type', 0, true)))
  })
  test('read: the page flips; sip: the cup rises for a moment and the steam moves; think: the hand is on the chin', () => {
    expect(sig(paint('read', 0))).not.toBe(sig(paint('read', 600)))
    expect(sig(paint('sip', 0))).not.toBe(sig(paint('sip', 3000)))
    expect(sig(paint('sip', 3000))).not.toBe(sig(paint('sip', 3260)))
    expect(blank(paint('think', 0))).toBe(false)
  })
  test('walking, a stale session and a plain web stand paint no overlay', () => {
    for (const pose of ['walk', 'still', 'wave'] as const) expect(blank(paint(pose, 0))).toBe(true)
  })
  test('a session typing at its desk animates the hands, the keys and the monitor', () => {
    const s = sv(1, 0, { tool: 'Bash' })
    const sigs = new Set<number>()
    for (let t = 0; t < 1000; t += 40) sigs.add(sig(frameOf(s, t)))
    expect(sigs.size).toBeGreaterThan(2)
  })
  test('a session waiting for permission waves its raised hand', () => {
    const s = sv(1, 0, { status: 'waiting_perm' })
    expect(sig(frameOf(s, 0))).not.toBe(sig(frameOf(s, 220)))
    expect(phaseOf(1)).toBeGreaterThanOrEqual(0)
  })
  test('a working session without a tool shows a thinking bubble whose dots count', () => {
    const s = sv(1, 0)
    const sigs = new Set<number>()
    for (let t = 0; t < 1200; t += 380) sigs.add(sig(frameOf(s, t)))
    expect(sigs.size).toBeGreaterThan(1)
  })
})
