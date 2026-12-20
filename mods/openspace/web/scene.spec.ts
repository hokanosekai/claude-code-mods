import { describe, expect, test } from 'bun:test'

import { DOOR_POS, LIFT_POS, seatSpots } from './layout'
import { BREAK_MS, breakStart, COFFEE_MS, FLIGHT_MS, onBreak, PERIOD_MS, route, Scene, type Actor, type Helper } from './scene'
import { SPOTS, meetingSpot } from './spots'
import type { SessionView } from '../shared/wire'

import { sv } from './fixtures'

describe('Scene', () => {
  test('a new session walks in from the door to its seat', () => {
    const sc = new Scene()
    sc.sync([sv(1, 0)])
    const a = sc.actors.get(1)!
    expect(a.pos).toEqual(DOOR_POS)
    for (let i = 0; i < 200; i++) sc.step(100)
    expect(a.path.length).toBe(0)
    expect(a.pos).toEqual(seatSpots(0).stand)
  })
  test('sessions present at load are placed directly', () => {
    const sc = new Scene()
    sc.sync([sv(1, 3)], true)
    expect(sc.actors.get(1)!.pos).toEqual(seatSpots(3).stand)
  })
  test('a session that leaves walks out and disappears at the door', () => {
    const sc = new Scene()
    sc.sync([sv(1, 0)], true)
    sc.sync([])
    expect(sc.actors.get(1)!.leaving).toBe(true)
    for (let i = 0; i < 200; i++) sc.step(100)
    expect(sc.actors.has(1)).toBe(false)
  })
  test('a corridor session has no actor until it gets a seat', () => {
    const sc = new Scene()
    sc.sync([sv(1, null)])
    expect(sc.actors.has(1)).toBe(false)
    sc.sync([sv(1, 2)])
    expect(sc.actors.get(1)!.path.at(-1)).toEqual(seatSpots(2).stand)
  })
  test('a flight lives FLIGHT_MS then goes', () => {
    const sc = new Scene()
    sc.addFlight({ gx: 1, gy: 1 }, { gx: 5, gy: 1 }, 0)
    sc.prune(FLIGHT_MS - 1)
    expect(sc.flights.length).toBe(1)
    sc.prune(FLIGHT_MS + 1)
    expect(sc.flights.length).toBe(0)
  })
  test('route ends exactly on the target', () => {
    const r = route(DOOR_POS, seatSpots(5).stand)
    expect(r.at(-1)).toEqual(seatSpots(5).stand)
  })
})

let now = 100_000
const run = (sc: Scene, m: Map<number, SessionView>, ms: number) => {
  for (let t = 0; t < ms; t += 100) {
    now += 100
    sc.tick(m, now)
    sc.step(100)
  }
}
const world = (...list: SessionView[]) => worldWith({}, ...list)
const worldWith = (opts: { coffeeMs?: number }, ...list: SessionView[]) => {
  const m = new Map(list.map((s) => [s.pid, s]))
  const sc = new Scene(opts)
  sc.sync(m.values(), true)
  return { sc, m }
}
const MIN = 60_000
const there = (w: Actor | Helper) => w.path.length === 0 && w.spot !== null && w.pos.gx === SPOTS[w.spot]!.at.gx && w.pos.gy === SPOTS[w.spot]!.at.gy
const working = (pid: number, seat: number, tool?: string, over: Partial<SessionView> = {}) => sv(pid, seat, { status: 'working', ...(tool ? { tool } : {}), ...over })

describe('moves by tool', () => {
  test('a read held for 2 s sends the actor to the shelf, 5 s without one brings it back', () => {
    const { sc, m } = world(working(1, 0, 'Read'))
    const a = sc.actors.get(1)!
    run(sc, m, 1500)
    expect(a.place).toBe('desk')
    run(sc, m, 1000)
    expect(a.place).toBe('read')
    run(sc, m, 8000)
    expect(there(a)).toBe(true)
    m.set(1, working(1, 0))
    run(sc, m, 4500)
    expect(a.place).toBe('read')
    run(sc, m, 1000)
    expect(a.place).toBe('desk')
    run(sc, m, 8000)
    expect(a.pos).toEqual(seatSpots(0).stand)
    expect(a.spot).toBeNull()
  })
  test('web goes to a window, plan to the whiteboard, Bash stays at the desk', () => {
    const { sc, m } = world(working(1, 0, 'WebFetch'), working(2, 1, 'TodoWrite'), working(3, 2, 'Bash'))
    run(sc, m, 3000)
    expect(sc.actors.get(1)!.place).toBe('web')
    expect(sc.actors.get(2)!.place).toBe('plan')
    expect(sc.actors.get(3)!.place).toBe('desk')
    expect(SPOTS[sc.actors.get(1)!.spot!]!.kind).toBe('web')
    expect(SPOTS[sc.actors.get(2)!.spot!]!.kind).toBe('plan')
  })
  test('the nearest free spot is taken, two actors never share one', () => {
    const { sc, m } = world(working(1, 0, 'Grep'), working(2, 2, 'Glob'))
    run(sc, m, 3000)
    const [a, b] = [sc.actors.get(1)!, sc.actors.get(2)!]
    expect(a.place).toBe('read')
    expect(b.place).toBe('read')
    expect(a.spot).not.toBe(b.spot)
  })
  test('with no free spot of the kind the actor stays at its desk, and gets one when it frees up', () => {
    const { sc, m } = world(working(1, 0, 'Read'), working(2, 1, 'Read'), working(3, 2, 'Read'), working(4, 3, 'Read'))
    run(sc, m, 3500)
    const places = [1, 2, 3, 4].map((p) => sc.actors.get(p)!.place)
    expect(places.filter((p) => p === 'read').length).toBe(3)
    expect(places.filter((p) => p === 'desk').length).toBe(1)
    m.delete(1)
    sc.sync(m.values())
    run(sc, m, 6000)
    expect([2, 3, 4].map((p) => sc.actors.get(p)!.place)).toEqual(['read', 'read', 'read'])
  })
  test('a stale session is frozen where it is', () => {
    const { sc, m } = world(working(1, 0, 'Read'))
    run(sc, m, 3000)
    const a = sc.actors.get(1)!
    m.set(1, sv(1, 0, { status: 'stale' }))
    run(sc, m, 10_000)
    expect(a.place).toBe('read')
  })
  test('a permission wait sends the actor back to its desk at once', () => {
    const { sc, m } = world(working(1, 0, 'Read'))
    run(sc, m, 3000)
    m.set(1, sv(1, 0, { status: 'waiting_perm', tool: 'Read' }))
    run(sc, m, 300)
    expect(sc.actors.get(1)!.place).toBe('desk')
  })
})

