import { describe, expect, test } from 'claude-code/testing'

import { execOf } from '../hooks/backends/exec'
import { BACKENDS } from '../hooks/backends'
import type { Exec, ExecResult, LaunchReq } from '../hooks/backends/types'
import { KITTY_LS, TMUX_WINDOWS } from './fixtures'
import { port, world } from './harness'


const ok = (stdout = ''): ExecResult => ({ exitCode: 0, stdout, stderr: '' })
const fail = (stderr: string, exitCode = 1): ExecResult => ({ exitCode, stdout: '', stderr })

// A scripted exec: records argv, answers by argv.join(' ') prefix match (longest first) else a failure.
function script(answers: Record<string, ExecResult>) {
  const calls: string[][] = []
  const keys = Object.keys(answers).sort((a, b) => b.length - a.length)
  const exec: Exec = async (argv) => {
    calls.push(argv)
    const k = keys.find((p) => argv.join(' ').startsWith(p))
    return k === undefined ? fail('unscripted', 99) : answers[k]!
  }
  return { exec, calls }
}

const req = (over: Partial<LaunchReq> = {}): LaunchReq => ({
  group: 'alpha', title: 'one', cwd: '/work', line: ['claude', '--name', 'one'], env: {}, ...over,
})

describe('kitty', () => {
  const b = BACKENDS.kitty
  test('probe', async () => {
    expect(await b.probe(script({ 'kitty @ ls': ok('[]') }).exec, {})).toBe(true)
    expect(await b.probe(script({}).exec, {})).toBe(false)
  })
  test('first launch in a group opens a tab', async () => {
    const s = script({ 'kitty @ ls': ok('[]'), 'kitty @ launch': ok('42\n') })
    expect(await b.launch(s.exec, req())).toEqual({ ok: true, handle: '42' })
    expect(s.calls[1]).toEqual(['kitty', '@', 'launch', '--type=tab', '--tab-title', 'alpha', '--title', 'one', '--cwd', '/work', 'claude', '--name', 'one'])
  })
  test('second launch adds a window to the tab', async () => {
    const s = script({ 'kitty @ ls': ok(KITTY_LS), 'kitty @ launch': ok('43\n') })
    expect(await b.launch(s.exec, req())).toEqual({ ok: true, handle: '43' })
    expect(s.calls[1]).toEqual(['kitty', '@', 'launch', '--type=window', '--match', 'title:^alpha$', '--title', 'one', '--cwd', '/work', 'claude', '--name', 'one'])
  })
  test('a group absent from the fixture still opens a tab', async () => {
    const s = script({ 'kitty @ ls': ok(KITTY_LS), 'kitty @ launch': ok('1\n') })
    await b.launch(s.exec, req({ group: 'gamma' }))
    expect(s.calls[1]!.slice(3, 6)).toEqual(['--type=tab', '--tab-title', 'gamma'])
  })
  test('layout: 2 windows horizontal, 3 grid', async () => {
    const two = script({ 'kitty @ ls': ok(KITTY_LS), 'kitty @ goto-layout': ok() })
    await b.layout!(two.exec, 'alpha')
    expect(two.calls[1]).toEqual(['kitty', '@', 'goto-layout', '--match', 'title:^alpha$', 'horizontal'])
    const j = JSON.parse(KITTY_LS)
    j[0].tabs[0].windows.push(structuredClone(j[0].tabs[0].windows[0]))
    const three = script({ 'kitty @ ls': ok(JSON.stringify(j)), 'kitty @ goto-layout': ok() })
    await b.layout!(three.exec, 'alpha')
    expect(three.calls[1]!.at(-1)).toBe('grid')
  })
  test('layout failure is ignored', async () => {
    const s = script({ 'kitty @ ls': ok(KITTY_LS) })
    await b.layout!(s.exec, 'alpha')
  })
  test('launch failure returns stderr', async () => {
    const s = script({ 'kitty @ ls': ok('[]'), 'kitty @ launch': fail('no such dir') })
    expect(await b.launch(s.exec, req())).toEqual({ ok: false, error: 'no such dir' })
  })
})

