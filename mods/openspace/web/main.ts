// Page glue: state from the daemon, the render loop, labels, selection and the HUD.
import { Pseudos } from '../shared/pseudo'
import type { Patch, SessionView } from '../shared/wire'
import { fitScale } from './iso'
import { CANVAS_H, CANVAS_W, DOOR_POS, seatSpots, type GridPt } from './layout'
import { renderPanel } from './panel'
import { Scene } from './scene'
import { placeBubbles, type Rect } from './place'
import { drawFrame, drawRoom, Painter, type Hit } from './sprites'
import { clip } from './text'

const sessions = new Map<number, SessionView>()
const pseudos = new Pseudos()
let names = new Map<number, string>()
// ?coffee=<seconds>, 1 to 600, shortens the 10 minute coffee delay so the machine can be checked by eye. Page only: the daemon never sees it.
const coffeeSec = Number(new URLSearchParams(location.search).get('coffee'))
const scene = new Scene(coffeeSec >= 1 && coffeeSec <= 600 ? { coffeeMs: coffeeSec * 1000 } : {})
let selected: number | null = null
let scale = 3
let hits: Hit[] = []

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const stage = $<HTMLDivElement>('stage')
const wrap = $<HTMLDivElement>('room-wrap')
const canvas = $<HTMLCanvasElement>('room')
const labels = $<HTMLDivElement>('labels')
const panel = $<HTMLElement>('panel')
canvas.width = CANVAS_W
canvas.height = CANVAS_H
const ctx = canvas.getContext('2d')!
const painter = new Painter(CANVAS_W, CANVAS_H)
drawRoom(painter)
const background = painter.data.slice()

function resize(): void {
  scale = fitScale(stage.clientWidth, stage.clientHeight, CANVAS_W, CANVAS_H)
  wrap.style.width = `${CANVAS_W * scale}px`
  wrap.style.height = `${CANVAS_H * scale}px`
}
addEventListener('resize', resize)
resize()

const nameOf = (pid: number): string => names.get(pid) ?? sessions.get(pid)?.displayName ?? ''
const rename = (): void => {
  names = pseudos.assign(sessions.values())
}

function posOf(pid: number): GridPt {
  const a = scene.actors.get(pid)
  if (a) return a.pos
  const s = sessions.get(pid)
  return s && s.seat !== null ? seatSpots(s.seat).stand : DOOR_POS
}

function select(pid: number | null): void {
  const same = pid !== null && pid === selected
  const top = panel.scrollTop
  selected = pid
  renderPanel(panel, pid === null ? null : sessions.get(pid) ?? null, pid === null ? '' : nameOf(pid), () => select(null))
  if (same) panel.scrollTop = top
}

type Link = 'up' | 'down' | 'retrying' | 'unpaired'
function hud(link: Link): void {
  const all = [...sessions.values()]
  $('c-sessions').textContent = `${all.length} session${all.length === 1 ? '' : 's'}`
  const agents = all.reduce((n, s) => n + s.agents.length, 0)
  $('c-agents').textContent = `${agents} subagent${agents === 1 ? '' : 's'}`
  const perms = all.filter((s) => s.status === 'waiting_perm').length
  const pe = $('c-perms')
  pe.hidden = perms === 0
  pe.textContent = `${perms} waiting for permission`
  const corridor = all.filter((s) => s.seat === null).map((s) => nameOf(s.pid))
  const ce = $('corridor')
  ce.hidden = corridor.length === 0
  ce.textContent = `corridor: ${corridor.join(', ')}`
  $('daemon').classList.toggle('down', link !== 'up')
  $('daemon-text').textContent =
    link === 'up' ? `daemon ${location.host}` : link === 'unpaired' ? 'not paired: run "openspaced pair"' : link === 'retrying' ? 'daemon unreachable, retrying' : 'connecting'
}

function apply(p: Patch): void {
  if (p.kind === 'session') sessions.set(p.session.pid, p.session)
  else if (p.kind === 'removed') {
    sessions.delete(p.pid)
    if (selected === p.pid) select(null)
  } else scene.addFlight(posOf(p.flight.from), p.flight.to === null ? DOOR_POS : posOf(p.flight.to), performance.now())
  rename()
  scene.sync(sessions.values())
  if (selected !== null) select(selected)
}

let loading = false
let buffered: Patch[] = []
let unpaired = false

