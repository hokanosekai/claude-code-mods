import { describe, expect, test } from 'bun:test'

import { DOOR_POS, seatSpots } from './layout'
import { FLIGHT_MS, route, Scene, type Actor, type Helper } from './scene'
import { SPOTS } from './spots'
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
const world = (...list: SessionView[]) => {
  const m = new Map(list.map((s) => [s.pid, s]))
  const sc = new Scene()
  sc.sync(m.values(), true)
  return { sc, m }
}
const there = (w: Actor | Helper) => w.path.length === 0 && w.spot !== null && w.pos.gx === SPOTS[w.spot]!.at.gx && w.pos.gy === SPOTS[w.spot]!.at.gy
const working = (pid: number, seat: number, tool?: string, over: Partial<SessionView> = {}) => sv(pid, seat, { status: 'working', ...(tool ? { tool } : {}), ...over })

describe('moves by tool', () => {
  test('a read held for 2 s sends the actor to the shelf, 3 s without one brings it back', () => {
    const { sc, m } = world(working(1, 0, 'Read'))
    const a = sc.actors.get(1)!
    run(sc, m, 1500)
    expect(a.place).toBe('desk')
    run(sc, m, 1000)
    expect(a.place).toBe('read')
    run(sc, m, 8000)
    expect(there(a)).toBe(true)
    m.set(1, working(1, 0))
    run(sc, m, 2500)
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
  test('a permission wait counts as no tool: after 3 s the actor is back at its desk', () => {
    const { sc, m } = world(working(1, 0, 'Read'))
    run(sc, m, 3000)
    m.set(1, sv(1, 0, { status: 'waiting_perm', tool: 'Read' }))
    run(sc, m, 3500)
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
    run(sc, m, 4000)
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