describe('subagent walkers', () => {
  const agent = (id: string, tool?: string) => ({ id, type: 'Explore', desc: 'd', startedAt: 0, ...(tool ? { tool } : {}) })
  test('a subagent stands at its home, goes to the window on its own tool, the owner stays', () => {
    const { sc, m } = world(working(1, 0, undefined, { agents: [agent('a1', 'WebFetch')] }))
    const h = sc.helpers.get('1:a1')!
    expect(h.pos).toEqual(seatSpots(0).agents[0]!)
    run(sc, m, 3000)
    expect(h.place).toBe('web')
    expect(sc.actors.get(1)!.place).toBe('desk')
    run(sc, m, 8000)
    expect(there(h)).toBe(true)
    m.set(1, working(1, 0, undefined, { agents: [agent('a1')] }))
    run(sc, m, 5500)
    expect(h.place).toBe('desk')
  })
  test('a subagent that ends frees its spot and disappears', () => {
    const { sc, m } = world(working(1, 0, undefined, { agents: [agent('a1', 'Read')] }))
    run(sc, m, 3000)
    expect(sc.helpers.get('1:a1')!.place).toBe('read')
    m.set(1, working(1, 0))
    run(sc, m, 200)
    expect(sc.helpers.size).toBe(0)
    // the three shelf spots are all free again: three readers get one each
    for (const [pid, seat] of [[2, 4], [3, 5], [4, 6]] as const) m.set(pid, working(pid, seat, 'Read'))
    sc.sync(m.values(), true)
    run(sc, m, 3000)
    expect([2, 3, 4].map((p) => sc.actors.get(p)!.place)).toEqual(['read', 'read', 'read'])
  })
  test('no subagent is drawn while its owner is still walking in', () => {
    const m = new Map([[1, working(1, 0, undefined, { agents: [agent('a1')] })]])
    const sc = new Scene()
    sc.sync(m.values())
    expect(sc.helpers.size).toBe(0)
    run(sc, m, 10_000)
    expect(sc.helpers.size).toBe(1)
  })
  test('a second subagent takes the second home spot', () => {
    const { sc } = world(working(1, 0, undefined, { agents: [agent('a1'), agent('a2')] }))
    expect(sc.helpers.get('1:a2')!.home).toEqual(seatSpots(0).agents[1]!)
  })
})

