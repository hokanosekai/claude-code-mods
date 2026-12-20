// Page glue: state from the daemon, the render loop, labels, selection and the HUD.
import { Pseudos } from '../shared/pseudo'
import type { FloorInfo, Patch, SessionView, Weather } from '../shared/wire'
import { renderBuilding } from './building'
import { FLOOR_KEY, FloorMemory, flightFloors, repoChoice, repoOfFloor, resolveView, slabsOf, SLIDE_MS, slideFrames, stepFloor, viewKey } from './floors'
import { minutesOf, parseTimeParam } from './clock'
import { lightAt, lightKey, phaseNow, type Phase } from './daycycle'
import { Effects } from './effects'
import { drawIcon, iconFor } from './icons'
import { labelVisible, pickHit } from './labels'
import { fitScale } from './iso'
import { CANVAS_H, CANVAS_W, DOOR_POS, seatSpots, type GridPt } from './layout'
import { PANEL_KEY, clampPanel, endSave, onHeadEl, resetPos, startPos, type Pos } from './drag'
import { renderPanel } from './panel'
import { Scene } from './scene'
import { placeBubbles, type Rect } from './place'
import { drawFrame, drawRoom, Painter, type Hit } from './sprites'
import { drawSky } from './sky'
import { clip } from './text'
import { chipOf, drawRain, Lightning, usageParam, weatherOf, type WeatherKind } from './weather'

const sessions = new Map<number, SessionView>()
const pseudos = new Pseudos()
let names = new Map<number, string>()
// ?coffee=<seconds>, 1 to 600, replaces the 10 minute coffee delay and scales the jitter, the 3 minute break and the 45 minute period by the same ratio, so a whole cycle can be checked by eye. Page only: the daemon never sees it.
const coffeeSec = Number(new URLSearchParams(location.search).get('coffee'))
const scene = new Scene(coffeeSec >= 1 && coffeeSec <= 600 ? { coffeeMs: coffeeSec * 1000 } : {})
let selected: number | null = null
let scale = 3
let hits: Hit[] = []
const effects = new Effects()
let floors: FloorInfo[] = [{ n: 0, repo: null, count: 0 }]
let viewRepo: string | null = null // the floor on screen, by its repo (null is the shared floor): the number below follows it
let viewFloor = 0
let firstLoad = true
const lastFloor = new FloorMemory() // last known floor per pid, kept after `removed` so its last plane keeps it
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
const store = {
  get: (k: string): string | null => { try { return localStorage.getItem(k) } catch { return null } },
  set: (k: string, v: string): void => { try { localStorage.setItem(k, v) } catch { /* storage may be off */ } },
  del: (k: string): void => { try { localStorage.removeItem(k) } catch { /* storage may be off */ } },
}
let hover: { key: string; kind: 'session' | 'agent'; pid: number } | null = null
let alt = false
let phase: Phase | null = null
const phaseChip = document.getElementById('c-phase') as HTMLElement
const phaseIcon = (document.getElementById('phase-icon') as HTMLCanvasElement).getContext('2d') as CanvasRenderingContext2D
const PHASE_NAME: Record<Phase, string> = { night: 'night', dawn: 'dawn', day: 'day', dusk: 'dusk' }

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const stage = $<HTMLDivElement>('stage')
const wrap = $<HTMLDivElement>('room-wrap')
const canvas = $<HTMLCanvasElement>('room')
const labels = $<HTMLDivElement>('labels')
const panel = $<HTMLElement>('panel')
const building = $<HTMLElement>('building')
canvas.width = CANVAS_W
canvas.height = CANVAS_H
const ctx = canvas.getContext('2d')!
const painter = new Painter(CANVAS_W, CANVAS_H)
const background = new Uint8ClampedArray(painter.data.length)
const skyCanvas = $<HTMLCanvasElement>('sky')
const skyCtx = skyCanvas.getContext('2d')!
let skyPainter = new Painter(1, 1)
const rainCanvas = $<HTMLCanvasElement>('rain')
const rainCtx = rainCanvas.getContext('2d')!
const chipEl = $<HTMLElement>('c-weather')
const chipText = $<HTMLElement>('weather-text')
const lightning = new Lightning()
// ?usage=<0..100> forces the percentage of the five hour window (page only, like ?time=): the daemon never sees it.
const forcedUsage = usageParam(location.search)
let weather: Weather | null = null
let skyKind: WeatherKind = 'clear'
let rainOn = false
const currentWeather = (): Weather | null => (forcedUsage !== null ? { kind: 'five_hour', pct: forcedUsage } : weather)
const kindNow = (): WeatherKind => {
  const w = currentWeather()
  return w ? weatherOf(w.pct) : 'clear'
}