describe('tmux', () => {
  const b = BACKENDS.tmux
  test('probe', async () => {
    expect(await b.probe(script({ 'tmux display-message': ok('main\n') }).exec, {})).toBe(true)
    expect(await b.probe(script({ 'tmux display-message': fail('no server') }).exec, {})).toBe(false)
  })
  test('first launch opens a window, then titles the pane', async () => {
    const s = script({ 'tmux list-windows': ok(TMUX_WINDOWS), 'tmux new-window': ok('%7\n'), 'tmux select-pane': fail('x') })
    expect(await b.launch(s.exec, req({ group: 'gamma' }))).toEqual({ ok: true, handle: '%7' })
    expect(s.calls[0]).toEqual(['tmux', 'list-windows', '-F', '#{window_name}'])
    expect(s.calls[1]).toEqual(['tmux', 'new-window', '-n', 'gamma', '-c', '/work', '-P', '-F', '#{pane_id}', 'claude', '--name', 'one'])
    expect(s.calls[2]).toEqual(['tmux', 'select-pane', '-t', '%7', '-T', 'one'])
  })
  test('second launch splits the existing window', async () => {
    const s = script({ 'tmux list-windows': ok(TMUX_WINDOWS), 'tmux split-window': ok('%8\n'), 'tmux select-pane': ok() })
    expect(await b.launch(s.exec, req({ group: 'beta' }))).toEqual({ ok: true, handle: '%8' })
    expect(s.calls[1]).toEqual(['tmux', 'split-window', '-t', ':=beta', '-c', '/work', '-P', '-F', '#{pane_id}', 'claude', '--name', 'one'])
  })
  test('layout at 2 and 3', async () => {
    const two = script({ 'tmux list-panes': ok('%1\n%2\n'), 'tmux select-layout': ok() })
    await b.layout!(two.exec, 'beta')
    expect(two.calls).toEqual([['tmux', 'list-panes', '-t', ':=beta', '-F', '#{pane_id}'], ['tmux', 'select-layout', '-t', ':=beta', 'even-horizontal']])
    const three = script({ 'tmux list-panes': ok('%1\n%2\n%3\n'), 'tmux select-layout': ok() })
    await b.layout!(three.exec, 'beta')
    expect(three.calls[1]!.at(-1)).toBe('tiled')
  })
  test('launch failure returns stderr', async () => {
    const s = script({ 'tmux list-windows': ok(''), 'tmux new-window': fail('bad cwd') })
    expect(await b.launch(s.exec, req())).toEqual({ ok: false, error: 'bad cwd' })
  })
})

describe('tmux listing failure', () => {
  test('attached: a failed list-windows is an error, no new-window', async () => {
    const s = script({ 'tmux list-windows': fail('server gone') })
    expect(await BACKENDS.tmux.launch(s.exec, req())).toEqual({ ok: false, error: 'tmux list-windows failed' })
    expect(s.calls.length).toBe(1)
  })
  test('detached: a failed list-windows is an error', async () => {
    const s = script({ 'tmux has-session': ok(), 'tmux list-windows': fail('x') })
    expect(await BACKENDS['tmux-detached'].launch(s.exec, req())).toEqual({ ok: false, error: 'tmux list-windows failed' })
    expect(s.calls.length).toBe(2)
  })
})

describe('tmux-detached', () => {
  const b = BACKENDS['tmux-detached']
  test('probe and note', async () => {
    expect(await b.probe(script({ 'tmux -V': ok('tmux 3.5\n') }).exec, {})).toBe(true)
    expect(await b.probe(script({}).exec, {})).toBe(false)
    expect(b.note).toBe('tmux attach -t crew')
  })
  test('no session: creates it with the first window', async () => {
    const s = script({ 'tmux has-session': fail('no session'), 'tmux new-session': ok('%1\n'), 'tmux select-pane': ok() })
    expect(await b.launch(s.exec, req())).toEqual({ ok: true, handle: '%1' })
    expect(s.calls[1]).toEqual(['tmux', 'new-session', '-d', '-s', 'crew', '-n', 'alpha', '-c', '/work', '-P', '-F', '#{pane_id}', 'claude', '--name', 'one'])
  })
  test('session exists, new group: new-window in crew', async () => {
    const s = script({ 'tmux has-session': ok(), 'tmux list-windows': ok(TMUX_WINDOWS), 'tmux new-window': ok('%2\n'), 'tmux select-pane': ok() })
    await b.launch(s.exec, req({ group: 'gamma' }))
    expect(s.calls[1]).toEqual(['tmux', 'list-windows', '-t', 'crew', '-F', '#{window_name}'])
    expect(s.calls[2]).toEqual(['tmux', 'new-window', '-t', 'crew:', '-n', 'gamma', '-c', '/work', '-P', '-F', '#{pane_id}', 'claude', '--name', 'one'])
  })
  test('session exists, same group: split', async () => {
    const s = script({ 'tmux has-session': ok(), 'tmux list-windows': ok(TMUX_WINDOWS), 'tmux split-window': ok('%3\n'), 'tmux select-pane': ok() })
    await b.launch(s.exec, req({ group: 'alpha' }))
    expect(s.calls[2]).toEqual(['tmux', 'split-window', '-t', 'crew:=alpha', '-c', '/work', '-P', '-F', '#{pane_id}', 'claude', '--name', 'one'])
  })
  test('layout at 2 and 3', async () => {
    const two = script({ 'tmux list-panes': ok('%1\n%2\n'), 'tmux select-layout': ok() })
    await b.layout!(two.exec, 'alpha')
    expect(two.calls[1]).toEqual(['tmux', 'select-layout', '-t', 'crew:=alpha', 'even-horizontal'])
    const three = script({ 'tmux list-panes': ok('%1\n%2\n%3\n'), 'tmux select-layout': ok() })
    await b.layout!(three.exec, 'alpha')
    expect(three.calls[1]!.at(-1)).toBe('tiled')
  })
  test('launch failure returns stderr', async () => {
    const s = script({ 'tmux has-session': fail('no'), 'tmux new-session': fail('boom') })
    expect(await b.launch(s.exec, req())).toEqual({ ok: false, error: 'boom' })
  })
})