describe('coffee', () => {
  // idleSince that puts the session `into` ms after the start of its first break
  const idleIn = (pid: number, into: number, scale = 1) => now - (breakStart(pid, scale) + into)
  test('an idle session breaks after its jitter, for 3 minutes, then walks back to its desk', () => {
    const { sc, m } = world(sv(1, 0, { idleSince: idleIn(1, -90_000) }))
    const a = sc.actors.get(1)!
    run(sc, m, 30_000)
    expect(a.place).toBe('desk')
    run(sc, m, 90_000)
    expect(a.place).toBe('coffee')
    expect(there(a)).toBe(true)
    run(sc, m, BREAK_MS)
    expect(a.place).toBe('desk')
    run(sc, m, 20_000)
    expect(a.pos).toEqual(seatSpots(0).stand)
    expect(a.spot).toBeNull()
  })
  test('the second break starts one period after the first', () => {
    const { sc, m } = world(sv(1, 0, { idleSince: idleIn(1, BREAK_MS + 60_000) }))
    const a = sc.actors.get(1)!
    run(sc, m, 20_000)
    expect(a.place).toBe('desk')
    // 45 min after the first start, minus what already elapsed (BREAK_MS + 60 s + 20 s)
    expect(onBreak(breakStart(1) + PERIOD_MS - 1, 1)).toBe(false)
    expect(onBreak(breakStart(1) + PERIOD_MS, 1)).toBe(true)
    expect(onBreak(breakStart(1) + PERIOD_MS + BREAK_MS - 1, 1)).toBe(true)
    expect(onBreak(breakStart(1) + PERIOD_MS + BREAK_MS, 1)).toBe(false)
    const b = world(sv(1, 0, { idleSince: idleIn(1, PERIOD_MS - 5_000) }))
    run(b.sc, b.m, 20_000)
    expect(b.sc.actors.get(1)!.place).toBe('coffee')
  })
  test('the jitter is within 0 to 5 minutes, differs across pids and is stable per pid', () => {
    const starts = [1, 2, 3, 4, 5, 6, 7, 8].map((p) => breakStart(p))
    for (const s of starts) {
      expect(s).toBeGreaterThanOrEqual(COFFEE_MS)
      expect(s).toBeLessThan(COFFEE_MS + 5 * MIN)
    }
    expect(new Set(starts).size).toBeGreaterThan(1)
    expect(breakStart(3)).toBe(breakStart(3))
  })
  test('five share the machine, the sixth stays at its desk until a place is free', () => {
    const { sc, m } = world(...[0, 1, 2, 3, 4, 5].map((i) => sv(i + 1, i, { idleSince: idleIn(i + 1, 5_000) })))
    run(sc, m, 60_000)
    const at = [1, 2, 3, 4, 5, 6].map((p) => sc.actors.get(p)!)
    expect(at.filter((a) => a.place === 'coffee').length).toBe(5)
    expect(new Set(at.filter((a) => a.place === 'coffee').map((a) => a.spot)).size).toBe(5)
    expect(at.filter((a) => a.place === 'desk').length).toBe(1)
  })
  test('?coffee scaling: the Scene option scales jitter, break and period by coffeeMs / COFFEE_MS', () => {
    const scale = 20_000 / COFFEE_MS
    expect(breakStart(1, scale)).toBe(Math.round(breakStart(1) * scale))
    expect(breakStart(1, scale)).toBeGreaterThanOrEqual(20_000)
    expect(breakStart(1, scale)).toBeLessThan(30_000)
    const t = breakStart(1, scale)
    expect(onBreak(t + BREAK_MS * scale - 1, 1, scale)).toBe(true)
    expect(onBreak(t + BREAK_MS * scale, 1, scale)).toBe(false)
    expect(onBreak(t + PERIOD_MS * scale, 1, scale)).toBe(true)
    const { sc, m } = worldWith({ coffeeMs: 20_000 }, sv(1, 0, { idleSince: idleIn(1, 1_000, scale) }))
    run(sc, m, 300)
    expect(sc.actors.get(1)!.place).toBe('coffee')
    const late = worldWith({ coffeeMs: 20_000 }, sv(1, 0, { idleSince: now - 5_000 }))
    run(late.sc, late.m, 300)
    expect(late.sc.actors.get(1)!.place).toBe('desk')
  })
  test('a session that works again leaves the machine at once', () => {
    const { sc, m } = world(sv(1, 0, { idleSince: idleIn(1, 5_000) }))
    run(sc, m, 30_000)
    expect(sc.actors.get(1)!.place).toBe('coffee')
    m.set(1, working(1, 0))
    run(sc, m, 10_000)
    expect(sc.actors.get(1)!.place).toBe('desk')
    expect(sc.actors.get(1)!.pos).toEqual(seatSpots(0).stand)
  })
  test('never for a working session, a waiting one, one with no idle time, or a stale one', () => {
    const { sc, m } = world(working(1, 0, undefined, { idleSince: idleIn(1, 5_000) }), sv(2, 1, { status: 'waiting_perm', idleSince: idleIn(2, 5_000) }), sv(3, 2, { idleSince: null }))
    run(sc, m, 5000)
    expect([1, 2, 3].map((p) => sc.actors.get(p)!.place)).toEqual(['desk', 'desk', 'desk'])
    const g = world(sv(1, 0, { idleSince: idleIn(1, 5_000) }))
    run(g.sc, g.m, 60_000)
    g.m.set(1, sv(1, 0, { status: 'stale', idleSince: null }))
    run(g.sc, g.m, 20_000)
    expect(g.sc.actors.get(1)!.place).toBe('coffee')
  })
  test('a session that leaves frees its place at the machine', () => {
    const { sc, m } = world(...[0, 1, 2, 3, 4, 5].map((i) => sv(i + 1, i, { idleSince: idleIn(i + 1, 5_000) })))
    run(sc, m, 60_000)
    m.delete(1)
    sc.sync(m.values())
    run(sc, m, 30_000)
    expect([2, 3, 4, 5, 6].map((p) => sc.actors.get(p)!.place)).toEqual(['coffee', 'coffee', 'coffee', 'coffee', 'coffee'])
  })
})

describe('review fixes', () => {
  const agent = (id: string, tool?: string) => ({ id, type: 'Explore', desc: 'd', startedAt: 0, ...(tool ? { tool } : {}) })
  test('re-seating after a leave starts a fresh hysteresis', () => {
    const { sc, m } = world(working(1, 0, 'Read'))
    run(sc, m, 3000)
    expect(sc.actors.get(1)!.hyst.settled).toBe('read')
    sc.sync([])
    sc.sync(m.values())
    expect(sc.actors.get(1)!.hyst.settled).toBe('desk')
  })
  test('subagents of a leaving owner walk out to the door with it', () => {
    const { sc, m } = world(working(1, 0, undefined, { agents: [agent('a1')] }))
    sc.sync([])
    expect(sc.helpers.size).toBe(1)
    const h = sc.helpers.get('1:a1')!
    expect(h.leaving).toBe(true)
    run(sc, new Map(), 200)
    expect(sc.helpers.size).toBe(1)
    run(sc, new Map(), 15_000)
    expect(sc.helpers.size).toBe(0)
    expect(sc.actors.size).toBe(0)
  })
  test('a subagent tool counts only while the owner is working', () => {
    const { sc, m } = world(sv(1, 0, { status: 'idle', agents: [agent('a1', 'Read')] }))
    run(sc, m, 4000)
    expect(sc.helpers.get('1:a1')!.place).toBe('desk')
    m.set(1, sv(1, 0, { status: 'waiting_perm', agents: [agent('a1', 'Read')] }))
    run(sc, m, 4000)
    expect(sc.helpers.get('1:a1')!.place).toBe('desk')
  })
  test('a permission wait resets the hold: the actor must hold the kind again', () => {
    const { sc, m } = world(working(1, 0, 'Read'))
    run(sc, m, 3000)
    m.set(1, sv(1, 0, { status: 'waiting_perm', tool: 'Read' }))
    run(sc, m, 200)
    expect(sc.actors.get(1)!.place).toBe('desk')
    m.set(1, working(1, 0, 'Read'))
    run(sc, m, 1000)
    expect(sc.actors.get(1)!.place).toBe('desk')
  })
  test('hysteresis runs on the monotonic clock, not the wall clock', () => {
    const { sc, m } = world(working(1, 0, 'Read'))
    // wall jumps 10 s per frame (a clock step), the monotonic clock moves 100 ms
    for (let i = 0; i < 10; i++) { sc.tick(m, 1e12 + i * 10_000, 5000 + i * 100); sc.step(100) }
    expect(sc.actors.get(1)!.place).toBe('desk')
    for (let i = 10; i < 30; i++) { sc.tick(m, 1e12 + i * 10_000, 5000 + i * 100); sc.step(100) }
    expect(sc.actors.get(1)!.place).toBe('read')
  })
})

