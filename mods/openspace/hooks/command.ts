// /openspace: health of the link to the daemon. Never shows the token: command output can reach the model.
import type { Ctx } from './send'

export async function commandText($: any, ctx: Ctx | null): Promise<string> {
  if (!ctx) return 'openspace: not running in this session (no CLAUDE_PID).'
  let daemon = 'unreachable'
  try {
    const r = await $.http.fetch(`http://127.0.0.1:${ctx.port}/state`, { timeoutMs: 1500 })
    daemon = r.status === 401 || r.status === 200 ? 'running' : `answered ${r.status}`
  } catch {
    daemon = 'unreachable'
  }
  let dropped = 0
  try {
    dropped = Number((await $.store.get('dropped')) ?? 0) || 0
  } catch {
    dropped = 0
  }
  return [
    `openspace daemon: ${daemon} on 127.0.0.1:${ctx.port}`,
    `token: ${ctx.token ? 'read' : 'missing (run install.sh from the mod folder, then /reload-plugins)'}`,
    `events dropped: ${dropped}`,
    'Page: run `openspaced pair` in a terminal and open the link it prints.',
  ].join('\n')
}
