// The status line: one `rem` entry under the prompt, recomputed from the file.
import type { EngineInterface } from 'claude-code'

import { active } from './select'
import { statusText } from './render'
import { sessionCwd } from './paths'
import { load } from './store'
import { type Local, systemLocal } from './time'

// A file problem or a read error shows rem ⚠; a failure of the refresh itself leaves the line as it was.
export async function refreshStatus($: EngineInterface, L: Local = systemLocal): Promise<void> {
  try {
    const [loaded, now, cwd] = await Promise.all([load($), $.clock.now(), sessionCwd($)])
    if (loaded.kind === 'corrupt' || loaded.kind === 'tooNew' || loaded.kind === 'error') return void $.ui.status(statusText([], true))
    const items = loaded.kind === 'ok' ? active(loaded.file, now, cwd, L) : []
    $.ui.status(statusText(items, false))
  } catch {}
}
