import { describe, expect, test } from 'claude-code/testing'

import { type SupervisorHooks, runOnce, supervise } from '../hooks/helper'
import { PROTOCOL } from '../hooks/proto'
import { printing } from './fixtures'
import { port, portWorld } from './port'

const hello = (protocol = PROTOCOL) => ({ stream: 'stdout' as const, text: `{"t":"hello","version":"0.1.0","protocol":${protocol}}\n` })
const state = () => ({ stream: 'stdout' as const, text: JSON.stringify({ t: 'state', id: 'main', state: printing() }) + '\n' })
const exit = (code = 1) => ({ exit: { code, signal: null } })

const hooks = (log: string[], o: Partial<SupervisorHooks> = {}): SupervisorHooks => ({
  isCurrent: async () => true,
  verify: async () => true,
  onPhase: async (phase, detail) => void log.push(`phase ${phase}${detail ? ` ${detail}` : ''}`),
  onEvent: async ev => void log.push(`event ${ev.t}`),
  ...o,
})

describe('runOnce', () => {
  test('streams events, keeps the last stderr line masked, returns the exit', async () => {
    const w = portWorld({ children: [[hello(), { stream: 'stderr', text: 'boom 12345678\n' }, state(), exit(2)]] })
    const seen: string[] = []
    const r = await runOnce(port(w), { argv: ['/bin/h', 'run'], env: { BAMBU_ACCESS_CODE: '12345678' } }, async ev => void seen.push(ev.t), ['12345678'])
    expect(seen).toEqual(['hello', 'state'])
    expect(r.lastStderr).toBe('boom ***')
    expect(r.exit.code).toBe(2)
    expect(w.opens[0]!.env).toEqual({ BAMBU_ACCESS_CODE: '12345678' })
  })
  test('a split line across pieces is parsed once whole', async () => {
    const line = JSON.stringify({ t: 'state', id: 'main', state: printing() })
    const w = portWorld({ children: [[{ stream: 'stdout', text: line.slice(0, 10) }, { stream: 'stdout', text: line.slice(10) + '\n' }, exit(0)]] })
    const seen: string[] = []
    await runOnce(port(w), { argv: ['h'], env: {} }, async ev => void seen.push(ev.t), [])
    expect(seen).toEqual(['state'])
  })
})

describe('runOnce robustness', () => {
  test('a secret split across two stderr pieces is still masked', async () => {
    const w = portWorld({ children: [[{ stream: 'stderr', text: 'boom 1234' }, { stream: 'stderr', text: '5678\n' }, exit(2)]] })
    const r = await runOnce(port(w), { argv: ['h'], env: {} }, async () => {}, ['12345678'])
    expect(r.lastStderr).toBe('boom ***')
  })
  test('an unterminated last stderr line is masked at exit', async () => {
    const w = portWorld({ children: [[{ stream: 'stderr', text: 'tail 1234' }, { stream: 'stderr', text: '5678' }, exit(2)]] })
    const r = await runOnce(port(w), { argv: ['h'], env: {} }, async () => {}, ['12345678'])
    expect(r.lastStderr).toBe('tail ***')
  })
  test('a throwing handler is not a child crash: the loop keeps reading and the token is released', async () => {
    const w = portWorld({ children: [[state(), state(), exit(3)]] })
    let n = 0
    const r = await runOnce(port(w), { argv: ['h'], env: {} }, async () => {
      n++
      if (n === 1) throw new Error('handler boom')
    }, [])
    expect(n).toBe(2)
    expect(r.exit.code).toBe(3)
    expect(w.calls).toContain('close t1')
  })
})

describe('supervise', () => {
  test('a superseded supervisor closes its live child and delivers nothing more', async () => {
    const w = portWorld({ children: [[hello(), state(), state(), exit(0)]] })
    let current = true
    const log: string[] = []
    await supervise(port(w), { argv: ['h'], env: {} }, [], hooks(log, {
      isCurrent: async () => current,
      onEvent: async ev => void (log.push(`event ${ev.t}`), (current = false)),
    }))
    expect(w.opens.length).toBe(1)
    expect(w.calls).toContain('close t1')
    expect(log).toContain('event hello')
    expect(log).not.toContain('event state')
    expect(log.some(l => l.startsWith('phase incompatible') || l.startsWith('phase failed'))).toBe(false)
  })
  test('restarts with backoff, gives up after 5 exits in 5 minutes', async () => {
    const w = portWorld({ children: [[exit()], [exit()], [exit()], [exit()], [exit()], [exit()]] })
    const log: string[] = []
    await supervise(port(w), { argv: ['h'], env: {} }, [], hooks(log))
    expect(w.opens.length).toBe(5)
    expect(log.filter(l => l === 'phase starting').length).toBe(5)
    expect(log.filter(l => l.startsWith('phase starting redémarrage')).length).toBe(4)
    expect(log).toContain('phase starting redémarrage dans 1s')
    expect(log).toContain('phase starting redémarrage dans 8s')
    expect(log[log.length - 1]).toMatch(/^phase failed/)
    expect(w.now).toBe(1000 + 2000 + 4000 + 8000) // waits between the 5 runs
  })
  test('a wrong protocol stops for good as incompatible', async () => {
    const w = portWorld({ children: [[hello(99), state(), exit(0)]] })
    const log: string[] = []
    await supervise(port(w), { argv: ['h'], env: {} }, [], hooks(log))
    expect(w.opens.length).toBe(1)
    expect(log).toContain('phase incompatible protocole 99, attendu 2')
    expect(log).not.toContain('event state')
  })
  test('hello moves to running with the version', async () => {
    const w = portWorld({ children: [[hello(), exit(0)]] })
    const log: string[] = []
    await supervise(port(w), { argv: ['h'], env: {} }, [], hooks(log))
    expect(log).toContain('phase running 0.1.0')
  })
  test('a failed hash check refuses to start', async () => {
    const w = portWorld({ children: [[hello()]] })
    const log: string[] = []
    await supervise(port(w), { argv: ['h'], env: {} }, [], hooks(log, { verify: async () => false }))
    expect(w.opens.length).toBe(0)
    expect(log).toContain('phase failed hash du helper invalide, rien n’est exécuté')
  })
  test('a superseded supervisor stops before restarting', async () => {
    const w = portWorld({ children: [[exit()], [exit()]] })
    let current = true
    const log: string[] = []
    await supervise(port(w), { argv: ['h'], env: {} }, [], hooks(log, { isCurrent: async () => current, onEvent: async () => {}, onPhase: async p => { log.push(p); if (p === 'starting' && w.opens.length === 1) current = false } }))
    expect(w.opens.length).toBe(1)
  })
})
