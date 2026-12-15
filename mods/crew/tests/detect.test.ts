import { describe, expect, test } from 'claude-code/testing'

import { candidates, type DetectEnv } from '../hooks/detect'

const mk = (o: Partial<DetectEnv> & { bins?: string[] }): DetectEnv => ({
  forced: 'auto',
  env: {},
  platform: 'linux',
  has: (b) => (o.bins ?? []).includes(b),
  ...o,
})

describe('candidates', () => {
  test('kitty listen', () => expect(candidates(mk({ env: { KITTY_LISTEN_ON: 'unix:/x' } }))).toEqual(['kitty']))
  test('tmux then kitty', () => {
    expect(candidates(mk({ env: { TMUX: '/t', KITTY_WINDOW_ID: '1' }, bins: ['tmux'] }))).toEqual(['tmux', 'kitty', 'tmux-detached'])
  })
  test('ssh only', () => {
    expect(candidates(mk({ env: { SSH_CONNECTION: 'a' }, bins: ['tmux'] }))).toEqual(['tmux-detached'])
  })
  test('ssh with TERMINAL, no tmux', () => {
    expect(candidates(mk({ env: { SSH_CONNECTION: 'a', TERMINAL: 'foot' } }))).toEqual([])
  })
  test('display + TERMINAL', () => {
    expect(candidates(mk({ env: { DISPLAY: ':0', TERMINAL: 'foot' }, bins: ['tmux'] }))).toEqual(['window', 'tmux-detached'])
  })
  test('forced kitty', () => expect(candidates(mk({ forced: 'kitty' }))).toEqual(['kitty']))
  test('forced tmux without TMUX', () => {
    expect(candidates(mk({ forced: 'tmux', bins: ['tmux'] }))).toEqual(['tmux-detached'])
  })
  test('forced tmux with TMUX', () => {
    expect(candidates(mk({ forced: 'tmux', env: { TMUX: '/t' } }))).toEqual(['tmux'])
  })
  test('darwin ssh', () => {
    expect(candidates(mk({ platform: 'darwin', env: { SSH_CONNECTION: 'a' } }))).toEqual([])
  })
  test('empty TMUX is unset', () => {
    expect(candidates(mk({ env: { TMUX: '', DISPLAY: ':0' }, bins: ['tmux'] }))).toEqual(['tmux-detached'])
  })
  test('ssh with DISPLAY allows window', () => {
    expect(candidates(mk({ env: { SSH_CONNECTION: 'a', DISPLAY: ':0', TERMINAL: 'foot' } }))).toEqual(['window'])
  })
  test('ssh with WAYLAND_DISPLAY allows window', () => {
    expect(candidates(mk({ env: { SSH_CONNECTION: 'a', WAYLAND_DISPLAY: 'w', TERMINAL: 'foot' } }))).toEqual(['window'])
  })
  test('forced window', () => expect(candidates(mk({ forced: 'window' }))).toEqual(['window']))
  test('forced tmux-detached', () => {
    expect(candidates(mk({ forced: 'tmux-detached' as DetectEnv['forced'] }))).toEqual(['tmux-detached'])
  })
  test('forced tmux with empty TMUX', () => {
    expect(candidates(mk({ forced: 'tmux', env: { TMUX: '' } }))).toEqual(['tmux-detached'])
  })
  test('x-terminal-emulator gives window', () => {
    expect(candidates(mk({ env: { DISPLAY: ':0' }, bins: ['x-terminal-emulator'] }))).toEqual(['window'])
  })
  test('darwin never window', () => {
    expect(candidates(mk({ platform: 'darwin', env: { TERMINAL: 'x' }, bins: ['tmux'] }))).toEqual(['tmux-detached'])
  })
})
