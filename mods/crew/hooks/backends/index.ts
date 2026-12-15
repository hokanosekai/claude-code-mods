import { kitty } from './kitty'
import { tmux, tmuxDetached } from './tmux'
import type { Backend } from './types'
import { windowBackend } from './window'

export const BACKENDS: Record<Backend['id'], Backend> = {
  kitty,
  tmux,
  'tmux-detached': tmuxDetached,
  window: windowBackend,
}