// Snapshot first, then the patches that arrived while it was loading.
async function load(): Promise<boolean> {
  loading = true
  buffered = []
  try {
    const r = await fetch('/state')
    unpaired = r.status === 401
    if (!r.ok) return false
    const j = (await r.json()) as { sessions: SessionView[] }
    sessions.clear()
    for (const s of j.sessions) sessions.set(s.pid, s)
    rename()
    scene.sync(sessions.values(), scene.actors.size === 0)
    if (selected !== null && !sessions.has(selected)) select(null)
    for (const p of buffered) apply(p)
    return true
  } catch {
    return false
  } finally {
    loading = false
    buffered = []
  }
}

let delay = 1000
let retryTimer: ReturnType<typeof setTimeout> | null = null
function connect(): void {
  const es = new EventSource('/events')
  es.addEventListener('open', () => {
    delay = 1000
    void load().then((ok) => hud(ok ? 'up' : unpaired ? 'unpaired' : 'down'))
  })
  es.addEventListener('patch', (ev) => {
    let p: Patch
    try {
      p = JSON.parse((ev as MessageEvent).data) as Patch
    } catch {
      return
    }
    if (loading) buffered.push(p)
    else {
      apply(p)
      hud('up')
    }
  })
  es.addEventListener('error', () => {
    if (es.readyState !== EventSource.CLOSED) {
      hud('retrying')
      return
    }
    es.close()
    if (retryTimer !== null) return
    hud(unpaired ? 'unpaired' : 'retrying')
    retryTimer = setTimeout(() => {
      retryTimer = null
      connect()
    }, delay)
    delay = Math.min(delay * 2, 15000)
  })
}

const tags = new Map<string, HTMLSpanElement>()
function renderLabels(): void {
  const live = new Set<string>()
  const tag = (key: string, text: string, cls: string, x: number, y: number): HTMLSpanElement => {
    live.add(key)
    let t = tags.get(key)
    if (!t) {
      t = document.createElement('span')
      tags.set(key, t)
      labels.append(t)
    }
    t.textContent = text
    t.className = cls
    t.style.left = `${x}px`
    t.style.top = `${y}px`
    return t
  }
  const fixed: HTMLSpanElement[] = []
  const bubbles: { el: HTMLSpanElement; top: number }[] = []
  for (const h of hits) {
    fixed.push(tag(h.key, h.name, `tag ${h.kind}${h.kind === 'session' && h.pid === selected ? ' picked' : ''}${h.status === 'stale' ? ' stale' : ''}`, h.label.x * scale, h.label.y * scale))
    if (h.kind === 'agent' && h.task) {
      const top = h.label.y * scale - 26
      bubbles.push({ el: tag(`${h.key}:task`, clip(h.task, 24), 'tag task', (h.box.x + h.box.w / 2) * scale, top), top })
    }
  }
  // Session tags win: a bubble that lands on a tag or an earlier bubble moves up, or is hidden for this frame.
  const box = (e: HTMLElement, cx: boolean): Rect => {
    const w = e.offsetWidth
    const h = e.offsetHeight
    const left = Number.parseFloat(e.style.left)
    return { x: cx ? left - w / 2 : left - w, y: Number.parseFloat(e.style.top) - h, w, h }
  }
  const lifts = placeBubbles(fixed.map((e) => box(e, false)), bubbles.map((b) => box(b.el, true)))
  bubbles.forEach((b, i) => {
    const lift = lifts[i]
    b.el.style.visibility = lift === null ? 'hidden' : ''
    if (lift) b.el.style.top = `${b.top - lift}px`
  })
  for (const [k, t] of tags) if (!live.has(k)) { t.remove(); tags.delete(k) }
}

canvas.addEventListener('click', (ev) => {
  const x = ev.offsetX / scale
  const y = ev.offsetY / scale
  const hit = [...hits].reverse().find((h) => x >= h.box.x && x < h.box.x + h.box.w && y >= h.box.y && y < h.box.y + h.box.h)
  select(hit ? hit.pid : null)
})
addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && selected !== null) select(null)
})

let last = performance.now()
setInterval(() => {
  const now = performance.now()
  scene.tick(sessions, Date.now(), now)
  scene.step(now - last)
  scene.prune(now)
  last = now
  painter.data.set(background)
  hits = drawFrame(painter, scene, sessions, now, names)
  ctx.putImageData(new ImageData(painter.data, CANVAS_W, CANVAS_H), 0, 0)
  renderLabels()
}, 100)

hud('down')
connect()