describe('look keys', () => {
  test('an actor keeps the session id and the model family, and keeps them while it walks out', () => {
    const sc = new Scene()
    sc.sync([sv(1, 0, { sid: 'abc', model: 'claude-opus-4-1' })], true)
    const a = sc.actors.get(1)!
    expect([a.key, a.family]).toEqual(['abc', 'opus'])
    sc.sync([sv(1, 0, { sid: 'abc', model: 'claude-haiku-4-5' })])
    expect(a.family).toBe('haiku')
    sc.sync([])
    expect(a.leaving).toBe(true)
    expect([a.key, a.family]).toEqual(['abc', 'haiku'])
  })
  test('without a session id the key is the pid', () => {
    const sc = new Scene()
    sc.sync([sv(9, 0, { sid: '' })], true)
    expect(sc.actors.get(9)!.key).toBe('9')
  })
  test('a subagent takes the model family of its session', () => {
    const sc = new Scene()
    const s = (model: string) => sv(1, 0, { model, agents: [{ id: 'g1', type: 'Explore', desc: '', startedAt: 0 }] })
    sc.sync([s('claude-sonnet-4-5')], true)
    expect(sc.helpers.get('1:g1')!.family).toBe('sonnet')
    sc.sync([s('claude-opus-4-1')])
    expect(sc.helpers.get('1:g1')!.family).toBe('opus')
  })
})

describe('pinned look key', () => {
  test('a session id arriving late re-keys once, then the key stays', () => {
    const sc = new Scene()
    sc.sync([sv(5, 0, { sid: '' })], true)
    const a = sc.actors.get(5)!
    expect(a.key).toBe('5')
    sc.sync([sv(5, 0, { sid: 'late-1' })])
    expect(a.key).toBe('late-1')
    sc.sync([sv(5, 0, { sid: 'other' })])
    expect(a.key).toBe('late-1')
    sc.sync([sv(5, 0, { sid: '' })])
    expect(a.key).toBe('late-1')
  })
  test('a session that starts with an id never falls back to the pid', () => {
    const sc = new Scene()
    sc.sync([sv(6, 0, { sid: 'first' })], true)
    sc.sync([sv(6, 0, { sid: '' })])
    expect(sc.actors.get(6)!.key).toBe('first')
  })
})

describe('floors', () => {
  test('two sessions on different floors take the same spot index: the spots are per floor', () => {
    const sc = new Scene()
    const sessions = new Map([
      [1, sv(1, 0, { status: 'working', tool: 'Read', floor: 0 })],
      [2, sv(2, 0, { status: 'working', tool: 'Read', floor: 1 })],
    ])
    sc.sync(sessions.values(), true)
    for (let t = 0; t <= 3000; t += 100) sc.tick(sessions, t, t)
    const a = sc.actors.get(1)!, b = sc.actors.get(2)!
    expect(a.spot).not.toBeNull()
    expect(b.spot).toBe(a.spot)
  })
  test('a session that changes floor is placed at its new seat', () => {
    const sc = new Scene()
    sc.setView(2) // neither floor is on screen
    sc.sync([sv(1, 0, { floor: 0 })], true)
    sc.sync([sv(1, 5, { floor: 1 })])
    const a = sc.actors.get(1)!
    expect(a.floor).toBe(1)
    expect(a.pos).toEqual(seatSpots(5).stand)
    expect(a.path.length).toBe(0)
  })
  test('its subagent follows it', () => {
    const sc = new Scene()
    const ag = [{ id: 'a', type: 'Explore', desc: '', startedAt: 0 }]
    sc.sync([sv(1, 0, { floor: 0, agents: ag })], true)
    sc.tick(new Map([[1, sv(1, 0, { floor: 0, agents: ag })]]), 0, 0)
    sc.sync([sv(1, 5, { floor: 1, agents: ag })])
    for (let i = 0; i < 300; i++) sc.step(100)
    expect(sc.helpers.get('1:a')!.floor).toBe(1)
  })
  test('settle snaps the walkers of the shown floor and leaves the others walking', () => {
    const sc = new Scene()
    sc.sync([sv(1, 0, { floor: 0 })])
    expect(sc.actors.get(1)!.path.length).toBeGreaterThan(0)
    sc.setView(1)
    expect(sc.actors.get(1)!.path.length).toBeGreaterThan(0)
    sc.setView(0)
    expect(sc.actors.get(1)!.pos).toEqual(seatSpots(0).stand)
    expect(sc.actors.get(1)!.path.length).toBe(0)
  })
})

