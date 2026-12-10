// Pure account-switch logic over a small fs port. Never returns or logs file content:
// every message carries profile names and error codes only.
import type { EngineInterface } from 'claude-code'

export const NAME_RE = /^[a-z0-9-]{1,32}$/
export const validName = (name: string) => NAME_RE.test(name)


export type Outcome = { text: string; toast?: string }

const paths = (dir: string) => ({
  creds: `${dir}/.credentials.json`,
  accounts: `${dir}/accounts`,
  active: `${dir}/accounts/.active`,
  profile: (name: string) => `${dir}/accounts/${name}.json`,
})

// An error reduced to its errno-like code: a message could in theory quote content, a code cannot.
const code = (e: unknown): string => /\b(E[A-Z]{3,})\b/.exec(e instanceof Error ? e.message : String(e))?.[1] ?? 'error'
const missing = (e: unknown) => code(e) === 'ENOENT' || /ENOENT/.test(e instanceof Error ? e.message : String(e))

async function readText($: EngineInterface, path: string): Promise<string | undefined> {
  try {
    return (await $.fs.read(path)) as string
  } catch (e) {
    if (missing(e)) return undefined
    throw e
  }
}

// All-or-nothing file write: a temp name, then one rename over the target; the temp goes on failure.
async function replace($: EngineInterface, path: string, text: string) {
  const tmp = `${path}.tmp`
  try {
    await $.fs.write(tmp, text)
    await $.fs.rename(tmp, path)
  } catch (e) {
    await $.fs.remove(tmp).catch(() => {})
    throw e
  }
}

async function activeName($: EngineInterface, dir: string): Promise<string | undefined> {
  const raw = await readText($, paths(dir).active).catch(() => undefined)
  const name = raw?.trim()
  return name && validName(name) ? name : undefined
}

async function listProfiles($: EngineInterface, dir: string): Promise<string[]> {
  try {
    const entries = await $.fs.list(paths(dir).accounts)
    return entries
      .filter(e => e.kind === 'file' && e.name.endsWith('.json'))
      .map(e => e.name.slice(0, -5))
      .filter(validName)
      .sort()
  } catch {
    return []
  }
}

export async function status($: EngineInterface, dir: string): Promise<Outcome> {
  const active = await activeName($, dir)
  const names = await listProfiles($, dir)
  return {
    text: [
      `active profile: ${active ?? '(none)'}`,
      `profiles: ${names.length ? names.map(n => (n === active ? `${n} *` : n)).join(', ') : '(none)'}`,
    ].join('\n'),
  }
}

// Shows the active profile in the status line, or clears it. Never throws.
export async function showActive($: EngineInterface, dir: string): Promise<void> {
  try {
    const name = await activeName($, dir)
    $.ui.status(name ? `acc ${name}` : undefined)
  } catch {}
}

export async function save($: EngineInterface, dir: string, name: string): Promise<Outcome> {
  if (!validName(name)) return { text: 'invalid name: use 1-32 of a-z, 0-9, -' }
  const f = paths(dir)
  let cur: string | undefined
  try {
    cur = await readText($, f.creds)
  } catch (e) {
    return { text: `cannot read current credentials (${code(e)}); nothing changed` }
  }
  if (cur === undefined) return { text: 'no current credentials to save; nothing changed' }
  try {
    await replace($, f.profile(name), cur)
  } catch (e) {
    return { text: `cannot write profile ${name} (${code(e)}); nothing changed` }
  }
  try {
    await $.fs.write(f.active, name)
  } catch (e) {
    return { text: `profile ${name} saved, but marking it active failed (${code(e)})` }
  }
  return { text: `saved current login as profile ${name}, now active` }
}

export async function use($: EngineInterface, dir: string, name: string): Promise<Outcome> {
  if (!validName(name)) return { text: 'invalid name: use 1-32 of a-z, 0-9, -' }
  const f = paths(dir)
  const active = await activeName($, dir)
  if (active === name) return { text: `profile ${name} is already active; nothing changed` }

  let target: string | undefined
  try {
    target = await readText($, f.profile(name))
  } catch (e) {
    return { text: `cannot read profile ${name} (${code(e)}); nothing changed` }
  }
  if (target === undefined) return { text: `no profile named ${name}; nothing changed` }

  // Version of the live file now, for the compare-and-set below (0: absent).
  let version = 0
  let cur: string | undefined
  try {
    cur = await readText($, f.creds)
    if (cur !== undefined) version = ((await $.fs.stat(f.creds)).version ?? 0)
  } catch (e) {
    return { text: `cannot read current credentials (${code(e)}); nothing changed` }
  }

  // Keep the rotated refresh token: save the live file back into the active profile first.
  // If that fails, the live file has not been touched.
  if (active !== undefined && cur !== undefined) {
    try {
      await replace($, f.profile(active), cur)
    } catch (e) {
      return { text: `cannot save current credentials back to ${active} (${code(e)}); nothing changed` }
    }
  }

  try {
    const res = (await $.fs.write(f.creds, target, { ifVersion: version })) as { isSet?: boolean } | undefined
    if (res && res.isSet === false) {
      return { text: 'credentials changed meanwhile (a refresh?); nothing switched, run it again' }
    }
  } catch (e) {
    return {
      text: `writing credentials failed (${code(e)}); they may be partly written, restore with /account save from a login, ${
        active ? `profile ${active} holds the previous copy` : 'no previous profile was active'
      }`,
    }
  }
  try {
    await $.fs.write(f.active, name)
  } catch (e) {
    return { text: `credentials switched to ${name}, but marking it active failed (${code(e)})` }
  }
  const msg = `account → ${name}, next request uses it`
  return { text: msg, toast: msg }
}

export async function run($: EngineInterface, dir: string, args: string): Promise<Outcome> {
  const [sub, name, ...rest] = args.trim().split(/\s+/).filter(Boolean)
  if (sub === undefined) return status($, dir)
  if ((sub === 'save' || sub === 'use') && name !== undefined && rest.length === 0) {
    return sub === 'save' ? save($, dir, name) : use($, dir, name)
  }
  return { text: 'usage: /account | /account save <name> | /account use <name>' }
}
