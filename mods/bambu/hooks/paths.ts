// A path given by Claude or the user becomes an absolute path here, relative to the project folder. The helper checks
// type (.3mf, .stl, .obj, .step), size and links on its side. The read and slice tools are allowed without a prompt,
// so they bypass the user's Read deny rules: a path through a folder that holds credentials is refused here too.
import type { EngineInterface } from 'claude-code'

const isAbs = (p: string) => p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p) || p.startsWith('\\\\')

const SECRET_DIRS = new Set(['.ssh', '.gnupg', '.aws'])
const touchesSecrets = (p: string) => p.split(/[\\/]+/).some(seg => SECRET_DIRS.has(seg.toLowerCase()))

export async function resolvePath($: EngineInterface, p: unknown): Promise<string | null> {
  if (typeof p !== 'string') return null
  const s = p.trim()
  // no '\0' string literal: the mod catalogue's UI scanner flags control characters in strings
  if (s === '' || s.length > 1000 || /\0/.test(s) || touchesSecrets(s)) return null
  if (isAbs(s)) return s
  const base = (await $.process.hookEnv())?.CLAUDE_PROJECT_DIR
  if (typeof base !== 'string' || base === '') return null
  return base.replace(/[\\/]+$/, '') + '/' + s.replace(/^\.[\\/]/, '')
}
