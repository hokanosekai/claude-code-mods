import { describe, expect, test } from 'claude-code/testing'

import { checkArgs, expandHome, loadConfig, underRoots, validName } from '../hooks/config'

const HOME = '/home/u'
const good = (text: string | null) => {
  const r = loadConfig(text, 'crew.toml', HOME)
  if (!r.ok) throw new Error(`unexpected: ${r.errors.map((e) => e.message).join('; ')}`)
  return r.config
}
const bad = (text: string) => {
  const r = loadConfig(text, 'crew.toml', HOME)
  if (r.ok) throw new Error('expected errors')
  return r.errors
}
const has = (text: string, part: string) => expect(bad(text).map((e) => e.message).join('\n')).toContain(part)
const scope = (body: string, name = 'infra') => `[scope.${name}]\ncwd = "~/i"\nbrief = "B"\n${body}`

describe('loadConfig defaults', () => {
  test('null text gives defaults', () => {
    const c = good(null)
    expect(c.roots).toEqual(['/home/u'])
    expect(c.scopes).toEqual({})
    expect(c.maxSessions).toBe(8)
    expect(c.maxWakesPerMin).toBe(3)
    expect(c.autoLead).toBe(false)
    expect(c.backend).toBe('auto')
    expect(c.command.length).toBeGreaterThan(0)
  })
  test('empty file gives defaults', () => expect(good('').roots).toEqual(['/home/u']))
  test('a minimal scope', () => {
    const s = good(scope('')).scopes.infra
    expect(s).toMatchObject({ cwd: '/home/u/i', group: 'infra', acceptFrom: ['lead'], wake: 'ask', autostart: false, args: [], env: {} })
  })
  test('v0.2 defaults', () => {
    const c = good(null)
    expect(c.pairLimit).toBe(30)
    expect(c.protocolCheck).toBe('warn')
    expect(c.protocol).toBeNull()
    expect(good('[protocol]').protocol).toBeNull()
  })
})

describe('loadConfig errors', () => {
  test('invalid scope names', () => {
    for (const n of ['Infra', 'x-tmp', 'a']) has(scope('', n), 'invalid scope name')
  })
  test('cwd outside roots', () => {
    has('[scope.infra]\ncwd = "/etc"\nbrief = "B"', 'scope.infra.cwd is outside roots')
    has('[scope.infra]\ncwd = "~/i/../../etc"\nbrief = "B"', 'outside roots')
  })
  test('forbidden args', () => {
    has(scope('args = ["--permission-mode=bypass"]'), '--permission-mode')
    has(scope('args = ["--dangerously-skip-permissions"]'), '--dangerously-skip-permissions')
  })
  test('env rules', () => {
    has(scope('env = { CREW_SCOPE = "x" }'), 'CREW_SCOPE is set by crew')
    has(scope('env = { lower = "1" }'), 'invalid env name')
  })
  test('backends', () => {
    has('[defaults]\nbackend = "ptyxis"', 'backend "ptyxis" arrives in v0.3')
    has('[defaults]\nbackend = "foo"', 'unknown backend "foo"')
    expect(good('[defaults]\nbackend = "tmux"').backend).toBe('tmux')
  })
  test('max_sessions bounds', () => {
    has('[defaults]\nmax_sessions = 0', 'max_sessions must be 1..64')
    has('[defaults]\nmax_sessions = 65', 'max_sessions must be 1..64')
  })
  test('empty command', () => has('[defaults]\ncommand = []', 'command must not be empty'))
  test('unknown keys', () => {
    has('[defaults]\ncolour = "x"', 'unknown key defaults.colour')
    has('[other]\na = 1', 'unknown key other')
    has(scope('zzz = 1'), 'unknown key scope.infra.zzz')
  })
  test('wrong type names the path', () => has('[defaults]\nmax_sessions = "8"', 'defaults.max_sessions'))
  test('missing brief', () => has('[scope.infra]\ncwd = "~/i"', 'scope.infra.brief is required'))
  test('accept_from validates each item', () => {
    const errs = bad(scope('accept_from = ["*-worker", "lead", "Bad"]'))
    expect(errs.length).toBe(1)
    expect(errs[0]!.message).toContain('Bad')
  })
  test('accept_from accepts valid forms', () => {
    expect(good(scope('accept_from = ["*-worker", "lead", "*", "infra"]')).scopes.infra!.acceptFrom.length).toBe(4)
  })
  test('all errors are collected', () => {
    const errs = bad(scope('', 'Bad') + '\n' + scope('', 'x-no'))
    expect(errs.length).toBe(2)
  })
  test('errors carry file and line 0', () => expect(bad('[defaults]\ncolour = 1')[0]).toMatchObject({ file: 'crew.toml', line: 0 }))
  test('parse errors carry the parser line', () => expect(bad('a = 1\n[x\n')[0]!.line).toBeGreaterThan(0))
})

