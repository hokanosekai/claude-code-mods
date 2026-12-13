import { describe, expect, test } from 'claude-code/testing'

import { PROTOCOL, lineBuffer, parseLine } from '../hooks/proto'
import { printing } from './fixtures'

describe('lineBuffer', () => {
  test('splits pieces into whole lines and keeps the rest', () => {
    const push = lineBuffer()
    expect(push('{"a":1}\n{"b"')).toEqual(['{"a":1}'])
    expect(push(':2}\n\n')).toEqual(['{"b":2}'])
    expect(push('')).toEqual([])
  })
  test('drops a runaway line over the limit', () => {
    const push = lineBuffer(10)
    expect(push('x'.repeat(20))).toEqual([])
    expect(push('ok\n')).toEqual(['ok'])
  })
})

describe('parseLine', () => {
  test('hello', () => {
    expect(parseLine(`{"t":"hello","version":"0.1.0","protocol":${PROTOCOL}}`)).toEqual({ t: 'hello', version: '0.1.0', protocol: PROTOCOL })
  })
  test('state with a well-formed printer', () => {
    const s = printing()
    expect(parseLine(JSON.stringify({ t: 'state', id: 'main', state: s }))).toEqual({ t: 'state', id: 'main', state: s })
  })
  test('log is cut at 500 characters', () => {
    const ev = parseLine(JSON.stringify({ t: 'log', level: 'warn', msg: 'x'.repeat(600) }))
    expect(ev?.t).toBe('log')
    expect(ev && ev.t === 'log' ? ev.msg.length : 0).toBe(500)
  })
  test('garbage and unknown shapes are null', () => {
    for (const l of ['nope', '[]', '{"t":"state","id":"main","state":{}}', '{"t":"hello","version":1}', '{"t":"other"}', '{"t":"log","level":"debug","msg":"x"}'])
      expect(parseLine(l)).toBe(null)
  })
})