describe('the lift', () => {
  const run = (sc: Scene, n = 300) => { for (let i = 0; i < n; i++) sc.step(100) }
  test('on screen, a session that changes floor walks to the lift and is gone from its floor on arrival', () => {
    const sc = new Scene()
    sc.setView(0)
    sc.sync([sv(1, 0, { floor: 0 })], true)
    sc.sync([sv(1, 5, { floor: 1 })])
    const a = sc.actors.get(1)!
    expect(a.floor).toBe(0)
    expect(a.riding).toBe(1)
    expect(a.target).toEqual(LIFT_POS)
    expect(a.path.length).toBeGreaterThan(0)
    run(sc)
    expect(a.floor).toBe(1)
    expect(a.riding).toBeNull()
    expect(a.pos).toEqual(seatSpots(5).stand) // the new floor is off screen: it is simply there
    expect(a.path.length).toBe(0)
  })
  test('when the new floor is on screen it comes out of the lift and walks to its seat', () => {
    const sc = new Scene()
    sc.setView(1)
    sc.sync([sv(1, 0, { floor: 0 })], true)
    sc.sync([sv(1, 5, { floor: 1 })])
    const a = sc.actors.get(1)!
    expect(a.floor).toBe(1)
    expect(a.pos).toEqual(LIFT_POS)
    expect(a.path.length).toBeGreaterThan(0)
    run(sc)
    expect(a.pos).toEqual(seatSpots(5).stand)
  })
  test('a floor not on screen plays nothing: both floors off screen, the avatar is at its seat at once', () => {
    const sc = new Scene()
    sc.setView(2)
    sc.sync([sv(1, 0, { floor: 0 })], true)
    sc.sync([sv(1, 5, { floor: 1 })])
    const a = sc.actors.get(1)!
    expect(a.floor).toBe(1)
    expect(a.pos).toEqual(seatSpots(5).stand)
    expect(a.path.length).toBe(0)
  })
  test('a session that arrives on a floor not on screen is at its seat at once, no walk from the door', () => {
    const sc = new Scene()
    sc.setView(0)
    sc.sync([sv(1, 0, { floor: 1 })])
    expect(sc.actors.get(1)!.pos).toEqual(seatSpots(0).stand)
    expect(sc.actors.get(1)!.path.length).toBe(0)
  })
  test('the subagents ride with their session', () => {
    const sc = new Scene()
    sc.setView(0)
    const ag = [{ id: 'a', type: 'Explore', desc: '', startedAt: 0 }]
    sc.sync([sv(1, 0, { floor: 0, agents: ag })], true)
    sc.tick(new Map([[1, sv(1, 0, { floor: 0, agents: ag })]]), 0, 0)
    sc.sync([sv(1, 5, { floor: 1, agents: ag })])
    const h = sc.helpers.get('1:a')!
    expect(h.riding).toBe(1)
    expect(h.target).toEqual(LIFT_POS)
    run(sc)
    expect(h.floor).toBe(1)
  })
  test('while it rides the avatar takes no tool spot', () => {
    const sc = new Scene()
    sc.setView(0)
    const s0 = sv(1, 0, { floor: 0 })
    sc.sync([s0], true)
    sc.sync([sv(1, 5, { floor: 1 })])
    sc.tick(new Map([[1, sv(1, 5, { floor: 1, status: 'working', tool: 'Read' })]]), 5000, 5000)
    expect(sc.actors.get(1)!.place).toBe('desk')
  })
  test('the viewer changing floor while it rides lets it arrive where it is going', () => {
    const sc = new Scene()
    sc.setView(0)
    sc.sync([sv(1, 0, { floor: 0 })], true)
    sc.sync([sv(1, 5, { floor: 1 })])
    sc.setView(1)
    const a = sc.actors.get(1)!
    expect(a.floor).toBe(1)
    expect(a.riding).toBeNull()
    expect(a.pos).toEqual(seatSpots(5).stand)
  })
  test('a session that leaves while it rides walks to the door', () => {
    const sc = new Scene()
    sc.setView(0)
    sc.sync([sv(1, 0, { floor: 0 })], true)
    sc.sync([sv(1, 5, { floor: 1 })])
    sc.sync([])
    const a = sc.actors.get(1)!
    expect(a.leaving).toBe(true)
    expect(a.riding).toBeNull()
    expect(a.target).toEqual(DOOR_POS)
    expect(a.path.length).toBeGreaterThan(0)
  })
  test('a quick 0 to 1 to 0 before arrival stops the ride and walks back to the seat', () => {
    const sc = new Scene()
    sc.setView(0)
    sc.sync([sv(1, 0, { floor: 0 })], true)
    sc.sync([sv(1, 0, { floor: 1 })])
    sc.sync([sv(1, 0, { floor: 0 })])
    const a = sc.actors.get(1)!
    expect(a.riding).toBeNull()
    run(sc)
    expect(a.floor).toBe(0)
    expect(a.riding).toBeNull()
    expect(a.pos).toEqual(seatSpots(0).stand)
  })
  test('a riding subagent of a departing session stops riding', () => {
    const sc = new Scene()
    sc.setView(0)
    const ag = [{ id: 'a', type: 'Explore', desc: '', startedAt: 0 }]
    sc.sync([sv(1, 0, { floor: 0, agents: ag })], true)
    sc.tick(new Map([[1, sv(1, 0, { floor: 0, agents: ag })]]), 0, 0)
    sc.sync([sv(1, 5, { floor: 1, agents: ag })])
    sc.sync([])
    const h = sc.helpers.get('1:a')!
    expect(h.riding).toBeNull()
    run(sc)
    expect(sc.helpers.size).toBe(0)
  })
  test('a seat remap while riding does not redirect the rider', () => {
    const sc = new Scene()
    sc.setView(0)
    sc.sync([sv(1, 0, { floor: 0 })], true)
    sc.sync([sv(1, 5, { floor: 1 })])
    sc.sync([sv(1, 6, { floor: 1 })])
    const a = sc.actors.get(1)!
    expect(a.riding).toBe(1)
    expect(a.target).toEqual(LIFT_POS)
    run(sc)
    expect(a.floor).toBe(1)
    expect(a.pos).toEqual(seatSpots(6).stand)
  })
  test('an instant sync places a floor change directly, no ride', () => {
    const sc = new Scene()
    sc.setView(0)
    sc.sync([sv(1, 0, { floor: 0 })], true)
    sc.sync([sv(1, 5, { floor: 1 })], true)
    const a = sc.actors.get(1)!
    expect(a.floor).toBe(1)
    expect(a.riding).toBeNull()
    expect(a.pos).toEqual(seatSpots(5).stand)
    expect(a.path.length).toBe(0)
  })
})

