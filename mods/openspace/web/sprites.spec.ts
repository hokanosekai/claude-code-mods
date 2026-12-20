import { describe, expect, test } from 'bun:test'

import type { SessionView } from '../shared/wire'
import { CANVAS_H, CANVAS_W, rugColor, TABLES } from './layout'
import { Scene } from './scene'
import { phaseOf, type Pose } from './anim'
import { lightAt } from './daycycle'
import { deskItems } from './desk'
import { Effects } from './effects'
import { lookOf } from './look'
import { at, drawFrame, drawRoom, glyphOf, overlay, Painter } from './sprites'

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
  overlay(p, pose, t, 10, 5, lookOf('sid-1'), flip)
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

describe('look by model', () => {
  const torso = (model: string) => {
    const p = new Painter(CANVAS_W, CANVAS_H)
    const sc = new Scene()
    const m = new Map([[1, sv(1, 0, { model, status: 'idle' })]])
    sc.sync(m.values(), true)
    sc.actors.get(1)!.pos = { gx: 8, gy: 6.5 } // in the aisle, away from any desk
    const box = drawFrame(p, sc, m, 0).find((h) => h.kind === 'session')!.box
    const i = ((box.y + 13) * p.w + box.x + 6) * 4
    return [p.data[i], p.data[i + 1], p.data[i + 2]]
  }
  test('the top of an avatar takes the colour of its model family', () => {
    expect(torso('claude-opus-4-1')).toEqual([0x8a, 0x5c, 0xc4])
    expect(torso('claude-sonnet-4-5')).toEqual([0x3d, 0x7b, 0xe0])
    expect(torso('claude-haiku-4-5')).toEqual([0x3c, 0xb3, 0x71])
    expect(torso('')).toEqual([0x8d, 0x96, 0xa8])
  })
})

describe('walk, back view, badge', () => {
  const pix = (p: Painter, x: number, y: number) => [...p.data.slice((y * p.w + x) * 4, (y * p.w + x) * 4 + 3)]
  const INK_RGB = [0x1c, 0x1a, 0x24]
  const walkerAt = (t: number) => {
    const p = new Painter(CANVAS_W, CANVAS_H)
    const sc = new Scene()
    const m = new Map([[1, sv(1, 5)]])
    sc.sync(m.values())
    const box = drawFrame(p, sc, m, t).find((h) => h.kind === 'session')!.box // the avatar only: the monitors of the room animate too
    let h = 0
    for (let y = box.y; y < box.y + box.h; y++) for (let x = box.x; x < box.x + box.w; x++) for (let k = 0; k < 3; k++) h = (Math.imul(h, 31) + (p.data[(y * p.w + x) * 4 + k] as number)) | 0
    return h
  }
  test('the four walk frames are three different pictures: stand, left step, stand, right step', () => {
    expect(new Set([0, 150, 300, 450].map(walkerAt)).size).toBe(3)
    expect(walkerAt(0)).toBe(walkerAt(300))
    expect(walkerAt(0)).toBe(walkerAt(600))
  })
  test('walking towards the back walls shows the back of the head, towards the viewer the face', () => {
    const eyes = (to: { gx: number; gy: number }) => {
      const p = new Painter(CANVAS_W, CANVAS_H)
      const sc = new Scene()
      const m = new Map([[1, sv(1, 5)]])
      sc.sync(m.values(), true)
      const a = sc.actors.get(1)!
      a.pos = { gx: 8, gy: 6 }
      a.path = [to]
      const box = drawFrame(p, sc, m, 0).find((h) => h.kind === 'session')!.box
      return pix(p, box.x + 4, box.y + 6)
    }
    expect(eyes({ gx: 8, gy: 7 })).toEqual(INK_RGB)
    expect(eyes({ gx: 8, gy: 5 })).not.toEqual(INK_RGB)
  })
  test('a subagent wears a badge in the colour of its session rug', () => {
    const p = new Painter(CANVAS_W, CANVAS_H)
    const sc = new Scene()
    const m = new Map([[1, sv(1, 0, { repo: 'infra', agents: [{ id: 'a', type: 'Explore', desc: '', startedAt: 0 }] })]])
    sc.sync(m.values(), true)
    const box = drawFrame(p, sc, m, 0).find((h) => h.kind === 'agent')!.box
    const c = rugColor('infra')
    expect(pix(p, box.x + 4, box.y + 9)).toEqual([parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)])
    expect(pix(p, box.x + 3, box.y + 9)).toEqual(INK_RGB)
  })
  test('a session at the whiteboard writes with a raised arm, at the shelf it shows its back', () => {
    const at = (tool: string, t: number) => {
      const p = new Painter(CANVAS_W, CANVAS_H)
      const sc = new Scene()
      const m = new Map([[1, sv(1, 5, { tool, repo: 'r' })]])
      sc.sync(m.values(), true)
      for (let i = 0; i < 120; i++) { sc.tick(m, 100_000 + i * 100); sc.step(100) }
      const hit = drawFrame(p, sc, m, t).find((h) => h.kind === 'session')!
      return { hit, sig: sig(p.data) }
    }
    expect(at('TodoWrite', 0).hit.box.w).toBe(16)
    expect(at('TodoWrite', 0).sig).not.toBe(at('TodoWrite', 160).sig)
    expect(at('Read', 0).hit.box.w).toBe(14)
  })
})