// ?time=HH:MM fixes the hour of the page (sky, tint, clock). Page only: the daemon never sees it.
const fixedMinutes = parseTimeParam(new URLSearchParams(location.search).get('time'))
const minutesNow = (): number => fixedMinutes ?? minutesOf(new Date())
let light = lightAt(minutesNow())
let lightK = lightKey(minutesNow())
let lastMinute = minutesNow()

// The sky behind the room is as big as the page, in the room's own pixels, and is drawn only when the light changes or the page is resized.
function paintSky(): void {
  const w = Math.ceil(innerWidth / scale), h = Math.ceil(innerHeight / scale)
  if (skyPainter.w !== w || skyPainter.h !== h) {
    skyPainter = new Painter(w, h)
    skyCanvas.width = w
    skyCanvas.height = h
    skyCanvas.style.width = `${w * scale}px`
    skyCanvas.style.height = `${h * scale}px`
    rainCanvas.width = w
    rainCanvas.height = h
    rainCanvas.style.width = `${w * scale}px`
    rainCanvas.style.height = `${h * scale}px`
  }
  drawSky(skyPainter, light, skyKind)
  skyCtx.putImageData(new ImageData(skyPainter.data, w, h), 0, 0)
}
// The room's windows and clock are baked into `background`: redone when the light changes and at each minute, never per frame.
function bakeRoom(): void {
  painter.data.fill(0)
  drawRoom(painter, light)
  background.set(painter.data)
}
bakeRoom()

function resize(): void {
  scale = fitScale(stage.clientWidth, stage.clientHeight, CANVAS_W, CANVAS_H)
  wrap.style.width = `${CANVAS_W * scale}px`
  wrap.style.height = `${CANVAS_H * scale}px`
  paintSky()
}
addEventListener('resize', resize)
resize()

function tickLight(): void {
  const m = minutesNow()
  if (m === lastMinute) return
  lastMinute = m
  const k = lightKey(m)
  light = lightAt(m)
  bakeRoom()
  if (k !== lightK) {
    lightK = k
    paintSky()
  }
}

const nameOf = (pid: number): string => names.get(pid) ?? sessions.get(pid)?.displayName ?? ''
const rename = (): void => {
  names = pseudos.assign(sessions.values())
}

function showFloor(n: number, slide = true): void {
  if (n === viewFloor || !floors.some((f) => f.n === n)) return
  const dir = n > viewFloor ? 1 : -1
  viewFloor = n
  viewRepo = repoOfFloor(n, floors)
  store.set(FLOOR_KEY, viewKey(viewRepo))
  scene.setView(n)
  if (slide && !reduced) wrap.animate(slideFrames(dir), { duration: SLIDE_MS, easing: 'ease-out' })
}

// floors or weather changed: the page falls back to the shared floor when the one it shows is gone
function setMeta(f: FloorInfo[], w: Weather | null): void {
  floors = f
  weather = w
  const v = resolveView(viewRepo, floors)
  viewRepo = v.repo
  if (v.n === viewFloor) return
  const renumbered = v.repo !== null // the same repo under another number: no slide, nobody snaps
  viewFloor = v.n
  scene.setView(v.n, !renumbered)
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
  const wasHidden = panel.hidden
  selected = pid
  renderPanel(panel, pid === null ? null : sessions.get(pid) ?? null, pid === null ? '' : nameOf(pid), () => select(null))
  if (panel.hidden) stopDrag()
  else if (wasHidden) placePanel()
  if (same) panel.scrollTop = top
}

