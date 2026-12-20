import { describe, expect, test } from 'bun:test'

import { floorInfos, floorFor, floorsOf, repoKey, type FloorSession } from './floors'

const s = (repo: string, arrivedAt: number, stale = false): FloorSession => ({ repo, cwdName: repo, arrivedAt, stale })

describe('floorsOf', () => {
  test('floor 0 alone while no repo has two live sessions', () => {
    expect(floorsOf([s('a', 1), s('b', 2)])).toEqual([{ n: 0, repo: null }])
    expect(floorsOf([])).toEqual([{ n: 0, repo: null }])
  })
  test('a repo with two live sessions gets a floor', () => {
    expect(floorsOf([s('a', 1), s('a', 2), s('b', 3)])).toEqual([{ n: 0, repo: null }, { n: 1, repo: 'a' }])
  })
  test('floors are ordered by the arrival of the second live session and numbered with no gap', () => {
    const fl = floorsOf([s('a', 1), s('b', 2), s('b', 5), s('a', 9)])
    expect(fl.map((f) => f.repo)).toEqual([null, 'b', 'a'])
    expect(fl.map((f) => f.n)).toEqual([0, 1, 2])
  })
  test('when a floor goes the ones above move down', () => {
    const all = [s('a', 1), s('b', 2), s('b', 5), s('a', 9)]
    expect(floorsOf(all.filter((x) => !(x.repo === 'b' && x.arrivedAt === 5))).map((f) => f.repo)).toEqual([null, 'a'])
  })
  test('a stale session does not make a floor but sits on its repo floor when there is one', () => {
    expect(floorsOf([s('a', 1), s('a', 2, true)])).toEqual([{ n: 0, repo: null }])
    const fl = floorsOf([s('a', 1), s('a', 2), s('a', 3, true)])
    expect(floorFor(fl, s('a', 3, true))).toBe(1)
    expect(floorFor(floorsOf([s('a', 1), s('a', 2, true)]), s('a', 2, true))).toBe(0)
  })
  test('the repo key is the repo, else the folder name; a session with neither is on floor 0', () => {
    expect(repoKey({ repo: 'mono', cwdName: 'app' })).toBe('mono')
    expect(repoKey({ repo: '', cwdName: 'app' })).toBe('app')
    const fl = floorsOf([{ repo: '', cwdName: 'x', arrivedAt: 1, stale: false }, { repo: '', cwdName: 'x', arrivedAt: 2, stale: false }])
    expect(fl.map((f) => f.repo)).toEqual([null, 'x'])
    expect(floorFor(fl, { repo: '', cwdName: '' })).toBe(0)
  })
  test('floorInfos counts every session on its floor, stale ones too', () => {
    const all = [s('a', 1), s('a', 2), s('a', 3, true), s('b', 4)]
    expect(floorInfos(floorsOf(all), all)).toEqual([{ n: 0, repo: null, count: 1 }, { n: 1, repo: 'a', count: 3 }])
  })
})
