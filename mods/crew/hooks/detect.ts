import type { Config } from './config'

export type Candidate = 'kitty' | 'tmux' | 'tmux-detached' | 'window'
export type DetectEnv = {
  forced: Config['backend']
  env: Record<string, string | undefined>
  platform: string
  has: (bin: string) => boolean
}

export function candidates(d: DetectEnv): Candidate[] {
  const set = (k: string) => (d.env[k] ?? '') !== ''
  if (d.forced !== 'auto') return [d.forced === 'tmux' && !set('TMUX') ? 'tmux-detached' : d.forced]

  const out: Candidate[] = []
  if (set('TMUX')) out.push('tmux')
  if (set('KITTY_LISTEN_ON') || set('KITTY_WINDOW_ID')) out.push('kitty')

  const darwin = d.platform === 'darwin'
  const noDisplay = !darwin && set('SSH_CONNECTION') && !set('DISPLAY') && !set('WAYLAND_DISPLAY')
  if (!noDisplay && !darwin && (set('TERMINAL') || d.has('x-terminal-emulator'))) out.push('window')
  if (d.has('tmux')) out.push('tmux-detached')

  return out
}