describe('light and shadow', () => {
  const room = (minutes: number) => {
    const p = new Painter(CANVAS_W, CANVAS_H)
    drawRoom(p, lightAt(minutes))
    return p.data
  }
  test('the default room is the daylight room', () => {
    const p = new Painter(CANVAS_W, CANVAS_H)
    drawRoom(p)
    expect(p.data).toEqual(room(12 * 60))
  })
  test('the windows follow the day, the clock follows the minute', () => {
    expect(sig(room(13 * 60))).not.toBe(sig(room(3 * 60)))
    expect(sig(room(13 * 60))).not.toBe(sig(room(19 * 60 + 30)))
    expect(sig(room(13 * 60))).toBe(sig(room(13 * 60)))
    expect(sig(room(13 * 60))).not.toBe(sig(room(13 * 60 + 5)))
  })
  test('a night frame is darker than a day frame, but only when it is given the light', () => {
    const s = sv(1, 0, { tool: 'Bash' })
    const sc = new Scene()
    const m = new Map([[1, s]])
    sc.sync(m.values(), true)
    const lum = (d: Uint8ClampedArray) => { let t = 0; for (let i = 0; i < d.length; i += 4) t += d[i] as number; return t }
    const day = new Painter(CANVAS_W, CANVAS_H), night = new Painter(CANVAS_W, CANVAS_H), plain = new Painter(CANVAS_W, CANVAS_H)
    drawRoom(day); drawFrame(day, sc, m, 0, new Map(), { light: lightAt(13 * 60) })
    drawRoom(night, lightAt(3 * 60)); drawFrame(night, sc, m, 0, new Map(), { light: lightAt(3 * 60) })
    drawRoom(plain); drawFrame(plain, sc, m, 0)
    expect(lum(night.data)).toBeLessThan(lum(day.data) * 0.7)
    expect(day.data).toEqual(plain.data)
  })
  test('an avatar casts a shadow on the floor that moves with it', () => {
    const at2 = (gx: number, gy: number) => {
      const p = new Painter(CANVAS_W, CANVAS_H)
      drawRoom(p)
      const sc = new Scene()
      const m = new Map([[1, sv(1, 5)]])
      sc.sync(m.values(), true)
      const a = sc.actors.get(1)!
      a.pos = { gx, gy }
      drawFrame(p, sc, m, 0)
      const empty = new Painter(CANVAS_W, CANVAS_H)
      drawRoom(empty)
      drawFrame(empty, new Scene(), new Map(), 0)
      const [x, y] = at(gx, gy)
      const i = ((Math.round(y) + 1) * p.w + Math.round(x)) * 4
      return [p.data[i] as number, empty.data[i] as number]
    }
    const [withActor, without] = at2(8, 6.5)
    expect(withActor).toBeLessThan(without)
    const [elsewhere, elsewhereEmpty] = at2(11.5, 6.5)
    expect(elsewhere).toBeLessThan(elsewhereEmpty)
  })
})