describe('meetings', () => {
  const agents = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `a${i}`, type: 'Explore', desc: '', startedAt: i }))
  const mk = (pid: number, seat: number, over: object = {}) => sv(pid, seat, { status: 'working', tool: 'Agent', agents: agents(2), ...over })
  const settleAll = (sc: Scene, m: Map<number, SessionView>, from = 0) => { for (let i = 0; i < 200; i++) { sc.tick(m, from + i * 100, from + i * 100); sc.step(100) } }
  test('a session waiting on its subagents sits at the head of a table, its subagents around it', () => {
    const sc = new Scene()
    const m = new Map([[1, mk(1, 0)]])
    sc.sync(m.values(), true)
    settleAll(sc, m)
    const a = sc.actors.get(1)!
    expect(a.place).toBe('meeting')
    expect(a.spot).toBe(meetingSpot(0, 0))
    expect(sc.helpers.get('1:a0')!.spot).toBe(meetingSpot(0, 1))
    expect(sc.helpers.get('1:a1')!.spot).toBe(meetingSpot(0, 2))
  })
  test('when the meeting ends everyone walks back to their desk', () => {
    const sc = new Scene()
    const m = new Map([[1, mk(1, 0)]])
    sc.sync(m.values(), true)
    settleAll(sc, m)
    m.set(1, mk(1, 0, { tool: undefined, status: 'idle' }))
    settleAll(sc, m, 100_000)
    expect(sc.actors.get(1)!.place).toBe('desk')
    expect(sc.actors.get(1)!.pos).toEqual(seatSpots(0).stand)
    expect(sc.helpers.get('1:a0')!.place).toBe('desk')
  })
  test('a subagent that starts during the meeting walks straight to the table', () => {
    const sc = new Scene()
    const m = new Map([[1, mk(1, 0, { agents: agents(1) })]])
    sc.sync(m.values(), true)
    settleAll(sc, m)
    m.set(1, mk(1, 0, { agents: agents(2) }))
    sc.sync(m.values())
    settleAll(sc, m, 100_000)
    expect(sc.helpers.get('1:a1')!.spot).toBe(meetingSpot(0, 2))
  })
  test('two meetings on floor 0 take two tables, a third stands around the first', () => {
    const sc = new Scene()
    const m = new Map([[1, mk(1, 0, { arrivedAt: 1 })], [2, mk(2, 4, { arrivedAt: 2 })], [3, mk(3, 8, { arrivedAt: 3 })]])
    sc.sync(m.values(), true)
    settleAll(sc, m)
    expect(sc.actors.get(1)!.spot).toBe(meetingSpot(0, 0))
    expect(sc.actors.get(2)!.spot).toBe(meetingSpot(1, 0))
    expect(sc.actors.get(3)!.spot).toBeNull()
    expect(sc.actors.get(3)!.place).toBe('meeting')
  })
  test('a repo floor has one table: the second meeting stands', () => {
    const sc = new Scene()
    sc.setView(1)
    const m = new Map([[1, mk(1, 0, { floor: 1, arrivedAt: 1 })], [2, mk(2, 4, { floor: 1, arrivedAt: 2 })]])
    sc.sync(m.values(), true)
    settleAll(sc, m)
    expect(sc.actors.get(1)!.spot).toBe(meetingSpot(0, 0))
    expect(sc.actors.get(2)!.spot).toBeNull()
  })
  test('helpers are capped by the desk homes (3), so a lone meeting always seats everybody', () => {
    const sc = new Scene()
    const m = new Map([[1, mk(1, 0, { agents: agents(7) })]])
    sc.sync(m.values(), true)
    settleAll(sc, m)
    const spots = [...sc.helpers.values()].map((h) => h.spot)
    expect(spots.length).toBe(3)
    expect(new Set(spots).size).toBe(3)
    expect(spots.includes(null)).toBe(false)
  })
  test('a meeting wins over a tool spot', () => {
    const sc = new Scene()
    const read = new Map([[1, sv(1, 0, { status: 'working', tool: 'Read' })]])
    sc.sync(read.values(), true)
    settleAll(sc, read)
    expect(sc.actors.get(1)!.place).toBe('read')
    const m = new Map([[1, mk(1, 0)]])
    settleAll(sc, m, 100_000)
    expect(sc.actors.get(1)!.place).toBe('meeting')
  })
  test('a permission asked during the meeting keeps the session at the table', () => {
    const sc = new Scene()
    const m = new Map([[1, mk(1, 0)]])
    sc.sync(m.values(), true)
    settleAll(sc, m)
    m.set(1, mk(1, 0, { status: 'waiting_perm' }))
    settleAll(sc, m, 100_000)
    expect(sc.actors.get(1)!.place).toBe('meeting')
  })
  test('the table is free again once its meeting is over', () => {
    const sc = new Scene()
    const m = new Map([[1, mk(1, 0, { arrivedAt: 1 })]])
    sc.sync(m.values(), true)
    settleAll(sc, m)
    m.set(1, mk(1, 0, { tool: undefined, status: 'idle', arrivedAt: 1 }))
    settleAll(sc, m, 100_000)
    m.set(1, mk(1, 0, { arrivedAt: 1 }))
    settleAll(sc, m, 200_000)
    expect(sc.actors.get(1)!.spot).toBe(meetingSpot(0, 0))
  })
})

