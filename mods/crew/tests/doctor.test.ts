import { describe, expect, test } from 'claude-code/testing'

import { doctor } from '../hooks/doctor'
import { cfg, live, NOW, put, putLead, setup } from './crew-world'
import { port } from './harness'

const run = (w: any, c: ReturnType<typeof cfg> | null, extra: Record<string, unknown> = {}, settings?: () => Promise<unknown>) => {
  const $ = port(w)
  if (settings) $.settings = { read: settings }
  return doctor($, { cfg: c, cfgPath: '/c/crew.toml', now: NOW, ...extra }).then((r) => r.text)
}

describe('doctor', () => {
  test('healthy kitty setup', async () => {
    const w = setup()
    put(w, live('infra', 2000))
    putLead(w, { pid: 2000, procStart: '', sessionId: 's', address: '' })
    const t = await run(w, cfg(), {}, async () => 'accept')
    expect(t).toContain('config: /c/crew.toml ok (3 scopes)')
    expect(t).toContain('candidates: kitty')
    expect(t).toContain('  kitty: ok')
    expect(t).toContain('backend: kitty')
    expect(t).toContain('claude: /usr/bin/claude')
    expect(t).toContain('CLAUDE_CONFIG_DIR: (unset')
    expect(t).toContain('lead: infra')
    expect(t).toContain('sessions: 1/8')
    expect(t).toContain('crossSessionInbound: accept')
    expect(t).not.toContain('hint:')
  })

  test('kitty in candidates but probe fails: remote control hint', async () => {
    const t = await run(setup({ kitty: false }), cfg())
    expect(t).toContain('  kitty: probe failed')
    expect(t).toContain('allow_remote_control socket-only')
    expect(t).toContain('listen_on unix:@kitty-{kitty_pid}')
    expect(t).toContain('backend: none')
  })

  test('untrusted scope listed', async () => {
    const t = await run(setup(), cfg())
    expect(t).toContain('scope tools: open claude once in /work/tools')
    expect(t).not.toContain('scope infra:')
  })

  test('config errors are listed', async () => {
    const t = await run(setup(), null, { cfgError: 'crew.toml:3: bad key\ncrew.toml:9: bad value' })
    expect(t).toContain('/c/crew.toml has errors:')
    expect(t).toContain('  crew.toml:3: bad key')
    expect(t).toContain('  crew.toml:9: bad value')
  })

  test('no settings API read: the inbound hint is always printed; session file warning', async () => {
    const t = await run(setup(), cfg())
    expect(t).toContain('add "crossSessionInbound": "accept" to ~/.claude/settings.json')
    const w = setup()
    w.files.delete('/home/u/.claude/sessions/1000.json')
    expect(await run(w, cfg())).toContain('engine session file not readable: crew identity falls back to ps')
    expect(t).not.toContain('session file not readable')
  })
})
