// Where a folder really is: a symlinked project folder and the session's cwd must meet on the same spelling
// before scope matching. $.fs.stat with { resolve: true } answers realPath; anything unresolvable keeps the
// validated spelling it was given.
import type { EngineInterface } from 'claude-code'

export async function realPath($: EngineInterface, p: string): Promise<string> {
  try {
    const s = (await $.fs.stat(p, { resolve: true })) as { realPath?: unknown }
    return typeof s.realPath === 'string' && s.realPath !== '' ? s.realPath : p
  } catch {
    return p
  }
}

// The session's working directory, resolved the same way; null when the engine has none.
export async function sessionCwd($: EngineInterface): Promise<string | null> {
  const cwd = await $.session.cwd()
  return typeof cwd === 'string' && cwd !== '' ? await realPath($, cwd) : null
}