describe('hardening', () => {
  test('command extra args are checked, command[0] is free', () => {
    has('[defaults]\ncommand = ["claude", "--permission-mode=x"]', 'defaults.command')
    expect(good('[defaults]\ncommand = ["mywrapper", "--model", "x"]').command[0]).toBe('mywrapper')
  })
  test('more forbidden args, case-insensitive', () => {
    for (const a of ['--settings', '--setting-sources=user', '--permission-prompt-tool', '--SETTINGS=x', '--Dangerously-Skip-Permissions'])
      has(scope(`args = ["${a}"]`), 'forbidden')
    expect(checkArgs(['--settings-extra'])).toBeNull()
  })
  test('agent and model names', () => {
    expect(good(scope('agent = "builder"\nmodel = "claude-opus-4:1m[x]"')).scopes.infra!.agent).toBe('builder')
    has(scope('agent = "-x"'), 'scope.infra.agent invalid name')
    has(scope('model = "a b"'), 'scope.infra.model invalid name')
    expect(bad(scope('agent = "-x"\nmodel = "-y"\nbrief = "B"').replace('brief = "B"\n', '')).length).toBeGreaterThanOrEqual(2)
    expect(validName('a.b_c-d')).toBe(true)
    expect(validName('--x')).toBe(false)
  })
  test('reserved and dangerous env names', () => {
    has(scope('env = { CREW_FOO = "1" }'), 'CREW_* is reserved by crew')
    has(scope('env = { LD_PRELOAD = "1" }'), 'LD_*')
    has(scope('env = { DYLD_INSERT_LIBRARIES = "1" }'), 'DYLD_*')
    expect(good('[defaults]\nenv_drop = ["CREW_X", "LD_PRELOAD"]').envDrop.length).toBe(2)
  })
  test('scopes have no prototype', () => {
    const c = good(scope('', 'constructor'))
    expect(c.scopes.constructor.name).toBe('constructor')
    expect(c.scopes.toString).toBeUndefined()
    expect(c.scopes.nothere).toBeUndefined()
  })
  test('user is a reserved scope name', () => has(scope('', 'user'), 'user is reserved'))
  test('user-session is a reserved scope name', () => has(scope('', 'user-session'), 'user-session is reserved'))
  test('lead is a reserved scope name', () => has(scope('', 'lead'), 'lead is reserved'))
  test('root / is refused and relative roots never match', () => {
    has('[defaults]\nroots = ["/"]', 'roots')
    expect(underRoots('/etc', ['/'])).toBe(false)
    expect(underRoots('/etc', [''])).toBe(false)
    expect(underRoots('/home/u/x', ['home/u'])).toBe(false)
  })
  test('user values are JSON-quoted in messages', () => has(scope('', 'Bad'), '"Bad"'))
  test('accept_from wildcards', () => {
    for (const a of ['-*', '**', 'a*b*', '*-*']) has(scope(`accept_from = ["${a}"]`), 'accept_from')
    expect(good(scope('accept_from = ["a*"]')).scopes.infra!.acceptFrom).toEqual(['a*'])
  })
})

