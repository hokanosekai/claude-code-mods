// The side panel: a printer card, the AMS cards, a footer. Reads atoms only; never writes while drawing.
// NOTE: the JSX factory is `h`: never name a variable `h` in this file.
import type { EngineInterface, RenderElement } from 'claude-code'

import type { Ams, HelperStatus, PrinterState, PrintTask, SliceJob, Slot, WatchState } from '../types'
import { runAction } from './actions'
import type { ActionSpec } from './actions'
import { notReady } from './command'
import { PRINTER_ID, shownConnection } from './model'
import { ago, connLabel, duration, hexColor, humidityText, jobLabel, remainText, tempsLine } from './render'
import { duration as secDuration } from './report'
import { meaningOf } from './hms'
import { clean } from './sanitize'
import { STALE_TICK_MS, snapshot } from './state'

export const PANE_ID = 'bambu'

// Theme keys, so the cards follow the person's theme.
const C = { run: 'suggestion', pause: 'warning', error: 'error', done: 'success', idle: 'subtle' } as const

function jobColor(p: PrinterState): string {
  if (p.errors.length > 0 || p.job.state === 'FAILED') return C.error
  if (p.job.state === 'PAUSE') return C.pause
  if (p.job.state === 'FINISH') return C.done
  if (p.job.state === 'RUNNING' || p.job.state === 'PREPARE') return C.run
  return C.idle
}