describe('living desks', () => {
  const frame = (views: SessionView[], now = 0, opts: Parameters<typeof drawFrame>[5] = {}) => {
    const p = new Painter(CANVAS_W, CANVAS_H)
    const sc = new Scene()
    const m = new Map(views.map((v) => [v.pid, v]))
    sc.sync(m.values(), true)
    drawRoom(p)
    drawFrame(p, sc, m, now, new Map(), opts)
    return p
  }
  const has = (p: Painter, hex: string) => {
    const r = parseInt(hex.slice(1, 3), 16), g = parseInt(hex.slice(3, 5), 16), b = parseInt(hex.slice(5, 7), 16)
    for (let i = 0; i < p.data.length; i += 4) if (p.data[i] === r && p.data[i + 1] === g && p.data[i + 2] === b && p.data[i + 3] === 255) return true
    return false
  }
  test('the monitor shows what the session is doing', () => {
    const on = (over: Partial<SessionView>) => frame([sv(1, 0, { repo: 'r', ...over })])
    expect(has(on({ status: 'working', tool: 'Bash' }), '#7dff9a')).toBe(true)
    expect(has(on({ status: 'working', tool: 'Edit' }), '#7dd3fc')).toBe(true)
    expect(has(on({ status: 'working', tool: 'Edit' }), '#7dff9a')).toBe(false)
    expect(has(on({ status: 'working', tool: 'WebFetch' }), '#e9eef7')).toBe(true)
    expect(has(on({ status: 'idle' }), '#8da2ff')).toBe(true)
    expect(has(on({ status: 'idle' }), '#7dff9a')).toBe(false)
    expect(has(frame([]), '#8da2ff')).toBe(false)
    expect(has(on({ status: 'stale' }), '#8da2ff')).toBe(false)
  })
  test('a desk keeps its items, with or without a session', () => {
    const seatWith = (item: string) => Array.from({ length: 16 }, (_, i) => i).find((i) => (deskItems(i) as string[]).includes(item))!
    const paper = seatWith('paper')
    const without = Array.from({ length: 16 }, (_, i) => i).find((i) => !(deskItems(i) as string[]).includes('paper'))!
    expect(has(frame([sv(1, paper, { repo: 'r' })]), '#9a9aae')).toBe(true)
    expect(has(frame([sv(1, without, { repo: 'r' })]), '#9a9aae')).toBe(true) // the other desks still have theirs
    expect(has(frame([]), '#9a9aae')).toBe(true)
  })
  test('a lamp is lit at night and not by day', () => {
    const night = { ...lightAt(3 * 60), mul: [1, 1, 1] as [number, number, number] } // no tint: the colours can be read back
    expect(has(frame([], 0, { light: night }), '#fff3a0')).toBe(true)
    expect(has(frame([], 0, { light: lightAt(13 * 60) }), '#fff3a0')).toBe(false)
    expect(has(frame([], 0, { light: lightAt(13 * 60) }), '#f4c430')).toBe(true)
  })
  test('by night a typing avatar lights its face and its desk, by day nothing is added', () => {
    const typist = [sv(1, 5, { repo: 'r', status: 'working', tool: 'Bash' })]
    const noTint = (minutes: number) => ({ ...lightAt(minutes), mul: [1, 1, 1] as [number, number, number] })
    const lit = frame(typist, 0, { light: noTint(3 * 60) }).data
    const dark = frame(typist, 0, { light: { ...noTint(3 * 60), night: 0 } }).data
    expect(lit).not.toEqual(dark)
    expect(frame(typist, 0, { light: noTint(13 * 60) }).data).toEqual(dark)
  })
})

describe('effects in the frame', () => {
  test('a sparkle, a puff of smoke and confetti are drawn over the avatar they belong to', () => {
    const s = sv(1, 0, { repo: 'r', status: 'idle' })
    const draw = (effects?: Effects, now = 100) => {
      const p = new Painter(CANVAS_W, CANVAS_H)
      const sc = new Scene()
      const m = new Map([[1, s]])
      sc.sync(m.values(), true)
      drawFrame(p, sc, m, now, new Map(), { effects })
      let h = 0 // every byte: an effect is a handful of pixels
      for (const b of p.data) h = (Math.imul(h, 31) + b) | 0
      return h
    }
    const base = draw()
    const spark = new Effects()
    spark.observe(sv(1, 0, { status: 'working' }), s, 0)
    expect(draw(spark)).not.toBe(base)
    const smoke = new Effects()
    smoke.observe(sv(1, 0, { status: 'idle' }), sv(1, 0, { status: 'idle', lastToolFailedAt: 4 }), 0)
    expect(draw(smoke)).not.toBe(base)
    const confetti = new Effects()
    confetti.observe(sv(1, 0, { status: 'idle' }), sv(1, 0, { status: 'working' }), 0)
    confetti.observe(sv(1, 0, { status: 'working' }), s, 11 * 60_000) // the frame clock: a turn of 11 minutes
    const late = 11 * 60_000 + 100
    expect(draw(confetti, late)).not.toBe(draw(undefined, late))
    expect(draw(confetti, late)).not.toBe(draw(spark, late - 11 * 60_000 + 0)) // another kind of effect, another picture
    expect(draw(new Effects())).toBe(base)
  })
})

