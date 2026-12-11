// The side panel: reminders in groups, row buttons, and the /remind command's panel entry.
// Panel buttons are the user's own gestures (onPress is UI-only, the model cannot press one), so they go
// straight to the store: no guard and no origin check here. The render hook only reads a snapshot atom;
// the file and the folder checks happen in refreshPanel, never while drawing.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, PluginState, RenderElement } from 'claude-code'

type PanelState = PluginState['remind']['panel']['value']
import { runCommand } from './command'
import { type RemindFile, type Reminder, findActive } from './model'
import { markDone, snooze } from './recur'
import { leadText, repeatLabel, projectLabel, whenText, cronText, resultText, shortDate, statusLabel } from './render'
import { type State, stateOf } from './select'
import { refreshStatus } from './status'
import { configDir, load, mutate } from './store'
import { type Local, DAY, RESTORE_DAYS, parseIso, parseWhen, systemLocal, toIso } from './time'

export const PANE_ID = 'remind'

const EMPTY: PanelState = { loaded: false, problem: null, reminders: [], exists: {}, now: 0, expanded: [], rowsOpen: [], path: '', confirm: null, showDeleted: false, error: null }
export const panelAtom = atom({ plugin: 'remind', key: 'panel' } as const, EMPTY, { shape: 'v2' })

// p.confirm is the id waiting for the delete confirmation, or END + id for the end-of-series one.
const END = 'end:'
const confirmId = (c: string) => (c.startsWith(END) ? c.slice(END.length) : c)

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e))

// Reads the file and the project folders into the atom. Never throws.
export async function refreshPanel($: EngineInterface): Promise<void> {
  try {
    const [loaded, now] = await Promise.all([load($), $.clock.now()])
    let reminders: Reminder[] = []
    let problem: string | null = null
    if (loaded.kind === 'ok') reminders = loaded.file.reminders
    else if (loaded.kind === 'corrupt') problem = 'reminders.json is unreadable (corrupt); fix or move it'
    else if (loaded.kind === 'tooNew') problem = 'reminders.json is from a newer remind; update remind'
    else if (loaded.kind === 'error') problem = 'reminders.json cannot be read'
    const exists: Record<string, boolean> = {}
    for (const p of new Set(reminders.flatMap(r => (r.project === null ? [] : [r.project])))) {
      exists[p] = await Promise.resolve()
        .then(() => $.fs.stat(p))
        .then(() => true, () => false)
    }
    const ids = new Set(reminders.map(r => r.id))
    const home = (await $.env.get('HOME')) ?? ''
    const full = `${await configDir($)}/reminders.json`
    const path = home !== '' && full.startsWith(`${home}/`) ? `~${full.slice(home.length)}` : full
    await update($, panelAtom, p => ({
      ...p, loaded: true, problem, reminders, exists, now, path,
      expanded: p.expanded.filter(id => ids.has(id)),
      rowsOpen: p.rowsOpen.filter(id => ids.has(id)),
      confirm: p.confirm !== null && ids.has(confirmId(p.confirm)) ? p.confirm : null,
    }))
  } catch {}
}

// For the timer and the tool writes: keeps a panel that was opened current, costs nothing for one never opened.
export async function refreshPanelIfOpened($: EngineInterface): Promise<void> {
  try {
    if ((await read($, panelAtom)).loaded) await refreshPanel($)
  } catch {} // best effort: the write that asked for it is done
}

// The functions that take `$` are declarations: the engine follows `$` only into those.
async function setUi($: EngineInterface, patch: Partial<PanelState>): Promise<void> {
  await update($, panelAtom, p => ({ ...p, ...patch })).catch(() => {})
}

// One user action: mutate under the store's compare-and-swap, then refresh the snapshot and the status.
async function apply($: EngineInterface, fn: (f: RemindFile, now: number, L: Local) => RemindFile | { error: string }): Promise<void> {
  let error: string | null = null
  try {
    const now = await $.clock.now()
    const L = systemLocal
    const res = await mutate($, f => {
      const out = fn(f, now, L)
      return 'error' in out ? out : { file: out, out: null }
    }, { now: () => now, local: L })
    if ('error' in res) error = res.error
  } catch (e) {
    error = `internal error: ${msg(e).slice(0, 80)}`
  }
  await setUi($, { error, confirm: null })
  await refreshPanel($)
  await refreshStatus($)
}

const swap = (f: RemindFile, id: string, next: Reminder): RemindFile => ({ ...f, reminders: f.reminders.map(x => (x.id === id ? next : x)) })

