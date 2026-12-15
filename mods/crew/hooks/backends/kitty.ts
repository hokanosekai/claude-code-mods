import type { Backend, Exec } from './types'

type KittyTab = { title?: string; windows?: unknown[] }

// Flattens every OS window: same-titled tabs in two OS windows are ambiguous (titles are the only handle).
async function tabs(exec: Exec): Promise<KittyTab[] | null> {
  const r = await exec(['kitty', '@', 'ls'])
  if (r.exitCode !== 0) return null
  try {
    const j = JSON.parse(r.stdout)
    return Array.isArray(j) ? j.flatMap((o: any) => (Array.isArray(o?.tabs) ? o.tabs : [])) : null
  } catch {
    return null
  }
}

export const kitty: Backend = {
  id: 'kitty',
  tier: 'managed',
  async probe(exec) {
    return (await exec(['kitty', '@', 'ls'])).exitCode === 0
  },
  async launch(exec, req) {
    const all = await tabs(exec)
    if (all === null) return { ok: false, error: 'kitty @ ls failed' }
    const exists = all.some((t) => t.title === req.group)
    const target = exists
      ? ['--type=window', '--match', `title:^${req.group}$`]
      : ['--type=tab', '--tab-title', req.group]
    const r = await exec(['kitty', '@', 'launch', ...target, '--title', req.title, '--cwd', req.cwd, ...req.line])
    if (r.exitCode !== 0) return { ok: false, error: r.stderr }
    return { ok: true, handle: r.stdout.trim() }
  },
  async layout(exec, group) {
    const all = await tabs(exec)
    if (all === null) return
    const n = all.filter((t) => t.title === group).reduce((s, t) => s + (t.windows?.length ?? 0), 0)
    await exec(['kitty', '@', 'goto-layout', '--match', `title:^${group}$`, n <= 2 ? 'horizontal' : 'grid'])
  },
}
