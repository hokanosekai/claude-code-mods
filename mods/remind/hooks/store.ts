// The only module that touches <configDir>/reminders.json. Reads carry the file version, writes are
// compare-and-swap ($.fs.write with ifVersion), so sessions sharing a config dir never lose a change.
// A file that does not parse is never overwritten: it is copied aside and the store turns read-only.
import type { EngineInterface } from 'claude-code'

import { type RemindFile, parseFile, purgeDeleted, serializeFile } from './model'
import { type Local, systemLocal } from './time'

// Injected clock and zone, so tests are deterministic. Optional last parameter, production passes none.
export type Ctx = { now: () => number; local: Local }
export const defaultCtx = (): Ctx => ({ now: () => Date.now(), local: systemLocal })

const NAME = 'reminders.json'
const MAX_TRIES = 5

export async function configDir($: EngineInterface): Promise<string> {
  return (await $.env.get('CLAUDE_CONFIG_DIR')) || `${(await $.env.get('HOME')) ?? ''}/.claude`
}

export type Loaded =
  | { kind: 'ok'; file: RemindFile; version: number }
  | { kind: 'missing' }
  | { kind: 'corrupt' }
  | { kind: 'tooNew' }
  | { kind: 'error'; message: string }

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e))
const isMissing = (e: unknown) => (e as { code?: unknown } | null)?.code === 'ENOENT' || /ENOENT/.test(msg(e))
const pad = (n: number, w = 2) => String(n).padStart(w, '0')

const stamp = (ctx: Ctx): string => {
  const ms = ctx.now()
  const p = ctx.local.parts(ms)
  return `${pad(p.y, 4)}${pad(p.mo)}${pad(p.d)}T${pad(p.h)}${pad(p.mi)}${pad(Math.floor(ms / 1000) % 60)}`
}

const MAX_COPIES = 5

// Best effort: a copy next to the original, unless a sibling already holds the same text. At most
// MAX_COPIES copies: past that nothing new is written and the newest ones stay as they are. The newest copy
// is checked first, so the usual repeat load costs one list and one read. Two different corrupt contents in
// the same second collide on the name: the second write misses (ifVersion 0) and is swallowed.
async function keepCopy($: EngineInterface, dir: string, text: string, ctx: Ctx): Promise<void> {
  try {
    const prefix = `${NAME}.corrupt-`
    const names = (await $.fs.list(dir))
      .filter(e => e.kind === 'file' && e.name.startsWith(prefix))
      .map(e => e.name)
      .sort()
      .reverse()
    for (const n of names) {
      if ((await $.fs.read(`${dir}/${n}`).catch(() => undefined)) === text) return
    }
    if (names.length >= MAX_COPIES) return
    await $.fs.write(`${dir}/${prefix}${stamp(ctx)}`, text, { ifVersion: 0 })
  } catch {}
}

// Never throws. Order is load-bearing for the compare-and-swap in mutate: stat (version) first, then read.
// A write landing in between gives newer content under an older version, so the later write misses and
// mutate retries; the reverse order could pair old content with a newer version and silently swap.
// A reader can also catch the file empty or part written: an unparsable read is only declared corrupt
// once two reads in a row show the same version and the same text (up to 3 reads in all).
export async function load($: EngineInterface, ctx: Ctx = defaultCtx()): Promise<Loaded> {
  try {
    const dir = await configDir($)
    const path = `${dir}/${NAME}`
    let prev: { version: number; text: string } | undefined
    for (let i = 0; i < 3; i++) {
      let version: number
      let text: string
      try {
        version = (await $.fs.stat(path)).version ?? 0
        text = (await $.fs.read(path)) as string
      } catch (e) {
        if (isMissing(e)) return { kind: 'missing' }
        return { kind: 'error', message: msg(e) }
      }
      const parsed = text === '' ? undefined : parseFile(text)
      if (parsed && 'file' in parsed) return { kind: 'ok', file: parsed.file, version }
      if (parsed && 'tooNew' in parsed) return { kind: 'tooNew' }
      if (prev && prev.version === version && prev.text === text) {
        await keepCopy($, dir, text, ctx)
        return { kind: 'corrupt' }
      }
      prev = { version, text }
    }
    return { kind: 'error', message: 'file kept changing while read' }
  } catch (e) {
    return { kind: 'error', message: msg(e) }
  }
}

export async function mutate<T>(
  $: EngineInterface,
  fn: (f: RemindFile) => { file: RemindFile; out: T } | { error: string },
  ctx: Ctx = defaultCtx(),
): Promise<{ out: T } | { error: string }> {
  const path = `${await configDir($)}/${NAME}`
  for (let i = 0; i < MAX_TRIES; i++) {
    const cur = await load($, ctx)
    if (cur.kind === 'error') return { error: `cannot read ${NAME}: ${cur.message}` }
    if (cur.kind === 'corrupt') return { error: `read-only: ${NAME} is corrupt; fix or move it` }
    if (cur.kind === 'tooNew') return { error: `read-only: ${NAME} is from a newer remind; update remind` }
    const base: RemindFile = cur.kind === 'ok' ? cur.file : { version: 1, reminders: [] }
    const version = cur.kind === 'ok' ? cur.version : 0
    const res = fn(base)
    if ('error' in res) return res
    const text = serializeFile(purgeDeleted(res.file, ctx.now()))
    try {
      const w = (await $.fs.write(path, text, { ifVersion: version })) as { isSet?: boolean } | undefined
      if (w?.isSet !== false) return { out: res.out }
    } catch (e) {
      return { error: `cannot write ${NAME}: ${msg(e)}` }
    }
  }
  return { error: `busy: ${NAME} changed ${MAX_TRIES} times, try again` }
}