const onActive = (id: string, edit: (r: Reminder, now: number, L: Local) => Reminder | { error: string }) => (f: RemindFile, now: number, L: Local) => {
  const g = findActive(f.reminders, id)
  if ('error' in g) return g
  const next = edit(g.r, now, L)
  return 'error' in next ? next : swap(f, id, next)
}

function done($: EngineInterface, id: string): Promise<void> {
  return apply($, onActive(id, (r, now, L) => markDone(r, now, 'user', L)))
}

// Closes the series of a recurring reminder: the entry is recorded and the reminder is done. A one-off is plain done.
function end($: EngineInterface, id: string): Promise<void> {
  return apply($, onActive(id, (r, now, L) => markDone(r, now, 'user', L, { end: true })))
}

function snoozeBy($: EngineInterface, id: string, text: string): Promise<void> {
  return apply($, onActive(id, (r, now, L) => {
    const until = parseWhen(text, now, L)
    return until === null ? { error: `invalid date "${text.slice(0, 40)}" (YYYY-MM-DD, today, +3d, +2w)` } : snooze(r, until, now, L)
  }))
}

async function snoozeAsk($: EngineInterface, id: string): Promise<void> {
  let answer: string
  try {
    answer = await $.ui.ask(`Snooze ${id} until? Pick one or type a date (YYYY-MM-DD, today, +3d, +2w)`, ['+1d', '+3d', '+7d'])
  } catch {
    return // dismissed, or nobody to ask
  }
  await snoozeBy($, id, answer.trim())
}

function remove($: EngineInterface, id: string): Promise<void> {
  return apply($, (f, now, L) => {
    const r = f.reminders.find(x => x.id === id)
    return !r || r.deleted ? { error: `unknown reminder ${id}` } : swap(f, id, { ...r, deleted: toIso(now, L) })
  })
}

function restore($: EngineInterface, id: string): Promise<void> {
  return apply($, (f, now) => {
    const r = f.reminders.find(x => x.id === id)
    if (!r || !r.deleted) return { error: `${id} is not deleted` }
    const t = parseIso(r.deleted)
    if (t !== null && now - t > RESTORE_DAYS * DAY) return { error: `${id} was deleted more than ${RESTORE_DAYS} days ago, cannot restore` }
    return swap(f, id, { ...r, deleted: null })
  })
}

const flip = (list: string[], id: string) => (list.includes(id) ? list.filter(x => x !== id) : [...list, id])

async function toggle($: EngineInterface, id: string): Promise<void> {
  await update($, panelAtom, p => ({ ...p, expanded: flip(p.expanded, id) })).catch(() => {})
}

async function toggleRow($: EngineInterface, id: string): Promise<void> {
  await update($, panelAtom, p => ({ ...p, rowsOpen: flip(p.rowsOpen, id) })).catch(() => {})
}

type Row = { r: Reminder; s: State }
const sortKey = (x: Row) => (x.s.kind === 'snoozed' ? x.s.untilMs : (parseIso(x.r.due) ?? 0))
const byDue = (a: Row, b: Row) => sortKey(a) - sortKey(b) || (a.r.id < b.r.id ? -1 : 1)

const hhmm = (ms: number) => `${String(new Date(ms).getHours()).padStart(2, '0')}:${String(new Date(ms).getMinutes()).padStart(2, '0')}`

// Theme keys, so the cards follow the person's theme: red, orange/yellow, blue.
const OVERDUE = 'error'
const SOON = 'warning'
const LATER = 'suggestion'

