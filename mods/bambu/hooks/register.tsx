// bambu: live status of a Bambu Lab printer on the LAN.
import type { Register } from 'claude-code'

export const register: Register = on => {
  on('session.start', async ($, e, next) => next(e))
}