describe('helpers', () => {
  test('underRoots is segment-aware', () => {
    expect(underRoots('/home/ab', ['/home/a'])).toBe(false)
    expect(underRoots('/home/a/b', ['/home/a'])).toBe(true)
    expect(underRoots('/home/a', ['/home/a/'])).toBe(true)
    expect(underRoots('/home/u/i/../../etc', ['/home/u'])).toBe(false)
  })
  test('expandHome', () => {
    expect(expandHome('~', HOME)).toBe('/home/u')
    expect(expandHome('~/x', HOME)).toBe('/home/u/x')
    expect(expandHome('~x/y', HOME)).toBe('~x/y')
  })
  test('checkArgs', () => {
    expect(checkArgs(['--model', 'x'])).toBeNull()
    expect(checkArgs(['--permission-mode', 'x'])).toContain('--permission-mode')
    expect(checkArgs(['--allow-dangerously-skip-permissions'])).not.toBeNull()
  })
})

describe('loadConfig scratch', () => {
  test('absent by default, ~ expanded and normalized, may sit outside roots', () => {
    expect(good(null).scratch).toBeUndefined()
    expect(good('[defaults]\nscratch = "~/.local/state/claude-crew/scratch"').scratch).toBe('/home/u/.local/state/claude-crew/scratch')
    expect(good('[defaults]\nroots = ["/work"]\nscratch = "/tmp/s/../scratch"').scratch).toBe('/tmp/scratch')
  })
  test('refused when relative, root, or not a string', () => {
    has('[defaults]\nscratch = "rel"', 'defaults.scratch must be an absolute path')
    has('[defaults]\nscratch = "/"', 'defaults.scratch must not be "/"')
    has('[defaults]\nscratch = 3', 'defaults.scratch must be a string')
  })
})

describe('loadConfig ephemeral_idle_min', () => {
  test('defaults to 120, 0 disables, bounded to 0..1440', () => {
    expect(good(null).ephemeralIdleMin).toBe(120)
    expect(good('[defaults]\nephemeral_idle_min = 0').ephemeralIdleMin).toBe(0)
    expect(good('[defaults]\nephemeral_idle_min = 1440').ephemeralIdleMin).toBe(1440)
    has('[defaults]\nephemeral_idle_min = 1441', 'ephemeral_idle_min must be 0..1440')
    has('[defaults]\nephemeral_idle_min = -1', 'ephemeral_idle_min must be 0..1440')
    has('[defaults]\nephemeral_idle_min = "x"', 'ephemeral_idle_min must be an integer')
  })
})

describe('loadConfig v0.2 keys', () => {
  test('pair_limit and protocol_check', () => {
    const c = good('[defaults]\npair_limit = 5\nprotocol_check = "strict"')
    expect(c.pairLimit).toBe(5)
    expect(c.protocolCheck).toBe('strict')
    has('[defaults]\npair_limit = 0', 'pair_limit must be 1..1000')
    has('[defaults]\npair_limit = 1001', 'pair_limit must be 1..1000')
    has('[defaults]\npair_limit = "x"', 'pair_limit must be an integer')
    has('[defaults]\nprotocol_check = "loud"', 'protocol_check must be')
  })
  test('[protocol]', () => {
    expect(good('[protocol]\nfile = "~/.config/claude-crew/protocol.md"').protocol).toEqual({ file: '/home/u/.config/claude-crew/protocol.md', mode: 'extend' })
    expect(good('[protocol]\nfile = "/home/u/p.md"\nmode = "replace"').protocol).toEqual({ file: '/home/u/p.md', mode: 'replace' })
    has('[protocol]\nfile = "rel.md"', 'protocol.file must be an absolute path')
    has('[protocol]\nfile = "/etc/p.md"', 'protocol.file is outside roots')
    has('[protocol]\nfile = "/home/u/p.md"\nmode = "x"', 'protocol.mode must be')
    has('[protocol]\nfile = "/home/u/p.md"\nbogus = 1', 'unknown key protocol.bogus')
    has('[protocol]\nmode = "replace"', 'protocol.mode needs protocol.file')
  })
  test('~/.config stays allowed when roots are narrow', () => {
    expect(good('[defaults]\nroots = ["/home/u/code"]\n[protocol]\nfile = "~/.config/p.md"').protocol?.file).toBe('/home/u/.config/p.md')
  })
})
