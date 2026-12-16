// Shared fixtures for the command, tools and doctor tests: a world with a kitty, a known session file and two trusted folders.
import type { Config, ScopeConf } from '../hooks/config'
import { KEY, type Entry, type Owner } from '../hooks/registry'
import { world, type ExecResult } from './harness'

export const NOW = 1_000_000
export const ME: Owner = { pid: 1000, procStart: 'file:1000', sessionId: 's1', address: '' }
const out = (stdout = '', code = 0): ExecResult => ({ code, stdout, stderr: code ? stdout || 'err' : '' })

const scope = (name: string, over: Partial<ScopeConf> = {}): ScopeConf => ({
  name, cwd: `/work/${name}`, brief: `brief of ${name}`, group: 'g', args: [], env: {}, acceptFrom: [], wake: 'auto', autostart: true, ...over,
})
export const cfg = (over: Partial<Config> = {}): Config => ({
  command: ['/usr/bin/claude'], backend: 'auto', roots: ['/work'], maxSessions: 8, ephemeralIdleMin: 120, maxWakesPerMin: 3, pairLimit: 30, protocolCheck: 'warn', protocol: null, autoLead: true, envDrop: [],
  scopes: { infra: scope('infra'), web: scope('web'), tools: scope('tools', { autostart: false }) }, ...over,
})

export function setup(over: { env?: Record<string, string>; kitty?: boolean } = {}) {
  const w = world({ env: { HOME: '/home/u', SHELL: '/bin/bash', KITTY_WINDOW_ID: '1', ...over.env } })
  w.files.set('/home/u/.claude/sessions/1000.json', JSON.stringify({ procStart: '1000' }))
  w.files.set(
    '/home/u/.claude.json',
    JSON.stringify({ projects: { '/work/infra': { hasTrustDialogAccepted: true }, '/work/web': { hasTrustDialogAccepted: true }, '/work/x': { hasTrustDialogAccepted: true } } }),
  )
  w.stats = new Map()
  for (const d of ['infra', 'web', 'tools', 'x']) {
    w.stats.set(`/work/${d}`, { kind: 'dir' })
    w.stats.set(`/work/${d}/.git`, { kind: 'dir' })
  }
  w.answers.set('ps', (a) => (a.includes('pid=') ? out(`${a[a.length - 1].split(',').join('\n')}\n`) : out('T0')))
  w.answers.set('kitty', (a) => (over.kitty === false ? out('', 1) : a[2] === 'ls' ? out('[]') : a[2] === 'launch' ? out('42\n') : out()))
  w.answers.set('/bin/sh', (a) => (a[4] === 'tmux' ? out('/usr/bin/tmux\n') : out('', 1)))
  w.answers.set('kill', out())
  return w
}

export const live = (scopeName: string, pid: number, over: Partial<Entry> = {}): Entry => ({
  scope: scopeName, kind: 'durable', state: 'live', owner: { pid, procStart: '', sessionId: `s${pid}`, address: `uds:/run/${pid}.sock` },
  spawnedBy: 'user', cwd: `/work/${scopeName}`, group: 'g', backend: 'kitty', brief: '', trustWait: false, pendingSince: NOW - 60_000, startedAt: NOW - 3 * 60_000, ...over,
})
export const pending = (scopeName: string, over: Partial<Entry> = {}): Entry => ({
  scope: scopeName, kind: 'durable', state: 'pending', spawnedBy: 'user', cwd: `/work/${scopeName}`, group: 'g', backend: 'kitty', brief: '', trustWait: false, pendingSince: NOW - 12_000, ...over,
})
export const put = (w: any, e: Entry) => void w.store.set(KEY.entry(e.scope), { value: e, version: ++w.versions })
export const putLead = (w: any, owner: Owner) => void w.store.set(KEY.lead, { value: { owner, since: NOW }, version: ++w.versions })
export const entryOf = (w: any, s: string) => w.store.get(KEY.entry(s))?.value as Entry | undefined
