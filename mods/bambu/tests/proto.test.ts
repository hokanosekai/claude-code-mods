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
    expect(push('ok\n')).toEqual([]) // the end of the runaway line, not a line of its own
    expect(push('ok\n')).toEqual(['ok'])
  })
})

describe('lineBuffer overflow', () => {
  test('discards the tail of a runaway line up to the next newline', () => {
    const push = lineBuffer(10)
    expect(push('x'.repeat(20))).toEqual([])
    expect(push('yyy\nok\n')).toEqual(['ok'])
  })
  test('drops a complete line longer than the limit', () => {
    const push = lineBuffer(10)
    expect(push('x'.repeat(20) + '\nok\n')).toEqual(['ok'])
  })
})

// A state line as the helper would send it, with one field replaced by a raw (untyped) value.
const line = (patch: (s: any) => void, envelopeId = 'main'): string => {
  const s: any = JSON.parse(JSON.stringify(printing()))
  patch(s)
  return JSON.stringify({ t: 'state', id: envelopeId, state: s })
}
const stateOf = (l: string): any => {
  const ev = parseLine(l)
  return ev && ev.t === 'state' ? ev.state : null
}

describe('parseLine state validation', () => {
  test('rejects shapes the renderer cannot trust', () => {
    const bad: Array<[string, (s: any) => void]> = [
      ['no id', s => delete s.id],
      ['unknown connection', s => (s.connection = 'weird')],
      ['unknown job state', s => (s.job.state = 'DANCING')],
      ['job missing', s => delete s.job],
      ['job not an object', s => (s.job = 3)],
      ['temps missing', s => delete s.temps],
    ]
    for (const [name, patch] of bad) expect([name, parseLine(line(patch))]).toEqual([name, null])
  })
  test('accepts the bad_serial connection', () => {
    expect(stateOf(line(s => (s.connection = 'bad_serial')))?.connection).toBe('bad_serial')
  })
  test('rejects a state whose id differs from the envelope id', () => {
    expect(parseLine(line(() => {}, 'other'))).toBe(null)
  })
  test('accepts only the main printer id', () => {
    expect(parseLine(line(s => (s.id = 'other'), 'other'))).toBe(null)
    expect(parseLine(line(() => {}))).not.toBe(null)
  })
  test('stored strings are bounded to 200 code points', () => {
    const long = 'é'.repeat(500)
    const s = stateOf(line(s => {
      s.job.file = long
      s.ams[0].slots[0].brand = long
      s.ams[0].slots[0].type = long
      s.ams[0].slots[0].color = long
      s.ams[0].slots[0].presetId = long
      s.errors = [{ code: long, label: long }]
    }))
    expect(Array.from(s.job.file).length).toBe(200)
    expect(Array.from(s.ams[0].slots[0].brand).length).toBe(200)
    expect(Array.from(s.ams[0].slots[0].type).length).toBe(200)
    expect(Array.from(s.ams[0].slots[0].color).length).toBe(200)
    expect(Array.from(s.ams[0].slots[0].presetId).length).toBe(200)
    expect(Array.from(s.errors[0].code).length).toBe(200)
    expect(Array.from(s.errors[0].label).length).toBe(200)
    // a cut never splits a surrogate pair
    const emoji = stateOf(line(s => (s.job.file = '😀'.repeat(300))))
    expect(Array.from(emoji.job.file).length).toBe(200)
  })
  test('ams id and slot indexes must be non-negative integers', () => {
    const s = stateOf(line(s => {
      s.ams.push({ id: -1, slots: [] }, { id: 1.5, slots: [] })
      s.ams[0].slots.push({ global: -2, local: 0 }, { global: 4, local: 1.5 }, { global: 5, local: -1 })
    }))
    expect(s.ams.length).toBe(1)
    expect(s.ams[0].slots.length).toBe(4)
  })
  test('numbers that are not finite numbers become null', () => {
    const s = stateOf(line(s => {
      s.job.layer = '87'
      s.job.remainingMin = null
      s.job.totalLayers = 'NaN'
      s.temps.nozzle.current = 'hot'
      s.temps.chamber = {}
      s.lastMessageAt = 'yesterday'
    }))
    expect(s.job.layer).toBe(null)
    expect(s.job.totalLayers).toBe(null)
    expect(s.temps.nozzle.current).toBe(null)
    expect(s.temps.nozzle.target).toBe(220)
    expect(s.temps.chamber).toBe(null)
    expect(s.lastMessageAt).toBe(null)
  })
  test('percent and remain are clamped to 0..100', () => {
    const s = stateOf(line(s => {
      s.job.percent = 250
      s.ams[0].slots[0].remain = -5
      s.ams[0].slots[1].remain = 140
    }))
    expect(s.job.percent).toBe(100)
    expect(s.ams[0].slots[0].remain).toBe(0)
    expect(s.ams[0].slots[1].remain).toBe(100)
  })
  test('unknown model and commands fall back, serial4 must be 4 alphanumerics at most', () => {
    const s = stateOf(line(s => {
      s.model = 'Z9'
      s.commands = 'maybe'
      s.serial4 = '<b>x</b>'
    }))
    expect(s.model).toBe('P1S')
    expect(s.commands).toBe('unknown')
    expect(s.serial4).toBe('')
    expect(stateOf(line(() => {})).serial4).toBe('AB12')
  })
  test('a bad activeSlot becomes none', () => {
    expect(stateOf(line(s => (s.activeSlot = { kind: 'ams' }))).activeSlot).toEqual({ kind: 'none' })
    expect(stateOf(line(s => (s.activeSlot = { kind: 'lol', global: 1 }))).activeSlot).toEqual({ kind: 'none' })
    expect(stateOf(line(s => (s.activeSlot = 'ams'))).activeSlot).toEqual({ kind: 'none' })
    expect(stateOf(line(s => (s.activeSlot = { kind: 'external' }))).activeSlot).toEqual({ kind: 'external' })
    expect(stateOf(line(s => (s.activeSlot = { kind: 'ams', global: 2 }))).activeSlot).toEqual({ kind: 'ams', global: 2 })
  })
  test('malformed ams, slots and errors elements are dropped, strings are typed', () => {
    const s = stateOf(line(s => {
      s.ams.push('junk', { id: 'x', slots: [] })
      s.ams[0].slots.push(null, { global: 'a' })
      s.ams[0].slots[0].type = 42
      s.errors = [{ code: '0300' }, { code: 7 }, 'x', { code: '0500', label: 9 }]
      s.external = 'no'
      s.retry = { attempt: 'x' }
      s.task = { kind: 'weird', progress: 3 }
    }))
    expect(s.ams.length).toBe(1)
    expect(s.ams[0].slots.length).toBe(4)
    expect(s.ams[0].slots[0].type).toBe(null)
    expect(s.errors).toEqual([{ code: '0300', label: null }, { code: '0500', label: null }])
    expect(s.external).toBe(null)
    expect(s.retry).toBe(null)
    expect(s.task).toBe(null)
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
  test('log is cut by code point, never inside a surrogate pair', () => {
    const ev = parseLine(JSON.stringify({ t: 'log', level: 'warn', msg: '😀'.repeat(600) }))
    const msg = ev && ev.t === 'log' ? ev.msg : ''
    expect(Array.from(msg).length).toBe(500)
    expect(msg).toBe('😀'.repeat(500))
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

describe('parseLine hello version', () => {
  test('the version is cleaned and bounded to 40 characters', () => {
    const ev = parseLine(JSON.stringify({ t: 'hello', version: '1.0\u{202e}\n' + 'x'.repeat(100), protocol: PROTOCOL }))
    expect(ev?.t === 'hello' ? ev.version : '').toBe('1.0 ' + 'x'.repeat(35) + '…')
    expect(ev?.t === 'hello' ? Array.from(ev.version).length : 0).toBe(40)
  })
})
