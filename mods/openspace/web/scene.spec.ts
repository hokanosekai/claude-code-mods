import { describe, expect, test } from 'bun:test'

import type { SessionView } from '../shared/wire'
import { DOOR_POS, seatSpots } from './layout'
import { FLIGHT_MS, route, Scene } from './scene'

const sv = (pid: number, seat: number | null): SessionView => ({ pid, displayName: `s${pid}`, cwdName: '', model: '', status: 'idle', seat, agents: [], ctxTokens: 0, ctxWindow: 0, cost: 0, arrivedAt: 0, recent: [] })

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
