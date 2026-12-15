import { quote, shellKind } from '../quote'
import type { Backend, Exec } from './types'

// Assumes `<terminal> -e <cmd...>` semantics (xterm, foot, alacritty, kitty...). gnome-terminal and friends
// get their own tab-tier backend in v0.3.
const terminalArgv = (env: Record<string, string | undefined>): string[] => {
  const words = (env.TERMINAL ?? '').split(/\s+/).filter((w) => w !== '')
  return words.length > 0 ? words : ['x-terminal-emulator']
}

const exists = async (exec: Exec, program: string): Promise<boolean> =>
  (await exec(['sh', '-c', 'command -v "$1"', 'crew-probe', program])).exitCode === 0

export const windowBackend: Backend = {
  id: 'window',
  tier: 'window',
  async probe(exec, env) {
    return exists(exec, terminalArgv(env)[0]!)
  },
  async launch(exec, req) {
    const [program, ...args] = terminalArgv(req.env) as [string, ...string[]]
    if (!(await exists(exec, program))) return { ok: false, error: `terminal ${program} not found` }
    const shell = req.env.SHELL || '/bin/sh'
    const kind = shellKind(shell)
    const cd = kind === 'fish' ? `cd ${quote(kind, [req.cwd])}; and ` : `cd ${quote(kind, [req.cwd])} && `
    // detached in the background: a terminal that stays attached would be killed at the run timeout, taking the window with it
    const r = await exec(['sh', '-c', '"$@" </dev/null >/dev/null 2>&1 &', 'crew-window', program, ...args, '-e', shell, '-lc', cd + quote(kind, req.line)])
    return r.exitCode === 0 ? { ok: true } : { ok: false, error: r.stderr }
  },
}