export function renderPanel($: EngineInterface, e: any, p: PanelState): RenderElement {
  const L = systemLocal
  const { Box, Text, Button } = $.ui.resolve(e)
  const rows: Row[] = p.reminders.map(r => ({ r, s: stateOf(r, p.now, L) }))
  const group = (pick: (k: State['kind']) => boolean) => rows.filter(x => pick(x.s.kind)).sort(byDue)
  const overdue = group(k => k === 'overdue')
  const soon = group(k => k === 'due' || k === 'upcoming')
  const later = group(k => k === 'later' || k === 'snoozed')
  const deleted = group(k => k === 'deleted')
  const snoozed = rows.filter(x => x.s.kind === 'snoozed').length
  const activeCount = overdue.length + soon.length + later.length - snoozed

  const meta = ({ r }: Row) => {
    const parts: string[] = []
    const rep = r.repeat ? (repeatLabel(r.repeat) ?? ('cron' in r.repeat ? cronText(r.repeat.cron) : null)) : null
    if (rep) parts.push(`↻ ${rep}`)
    const lead = leadText(r.lead)
    if (lead) parts.push(lead)
    const proj = r.project === null ? null : projectLabel(r.project, p.exists[r.project] === true)
    if (proj) parts.push(proj)
    return parts.join(' · ')
  }

  const actions = ({ r }: Row) => {
    const id = r.id
    if (p.confirm === END + id)
      return [
        <Text key={`ask-${id}`} color="warning">{`End ${id} for good?`}</Text>,
        <Button key={`confirm-${id}`} label="Confirm" variant="primary" onPress={() => end($, id)} />,
        <Button key={`cancel-${id}`} label="Cancel" onPress={() => setUi($, { confirm: null })} />,
      ]
    if (p.confirm === id)
      return [
        <Text key={`ask-${id}`} color="warning">{`Delete ${id}?`}</Text>,
        <Button key={`confirm-${id}`} label="Confirm" variant="primary" onPress={() => remove($, id)} />,
        <Button key={`cancel-${id}`} label="Cancel" onPress={() => setUi($, { confirm: null })} />,
      ]
    return [
      <Button key={`done-${id}`} label="✓ done" onPress={() => done($, id)} />,
      ...(r.repeat ? [<Button key={`end-${id}`} label="✓ end" onPress={() => setUi($, { confirm: END + id })} />] : []),
      <Button key={`plus1-${id}`} label="+1d" onPress={() => snoozeBy($, id, '+1d')} />,
      <Button key={`plus7-${id}`} label="+7d" onPress={() => snoozeBy($, id, '+7d')} />,
      <Button key={`snooze-${id}`} label="snooze…" onPress={() => snoozeAsk($, id)} />,
      <Button key={`delete-${id}`} label="✗" onPress={() => setUi($, { confirm: id })} />,
      <Button key={`note-${id}`} label={p.expanded.includes(id) ? 'note ▾' : 'note ▸'} onPress={() => toggle($, id)} />,
    ]
  }

  const notes = ({ r }: Row) => {
    if (!p.expanded.includes(r.id)) return []
    const out = r.note ? r.note.split('\n') : ['(no note)']
    return out.map((t, i) => <Text key={`d-${r.id}-${i}`} dimColor wrap="truncate">{t}</Text>)
  }

  // A recurring row: the status of its current occurrence, then its last 5 completions, newest first.
  const history = ({ r, s }: Row) => {
    if (!r.repeat || s.kind === 'deleted' || s.kind === 'done') return []
    const lines = [statusLabel(r, p.now, L) ?? '', ...[...r.history].reverse().slice(0, 5).map(h => `done ${shortDate(parseIso(h.done) ?? p.now, L)} by ${h.by}${resultText(h)}`)]
    return lines.map((t, i) => <Text key={`h-${r.id}-${i}`} dimColor wrap="truncate">{t}</Text>)
  }

  // One reminder: id, quoted title, when on the right; the meta line; then its actions (always on the urgent
  // cards, behind the ▸ on Later) and its note.
  const entry = (x: Row, withActions: boolean) => {
    const id = x.r.id
    const open = withActions || p.rowsOpen.includes(id)
    const m = meta(x)
    return (
      <Box key={`row-${id}`} flexDirection="column">
        <Box flexDirection="row" gap={1}>
          <Text dimColor>{id}</Text>
          <Box flexGrow={1} flexShrink={1}>
            <Text wrap="truncate">{JSON.stringify(x.r.title)}</Text>
          </Box>
          <Text>{whenText(x.r, x.s, p.now, L)}</Text>
          {withActions ? null : <Button key={`expand-${id}`} label={open ? '▾' : '▸'} onPress={() => toggleRow($, id)} />}
        </Box>
        {m ? <Box paddingLeft={6}><Text dimColor wrap="truncate">{m}</Text></Box> : null}
        {history(x).length > 0 ? <Box flexDirection="column" paddingLeft={6}>{history(x)}</Box> : null}
        {open ? <Box flexDirection="row" gap={1} paddingLeft={6}>{actions(x)}</Box> : null}
        {notes(x).length > 0 ? <Box flexDirection="column" paddingLeft={6}>{notes(x)}</Box> : null}
      </Box>
    )
  }

  const card = (name: string, color: string, items: Row[], withActions: boolean) =>
    items.length === 0
      ? []
      : [
          <Box key={`card-${name}`} flexDirection="column" borderStyle="round" borderColor={color} paddingX={1}>
            <Text bold color={color} wrap="truncate">{`${name} · ${items.length}`}</Text>
            {items.map(x => entry(x, withActions))}
          </Box>,
        ]

  const deletedBlock =
    deleted.length === 0
      ? []
      : [
          <Button key="toggle-deleted" plain dimColor label={`Recently deleted (${deleted.length}) ${p.showDeleted ? '▾' : '▸'}`} onPress={() => setUi($, { showDeleted: !p.showDeleted })} />,
          ...(p.showDeleted
            ? deleted.map(x => (
                <Box key={`row-${x.r.id}`} flexDirection="row" gap={1} paddingLeft={1}>
                  <Text dimColor>{x.r.id}</Text>
                  <Box flexGrow={1} flexShrink={1}>
                    <Text dimColor wrap="truncate">{JSON.stringify(x.r.title)}</Text>
                  </Box>
                  <Text dimColor>{whenText(x.r, x.s, p.now, L)}</Text>
                  <Button key={`restore-${x.r.id}`} label="restore" onPress={() => restore($, x.r.id)} />
                </Box>
              ))
            : []),
        ]

  const nothing = overdue.length + soon.length + later.length === 0
  const body = !p.loaded
    ? [<Text key="loading" dimColor>Loading…</Text>]
    : p.problem
      ? [<Text key="problem" color="error">{`remind: ${p.problem}`}</Text>]
      : [
          <Box key="legend" flexDirection="row" justifyContent="center" gap={2}>
            <Box flexDirection="row"><Text color={OVERDUE}>■</Text><Text> overdue</Text></Box>
            <Box flexDirection="row"><Text color={SOON}>■</Text><Text> due soon</Text></Box>
            <Box flexDirection="row"><Text color={LATER}>■</Text><Text> later</Text></Box>
          </Box>,
          ...card('Overdue', OVERDUE, overdue, true),
          ...card('Due soon', SOON, soon, true),
          ...card('Later', LATER, later, false),
          ...(nothing ? [<Text key="none" dimColor>No reminders.</Text>] : []),
          ...deletedBlock,
        ]

  const footer = !p.loaded || p.problem
    ? null
    : p.error
      ? <Text key="error" color="error" wrap="truncate">{`remind: ${p.error}`}</Text>
      : <Text key="updated" dimColor wrap="truncate">{`✓ updated ${hhmm(p.now)} · ${p.path}`}</Text>

  return (
    <Box flexDirection="column">
      <Box justifyContent="center">
        <Text bold wrap="truncate">{`REMIND · ${activeCount} active · ${snoozed} snoozed`}</Text>
      </Box>
      {p.loaded && p.error && !footer ? <Text key="error" color="error" wrap="truncate">{`remind: ${p.error}`}</Text> : null}
      {body}
      {footer}
    </Box>
  ) as unknown as RenderElement
}