const hhmm = (ms: number) => {
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

export function renderPanel(
  $: EngineInterface, e: any, p: PrinterState | null, helper: HelperStatus, now: number, jobs: Record<string, SliceJob> = {},
  sent: Record<string, PrintTask> = {}, watch: WatchState | null = null,
): RenderElement {
  const els: any = $.ui.resolve(e)
  const { Box, Text } = els
  const Button = els.Button
  const width = Math.max(1, (e.props?.bodyColumns ?? 46) - 4)

  // The slicing card shows the newest job only. It is built before the early return: it needs no printer.
  const job = Object.values(jobs).at(-1)
  const sliceCard = !job ? null : (() => {
    const color = job.state === 'failed' ? C.error : job.state === 'done' ? C.done : C.run
    const plate = job.result?.plates[0]
    const barWidth = Math.max(8, Math.min(24, width - 8))
    const filled = Math.round((job.percent / 100) * barWidth)
    const title = job.state === 'running' ? clean(job.message, 40) || 'en cours' : job.state === 'done' ? 'terminée' : 'échec'
    return (
      <Box key="slice" flexDirection="column" borderStyle="round" borderColor={color} paddingX={1}>
        <Text bold color={color} wrap="truncate">{`DÉCOUPE · ${title}`}</Text>
        {job.state === 'running' ? <Text wrap="truncate">{`${'█'.repeat(filled)}${'░'.repeat(barWidth - filled)} ${job.percent}%`}</Text> : null}
        {job.state === 'done' && plate
          ? <Text wrap="truncate">{`${secDuration(plate.timeSec)} · ${plate.grams.map(g => `${g.toFixed(1)} g`).join(' + ') || '--'}`}</Text>
          : null}
        {job.state === 'done' && job.result ? <Text dimColor wrap="truncate">{job.result.sliceId}</Text> : null}
        {job.state === 'failed' ? <Text color="error" wrap="truncate">{clean(job.error?.message ?? job.error?.code ?? 'erreur', 60)}</Text> : null}
      </Box>
    )
  })()

  if (!p) {
    return (
      <Box flexDirection="column">
        <Box justifyContent="center"><Text bold>BAMBU</Text></Box>
        <Text color={helper.phase === 'failed' || helper.phase === 'incompatible' ? 'error' : undefined} wrap="wrap">{notReady(helper)}</Text>
        {sliceCard}
      </Box>
    ) as unknown as RenderElement
  }

  const conn = shownConnection(p, now)
  const dim = conn !== 'online'
  const j = p.job
  const color = dim ? C.idle : jobColor(p)
  const active = j.state === 'RUNNING' && !dim
  const hasRail = 'Client' in els

  // The newest print sent: upload progress, then the start. Shown until the printer has started it.
  const task = Object.values(sent).at(-1)
  const started = j.state === 'RUNNING' || j.state === 'PREPARE'
  const sendCard = !task || (task.phase === 'sent' && started) ? null : (() => {
    const color = task.phase === 'failed' ? C.error : C.run
    const barWidth = Math.max(8, Math.min(24, width - 8))
    const filled = Math.round((task.percent / 100) * barWidth)
    const title = { uploading: 'téléversement', sending: 'envoi de la commande', sent: 'envoyé, en attente du démarrage', failed: 'échec' }[task.phase]
    return (
      <Box key="send" flexDirection="column" borderStyle="round" borderColor={color} paddingX={1}>
        <Text bold color={color} wrap="truncate">{`ENVOI · ${title}`}</Text>
        {task.phase === 'uploading' ? <Text wrap="truncate">{`${'█'.repeat(filled)}${'░'.repeat(barWidth - filled)} ${task.percent}%`}</Text> : null}
        {task.phase === 'failed' ? <Text color="error" wrap="truncate">{clean(task.error?.message ?? task.error?.code ?? 'erreur', 70)}</Text> : null}
      </Box>
    )
  })()

  // Buttons: pause, resume and stop all ask first (runAction, source button), until no other plugin is known to press them.
  const press = (spec: ActionSpec) => async () => {
    const r = await runAction($, spec, 'button')
    try { $.ui.toast(clean(r.result, 200)) } catch {}
  }
  const live = !dim
  const buttons = !Button || !live ? null : (
    <Box key="actions" flexDirection="row" gap={1}>
      {j.state === 'RUNNING' ? <Button key="pause" onPress={press({ kind: 'pause' })}>pause</Button> : null}
      {j.state === 'PAUSE' ? <Button key="resume" onPress={press({ kind: 'resume' })}>reprise</Button> : null}
      {j.state === 'RUNNING' || j.state === 'PAUSE' || j.state === 'PREPARE' ? <Button key="stop" onPress={press({ kind: 'stop' })}>stop</Button> : null}
    </Box>
  )
  const last = watch?.recent.at(-1)

  const slotRow = (s: Slot, label: string, isActive: boolean) => (
    <Box key={`slot-${s.global}`} flexDirection="row" gap={1}>
      <Text>{isActive ? '▶' : ' '}</Text>
      <Text dimColor wrap="truncate">{label.padStart(3)}</Text>
      <Text color={s.empty ? undefined : (hexColor(s.color) ?? undefined)}>{s.empty ? ' ' : '■'}</Text>
      <Box flexGrow={1} flexShrink={1}>
        <Text wrap="truncate" dimColor={s.empty}>{s.empty ? 'vide' : [...new Set([clean(s.brand ?? s.type, 40), clean(s.type, 10)])].filter(Boolean).join(' · ')}</Text>
      </Box>
      <Text>{remainText(s)}</Text>
    </Box>
  )

  const amsCard = (a: Ams) => (
    <Box key={`ams-${a.id}`} flexDirection="column" borderStyle="round" borderColor={dim ? C.idle : C.run} paddingX={1}>
      <Box justifyContent="space-between">
        <Text bold wrap="truncate" color={dim ? undefined : C.run}>{`AMS ${a.id + 1} · ${a.slots.length} slots`}</Text>
        <Text dimColor wrap="truncate">{[humidityText(a), a.temp !== null ? `${Math.round(a.temp)}°` : ''].filter(Boolean).join(' · ')}</Text>
      </Box>
      {a.slots.map(s => slotRow(s, String(s.local + 1), p.activeSlot.kind === 'ams' && p.activeSlot.global === s.global))}
      {p.external && a === p.ams[p.ams.length - 1] ? slotRow(p.external, 'ext', p.activeSlot.kind === 'external') : null}
    </Box>
  )

  const fileLine = [clean(j.file, 60), j.plate !== null ? `plate ${j.plate}` : '', j.layer !== null && j.totalLayers ? `c${j.layer}/${j.totalLayers}` : '']
    .filter(Boolean)
    .join(' · ')

  const footer =
    conn === 'offline' || conn === 'stale' || conn === 'reconnecting'
      ? <Text color="warning" wrap="truncate">{`${connLabel(conn)}${p.lastMessageAt !== null ? ` depuis ${ago(now - p.lastMessageAt)}` : ''}`}</Text>
      : conn === 'auth_failed'
        ? <Text color="error" wrap="truncate">code d’accès refusé : /plugin configure bambu</Text>
        : conn === 'bad_serial'
          ? <Text color="error" wrap="truncate">numéro de série incorrect : /plugin configure bambu</Text>
          : <Text dimColor wrap="truncate">{`✓ màj ${hhmm(now)}${p.lastMessageAt !== null ? ` · il y a ${ago(now - p.lastMessageAt)}` : ''}`}</Text>

  return (
    <Box flexDirection="column">
      <Box justifyContent="center">
        <Text bold wrap="truncate">{`BAMBU · ${p.model} · ${connLabel(conn)}`}</Text>
      </Box>
      <Box flexDirection="column" borderStyle="round" borderColor={color} paddingX={1}>
        <Box justifyContent="space-between">
          <Text bold color={dim ? undefined : color} wrap="truncate">{`${jobLabel(j.state).toUpperCase()}${j.percent !== null && j.state !== 'IDLE' ? ` · ${j.percent}%` : ''}`}</Text>
          <Text dimColor={dim}>{j.remainingMin ? `${duration(j.remainingMin)} rest.` : ''}</Text>
        </Box>
        {fileLine ? <Text dimColor wrap="truncate">{fileLine}</Text> : null}
        {hasRail
          ? <els.Client key="rail" module="./rail.tsx" width={width} height={1} props={{ active, width, color, dim: C.idle, marks: [], isMerge: false, mono: true }} />
          : <Text dimColor>{'─'.repeat(width)}</Text>}
        <Text dimColor={dim} wrap="truncate">{tempsLine(p)}</Text>
        {p.errors.length > 0 ? <Text color="error" wrap="truncate">{`erreurs : ${p.errors.map(x => clean(x.code, 20)).join(', ')}${p.errors[0] && (p.errors[0].label ?? meaningOf(p.errors[0].code)) ? ` · ${clean(p.errors[0].label ?? meaningOf(p.errors[0].code), 200)}` : ''}`}</Text> : null}
        {p.commands === 'refused_by_firmware' ? <Text color="warning" wrap="truncate">commandes refusées, mode développeur ?</Text> : null}
      </Box>
      {p.ams.map(amsCard)}
      {p.ams.length === 0 && p.external ? (
        <Box flexDirection="column" borderStyle="round" borderColor={dim ? C.idle : C.run} paddingX={1}>
          {slotRow(p.external, 'ext', p.activeSlot.kind === 'external')}
        </Box>
      ) : null}
      {sendCard}
      {buttons}
      {sliceCard}
      {last ? <Text dimColor wrap="truncate">{`dernier événement : ${last.kind} ${hhmm(last.at)}`}</Text> : null}
      {footer}
    </Box>
  ) as unknown as RenderElement
}

export async function onPaneRender($: EngineInterface, e: any, next: (e: any) => Promise<unknown>): Promise<RenderElement> {
  if (e.requestId !== PANE_ID) return (await next(e)) as RenderElement
  try {
    const { printers: all, helper: hs, tick, slices: jobs, prints: sent, watch } = await snapshot($)
    const real = await $.clock.now()
    const now = tick > 0 && real - tick <= STALE_TICK_MS ? tick : real
    return renderPanel($, e, all[PRINTER_ID] ?? null, hs, now, jobs, sent, watch)
  } catch (err) {
    const { Text } = $.ui.resolve(e)
    return (<Text color="error">bambu : le panneau n’a pas pu être dessiné</Text>) as unknown as RenderElement
  }
}
