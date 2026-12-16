import { describe, expect, test } from 'claude-code/testing'

import { DROP, lineText } from '../hooks/layout'
import { buildSegments, shortModel } from '../hooks/segments'
import type { Snapshot } from '../types'

const NOW = Date.parse('2026-10-03T12:00:00Z')
const at = (ms: number) => new Date(NOW + ms).toISOString()
const MIN = 60_000
const HOUR = 60 * MIN

const snap = (over: Partial<Snapshot> = {}): Snapshot => ({
  repo: { name: 'dotfiles', branch: 'main', dirty: false },
  model: 'claude-opus-5-5',
  contextPercent: 14,
  windows: [
    { kind: 'five_hour', percentUsed: 10, resetsAt: at(2 * HOUR + 45 * MIN) },
    { kind: 'seven_day', percentUsed: 86, resetsAt: at(44 * HOUR) },
  ],
  costUsd: 0.3,
  ...over,
})

const part = (segments: ReturnType<typeof buildSegments>, id: string, index: number) =>
  segments.find(s => s.id === id)?.parts[index]

describe('segments', () => {
  test('the whole line, with the effort', () => {
    expect(lineText(buildSegments(snap(), 'medium', NOW))).toBe(
      '⎇ dotfiles · main   opus 5.5 · medium   ctx ▅▁▁▁ 14%   5h ▄▁▁▁ 10% ↻2h45   7d ███▄ 86% ↻1d20   $0.30',
    )
  })

  test('model names are shortened', () => {
    expect(shortModel('claude-opus-5-5')).toBe('opus 5.5')
    expect(shortModel('claude-sonnet-4-6')).toBe('sonnet 4.6')
    expect(shortModel('claude-opus-4-7[1m]')).toBe('opus 4.7')
    expect(shortModel('claude-sonnet-4-20250514')).toBe('sonnet 4')
    expect(shortModel('claude-haiku-4-5-20251001')).toBe('haiku 4.5')
    expect(shortModel('opus')).toBe('opus')
    expect(shortModel('claude-3-5-sonnet-20241022')).toBe('3-5-sonnet-20241022')
  })

  test('repo and branch: dirty adds a star, a detached head shows the short revision', () => {
    expect(lineText(buildSegments(snap({ repo: { name: 'dotfiles', branch: 'main', dirty: true } }), null, NOW))).toContain('⎇ dotfiles · main*')
    expect(lineText(buildSegments(snap({ repo: { name: 'dotfiles', branch: 'abc1234', dirty: false } }), null, NOW))).toContain('⎇ dotfiles · abc1234')
    expect(part(buildSegments(snap({ repo: { name: 'dotfiles', branch: 'main', dirty: true } }), null, NOW), 'repo', 3)?.color).toBe('yellow')
  })

  test('outside a repository the repo segment is absent', () => {
    const text = lineText(buildSegments(snap({ repo: undefined }), null, NOW))
    expect(text).not.toContain('⎇')
    expect(text.startsWith('opus 5.5')).toBe(true)
  })

  test('the repo name drops at its step, the branch has none', () => {
    const repo = buildSegments(snap(), null, NOW)[0]!
    expect(repo.parts.find(p => p.drop === DROP.repoName)?.text).toBe('dotfiles · ')
    expect(repo.parts.find(p => p.text === 'main')?.drop).toBeUndefined()
  })

  test('no branch label: the name has no drop step, so the segment cannot shrink to a bare glyph', () => {
    const repo = buildSegments(snap({ repo: { name: 'dotfiles', dirty: false } }), null, NOW)[0]!
    expect(repo.parts.every(p => p.drop === undefined)).toBe(true)
    expect(lineText([repo])).toBe('⎇ dotfiles')
  })

  test('model without effort shows the model alone, with effort the level drops at step 3', () => {
    expect(lineText(buildSegments(snap(), null, NOW))).toContain('opus 5.5   ctx')
    const model = buildSegments(snap(), 'high', NOW).find(s => s.id === 'model')!
    expect(model.parts.find(p => p.drop === DROP.effort)?.text).toBe(' · high')
  })

  test('no model: the model segment is absent', () => {
    expect(buildSegments(snap({ model: undefined }), 'high', NOW).some(s => s.id === 'model')).toBe(false)
  })

  test('context colours: green under 50, yellow under 80, red beyond', () => {
    const colorAt = (p: number) => part(buildSegments(snap({ contextPercent: p }), null, NOW), 'ctx', 2)?.color
    expect(colorAt(49.4)).toBe('green')
    expect(colorAt(50)).toBe('yellow')
    expect(colorAt(79.4)).toBe('yellow')
    expect(colorAt(80)).toBe('red')
    expect(colorAt(100)).toBe('red')
  })

  test('the context colour follows the rounded label, and the label stays within 0-100', () => {
    const ctx = (p: number) => buildSegments(snap({ contextPercent: p }), null, NOW).find(s => s.id === 'ctx')!
    expect(ctx(49.6).parts[2]).toMatchObject({ text: ' 50%', color: 'yellow' })
    expect(ctx(79.5).parts[2]).toMatchObject({ text: ' 80%', color: 'red' })
    expect(ctx(150).parts[2]?.text).toBe(' 100%')
    expect(ctx(-5).parts[2]).toMatchObject({ text: ' 0%', color: 'green' })
  })

  test('a throwing builder hides only its segment', () => {
    const boom = { get name(): string { throw new Error('boom') }, dirty: false }
    const segs = buildSegments(snap({ repo: boom }), null, NOW)
    expect(segs.some(s => s.id === 'repo')).toBe(false)
    expect(lineText(segs)).toContain('opus 5.5   ctx')
    expect(segs.some(s => s.id === 'cost')).toBe(true)
  })

  test('no context reading: the context segment is absent', () => {
    expect(buildSegments(snap({ contextPercent: undefined }), null, NOW).some(s => s.id === 'ctx')).toBe(false)
  })

  test('5h and 7d carry their reset countdown, with the drop steps', () => {
    const segs = buildSegments(snap(), null, NOW)
    const five = segs.find(s => s.id === '5h')!
    const week = segs.find(s => s.id === '7d')!
    expect(five.drop).toBeUndefined()
    expect(five.parts.find(p => p.text === ' ↻2h45')?.drop).toBe(DROP.fiveHourReset)
    expect(week.drop).toBe(DROP.week)
    expect(lineText([week])).toBe('7d ███▄ 86% ↻1d20')
    expect(part(segs, '7d', 2)?.color).toBe('yellow')
  })

  test('a window with no reset time shows no countdown; a stale window is hidden', () => {
    const noReset = buildSegments(snap({ windows: [{ kind: 'five_hour', percentUsed: 42 }] }), null, NOW)
    expect(lineText(noReset.filter(s => s.id === '5h'))).toBe('5h █▆▁▁ 42%')
    const stale = buildSegments(snap({ windows: [{ kind: 'five_hour', percentUsed: 96, resetsAt: at(-MIN) }] }), null, NOW)
    expect(stale.some(s => s.id === '5h')).toBe(false)
  })

  test('no subscription: no 5h and no 7d, the rest stays', () => {
    const text = lineText(buildSegments(snap({ windows: [] }), null, NOW))
    expect(text).not.toContain('5h')
    expect(text).not.toContain('7d')
    expect(text).toContain('ctx')
    expect(text).toContain('$0.30')
  })

  test('cost: two decimals, drops at step 2, hidden at zero or unknown', () => {
    expect(lineText(buildSegments(snap({ costUsd: 4.321 }), null, NOW))).toContain('$4.32')
    expect(buildSegments(snap(), null, NOW).find(s => s.id === 'cost')?.drop).toBe(DROP.cost)
    expect(buildSegments(snap({ costUsd: 0 }), null, NOW).some(s => s.id === 'cost')).toBe(false)
    expect(buildSegments(snap({ costUsd: undefined }), null, NOW).some(s => s.id === 'cost')).toBe(false)
  })

  test('segments come in the spec order', () => {
    expect(buildSegments(snap(), 'medium', NOW).map(s => s.id)).toEqual(['repo', 'model', 'ctx', '5h', '7d', 'cost'])
  })

  test('nothing known: no segment', () => {
    expect(buildSegments({ windows: [] }, null, NOW)).toEqual([])
  })

  test('the ETA sits between the percent and the reset, yellow, red under 30 min', () => {
    const reset = at(2 * HOUR + 45 * MIN)
    const w = [{ kind: 'five_hour', percentUsed: 62, resetsAt: reset }]
    // 0.1 point/min: 38 points left = 380 min is too late; 0.5 point/min = 76 min
    const rising = (rate: number) => [
      { t: NOW - 10 * MIN, pct: 62 - 10 * rate, resetsAt: reset },
      { t: NOW, pct: 62, resetsAt: reset },
    ]
    const segs = buildSegments(snap({ windows: w }), null, NOW, rising(0.5))
    expect(lineText(segs)).toContain('62% ⚠1h16 ↻2h45')
    const eta = segs.find(s => s.id === '5h')!.parts.find(p => p.id === 'eta')!
    expect(eta.color).toBe('yellow')
    expect(eta.drop).toBe(DROP.eta)
    const soon = buildSegments(snap({ windows: [{ ...w[0]!, percentUsed: 62 }] }), null, NOW, rising(1.5))
    expect(part(soon, '5h', 3)?.color).toBe('red') // 25 min
    expect(lineText(buildSegments(snap({ windows: w }), null, NOW, rising(0.1)))).not.toContain('⚠')
    expect(lineText(buildSegments(snap({ windows: w }), null, NOW))).not.toContain('⚠')
  })
})
