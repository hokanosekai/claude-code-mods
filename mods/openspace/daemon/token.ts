// The shared secret between the mods and the daemon: one file, 0600, in a 0700 folder.
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export function configDir(env: Record<string, string | undefined> = process.env): string {
  return join(env.CLAUDE_CONFIG_DIR || join(env.HOME ?? '', '.claude'), 'openspace')
}

export function ensureToken(dir: string): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  chmodSync(dir, 0o700)
  const file = join(dir, 'token')
  if (existsSync(file)) {
    const t = readFileSync(file, 'utf8').trim()
    if (/^[0-9a-f]{64}$/.test(t)) {
      chmodSync(file, 0o600)
      return t
    }
  }
  const t = randomBytes(32).toString('hex')
  writeFileSync(file, `${t}\n`, { mode: 0o600 })
  chmodSync(file, 0o600)
  return t
}

export function sameToken(given: string | null | undefined, token: string): boolean {
  if (typeof given !== 'string' || given.length !== token.length) return false
  return timingSafeEqual(Buffer.from(given), Buffer.from(token))
}
