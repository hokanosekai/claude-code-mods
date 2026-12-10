// account-switch: swap the logged-in account of a config dir by swapping credentials files.
import type { EngineInterface, Register } from 'claude-code'

import { run, showActive } from './switch'

const configDir = async ($: EngineInterface) =>
  (await $.env.get('CLAUDE_CONFIG_DIR')) || `${(await $.env.get('HOME')) ?? ''}/.claude`

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const result = await next(e)
    try {
      await showActive($, await configDir($))
    } catch {}
    await $.command.register({
      name: 'account',
      description: 'Show or switch the logged-in account profile',
      argumentHint: '[save|use <name>]',
    })
    return result
  })

  on('command.run', { command: 'account' }, async ($, e) => {
    const dir = await configDir($)
    const out = await run($, dir, e.args)
    await showActive($, dir)
    if (out.toast) $.ui.toast(out.toast)
    return { text: out.text }
  })
}
