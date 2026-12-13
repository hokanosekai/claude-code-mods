// bambu: live status of a Bambu Lab printer on the LAN.
import type { Register } from 'claude-code'

import { onPaneRender } from './panel'

export const register: Register = on => {
  on('session.start', async ($, e, next) => next(e))
  on('ui.render', { component: 'Pane' }, onPaneRender as any)
}