describe('floor renumbering', () => {
  const at = (floor: number, over: Partial<SessionView> = {}) => sv(1, 5, { floor, repo: 'mono', ...over })
  test('2 -> 1 of the same repo on the viewed floor: silent, no ride, seated where it was', () => {
    const sc = new Scene()
    sc.setView(2)
    sc.sync([at(2)], true)
    sc.sync([at(1)])
    const a = sc.actors.get(1)!
    expect(a.floor).toBe(1)
    expect(a.riding).toBeNull()
    expect(a.path).toEqual([])
    expect(a.pos).toEqual(seatSpots(5).stand)
  })
  test('a real move 0 -> 1 still rides', () => {
    const sc = new Scene()
    sc.setView(0)
    sc.sync([at(0)], true)
    sc.sync([at(1)])
    expect(sc.actors.get(1)!.riding).toBe(1)
  })
  test('a repo change between two repo floors rides', () => {
    const sc = new Scene()
    sc.setView(2)
    sc.sync([at(2)], true)
    sc.sync([at(1, { repo: 'infra' })])
    expect(sc.actors.get(1)!.riding).toBe(1)
  })
  test('a spot taken keeps its place under the new floor key and the old key is free', () => {
    const sc = new Scene()
    sc.setView(2)
    const s = (floor: number) => new Map([[1, sv(1, 5, { floor, repo: 'mono', status: 'working', tool: 'Read' })]])
    let m = s(2)
    sc.sync(m.values(), true)
    sc.tick(m, 0, 0)
    sc.tick(m, 5000, 5000)
    const spot = sc.actors.get(1)!.spot
    expect(spot).not.toBeNull()
    m = s(1)
    sc.sync(m.values())
    sc.tick(m, 5100, 5100)
    expect(sc.actors.get(1)!.spot).toBe(spot)
    // another walker of the old floor 2 (renumbered from 3) can take the same kind of spot without a collision
    const m2 = new Map([[1, m.get(1)!], [2, sv(2, 9, { floor: 2, repo: 'infra', status: 'working', tool: 'Read' })]])
    sc.sync(m2.values(), true)
    sc.tick(m2, 5200, 5200)
    sc.tick(m2, 10_200, 10_200)
    expect(sc.actors.get(2)!.spot).not.toBeNull()
    expect(sc.actors.get(2)!.spot).not.toBe(sc.actors.get(1)!.spot)
  })
  test('a rider heading to a renumbered floor retargets without turning around', () => {
    const sc = new Scene()
    sc.setView(0)
    sc.sync([at(0)], true)
    sc.sync([at(2)])
    expect(sc.actors.get(1)!.riding).toBe(2)
    sc.sync([at(1)])
    const a = sc.actors.get(1)!
    expect(a.riding).toBe(1)
    expect(a.target).toEqual(LIFT_POS)
  })
  test('a subagent follows its owner silently', () => {
    const ag = [{ id: 'a', type: 'Explore', desc: '', startedAt: 0 }]
    const sc = new Scene()
    sc.setView(2)
    sc.sync([at(2, { agents: ag })], true)
    sc.tick(new Map([[1, at(2, { agents: ag })]]), 0, 0)
    sc.sync([at(1, { agents: ag })])
    const h = sc.helpers.get('1:a')!
    expect(h.floor).toBe(1)
    expect(h.riding).toBeNull()
  })
  test('a renumbering walker and one leaving the dissolved floor share a spot index: no key stuck, none freed by the other', () => {
    const sc = new Scene()
    sc.setView(1)
    const w = (pid: number, seat: number, floor: number, repo: string) => sv(pid, seat, { floor, repo, status: 'working', tool: 'Read' })
    let m = new Map([[1, w(1, 0, 1, 'a')], [2, w(2, 4, 2, 'b')]])
    sc.sync(m.values(), true)
    sc.tick(m, 0, 0)
    sc.tick(m, 5000, 5000)
    const s1 = sc.actors.get(1)!.spot
    const s2 = sc.actors.get(2)!.spot
    expect(s1).toBe(s2) // same index, floors 1 and 2
    m = new Map([[1, w(1, 0, 0, 'a')], [2, w(2, 4, 1, 'b')]]) // a dissolves, b moves down
    sc.sync(m.values())
    sc.tick(m, 5100, 5100)
    const keys = (sc as unknown as { taken: Map<string, unknown> }).taken
    expect(keys.get(`1:${s2}`)).toBe(sc.actors.get(2)!)
    expect(keys.has(`2:${s2}`)).toBe(false)
    for (let i = 0; i < 100; i++) sc.step(100)
    sc.tick(m, 20_000, 20_000)
    for (const [k, o] of keys) expect([...sc.actors.values()].some((a) => a === o && k === `${a.floor}:${a.spot}`)).toBe(true)
  })
  test('a rider 0 -> 2 arrives on floor 1 at its seat when floor 2 becomes 1', () => {
    const sc = new Scene()
    sc.setView(0)
    sc.sync([at(0)], true)
    sc.sync([at(2)])
    sc.sync([at(1)])
    for (let i = 0; i < 100; i++) sc.step(100)
    const a = sc.actors.get(1)!
    expect(a.floor).toBe(1)
    expect(a.riding).toBeNull()
  })
  test('a renumbered view with settle off leaves its walkers walking', () => {
    const sc = new Scene()
    sc.setView(0)
    sc.sync([at(0)], true)
    sc.sync([at(0, { seat: 9 })])
    const a = sc.actors.get(1)!
    const before = { ...a.pos }
    expect(a.path.length).toBeGreaterThan(0)
    sc.setView(0, false)
    expect(a.pos).toEqual(before)
    expect(a.path.length).toBeGreaterThan(0)
    sc.setView(0)
    expect(a.path.length).toBe(0)
  })
  test('the meeting continues across a renumber', () => {
    const mk = (floor: number) => sv(1, 0, { floor, repo: 'mono', status: 'working', tool: 'Agent', arrivedAt: 1, agents: [{ id: 'a0', type: 'Explore', desc: '', startedAt: 0 }, { id: 'a1', type: 'Explore', desc: '', startedAt: 1 }] })
    const sc = new Scene()
    sc.setView(2)
    let m = new Map([[1, mk(2)]])
    sc.sync(m.values(), true)
    for (let i = 0; i < 50; i++) { sc.tick(m, i * 100, i * 100); sc.step(100) }
    const slot = (sc as unknown as { meets: Map<number, { floor: number }> }).meets
    expect(slot.get(1)?.floor).toBe(2)
    m = new Map([[1, mk(1)]])
    sc.sync(m.values())
    for (let i = 50; i < 100; i++) { sc.tick(m, i * 100, i * 100); sc.step(100) }
    expect(slot.get(1)?.floor).toBe(1)
    const a = sc.actors.get(1)!
    expect(a.riding).toBeNull()
    expect(a.place).toBe('meeting')
  })
})