// The panel is a window: it opens top left under the brand and the weather chip, is moved by its title bar, and remembers where it was.
const brandEl = document.querySelector('.brand') as HTMLElement
const panelSize = () => ({ w: panel.offsetWidth, head: (panel.querySelector('.panel-head') as HTMLElement | null)?.offsetHeight ?? 44 })
const panelView = () => ({ w: innerWidth, h: innerHeight })
function defaultPanelPos(): Pos {
  const b = brandEl.getBoundingClientRect()
  const c = chipEl.hidden ? b : chipEl.getBoundingClientRect()
  return { x: 16, y: Math.round(Math.max(b.bottom, c.bottom) + 8) }
}
function movePanel(p: Pos): void {
  panel.style.left = `${p.x}px`
  panel.style.top = `${p.y}px`
}
function placePanel(): void {
  if (panel.hidden) return
  movePanel(startPos(store.get(PANEL_KEY), defaultPanelPos(), panelSize(), panelView()))
}
// pointer capture retargets click and dblclick to the panel, so the hit is read from the pointer position
const onHead = (ev: MouseEvent): boolean => onHeadEl(document.elementFromPoint(ev.clientX, ev.clientY))
let drag: { id: number; dx: number; dy: number; x0: number; y0: number } | null = null
const stopDrag = (): void => {
  drag = null
  panel.classList.remove('dragging')
}
panel.addEventListener('pointerdown', (ev) => {
  if (ev.button !== 0 || !onHead(ev)) return
  drag = { id: ev.pointerId, dx: ev.clientX - panel.offsetLeft, dy: ev.clientY - panel.offsetTop, x0: panel.offsetLeft, y0: panel.offsetTop }
  panel.setPointerCapture(ev.pointerId)
  panel.classList.add('dragging')
})
panel.addEventListener('pointermove', (ev) => {
  if (!drag || ev.pointerId !== drag.id) return
  movePanel(clampPanel({ x: ev.clientX - drag.dx, y: ev.clientY - drag.dy }, panelSize(), panelView()))
})
const endDrag = (ev: PointerEvent): void => {
  if (!drag || ev.pointerId !== drag.id) return
  const save = endSave({ x: drag.x0, y: drag.y0 }, { x: panel.offsetLeft, y: panel.offsetTop })
  stopDrag()
  if (save !== null) store.set(PANEL_KEY, save)
}
panel.addEventListener('pointerup', endDrag)
panel.addEventListener('pointercancel', endDrag)
panel.addEventListener('lostpointercapture', endDrag)
panel.addEventListener('dblclick', (ev) => {
  if (!onHead(ev)) return
  movePanel(resetPos(() => store.del(PANEL_KEY), defaultPanelPos(), panelSize(), panelView()))
})
// a smaller window pulls the panel back on screen, without forgetting where the user put it
addEventListener('resize', () => {
  if (!panel.hidden) movePanel(clampPanel({ x: panel.offsetLeft, y: panel.offsetTop }, panelSize(), panelView()))
})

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
  const corridor = all.filter((s) => s.seat === null && s.floor === viewFloor).map((s) => nameOf(s.pid))
  const ce = $('corridor')
  ce.hidden = corridor.length === 0
  ce.textContent = `corridor: ${corridor.join(', ')}`
  $('daemon').classList.toggle('down', link !== 'up')
  $('daemon-text').textContent =
    link === 'up' ? `daemon ${location.host}` : link === 'unpaired' ? 'not paired: run "openspaced pair"' : link === 'retrying' ? 'daemon unreachable, retrying' : 'connecting'
}

