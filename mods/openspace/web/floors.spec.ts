import { describe, expect, test } from 'bun:test'

import type { FloorInfo } from '../shared/wire'
import { FAIL_ALERT_MS, flightFloors, floorChoice, resolveFloor, slabsOf, slabTitle, slideFrames, stepFloor } from './floors'

const F = (n: number, repo: string | null = null, count = 1): FloorInfo => ({ n, repo, count })
const floors = [F(0), F(1, 'mono', 2), F(2, 'infra', 3)]

describe('floorChoice', () => {
  test('the stored floor when it exists, else the shared floor', () => {
    expect(floorChoice('2', floors)).toBe(2)
    expect(floorChoice('3', floors)).toBe(0)
    expect(floorChoice(null, floors)).toBe(0)
    expect(floorChoice('x', floors)).toBe(0)
    expect(floorChoice('1.5', floors)).toBe(0)
  })
})

describe('stepFloor', () => {
  test('PageUp goes one floor up, PageDown one down, never past the ends', () => {
    expect(stepFloor(0, floors, 1)).toBe(1)
    expect(stepFloor(1, floors, 1)).toBe(2)
    expect(stepFloor(2, floors, 1)).toBe(2)
    expect(stepFloor(1, floors, -1)).toBe(0)
    expect(stepFloor(0, floors, -1)).toBe(0)
  })
  test('a floor that is not there steps to the shared floor', () => expect(stepFloor(7, floors, 1)).toBe(0))
})

describe('slabsOf', () => {
  const sv = (floor: number, over: object = {}) => ({ floor, status: 'working' as const, lastToolFailedAt: null as number | null, ...over })
  test('top floor first, the current one flagged, counts and repos carried over', () => {
    const slabs = slabsOf(floors, [], 1, 0)
    expect(slabs.map((s) => s.n)).toEqual([2, 1, 0])
    expect(slabs.map((s) => s.current)).toEqual([false, true, false])
    expect(slabs[1]).toMatchObject({ repo: 'mono', count: 2 })
  })
  test('a slab is in alert while a session there waits on a permission', () => {
    const slabs = slabsOf(floors, [sv(2, { status: 'waiting_perm' }), sv(1)], 0, 1000)
    expect(slabs.map((s) => s.alert)).toEqual([true, false, false])
  })
  test('a failed tool call alerts for 10 seconds, then no more', () => {
    expect(slabsOf(floors, [sv(1, { lastToolFailedAt: 1000 })], 0, 1000 + FAIL_ALERT_MS - 1).find((s) => s.n === 1)!.alert).toBe(true)
    expect(slabsOf(floors, [sv(1, { lastToolFailedAt: 1000 })], 0, 1000 + FAIL_ALERT_MS).find((s) => s.n === 1)!.alert).toBe(false)
  })
})

describe('labels and slide', () => {
  test('the title is the repo and the session count', () => {
    expect(slabTitle({ repo: 'mono', count: 2 })).toBe('mono · 2 sessions')
    expect(slabTitle({ repo: null, count: 1 })).toBe('shared floor · 1 session')
  })
  test('the new floor slides in from below when going up and from above when going down', () => {
    expect(slideFrames(1)[0]!.transform).toBe('translateY(14%)')
    expect(slideFrames(-1)[0]!.transform).toBe('translateY(-14%)')
    expect(slideFrames(1).at(-1)).toEqual({ transform: 'none', opacity: 1 })
  })
})

describe('resolveFloor', () => {
  test('the viewed floor while it exists, else the shared floor', () => {
    expect(resolveFloor(2, floors)).toBe(2)
    expect(resolveFloor(5, floors)).toBe(0)
  })
})

describe('flightFloors', () => {
  const known = new Map([[1, 0], [2, 1], [3, 1]])
  const of = (pid: number) => known.get(pid)
  test('each end takes its last known floor, so a session that just left keeps its own', () => {
    expect(flightFloors(2, 3, of)).toEqual([1, 1])
    expect(flightFloors(1, 2, of)).toEqual([0, 1])
  })
  test('a flight to the door uses the sender floor, an unknown sender the shared floor', () => {
    expect(flightFloors(2, null, of)).toEqual([1, 1])
    expect(flightFloors(9, null, of)).toEqual([0, 0])
    expect(flightFloors(2, 9, of)).toEqual([1, 1])
  })
})
