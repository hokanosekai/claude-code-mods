import { describe, expect, test } from 'claude-code/testing'

import { INBOUND, launchLine, type LineInput } from '../hooks/line'

const base: LineInput = { scope: 'infra', claude: '/home/u/.local/bin/claude', envDrop: [], env: {}, args: [] }
const mk = (o: Partial<LineInput>): LineInput => ({ ...base, ...o })

describe('launchLine', () => {
  test('minimal', () => {
    expect(launchLine(base)).toEqual(['/usr/bin/env', '-u', 'CREW_SCOPE', '-u', 'CREW_NONCE', 'CREW_SCOPE=infra', '/home/u/.local/bin/claude', '-n', 'infra', '--settings', INBOUND])
  })
  test('full', () => {
    const l = launchLine(mk({ envDrop: ['ANTHROPIC_API_KEY'], env: { B: '2', A: '1' }, agent: 'builder', args: ['--api'] }))
    expect(l).toEqual([
      '/usr/bin/env', '-u', 'CREW_SCOPE', '-u', 'CREW_NONCE', '-u', 'ANTHROPIC_API_KEY', 'CREW_SCOPE=infra', 'A=1', 'B=2',
      '/home/u/.local/bin/claude', '-n', 'infra', '--settings', INBOUND, '--agent', 'builder', '--api',
    ])
  })
  test('a nonce travels as CREW_NONCE in the env part, not in the claude args', () => {
    const n = 'ab'.repeat(16)
    const l = launchLine(mk({ nonce: n }))
    expect(l.indexOf(`CREW_NONCE=${n}`)).toBeGreaterThan(l.indexOf('CREW_SCOPE=infra'))
    expect(l.indexOf(`CREW_NONCE=${n}`)).toBeLessThan(l.indexOf(base.claude))
    expect(() => launchLine(mk({ nonce: 'short' }))).toThrow()
    expect(() => launchLine(mk({ env: { CREW_NONCE: n } }))).toThrow()
  })
  test('model after agent', () => {
    const l = launchLine(mk({ agent: 'a1', model: 'opus' }))
    expect(l.slice(-4)).toEqual(['--agent', 'a1', '--model', 'opus'])
  })
  test('ephemeral accepted', () => expect(launchLine(mk({ scope: 'x-meteo' }))).toContain('CREW_SCOPE=x-meteo'))
  test('env value stays verbatim', () => {
    expect(launchLine(mk({ env: { A: `it's a "b" c` } }))).toContain(`A=it's a "b" c`)
  })
  test('defensive checks throw', () => {
    expect(() => launchLine(mk({ scope: 'Bad Scope' }))).toThrow()
    expect(() => launchLine(mk({ scope: 'x-Meteo' }))).toThrow()
    expect(() => launchLine(mk({ agent: '-bad' }))).toThrow()
    expect(() => launchLine(mk({ model: 'a b' }))).toThrow()
    expect(() => launchLine(mk({ claude: 'claude' }))).toThrow()
    expect(() => launchLine(mk({ env: { 'a-b': '1' } }))).toThrow()
    expect(() => launchLine(mk({ envDrop: ['lower'] }))).toThrow()
    expect(() => launchLine(mk({ env: { CREW_X: '1' } }))).toThrow()
    expect(() => launchLine(mk({ args: ['--settings=x'] }))).toThrow()
    expect(() => launchLine(mk({ args: ['--dangerously-skip-permissions'] }))).toThrow()
    expect(() => launchLine(mk({ env: { A: 'a\nb' } }))).toThrow()
    expect(() => launchLine(mk({ env: { A: 'a\0b' } }))).toThrow()
    expect(() => launchLine(mk({ claude: '/x/cl\naude' }))).toThrow()
  })
})
