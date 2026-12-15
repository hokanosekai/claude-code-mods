import type { Backend, Exec } from './types'

const FMT = ['-P', '-F', '#{pane_id}']

// detached: the "crew" session is named explicitly, attached: the current one.
async function windowNames(exec: Exec, detached: boolean): Promise<string[] | null> {
  const argv = detached ? ['tmux', 'list-windows', '-t', 'crew', '-F', '#{window_name}'] : ['tmux', 'list-windows', '-F', '#{window_name}']
  const r = await exec(argv)
  return r.exitCode === 0 ? r.stdout.split('\n').filter((l) => l !== '') : null
}

// A select-pane failure is ignored on purpose: the pane exists, only its title is missing.
async function finish(exec: Exec, r: { exitCode: number; stdout: string; stderr: string }, title: string) {
  if (r.exitCode !== 0) return { ok: false as const, error: r.stderr }
  const handle = r.stdout.trim()
  await exec(['tmux', 'select-pane', '-t', handle, '-T', title])
  return { ok: true as const, handle }
}

async function layoutOf(exec: Exec, target: string) {
  const r = await exec(['tmux', 'list-panes', '-t', target, '-F', '#{pane_id}'])
  if (r.exitCode !== 0) return
  const n = r.stdout.split('\n').filter((l) => l !== '').length
  await exec(['tmux', 'select-layout', '-t', target, n <= 2 ? 'even-horizontal' : 'tiled'])
}

export const tmux: Backend = {
  id: 'tmux',
  tier: 'managed',
  async probe(exec) {
    return (await exec(['tmux', 'display-message', '-p', '#{session_name}'])).exitCode === 0
  },
  async launch(exec, req) {
    const names = await windowNames(exec, false)
    if (names === null) return { ok: false, error: 'tmux list-windows failed' }
    const r = names.includes(req.group)
      ? await exec(['tmux', 'split-window', '-t', `:=${req.group}`, '-c', req.cwd, ...FMT, ...req.line])
      : await exec(['tmux', 'new-window', '-n', req.group, '-c', req.cwd, ...FMT, ...req.line])
    return finish(exec, r, req.title)
  },
  async layout(exec, group) {
    await layoutOf(exec, `:=${group}`)
  },
}

export const tmuxDetached: Backend = {
  id: 'tmux-detached',
  tier: 'managed',
  note: 'tmux attach -t crew',
  async probe(exec) {
    return (await exec(['tmux', '-V'])).exitCode === 0
  },
  async launch(exec, req) {
    if ((await exec(['tmux', 'has-session', '-t', 'crew'])).exitCode !== 0) {
      const r = await exec(['tmux', 'new-session', '-d', '-s', 'crew', '-n', req.group, '-c', req.cwd, ...FMT, ...req.line])
      return finish(exec, r, req.title)
    }
    const names = await windowNames(exec, true)
    if (names === null) return { ok: false, error: 'tmux list-windows failed' }
    const r = names.includes(req.group)
      ? await exec(['tmux', 'split-window', '-t', `crew:=${req.group}`, '-c', req.cwd, ...FMT, ...req.line])
      : await exec(['tmux', 'new-window', '-t', 'crew:', '-n', req.group, '-c', req.cwd, ...FMT, ...req.line])
    return finish(exec, r, req.title)
  },
  async layout(exec, group) {
    await layoutOf(exec, `crew:=${group}`)
  },
}