export async function onPaneRender($: EngineInterface, e: any, next: (e: any) => Promise<unknown>): Promise<RenderElement> {
  if (e.requestId !== PANE_ID) return (await next(e)) as RenderElement
  try {
    const p = await read($, panelAtom)
    // First draw of a pane nobody refreshed (any open path): load it in a task of its own, the draw shows
    // "Loading…" and follows the atom when the task writes it. The draw itself writes nothing.
    if (!p.loaded) void refreshPanel($)
    return renderPanel($, e, p)
  } catch {
    const { Text } = $.ui.resolve(e)
    return (<Text color="red">remind: the panel could not be drawn</Text>) as unknown as RenderElement
  }
}

// /remind: the command's text, the pane when asked for it, the list text where nothing draws a pane.
// The host already shows every command result as "remind: <text>", so a leading "remind: " from runCommand is dropped here:
// one prefix on screen, not two.
const hostText = (t: string): string => (t.startsWith('remind: ') ? t.slice(8) : t)
export async function onCommand($: EngineInterface, e: { args: string; origin?: { kind: string } }, _next?: unknown): Promise<{ text: string }> {
  const r = await runCommand($, e.args, e.origin)
  await refreshStatus($)
  if (!r.openPanel) {
    await refreshPanelIfOpened($) // any subcommand may have written: an open panel follows
    return { text: hostText(r.text) }
  }
  await refreshPanel($) // first load before the pane is asked for; the first draw loads it too if this misses
  try {
    const opened = await $.ui.open({ id: PANE_ID, title: 'Reminders' })
    if (opened.isPlaced) return { text: 'Reminders panel opened.' }
  } catch {}
  return { text: hostText(r.text) }
}
