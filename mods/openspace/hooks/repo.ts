// The repo of a session: the base name of the nearest ancestor of its folder that holds a .git (a folder in a clone, a file in a worktree).
import { lastSegment } from './redact'

const MAX_UP = 64

function parentOf(dir: string): string | null {
  const t = dir.length > 1 ? dir.replace(/[\\/]+$/, '') : dir
  const cut = Math.max(t.lastIndexOf('/'), t.lastIndexOf('\\'))
  if (cut < 0) return null
  if (cut === 0) return t.length > 1 ? t.slice(0, 1) : null
  const up = t.slice(0, cut)
  return /^[A-Za-z]:$/.test(up) ? `${up}/` : up
}

// `exists` is `$.fs.exists`; a probe that rejects (refused path, missing API) counts as a miss. Falls back to the folder name.
export async function repoName(exists: (path: string) => Promise<boolean>, cwd: string): Promise<string> {
  let dir: string | null = cwd
  let steps = 0
  while (dir !== null && steps < MAX_UP) {
    let found = false
    try {
      found = await exists(`${dir.replace(/[\\/]+$/, '')}/.git`)
    } catch {
      found = false
    }
    if (found) return lastSegment(dir) || lastSegment(cwd)
    dir = parentOf(dir)
    steps++
  }
  return lastSegment(cwd)
}