describe('window', () => {
  const b = BACKENDS.window
  test('probe checks the first word of TERMINAL, or x-terminal-emulator', async () => {
    const a = script({ sh: ok() })
    expect(await b.probe(a.exec, { TERMINAL: 'alacritty --class x' })).toBe(true)
    expect(a.calls).toEqual([['sh', '-c', 'command -v "$1"', 'crew-probe', 'alacritty']])
    const d = script({ sh: ok() })
    expect(await b.probe(d.exec, {})).toBe(true)
    expect(d.calls[0]!.at(-1)).toBe('x-terminal-emulator')
    expect(await b.probe(script({ sh: fail('', 1) }).exec, { TERMINAL: 'nope' })).toBe(false)
  })
  test('TERMINAL words become argv before -e', async () => {
    const s = script({ sh: ok() })
    await b.launch(s.exec, req({ env: { TERMINAL: 'alacritty --class x' } }))
    expect(s.calls[1]!.slice(0, 9)).toEqual(['sh', '-c', '"$@" </dev/null >/dev/null 2>&1 &', 'crew-window', 'alacritty', '--class', 'x', '-e', '/bin/sh'])
  })
  test('a missing terminal is an error and nothing is spawned', async () => {
    const s = script({ sh: fail('', 1) })
    expect(await b.launch(s.exec, req({ env: { TERMINAL: 'nope --x' } }))).toEqual({ ok: false, error: 'terminal nope not found' })
    expect(s.calls.length).toBe(1)
  })
  const evil = "/tmp/it's; rm -rf x"
  const SH = ['sh', '-c', '"$@" </dev/null >/dev/null 2>&1 &', 'crew-window']
  test('fish: exact inner string', async () => {
    const s = script({ sh: ok() })
    expect(await b.launch(s.exec, req({ cwd: evil, env: { TERMINAL: 'foot', SHELL: '/usr/bin/fish' } }))).toEqual({ ok: true })
    expect(s.calls[1]).toEqual(SH.concat(['foot', '-e', '/usr/bin/fish', '-lc', "cd '/tmp/it\\'s; rm -rf x'; and 'claude' '--name' 'one'"]))
  })
  test('posix: exact inner string, defaults', async () => {
    const s = script({ sh: ok() })
    await b.launch(s.exec, req({ cwd: evil }))
    expect(s.calls[1]).toEqual(SH.concat(['x-terminal-emulator', '-e', '/bin/sh', '-lc', "cd '/tmp/it'\\''s; rm -rf x' && 'claude' '--name' 'one'"]))
  })
  test('a non-zero exit, or a rejection from exec, is an error', async () => {
    const e = script({ 'sh -c command -v': ok(), 'sh -c "$@"': fail('cannot open display') })
    expect(await b.launch(e.exec, req({ env: { TERMINAL: 'foot' } }))).toEqual({ ok: false, error: 'cannot open display' })
    const r = script({ 'sh -c command -v': ok(), 'sh -c "$@"': fail('process timed out', -1) })
    expect(await b.launch(r.exec, req())).toEqual({ ok: false, error: 'process timed out' })
  })
})

describe('execOf', () => {
  test('maps the result and passes cwd and the default timeout', async () => {
    const w = world()
    w.answers.set('echo', { code: 0, stdout: 'hi', stderr: '' })
    const exec = await execOf(port(w))
    expect(await exec(['echo', 'hi'])).toEqual({ exitCode: 0, stdout: 'hi', stderr: '' })
  })
  test('a throw becomes exitCode -1', async () => {
    const $ = { process: { run: async () => { throw new Error('refused') } } }
    expect(await (await execOf($))(['x'])).toEqual({ exitCode: -1, stdout: '', stderr: 'refused' })
  })
})