describe('meetings, lifecycle', () => {
  const agents = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `a${i}`, type: 'Explore', desc: '', startedAt: i }))
  const mk = (pid: number, seat: number, over: object = {}) => sv(pid, seat, { status: 'working', tool: 'Agent', agents: agents(2), ...over })
  const run = (sc: Scene, m: Map<number, SessionView>, from: number, ticks: number) => { for (let i = 0; i < ticks; i++) { sc.tick(m, from + i * 100, from + i * 100); sc.step(100) } }
  test('a session gone stale mid-meeting keeps its table: the next meeting never sits on its seat', () => {
    const sc = new Scene()
    const m = new Map([[1, mk(1, 0, { arrivedAt: 1 })]])
    sc.sync(m.values(), true)
    run(sc, m, 0, 100)
    m.set(1, mk(1, 0, { arrivedAt: 1, status: 'stale' }))
    run(sc, m, 10_000, 100)
    m.set(2, mk(2, 4, { arrivedAt: 2 }))
    sc.sync(m.values(), true)
    run(sc, m, 20_000, 100)
    expect(sc.actors.get(1)!.spot).toBe(meetingSpot(0, 0))
    expect(sc.actors.get(2)!.spot).toBe(meetingSpot(1, 0))
  })
  test('on a repo floor the next meeting stands when a stale avatar holds the only table', () => {
    const sc = new Scene()
    sc.setView(1)
    const m = new Map([[1, mk(1, 0, { floor: 1, arrivedAt: 1 })]])
    sc.sync(m.values(), true)
    run(sc, m, 0, 100)
    m.set(1, mk(1, 0, { floor: 1, arrivedAt: 1, status: 'stale' }))
    run(sc, m, 10_000, 100)
    m.set(2, mk(2, 4, { floor: 1, arrivedAt: 2 }))
    sc.sync(m.values(), true)
    run(sc, m, 20_000, 100)
    expect(sc.actors.get(2)!.spot).toBeNull()
    expect(sc.actors.get(2)!.place).toBe('meeting')
  })
  test('a walker leaving a meeting with no free spot of its next kind walks to its desk', () => {
    const sc = new Scene()
    const m = new Map([[1, mk(1, 0)]])
    sc.sync(m.values(), true)
    run(sc, m, 0, 100)
    const priv = sc as unknown as { taken: Map<string, unknown>; go: (w: unknown, want: string) => void }
    SPOTS.forEach((s, i) => { if (s.kind === 'read') priv.taken.set(`0:${i}`, {}) })
    priv.go(sc.actors.get(1)!, 'read')
    expect(sc.actors.get(1)!.place).toBe('desk')
    expect(sc.actors.get(1)!.spot).toBeNull()
  })
  test('a parallel tool that interrupts the meeting for 1 s does not end it, 3 s does', () => {
    const sc = new Scene()
    const m = new Map([[1, mk(1, 0)]])
    sc.sync(m.values(), true)
    run(sc, m, 0, 100)
    m.set(1, mk(1, 0, { tool: 'Read' }))
    run(sc, m, 10_000, 10)
    expect(sc.actors.get(1)!.place).toBe('meeting')
    m.set(1, mk(1, 0))
    run(sc, m, 11_000, 10)
    expect(sc.actors.get(1)!.place).toBe('meeting')
    expect(sc.actors.get(1)!.spot).toBe(meetingSpot(0, 0))
    m.set(1, mk(1, 0, { tool: 'Read' }))
    run(sc, m, 12_000, 30)
    expect(sc.actors.get(1)!.place).not.toBe('meeting')
  })
  test('a standing meeting takes a table when one frees on its floor', () => {
    const sc = new Scene()
    const m = new Map([[1, mk(1, 0, { arrivedAt: 1 })], [2, mk(2, 4, { arrivedAt: 2 })], [3, mk(3, 8, { arrivedAt: 3 })]])
    sc.sync(m.values(), true)
    run(sc, m, 0, 100)
    expect(sc.actors.get(3)!.spot).toBeNull()
    m.set(1, mk(1, 0, { arrivedAt: 1, tool: undefined, status: 'idle' }))
    run(sc, m, 10_000, 100)
    expect(sc.actors.get(3)!.spot).toBe(meetingSpot(0, 0))
  })
  test('a floor change mid-meeting frees the table and the avatar rides', () => {
    const sc = new Scene()
    const m = new Map([[1, mk(1, 0, { arrivedAt: 1 })]])
    sc.sync(m.values(), true)
    run(sc, m, 0, 100)
    m.set(1, mk(1, 0, { arrivedAt: 1, floor: 1 }))
    sc.sync(m.values())
    sc.tick(m, 10_000, 10_000)
    expect(sc.actors.get(1)!.riding).toBe(1)
    expect(sc.actors.get(1)!.place).toBe('desk')
    m.set(2, mk(2, 4, { arrivedAt: 2 }))
    sc.sync(m.values(), true)
    run(sc, m, 10_100, 100)
    expect(sc.actors.get(2)!.spot).toBe(meetingSpot(0, 0))
  })
  test('a subagent ending mid-meeting leaves, the others stay seated', () => {
    const sc = new Scene()
    const m = new Map([[1, mk(1, 0, { agents: agents(3) })]])
    sc.sync(m.values(), true)
    run(sc, m, 0, 100)
    m.set(1, mk(1, 0, { agents: [agents(3)[0]!, agents(3)[2]!] }))
    sc.sync(m.values())
    run(sc, m, 10_000, 100)
    expect(sc.helpers.has('1:a1')).toBe(false)
    expect(sc.helpers.get('1:a0')!.spot).toBe(meetingSpot(0, 1))
    expect(sc.helpers.get('1:a2')!.spot).toBe(meetingSpot(0, 2))
    expect(sc.actors.get(1)!.spot).toBe(meetingSpot(0, 0))
  })
  test('the owner leaving mid-meeting: everybody walks off and the table is free', () => {
    const sc = new Scene()
    const m = new Map([[1, mk(1, 0, { arrivedAt: 1 })]])
    sc.sync(m.values(), true)
    run(sc, m, 0, 100)
    m.delete(1)
    sc.sync(m.values())
    run(sc, m, 10_000, 200)
    expect(sc.actors.size).toBe(0)
    expect(sc.helpers.size).toBe(0)
    m.set(2, mk(2, 4, { arrivedAt: 2 }))
    sc.sync(m.values(), true)
    run(sc, m, 30_000, 100)
    expect(sc.actors.get(2)!.spot).toBe(meetingSpot(0, 0))
  })
})
