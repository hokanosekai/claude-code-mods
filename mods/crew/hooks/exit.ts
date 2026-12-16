// A requested close ends the session: crew_close and /crew down only flag the entry (closeRequestedAt) and send a note
// the model may ignore, and the d.ts has no exit call for a mod. The target's own ticker reads the flag and runs the
// built-in /exit through $.command.run, as if the person typed it (queued, run once the session is idle).
import { who } from './status'
import { isMine, KEY, type Entry } from './registry'

let exiting = false
export const resetExiting = () => void (exiting = false)

// One attempt at a time: a failed run is logged and tried again on the next tick. Shared by the requested and idle closes.
export async function runExit($: any, why?: string): Promise<void> {
  if (exiting) return
  exiting = true
  try {
    if (why) await $.ui.log(`crew: ${why}`)
    await $.command.run({ command: 'exit' })
  } catch (err) {
    exiting = false
    await $.ui.log(`crew: /exit did not run (${err instanceof Error ? err.message : err})`)
  }
}

// Never throws.
export async function exitIfRequested($: any): Promise<void> {
  if (exiting) return
  try {
    const o = await who($)
    if (!o) return
    const keys: string[] = (await $.store.keys()).filter((k: string) => k.startsWith(KEY.prefix))
    for (const k of keys) {
      const e = (await $.store.get(k)) as Entry | undefined
      if (e && e.state === 'live' && e.closeRequestedAt !== undefined && isMine(e, o)) {
        await runExit($)
        return
      }
    }
  } catch {
    // the next tick tries again
  }
}