function apply(p: Patch): void {
  if (p.kind === 'session') {
    effects.observe(sessions.get(p.session.pid), p.session, performance.now())
    sessions.set(p.session.pid, p.session)
    lastFloor.remember(p.session)
  } else if (p.kind === 'removed') {
    sessions.delete(p.pid)
    effects.forget(p.pid)
    if (selected === p.pid) select(null)
  } else if (p.kind === 'meta') setMeta(p.floors, p.weather)
  else {
    const [ff, tf] = flightFloors(p.flight.from, p.flight.to, (pid) => lastFloor.get(pid))
    scene.addFlight(posOf(p.flight.from), p.flight.to === null ? DOOR_POS : posOf(p.flight.to), performance.now(), ff, tf)
  }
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
    const j = (await r.json()) as { sessions: SessionView[]; floors?: FloorInfo[]; weather?: Weather | null }
    sessions.clear()
    for (const s of j.sessions) sessions.set(s.pid, s)
    lastFloor.rebuild(j.sessions)
    if (Array.isArray(j.floors) && j.floors.length > 0) floors = j.floors
    weather = j.weather ?? null
    const want = firstLoad ? repoChoice(store.get(FLOOR_KEY), floors) : viewRepo
    firstLoad = false
    const v = resolveView(want, floors)
    const kept = v.repo !== null && v.repo === viewRepo // the same repo, maybe renumbered while the page was away: its walkers keep walking
    viewRepo = v.repo
    viewFloor = v.n
    scene.setView(viewFloor, !kept)
    effects.prune(performance.now(), new Set(sessions.keys())) // nothing held for a session that left while the page was away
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
    if (!labelVisible({ key: h.key, kind: h.kind, pid: h.pid, status: h.status }, { selected, hover, alt })) continue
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
  const hit = pickHit(hits, ev.offsetX / scale, ev.offsetY / scale)
  select(hit ? hit.pid : null)
})
canvas.addEventListener('mousemove', (ev) => {
  const h = pickHit(hits, ev.offsetX / scale, ev.offsetY / scale)
  hover = h ? { key: h.key, kind: h.kind, pid: h.pid } : null
})
canvas.addEventListener('mouseleave', () => { hover = null })
addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && selected !== null) select(null)
  if (ev.key === 'Alt') alt = true
  if ((ev.key === 'PageUp' || ev.key === 'PageDown') && !ev.ctrlKey && !ev.altKey && !ev.metaKey && !ev.shiftKey) {
    ev.preventDefault()
    showFloor(stepFloor(viewFloor, floors, ev.key === 'PageUp' ? 1 : -1))
  }
})
addEventListener('keyup', (ev) => { if (ev.key === 'Alt') alt = false })
addEventListener('blur', () => { alt = false })

function tickPhase(): void {
  const ph = phaseNow(minutesNow())
  if (ph === phase) return
  phase = ph
  drawIcon(phaseIcon, iconFor(ph))
  phaseChip.title = PHASE_NAME[ph]
  ;(document.getElementById('phase-text') as HTMLElement).textContent = PHASE_NAME[ph]
  phaseChip.hidden = false
}

// The sky follows the weather kind (redrawn when it changes), the chip shows the deciding window, the rain and the lightning run every frame.
function tickWeather(now: number): void {
  const k = kindNow()
  if (k !== skyKind) {
    skyKind = k
    paintSky()
  }
  const w = currentWeather()
  chipEl.hidden = w === null
  if (w) {
    const c = chipOf(w, Date.now())
    if (chipText.textContent !== c.text) chipText.textContent = c.text
    chipEl.className = `chip weather${c.tone === 'grey' ? '' : ` ${c.tone}`}`
  }
  const flash = lightning.tick(now, k === 'storm', reduced)
  if (k === 'rain' || k === 'storm' || rainOn) {
    drawRain(rainCtx, rainCanvas.width, rainCanvas.height, k, now, reduced, flash, light.night)
    rainOn = k === 'rain' || k === 'storm'
  }
}

let last = performance.now()
setInterval(() => {
  const now = performance.now()
  scene.tick(sessions, Date.now(), now)
  scene.step(now - last)
  scene.prune(now)
  effects.prune(now)
  last = now
  tickLight()
  tickPhase()
  tickWeather(now)
  painter.data.set(background)
  hits = drawFrame(painter, scene, sessions, now, names, { light, effects, selected, floor: viewFloor })
  ctx.putImageData(new ImageData(painter.data, CANVAS_W, CANVAS_H), 0, 0)
  building.hidden = floors.length < 2
  renderBuilding(building, slabsOf(floors, sessions.values(), viewFloor, Date.now()), (n) => showFloor(n))
  renderLabels()
}, 100)

hud('down')
connect()
