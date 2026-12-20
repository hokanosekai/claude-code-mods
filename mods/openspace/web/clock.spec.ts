import { describe, expect, test } from 'bun:test'

import { handAngles, minutesOf, parseTimeParam } from './clock'

describe('clock', () => {
  test('?time=HH:MM gives minutes since midnight, anything else is ignored', () => {
    expect(parseTimeParam('19:30')).toBe(1170)
    expect(parseTimeParam('7:05')).toBe(425)
    expect(parseTimeParam('00:00')).toBe(0)
    for (const bad of [null, '', '24:00', '12:60', '1930', '12:5', 'ab:cd', '12:00:00', '-1:00']) expect(parseTimeParam(bad)).toBeNull()
  })
  test('minutes of a date are local', () => expect(minutesOf(new Date(2026, 11, 20, 7, 45))).toBe(465))
  test('hands: at 3:00 the hour hand is a quarter turn, the minute hand at twelve; at 6:30 the hour hand is half a division past the six', () => {
    expect(handAngles(180)).toEqual({ hour: Math.PI / 2, minute: 0 })
    const h = handAngles(6 * 60 + 30)
    expect(h.minute).toBeCloseTo(Math.PI)
    expect(h.hour).toBeCloseTo((6.5 / 12) * Math.PI * 2)
    expect(handAngles(15 * 60).hour).toBeCloseTo(Math.PI / 2)
  })
})
