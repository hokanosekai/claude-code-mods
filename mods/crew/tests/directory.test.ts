import { describe, expect, test } from 'claude-code/testing'

import { directoryLines, launchBlock, LAUNCH_BUDGET } from '../hooks/directory'
import { cfg, live, NOW } from './crew-world'

describe('own scope', () => {
  test('a sender never sees itself, even when its own accept_from would admit it', () => {
    const c = cfg()
    c.scopes.infra.acceptFrom = ['*']
    c.scopes.web.acceptFrom = ['*']
    const l = directoryLines([live('infra', 2000)], undefined, c, NOW, { scope: 'infra', isLead: false })
    expect(l.join('\n')).not.toContain('- infra (')
    expect(l.join('\n')).toContain('- web (')
    expect(directoryLines([], undefined, c, NOW).join('\n')).toContain('- infra (')
  })
})

describe('launchBlock', () => {
  const head = 'Crew: you are scope web.\nPeers (SendMessage by name):'
  const tail = 'Protocol: load /crew:crew-protocol. Call crew_list for the current state.'
  test('who, peers, protocol, crew_list', () => {
    const lines = directoryLines([live('infra', 2000)], undefined, cfg(), NOW)
    expect(launchBlock('web', lines)).toBe([head, ...lines, tail].join('\n'))
    expect(lines[0]).toMatch(/^- lead \(none\)/)
    expect(lines).toContain('- infra (live) - brief of infra')
  })
  test('ephemerals show without their brief', () => {
    const l = directoryLines([live('x-a', 4000, { kind: 'ephemeral', brief: 'SECRET' })], undefined, cfg(), NOW)
    expect(l).toContain('- x-a (live) - ephemeral')
    expect(l.join('\n')).not.toContain('SECRET')
  })
  test('a long list is cut under the budget with +N more, lead first', () => {
    const lines = ['- lead (live) - boss', ...Array.from({ length: 60 }, (_, i) => `- scope-${String(i).padStart(2, '0')} (stopped) - ${'d'.repeat(60)}`)]
    const out = launchBlock('web', lines)
    expect(out.length).toBeLessThanOrEqual(LAUNCH_BUDGET)
    expect(out.split('\n')[2]).toBe('- lead (live) - boss')
    expect(out).toMatch(/\n\+\d+ more\n/)
    expect(out.endsWith(tail)).toBe(true)
  })
})
