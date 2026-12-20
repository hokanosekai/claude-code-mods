import { describe, expect, test } from 'bun:test'

import type { Status } from '../shared/wire'
import { blinking, dots, gaitOf, GAITS, walkFrame, idleAct, keyLit, lean, pageFrame, phaseOf, poseOf, scroll, sipping, steam, typingHand, waveHand } from './anim'
import type { Place } from './spots'

const pose = (over: { status?: Status; tool?: string; place?: Place; walking?: boolean }) => poseOf({ status: 'idle', place: 'desk', walking: false, ...over })

describe('poseOf', () => {
  test('at the desk: idle, typing with a tool, thinking without one', () => {
    expect(pose({})).toBe('idle')
    expect(pose({ status: 'working', tool: 'Bash' })).toBe('type')
    expect(pose({ status: 'working', tool: 'Edit' })).toBe('type')
    expect(pose({ status: 'working' })).toBe('think')
  })
  test('at a spot, the spot decides', () => {
    expect(pose({ status: 'working', tool: 'Read', place: 'read' })).toBe('read')
    expect(pose({ status: 'working', tool: 'WebFetch', place: 'web' })).toBe('web')
    expect(pose({ status: 'working', tool: 'TodoWrite', place: 'plan' })).toBe('type')
    expect(pose({ place: 'coffee' })).toBe('sip')
  })
  test('a permission wait waves, wherever the actor stands', () => {
    expect(pose({ status: 'waiting_perm' })).toBe('wave')
    expect(pose({ status: 'waiting_perm', place: 'read' })).toBe('wave')
  })
  test('walking beats everything but silence; a stale session does not move at all', () => {
    expect(pose({ status: 'working', tool: 'Bash', walking: true })).toBe('walk')
    expect(pose({ status: 'waiting_perm', walking: true })).toBe('walk')
    expect(pose({ status: 'stale' })).toBe('still')
    expect(pose({ status: 'stale', walking: true })).toBe('still')
  })
})

describe('frame timing', () => {
  test('typing hands alternate every 160 ms, one to six keys, monitor text scrolls', () => {
    expect([0, 160, 320, 480].map(typingHand)).toEqual([0, 1, 0, 1])
    for (let t = 0; t < 2000; t += 37) {
      expect(keyLit(t)).toBeGreaterThanOrEqual(0)
      expect(keyLit(t)).toBeLessThan(6)
      expect(scroll(t)).toBeGreaterThanOrEqual(0)
      expect(scroll(t)).toBeLessThan(6)
    }
    expect(new Set(Array.from({ length: 30 }, (_, i) => scroll(i * 140))).size).toBe(6)
  })
  test('a blink lasts 140 ms every 3.4 s', () => {
    expect([0, 139, 140, 3399, 3400, 3539, 3540].map(blinking)).toEqual([true, true, false, false, true, true, false])
  })
  test('the idle cycle is 12 s: a stretch, then a look left and a look right, otherwise nothing', () => {
    expect([0, 7999, 8000, 8899, 8900, 9999, 10000, 10449, 10450, 10899, 10900, 11999].map(idleAct)).toEqual(['none', 'none', 'stretch', 'stretch', 'none', 'none', 'left', 'left', 'right', 'right', 'none', 'none'])
    expect(idleAct(20_000)).toBe('stretch')
  })
  test('pages flip, steam rises, a sip is a short moment, the hand waves, dots count to three', () => {
    expect([0, 600, 1200, 1800, 2400].map(pageFrame)).toEqual([0, 1, 2, 3, 0])
    expect([0, 260, 520, 780].map(steam)).toEqual([0, 1, 2, 0])
    expect([0, 799, 800, 5999, 6000].map(sipping)).toEqual([true, true, false, false, true])
    expect([0, 220, 440].map(waveHand)).toEqual([0, 1, 0])
    expect([0, 380, 760, 1140].map(dots)).toEqual([1, 2, 3, 1])
    expect([0, 1100].map(lean)).toEqual([0, 1])
  })
  test('the phase is stable per pid, inside one cycle, and differs between pids', () => {
    expect(phaseOf(42)).toBe(phaseOf(42))
    const phases = Array.from({ length: 20 }, (_, i) => phaseOf(1000 + i))
    for (const f of phases) {
      expect(f).toBeGreaterThanOrEqual(0)
      expect(f).toBeLessThan(12_000)
    }
    expect(new Set(phases).size).toBeGreaterThan(15)
  })
})

describe('walk cycle', () => {
  test('four frames of 150 ms: stand, left step, stand, right step, then again', () => {
    expect([0, 149, 150, 300, 450, 599, 600, 750].map(walkFrame)).toEqual([0, 0, 1, 2, 3, 3, 0, 1])
    expect([0, 150, 300, 450, 600].map(gaitOf)).toEqual(['stand', 'stepL', 'stand', 'stepR', 'stand'])
    expect(GAITS.length).toBe(4)
  })
})

describe('poseOf at a meeting', () => {
  test('a working session at the table thinks, a session that asked for a permission still raises its hand, walking walks', () => {
    expect(pose({ status: 'working', tool: 'Agent', place: 'meeting', walking: false })).toBe('think')
    expect(pose({ status: 'waiting_perm', tool: 'Agent', place: 'meeting', walking: false })).toBe('wave')
    expect(pose({ status: 'working', tool: 'Agent', place: 'meeting', walking: true })).toBe('walk')
  })
})