describe('selection outline', () => {
  test('the selected avatar gets a light outline, its subagents a dimmer one, the others none', () => {
    const view = { ...sv(1, 0, { repo: 'r' }), agents: [{ id: 'a', type: 'Explore', desc: 'x', tool: 'Read', startedAt: 0 }] } as SessionView
    const run = (selected: number | null) => {
      const p = new Painter(CANVAS_W, CANVAS_H)
      const sc = new Scene()
      const m = new Map([[1, view]])
      sc.sync(m.values(), true)
      drawFrame(p, sc, m, 0, new Map(), { selected })
      return p
    }
    const count = (p: Painter) => { let n = 0; for (let i = 0; i < p.data.length; i += 4) if (p.data[i] === 0xff && p.data[i + 1] === 0xf3 && p.data[i + 2] === 0xa0) n++; return n }
    expect(count(run(null))).toBe(0)
    expect(count(run(2))).toBe(0)
    expect(count(run(1))).toBeGreaterThan(15) // a seated avatar is half behind its desk
  })
})

describe('meeting rooms', () => {
  const top = (floor: number, t: number): number[] => {
    const p = new Painter(CANVAS_W, CANVAS_H)
    drawRoom(p)
    drawFrame(p, new Scene(), new Map(), 0, new Map(), { floor })
    const tb = TABLES[t] as (typeof TABLES)[number]
    const [x, y] = at(tb.gx + 1, tb.gy + 0.5, 11)
    const i = (Math.round(y) * CANVAS_W + Math.round(x)) * 4
    return [...p.data.slice(i, i + 3)]
  }
  test('floor 0 has two tables, a repo floor one', () => {
    const wood = [0xd9, 0xc7, 0xa0]
    expect(top(0, 0)).toEqual(wood)
    expect(top(0, 1)).toEqual(wood)
    expect(top(1, 0)).toEqual(wood)
    expect(top(1, 1)).not.toEqual(wood)
  })
})

describe('floor filter', () => {
  test('a frame shows only the avatars of the floor it is asked for', () => {
    const p = new Painter(CANVAS_W, CANVAS_H)
    const sc = new Scene()
    const sessions = new Map([[1, sv(1, 0, { floor: 0 })], [2, sv(2, 0, { floor: 1 })]])
    sc.sync(sessions.values(), true)
    expect(drawFrame(p, sc, sessions, 0, new Map(), { floor: 1 }).map((h) => h.pid)).toEqual([2])
    expect(drawFrame(p, sc, sessions, 0, new Map(), { floor: 0 }).map((h) => h.pid)).toEqual([1])
  })
})

describe('floor filter, flights and helpers', () => {
  const count = (floor: number, setup: (sc: Scene) => void): number => {
    const p = new Painter(CANVAS_W, CANVAS_H)
    const sc = new Scene()
    setup(sc)
    drawFrame(p, sc, new Map(), 500, new Map(), { floor })
    return opaque(p)
  }
  test('a flight between floor-1 sessions is not drawn on floor 0, one between floor-0 sessions is', () => {
    const none = count(0, () => {})
    expect(count(0, (sc) => sc.addFlight({ gx: 3, gy: 6 }, { gx: 7, gy: 6 }, 0, 1, 1))).toBe(none)
    expect(count(0, (sc) => sc.addFlight({ gx: 3, gy: 6 }, { gx: 7, gy: 6 }, 0, 0, 0))).not.toBe(none)
    expect(count(1, (sc) => sc.addFlight({ gx: 3, gy: 6 }, { gx: 7, gy: 6 }, 0, 1, 1))).not.toBe(count(1, () => {}))
  })
  test('a flight between two floors is drawn on neither', () => {
    const none = count(0, () => {})
    expect(count(0, (sc) => sc.addFlight({ gx: 3, gy: 6 }, { gx: 7, gy: 6 }, 0, 0, 1))).toBe(none)
  })
  test('the subagents of a floor-1 session are not drawn on floor 0', () => {
    const p = new Painter(CANVAS_W, CANVAS_H)
    const sc = new Scene()
    const ag = [{ id: 'a', type: 'Explore', desc: '', startedAt: 0 }]
    const sessions = new Map([[1, sv(1, 0, { floor: 1, agents: ag })]])
    sc.sync(sessions.values(), true)
    sc.tick(sessions, 0, 0)
    expect(sc.helpers.size).toBe(1)
    expect(drawFrame(p, sc, sessions, 0, new Map(), { floor: 0 })).toEqual([])
    expect(drawFrame(p, sc, sessions, 0, new Map(), { floor: 1 }).some((h) => h.kind === 'agent')).toBe(true)
  })
})
