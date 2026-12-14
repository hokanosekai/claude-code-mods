// What a printer error code means, from the HMS tables Bambu Studio keeps in its own data folder
// (<studio dir>/hms/hms_en_*.json). Read only: nothing is ever written there. The text comes from a file, so it
// reaches Claude framed as untrusted and never reaches a wake-up message.
import type { EngineInterface } from 'claude-code'

import type { Model } from '../types'
import { detectPlatform } from './bootstrap'
import { clean } from './sanitize'

const MAX_FILE = 4 * 1024 * 1024
const MAX_FILES = 6
const MAX_INTRO = 300
const FILE = /^hms_en_[A-Za-z0-9]{1,8}\.json$/
// The table of a model when the file names make it obvious; every other file is merged after it (first wins).
const MODEL_FILE: Partial<Record<Model, string>> = { P1S: '01P', P1P: '01S' }

let configured = ''
let table: Map<string, string> | null = null
let loading: Promise<Map<string, string>> | null = null

// bambu_studio_dir of the options, set once by register. An empty value means the per-OS default.
export function setStudioDir(dir: string): void {
  configured = dir.trim()
  table = null
  loading = null
}

// "0300_0100_0001_0007" or "0700_8012" or "07038012" -> upper-case hex of 16 or 8 digits, else null.
export function normCode(code: unknown): string | null {
  if (typeof code !== 'string') return null
  const c = code.replace(/_/g, '').toUpperCase()
  return /^[0-9A-F]{8}$/.test(c) || /^[0-9A-F]{16}$/.test(c) ? c : null
}

const join = (a: string, ...rest: string[]) => [a.replace(/[\\/]+$/, ''), ...rest].join(a.includes('\\') && !a.includes('/') ? '\\' : '/')

// The same defaults as the helper (defaultStudioDir in serve.go).
async function studioDir($: EngineInterface): Promise<string | null> {
  if (configured) return configured
  const plat = await detectPlatform($).catch(() => null)
  if (plat?.startsWith('windows')) {
    const home = (await $.env.get('USERPROFILE')) || (await $.env.get('HOME'))
    return home ? join(home, 'AppData', 'Roaming', 'BambuStudio') : null
  }
  const home = await $.env.get('HOME')
  if (!home) return null
  return plat?.startsWith('darwin') ? join(home, 'Library', 'Application Support', 'BambuStudio') : join(home, '.config', 'BambuStudio')
}

// Adds the entries of one parsed file; anything malformed is skipped. The first entry of a code stays.
export function addEntries(into: Map<string, string>, raw: unknown): void {
  const data = (raw as { data?: unknown } | null)?.data as { device_hms?: unknown; device_error?: unknown } | undefined
  if (!data || typeof data !== 'object') return
  for (const section of [data.device_hms, data.device_error]) {
    const list = (section as { en?: unknown } | null | undefined)?.en
    if (!Array.isArray(list)) continue
    for (const e of list) {
      if (!e || typeof e !== 'object') continue
      const code = normCode((e as { ecode?: unknown }).ecode)
      const intro = (e as { intro?: unknown }).intro
      if (code === null || typeof intro !== 'string' || into.has(code)) continue
      const text = clean(intro, MAX_INTRO)
      if (text !== '') into.set(code, text)
    }
  }
}

async function build($: EngineInterface, model: Model | null): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  try {
    const dir = await studioDir($)
    if (!dir) return out
    const sep = dir.includes('\\') && !dir.includes('/') ? '\\' : '/'
    const hms = join(dir, 'hms')
    const entries = await $.fs.list(hms)
    const want = model ? MODEL_FILE[model] : undefined
    const files = entries
      .filter(e => e.kind === 'file' && FILE.test(e.name) && e.size <= MAX_FILE)
      .sort((a, b) => Number(want !== undefined && b.name === `hms_en_${want}.json`) - Number(want !== undefined && a.name === `hms_en_${want}.json`) || a.name.localeCompare(b.name))
      .slice(0, MAX_FILES)
    for (const f of files) {
      try {
        addEntries(out, JSON.parse(await $.fs.read(`${hms}${sep}${f.name}`)))
      } catch {}
    }
  } catch {}
  return out
}

// Loads the tables once per session (a reload re-reads). Never throws; an empty map when nothing could be read.
export function loadHms($: EngineInterface, model: Model | null = null): Promise<Map<string, string>> {
  if (table) return Promise.resolve(table)
  loading ??= build($, model).then(t => (table = t))
  return loading
}

// The meaning of a code once the tables are loaded (see loadHms); null when unknown or not loaded.
export function meaningOf(code: string): string | null {
  const c = normCode(code)
  return c === null || !table ? null : (table.get(c) ?? null)
}
