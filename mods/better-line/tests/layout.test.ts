import { describe, expect, test } from 'claude-code/testing'

import { DROP, fit, lineText, lineWidth } from '../hooks/layout'
import type { Segment } from '../hooks/layout'

const full = (): Segment[] => [
  { id: 'repo', parts: [{ text: '⎇ ' }, { text: 'dotfiles · ', drop: DROP.repoName }, { text: 'main*' }] },
  { id: 'model', parts: [{ text: 'opus 5.5' }, { text: ' · medium', drop: DROP.effort }] },
  { id: 'ctx', parts: [{ text: 'ctx ▅▁▁▁ 14%' }] },
  { id: '5h', parts: [{ text: '5h ▄▁▁▁ 10%' }, { text: ' ↻2h45', drop: DROP.fiveHourReset }] },
  { id: '7d', drop: DROP.week, parts: [{ text: '7d ███▄ 86% ↻1d20' }] },
  { id: 'cost', drop: DROP.cost, parts: [{ text: '$0.30' }] },
]

const S0 = '⎇ dotfiles · main*   opus 5.5 · medium   ctx ▅▁▁▁ 14%   5h ▄▁▁▁ 10% ↻2h45   7d ███▄ 86% ↻1d20   $0.30'
const S1 = '⎇ dotfiles · main*   opus 5.5 · medium   ctx ▅▁▁▁ 14%   5h ▄▁▁▁ 10% ↻2h45   $0.30'
const S2 = '⎇ dotfiles · main*   opus 5.5 · medium   ctx ▅▁▁▁ 14%   5h ▄▁▁▁ 10% ↻2h45'
const S3 = '⎇ dotfiles · main*   opus 5.5   ctx ▅▁▁▁ 14%   5h ▄▁▁▁ 10% ↻2h45'
const S4 = '⎇ main*   opus 5.5   ctx ▅▁▁▁ 14%   5h ▄▁▁▁ 10% ↻2h45'
const S5 = '⎇ main*   opus 5.5   ctx ▅▁▁▁ 14%   5h ▄▁▁▁ 10%'

describe('layout', () => {
  test('width counts characters, segments are 3 spaces apart', () => {
    expect(lineText(full())).toBe(S0)
    expect(lineWidth(full())).toBe(101)
  })

  test('drops 7d, cost, effort, repo name, 5h reset, in that order', () => {
    const steps: [number, string][] = [
      [101, S0],
      [100, S1],
      [81, S1],
      [80, S2],
      [73, S2],
      [72, S3],
      [64, S3],
      [63, S4],
      [53, S4],
      [52, S5],
      [47, S5],
    ]
    for (const [columns, expected] of steps) {
      expect(lineText(fit(full(), columns))).toBe(expected)
    }
  })

  test('the context and the branch never drop, however narrow', () => {
    expect(lineText(fit(full(), 10))).toBe(S5)
    expect(lineText(fit(full(), 0))).toBe(S5)
  })

  test('a segment whose parts all drop disappears with its separator', () => {
    const segs: Segment[] = [
      { id: 'a', parts: [{ text: 'aaa' }] },
      { id: 'b', parts: [{ text: 'bbb', drop: 3 }] },
    ]
    expect(lineText(fit(segs, 3))).toBe('aaa')
  })

  test('fit does not touch a line that already fits', () => {
    expect(fit(full(), 500)).toEqual(full())
  })
})
