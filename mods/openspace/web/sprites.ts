// All pixel art, drawn by code into an RGBA buffer: room, furniture, avatars, bubbles, planes. Original sprites.
import { fnv1a } from '../shared/hash'
import type { AgentView, SessionView, Status } from '../shared/wire'
import { blinking, dots, gaitOf, idleAct, keyLit, lean, pageFrame, phaseOf, phaseOfKey, poseOf, scroll, sipping, steam, typingHand, waveHand, type Pose } from './anim'
import { avatarRows, miniRows } from './art'
import { handAngles } from './clock'
import { DAY_LIGHT, lit, mixHex, moonT, sunT, type Light } from './daycycle'
import { at, type P } from './proj'
import { islandOf } from '../shared/wire'
import { deskItem, deskItems, screen, screenMode, type DeskItem, type ScreenMode } from './desk'
import { drawEffect, type Effects } from './effects'
import { glow, tint } from './light'
import { CANVAS_H, CANVAS_W, DESKS, ISLAND_RECTS, ORIGIN, RD, RW, rugColor, rugRepos, seatSpots, tablesOn, TABLES, WALL, type GridPt } from './layout'
import { meetingSpot, MEETING_SEATS, SPOTS } from './spots'
import { facingOf } from './facing'
import { lookOf, type Look } from './look'
import { FLIGHT_MS, type Actor, type Scene } from './scene'
import { applyMask, avatarShadow, buildMask, type Mask } from './shadows'

export const INK = '#1c1a24'
const C = {
  floorA: '#e2bf8f', floorB: '#d6b07d', floorLine: '#bf9563', slabL: '#9c6d43', slabR: '#7d5333',
  wallL: '#4fa39a', wallR: '#67b8ae', wallLd: '#3d8880', wallRd: '#529f96', trim: '#f1e7cf', trimd: '#cfc2a4',
  base: '#2f6660', glass: '#a9e2f5', glassHi: '#e3f7ff', frame: '#f1e7cf', door: '#7a4a2a', doorD: '#5c361d', knob: '#f2c14e',
  deskTop: '#f3ede0', deskL: '#cdbf9f', deskR: '#ad9f80', leg: '#5a5148', mon: '#2c2f3b', monL: '#3b3f4e', monR: '#232631',
}

export { at }
const HEX = new Map<string, [number, number, number]>()
const hex = (h: string): [number, number, number] => {
  let v = HEX.get(h)
  if (!v) { v = [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)]; HEX.set(h, v) }
  return v
}
const shade = (c: string, k: number) => {
  const f = (v: number) => Math.max(0, Math.min(255, Math.round(v * k))).toString(16).padStart(2, '0')
  const [r, g, b] = hex(c)
  return `#${f(r)}${f(g)}${f(b)}`
}

export class Painter {
  data: Uint8ClampedArray
  alpha = 1
  grey = false

  constructor(readonly w: number, readonly h: number) {
    this.data = new Uint8ClampedArray(w * h * 4)
  }

  px(x: number, y: number, c: string): void {
    x = Math.round(x)
    y = Math.round(y)
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return
    let [r, g, b] = hex(c)
    if (this.grey) {
      const l = Math.round(0.3 * r + 0.59 * g + 0.11 * b)
      r = g = b = Math.round(l * 0.75 + 60)
    }
    const i = (y * this.w + x) * 4
    const a = this.alpha
    const d = this.data
    d[i] = d[i] * (1 - a) + r * a
    d[i + 1] = d[i + 1] * (1 - a) + g * a
    d[i + 2] = d[i + 2] * (1 - a) + b * a
    d[i + 3] = Math.max(d[i + 3], Math.round(255 * a))
  }

  // Darkens what is already painted (the shadows): nothing where nothing is painted.
  dim(x: number, y: number, k: number): void {
    x = Math.round(x)
    y = Math.round(y)
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return
    const i = (y * this.w + x) * 4
    const d = this.data
    if (d[i + 3] === 0) return
    d[i] = (d[i] as number) * k
    d[i + 1] = (d[i + 1] as number) * k
    d[i + 2] = (d[i + 2] as number) * k
  }

  rect(x0: number, y0: number, w: number, h: number, c: string): void {
    for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) this.px(x, y, c)
  }

  line(x0: number, y0: number, x1: number, y1: number, c: string): void {
    x0 = Math.round(x0); y0 = Math.round(y0); x1 = Math.round(x1); y1 = Math.round(y1)
    const dx = Math.abs(x1 - x0), sx = x0 < x1 ? 1 : -1, dy = -Math.abs(y1 - y0), sy = y0 < y1 ? 1 : -1
    let err = dx + dy
    for (;;) {
      this.px(x0, y0, c)
      if (x0 === x1 && y0 === y1) break
      const e2 = 2 * err
      if (e2 >= dy) { err += dy; x0 += sx }
      if (e2 <= dx) { err += dx; y0 += sy }
    }
  }

  fillPoly(poly: P[], c: string | ((x: number, y: number) => string)): void {
    const xs = poly.map((p) => p[0]), ys = poly.map((p) => p[1])
    const x0 = Math.floor(Math.min(...xs)), x1 = Math.ceil(Math.max(...xs))
    const y0 = Math.floor(Math.min(...ys)), y1 = Math.ceil(Math.max(...ys))
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        if (inside(x + 0.5, y + 0.5, poly)) this.px(x, y, typeof c === 'string' ? c : c(x, y))
      }
    }
  }

  strokePoly(poly: P[], c: string): void {
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length]
      this.line(a[0], a[1], b[0], b[1], c)
    }
  }

  box(gx: number, gy: number, w: number, d: number, z: number, h: number, top: string, left: string, right: string): void {
    const A = at(gx, gy, z + h), B = at(gx + w, gy, z + h), Cc = at(gx + w, gy + d, z + h), D = at(gx, gy + d, z + h)
    const Cb = at(gx + w, gy + d, z), Db = at(gx, gy + d, z), Bb = at(gx + w, gy, z)
    this.fillPoly([Db, Cb, Cc, D], left)
    this.fillPoly([Cb, Bb, B, Cc], right)
    this.fillPoly([A, B, Cc, D], top)
    this.strokePoly([A, B, Bb, Cb, Db, D], INK)
    this.line(Cc[0], Cc[1], Cb[0], Cb[1], INK)
    this.line(D[0], D[1], Cc[0], Cc[1], INK)
    this.line(Cc[0], Cc[1], B[0], B[1], INK)
  }
}

function inside(px: number, py: number, poly: P[]): boolean {
  let c = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j]
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) c = !c
  }
  return c
}

// ---------- room (static) ----------
const WINDOWS = [[1.4, 3.2], [4.6, 6.4], [7.6, 9.0]] as const
const WIN_Z0 = 16
const WIN_Z1 = 38
// The height on the right wall of the screen pixel (x, y): the wall is the plane gy = 0.
const winZ = (x: number, y: number): number => ORIGIN.y + ((x - ORIGIN.x) / 12) * 6 - y
function inWindow(x: number, y: number): boolean {
  const gx = (x - ORIGIN.x) / 12
  const z = winZ(x, y)
  if (z < WIN_Z0 || z > WIN_Z1) return false
  for (const [a, b] of WINDOWS) if (gx >= a && gx <= b) return true
  return false
}

// What shows in the windows: the sun or the moon on their arc across the wall (hidden between two windows), stars by night, clouds by day.
function windowSky(p: Painter, light: Light): void {
  const dot = (x: number, y: number, c: string) => { if (inWindow(x, y)) p.px(x, y, c) }
  const body = (t: number, c: string, bite: boolean) => {
    const [bx, by] = at(1.4 + t * 7.6, 0, 24 + 9 * Math.sin(Math.PI * t))
    for (let y = -3; y <= 3; y++) for (let x = -3; x <= 3; x++) {
      if (x * x + y * y > 9 + 1) continue
      if (bite && (x - 2) ** 2 + (y + 1) ** 2 <= 6) continue
      dot(Math.round(bx) + x, Math.round(by) + y, c)
    }
  }
  const sun = sunT(light.minutes), moon = moonT(light.minutes)
  if (sun !== null) body(sun, lit('#fff2a0', light.mul), false)
  if (moon !== null) body(moon, lit('#f4f1d0', light.mul), true)
  if (light.night > 0.45) {
    const n = Math.ceil(light.night * 4)
    for (const [a, b] of WINDOWS) {
      for (let i = 0; i < n; i++) {
        const h = fnv1a(`star:${a}:${i}`)
        const [x, y] = at(a + (b - a) * ((h % 100) / 100), 0, WIN_Z0 + 3 + ((h >>> 8) % (WIN_Z1 - WIN_Z0 - 6)))
        dot(Math.round(x), Math.round(y), lit('#ffffff', light.mul))
      }
    }
  }
  if (light.night < 0.6) {
    const c = lit(mixHex('#ffffff', light.bottom, light.night), light.mul)
    for (const u of [2.2, 5.6, 8.4]) {
      const [x, y] = at(u, 0, 32)
      for (const [dx, dy, len] of [[-3, 0, 7], [-2, -1, 4], [-4, 1, 9]] as const) for (let i = 0; i < len; i++) dot(Math.round(x) + dx + i, Math.round(y) + dy, c)
    }
  }
}

export function drawRoom(p: Painter, light: Light = DAY_LIGHT): void {
  const fA = at(0, 0), fB = at(RW, 0), fC = at(RW, RD), fD = at(0, RD)
  p.fillPoly([fD, fC, [fC[0], fC[1] + 6], [fD[0], fD[1] + 6]], C.slabL)
  p.fillPoly([fC, fB, [fB[0], fB[1] + 6], [fC[0], fC[1] + 6]], C.slabR)
  p.fillPoly([fA, fB, fC, fD], (x, y) => {
    const u = (x - ORIGIN.x) / 12, v = (y - ORIGIN.y) / 6
    return (Math.floor((u + v) / 2) + Math.floor((v - u) / 2)) % 2 === 0 ? C.floorA : C.floorB
  })
  for (let g = 1; g < RW; g++) p.line(...at(g, 0), ...at(g, RD), C.floorLine)
  for (let g = 1; g < RD; g++) p.line(...at(0, g), ...at(RW, g), C.floorLine)

  p.fillPoly([at(0, 0), at(0, RD), at(0, RD, WALL), at(0, 0, WALL)], C.wallL)
  p.fillPoly([at(0, 0), at(RW, 0), at(RW, 0, WALL), at(0, 0, WALL)], C.wallR)
  for (let g = 0.5; g < RD; g += 1) p.line(...at(0, g, 4), ...at(0, g, WALL - 4), C.wallLd)
  for (let g = 0.5; g < RW; g += 1) p.line(...at(g, 0, 4), ...at(g, 0, WALL - 4), C.wallRd)
  p.fillPoly([at(0, 0), at(0, RD), at(0, RD, 3), at(0, 0, 3)], C.base)
  p.fillPoly([at(0, 0), at(RW, 0), at(RW, 0, 3), at(0, 0, 3)], C.base)

  const grad = Array.from({ length: WIN_Z1 - WIN_Z0 + 1 }, (_, i) => lit(mixHex(light.top, light.bottom, i / (WIN_Z1 - WIN_Z0)), light.mul))
  for (const [a, b] of WINDOWS) {
    p.fillPoly([at(a, 0, WIN_Z0), at(b, 0, WIN_Z0), at(b, 0, WIN_Z1), at(a, 0, WIN_Z1)], (x, y) => grad[Math.max(0, Math.min(grad.length - 1, Math.round(WIN_Z1 - winZ(x, y))))] as string)
  }
  windowSky(p, light)
  for (const [a, b] of WINDOWS) {
    const w: P[] = [at(a, 0, WIN_Z0), at(b, 0, WIN_Z0), at(b, 0, WIN_Z1), at(a, 0, WIN_Z1)]
    p.line(...at(a + 0.3, 0, 36), ...at(a + 0.9, 0, 24), C.glassHi)
    p.line(...at((a + b) / 2, 0, WIN_Z0), ...at((a + b) / 2, 0, WIN_Z1), C.frame)
    p.line(...at(a, 0, 27), ...at(b, 0, 27), C.frame)
    p.strokePoly(w, C.frame)
    p.line(...at(a, 0, 15), ...at(b, 0, 15), C.trimd)
  }
  const nb: P[] = [at(10.8, 0, 18), at(12.4, 0, 18), at(12.4, 0, 34), at(10.8, 0, 34)]
  p.fillPoly(nb, '#c99a5e')
  p.strokePoly(nb, INK)
  p.fillPoly([at(11.1, 0, 26), at(11.6, 0, 26), at(11.6, 0, 31), at(11.1, 0, 31)], '#fff6a8')
  p.fillPoly([at(11.8, 0, 22), at(12.2, 0, 22), at(12.2, 0, 30), at(11.8, 0, 30)], '#ffb3c7')
  const wb: P[] = [at(0, 5.4, 15), at(0, 8.6, 15), at(0, 8.6, 37), at(0, 5.4, 37)]
  p.fillPoly(wb, '#f7f7f2')
  p.strokePoly(wb, INK)
  p.line(...at(0, 5.5, 14), ...at(0, 8.5, 14), C.trimd)
  for (const [a, b, z, col] of [[5.8, 7.4, 31, '#3d7be0'], [5.8, 6.8, 27, '#e64c3c'], [6.2, 8.0, 23, '#3cb371'], [5.8, 7.0, 19, '#3d7be0']] as const) p.line(...at(0, a, z), ...at(0, b, z), col)

  const door: P[] = [at(0, 9.9), at(0, 11.1), at(0, 11.1, 32), at(0, 9.9, 32)]
  p.fillPoly(door, C.door)
  p.strokePoly(door, INK)
  p.fillPoly([at(0, 10.1, 3), at(0, 10.9, 3), at(0, 10.9, 29), at(0, 10.1, 29)], C.doorD)
  const k = at(0, 10.75, 15)
  p.px(k[0], k[1], C.knob)
  p.px(k[0] + 1, k[1], C.knob)
  p.line(...at(0, 9.9, 33), ...at(0, 11.1, 33), C.trim)

  // the lift, left wall below the door, and the board of the meeting rooms
  const lift: P[] = [at(0, 12.7), at(0, 14.3), at(0, 14.3, 34), at(0, 12.7, 34)]
  p.fillPoly(lift, '#aab2c4')
  p.strokePoly(lift, INK)
  p.fillPoly([at(0, 12.85, 3), at(0, 13.4, 3), at(0, 13.4, 30), at(0, 12.85, 30)], '#7d869a')
  p.fillPoly([at(0, 13.6, 3), at(0, 14.15, 3), at(0, 14.15, 30), at(0, 13.6, 30)], '#7d869a')
  p.line(...at(0, 13.5, 1), ...at(0, 13.5, 33), INK)
  p.fillPoly([at(0, 13.2, 36), at(0, 13.8, 36), at(0, 13.8, 39), at(0, 13.2, 39)], '#ff9a1f')
  const mb: P[] = [at(0, 14.9, 15), at(0, 16.6, 15), at(0, 16.6, 37), at(0, 14.9, 37)]
  p.fillPoly(mb, '#f7f7f2')
  p.strokePoly(mb, INK)
  p.line(...at(0, 14.9, 14), ...at(0, 16.6, 14), C.trimd)
  for (const [a, b, z, col] of [[15.2, 16.0, 31, '#3d7be0'], [15.2, 16.3, 26, '#e64c3c'], [15.4, 16.2, 21, '#3cb371']] as const) p.line(...at(0, a, z), ...at(0, b, z), col)

  const c = at(0, 4.5, 33)
  for (let a = 0; a < 6.28; a += 0.2) p.px(c[0] + Math.cos(a) * 4, c[1] + Math.sin(a) * 4, INK)
  p.fillPoly([[c[0] - 3, c[1] - 2], [c[0] + 3, c[1] - 2], [c[0] + 3, c[1] + 3], [c[0] - 3, c[1] + 3]], '#fffdf3')
  const hands = handAngles(light.minutes)
  p.line(c[0], c[1], c[0] + Math.sin(hands.minute) * 3, c[1] - Math.cos(hands.minute) * 3, INK)
  p.line(c[0], c[1], c[0] + Math.sin(hands.hour) * 2, c[1] - Math.cos(hands.hour) * 2, '#c0392b')

  p.fillPoly([at(0, 0, WALL), at(0, RD, WALL), at(-0.35, RD, WALL), at(-0.35, -0.35, WALL), at(0, -0.35, WALL)], C.trim)
  p.fillPoly([at(0, 0, WALL), at(RW, 0, WALL), at(RW, -0.35, WALL), at(0, -0.35, WALL)], C.trim)
  p.fillPoly([at(-0.35, RD, WALL), at(0, RD, WALL), at(0, RD, -6), at(-0.35, RD, -6)], C.trimd)
  p.fillPoly([at(RW, -0.35, WALL), at(RW, 0, WALL), at(RW, 0, -6), at(RW, -0.35, -6)], C.trimd)
  p.strokePoly([at(-0.35, -0.35, WALL), at(RW, -0.35, WALL), at(RW, -0.35, -6), at(RW, 0, -6), at(RW, RD, -6), at(0, RD, -6), at(-0.35, RD, -6), at(-0.35, RD, WALL)], INK)
  p.line(...at(RW, 0, WALL), ...at(RW, 0, -6), INK)
  p.line(...at(0, RD, WALL), ...at(0, RD, -6), INK)
  p.line(...at(0, 0, WALL), ...at(0, 0, 0), C.wallLd)
  p.line(...fD, ...fC, INK)
  p.line(...fC, ...fB, INK)
  p.line(...at(0, 0, WALL), ...at(0, RD, WALL), C.trimd)
  p.line(...at(0, 0, WALL), ...at(RW, 0, WALL), C.trimd)
}

// ---------- rugs (they depend on who sits where, so they are drawn each frame under the furniture) ----------
function drawRugs(p: Painter, repos: (string | null)[]): void {
  repos.forEach((repo, k) => {
    if (repo === null) return
    const r = ISLAND_RECTS[k] as (typeof ISLAND_RECTS)[number]
    const base = rugColor(repo)
    const poly: P[] = [at(r.x0, r.y0), at(r.x1, r.y0), at(r.x1, r.y1), at(r.x0, r.y1)]
    p.fillPoly(poly, base)
    p.strokePoly(poly, shade(base, 0.7))
    p.strokePoly([at(r.x0 + 0.35, r.y0 + 0.35), at(r.x1 - 0.35, r.y0 + 0.35), at(r.x1 - 0.35, r.y1 - 0.35), at(r.x0 + 0.35, r.y1 - 0.35)], shade(base, 1.25))
  })
}

// ---------- meeting rooms (they depend on the floor, so they are drawn each frame) ----------
const TABLE_RUG = '#5c6b8a'
function meetingRugs(p: Painter, floor: number): void {
  for (let i = 0; i < tablesOn(floor); i++) {
    const t = TABLES[i] as GridPt
    const poly: P[] = [at(t.gx - 1.2, t.gy - 1.2), at(t.gx + 3.2, t.gy - 1.2), at(t.gx + 3.2, t.gy + 2.2), at(t.gx - 1.2, t.gy + 2.2)]
    p.fillPoly(poly, TABLE_RUG)
    p.strokePoly(poly, shade(TABLE_RUG, 0.7))
  }
}

function meetingTable(p: Painter, t: GridPt): void {
  for (const [lx, ly] of [[0.1, 0.1], [1.75, 0.1], [0.1, 0.75], [1.75, 0.75]]) p.box(t.gx + lx, t.gy + ly, 0.15, 0.15, 0, 8, C.leg, C.leg, C.leg)
  p.box(t.gx, t.gy, 2, 1, 8, 3, '#d9c7a0', '#b39e74', '#97835d')
}

// the seat positions of each table, resolved once
const CHAIRS: GridPt[][] = TABLES.map((_, i) => Array.from({ length: MEETING_SEATS }, (_, k) => (SPOTS[meetingSpot(i, k)] as (typeof SPOTS)[number]).at))

function chair(p: Painter, gx: number, gy: number): void {
  p.box(gx - 0.2, gy - 0.2, 0.4, 0.4, 0, 7, '#3d7be0', '#2f62b6', '#274f94')
}

// ---------- furniture ----------
const SEAT_ITEMS = DESKS.map((_, i) => deskItems(i))
type DeskState = { seat: number; mode: ScreenMode; clock: number; night: boolean; typing: { t: number; skin: string } | null }

function desk(p: Painter, gx: number, gy: number, o: DeskState): void {
  const items = SEAT_ITEMS[o.seat] as DeskItem[]
  for (const [lx, ly] of [[0.05, 0.75], [1.8, 0.75], [1.8, 0.05]]) p.box(gx + lx, gy + ly, 0.15, 0.15, 0, 9, C.leg, C.leg, C.leg)
  p.box(gx, gy, 2, 0.95, 9, 3, C.deskTop, C.deskL, C.deskR)
  p.box(gx + 0.2, gy + 0.15, 0.6, 0.22, 12, 1, '#e8e6ef', '#a9a7b4', '#8d8b98')
  if (items.includes('lamp')) deskItem(p, gx, gy, 'lamp', o.seat, o.night)
  p.box(gx + 1.5, gy + 0.12, 0.45, 0.25, 12, 1, C.monL, C.monL, C.monR)
  p.box(gx + 1.65, gy + 0.2, 0.15, 0.1, 13, 3, C.mon, C.mon, C.monR)
  p.box(gx + 1.45, gy + 0.15, 0.55, 0.12, 16, 8, C.monL, C.mon, C.monR)
  screen(p, gx, gy, o.mode, o.clock)
  for (const it of items) if (it !== 'lamp') deskItem(p, gx, gy, it, o.seat, o.night)
  if (!o.typing) return
  // the typist's forearms come from behind the monitor side of the desk: the hands hover over the back of the keyboard, one up while the other is down
  const { t, skin } = o.typing
  const f = typingHand(t)
  for (const [u, up] of [[0.33, f === 0], [0.68, f === 1]] as const) {
    const [hx, hy] = at(gx + u, gy + 0.1, 14)
    const y = hy - (up ? 1 : 0)
    p.px(hx, y, skin); p.px(hx + 1, y, skin); p.px(hx, y + 1, skin); p.px(hx + 1, y + 1, skin)
    p.px(hx - 1, y, INK); p.px(hx + 2, y, INK); p.px(hx - 1, y + 1, INK); p.px(hx + 2, y + 1, INK)
    p.px(hx, y - 1, INK); p.px(hx + 1, y - 1, INK)
  }
  const k = keyLit(t)
  for (const lit of [k, (k + 3) % 6]) {
    const [x, y] = at(gx + 0.25 + lit * 0.09, gy + 0.22, 13)
    p.px(x, y, GOLD)
  }
}

function plant(p: Painter, gx: number, gy: number, big: boolean): void {
  const h = big ? 8 : 6
  p.box(gx, gy, 0.6, 0.6, 0, h, '#7a3f22', '#c8653a', '#a84f2a')
  const [cx, cy] = at(gx + 0.3, gy + 0.3, h)
  const blobs: [number, number, number, string][] = big
    ? [[0, -6, 6, '#2f8a3e'], [-5, -12, 5, '#3fa34d'], [5, -13, 5, '#3fa34d'], [0, -18, 5, '#57bd5f'], [-3, -9, 3, '#57bd5f']]
    : [[0, -4, 4, '#2f8a3e'], [-3, -8, 3, '#3fa34d'], [3, -9, 3, '#57bd5f']]
  for (const [bx, by, r] of blobs) for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) if (x * x + y * y <= r * r) p.px(cx + bx + x, cy + by + y, INK)
  for (const [bx, by, r, c] of blobs) for (let y = -r + 1; y < r; y++) for (let x = -r + 1; x < r; x++) if (x * x + y * y < (r - 1) * (r - 1)) p.px(cx + bx + x, cy + by + y, c)
}

function coffee(p: Painter, gx: number, gy: number, steamFrame: number | null = null): void {
  p.box(gx, gy, 1.2, 0.7, 0, 12, '#e9e3d3', '#bfb59d', '#a39a82')
  p.box(gx + 0.15, gy + 0.1, 0.6, 0.5, 12, 14, '#3a3d4a', '#c0392b', '#9c2c21')
  const [x, y] = at(gx + 0.45, gy + 0.6, 18)
  p.px(x, y, '#f9d56e')
  p.px(x + 1, y, '#f9d56e')
  p.box(gx + 0.85, gy + 0.25, 0.2, 0.2, 12, 3, '#ffffff', '#f2f2f2', '#d8d8d8')
  if (steamFrame === null) return
  const [sx, sy] = at(gx + 0.95, gy + 0.35, 17 + steamFrame * 2)
  p.alpha = 0.8
  p.px(sx, sy, '#ffffff')
  p.px(sx + 1, sy - 2, '#ffffff')
  p.px(sx - 1, sy - 4, '#ffffff')
  p.alpha = 1
}

function shelf(p: Painter, gx: number, gy: number): void {
  p.box(gx, gy, 0.55, 1.8, 0, 30, '#8a5a36', '#a86f43', '#7a4b2b')
  const cols = ['#e64c3c', '#3d7be0', '#f4c430', '#3cb371', '#e07bd1', '#ff8c2b', '#2ec4b6']
  for (const z of [6, 15, 24]) {
    for (let i = 0; i < 7; i++) {
      const g = gy + 0.15 + i * 0.22
      const a = at(gx + 0.55, g, z), b = at(gx + 0.55, g, z + 6 - (i % 3))
      p.line(a[0], a[1], b[0], b[1], cols[(i + z) % 7])
      p.line(a[0] - 1, a[1] + 1, b[0] - 1, b[1] + 1, cols[(i + z) % 7])
    }
    p.line(...at(gx + 0.55, gy, z - 1), ...at(gx + 0.55, gy + 1.8, z - 1), INK)
  }
}

type Item = { depth: number; draw: () => void }
const DECOR: ((p: Painter, steamFrame: number | null) => Item)[] = [
  (p) => ({ depth: 1.2, draw: () => shelf(p, 0.05, 0.1) }),
  (p, steamFrame) => ({ depth: 14.9, draw: () => coffee(p, 14.1, 0.15, steamFrame) }),
  (p) => ({ depth: 13.5, draw: () => plant(p, 12.2, 0.3, false) }),
  (p) => ({ depth: 5.5, draw: () => plant(p, 4.2, 0.25, false) }),
  (p) => ({ depth: 13.5, draw: () => plant(p, 0.25, 12.2, true) }),
]

// ---------- characters ----------
export type Box = { x: number; y: number; w: number; h: number }

const PALS = new WeakMap<Look, Record<string, string>>()
function palOf(look: Look): Record<string, string> {
  let pal = PALS.get(look)
  if (!pal) {
    pal = {
      O: INK, E: INK, H: look.hair, h: shade(look.hair, 0.75), S: look.skin, s: shade(look.skin, 0.85), m: shade(look.skin, 0.7),
      T: look.shirt, t: shade(look.shirt, 0.78), P: look.pants ?? '#34406a', B: '#2a2a33',
      A: look.accent, a: shade(look.accent, 0.75), K: '#3a3d4a', W: '#ffffff', U: '#f1e7cf', D: shade(look.hair, 0.6), L: '#bfe9ff',
    }
    PALS.set(look, pal)
  }
  return pal
}

const MINIS = new WeakMap<Look, Look>()
// A subagent wears the look of its agent id with darker pants: one object per look, so its palette is cached too.
const miniLook = (look: Look): Look => {
  let m = MINIS.get(look)
  if (!m) { m = { ...look, pants: '#4a4f63' }; MINIS.set(look, m) }
  return m
}

export function sprite(p: Painter, rows: string[], fx: number, fy: number, look: Look, raise = false, flip = false, hand: 0 | 1 = 0, stretch = false, halo = '', haloAlpha = 1): Box {
  const pal = palOf(look)
  const w = (rows[0] as string).length, h = rows.length
  // A raised hand or a stretch takes the arm off the side: the overlay draws it up in the air instead.
  const lift = (r: string, i: number, both: boolean) => {
    if (i === 18) return `${both ? `${r[0]}.${r.slice(2, 12)}` : r.slice(0, 12)}${r.slice(12).replace('O', '.')}` // the bottom of the arm's outline goes with it
    return i >= 15 && i <= 17 ? `${both ? '..O' : r.slice(0, 3)}${r.slice(3, 11)}O..` : r
  }
  const x0 = Math.round(fx - w / 2), y0 = Math.round(fy - h + 1)
  const arms = (raise || stretch) && h === 26
  if (halo) { // the selection outline: one pixel around every filled cell, under the sprite
    const a = p.alpha
    p.alpha = haloAlpha
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if ((rows[y] as string)[x] === '.') continue
      const dx = x0 + (flip ? w - 1 - x : x), dy = y0 + y
      p.px(dx - 1, dy, halo); p.px(dx + 1, dy, halo); p.px(dx, dy - 1, halo); p.px(dx, dy + 1, halo)
    }
    p.alpha = a
  }
  for (let y = 0; y < h; y++) {
    const r = arms ? lift(rows[y] as string, y, stretch) : (rows[y] as string)
    for (let x = 0; x < w; x++) {
      const ch = r[x] as string
      if (ch !== '.') p.px(x0 + (flip ? w - 1 - x : x), y0 + y, pal[ch] as string)
    }
  }
  if (raise) {
    for (let y = 7; y <= 15; y++) { p.px(x0 + 12, y0 + y, INK); p.px(x0 + 13, y0 + y, look.skin); p.px(x0 + 14, y0 + y, INK) }
    const sx = hand === 1 ? -1 : 0 // the hand tilts toward the body on the second frame, staying inside the box
    for (const [dx, dy] of [[12, 4], [13, 4], [14, 4], [11, 5], [15, 5], [11, 6], [15, 6]]) p.px(x0 + dx + sx, y0 + dy, INK)
    for (const [dx, dy] of [[12, 5], [13, 5], [14, 5], [12, 6], [13, 6], [14, 6]]) p.px(x0 + dx + sx, y0 + dy, look.skin)
  }
  return { x: x0, y: y0, w: raise ? w + 2 : w, h }
}

const GLYPH: Record<string, string[]> = {
  bash: ['#####', '#.###', '##.##', '#.#..', '#####'],
  edit: ['...##', '..###', '.###.', '###..', '#....'],
  read: ['####.', '#..##', '#...#', '#...#', '#####'],
  web: ['.###.', '#.#.#', '#####', '#.#.#', '.###.'],
  grep: ['.##..', '#..#.', '#..#.', '.##..', '....#'],
  dots: ['.....', '.....', '#.#.#', '.....', '.....'],
  think1: ['.....', '.....', '..#..', '.....', '.....'],
  think2: ['.....', '.....', '.#.#.', '.....', '.....'],
  think3: ['.....', '.....', '#.#.#', '.....', '.....'],
  bang: ['..#..', '..#..', '..#..', '.....', '..#..'],
}

export function glyphOf(tool: string): string {
  if (tool === 'Bash' || tool === 'BashOutput' || tool === 'PowerShell') return 'bash'
  if (/^(Edit|MultiEdit|Write|NotebookEdit)$/.test(tool)) return 'edit'
  if (tool === 'Read') return 'read'
  if (/^Web(Fetch|Search)$/.test(tool)) return 'web'
  if (tool === 'Grep' || tool === 'Glob') return 'grep'
  return 'dots'
}

function bubble(p: Painter, cx: number, by: number, glyph: string, fill = '#ffffff', ink = INK, gl = INK): void {
  const w = 11, h = 9, x0 = cx - 5, y0 = by - h - 3
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if ((x === 0 || x === w - 1) && (y === 0 || y === h - 1)) continue
    p.px(x0 + x, y0 + y, x === 0 || y === 0 || x === w - 1 || y === h - 1 ? ink : fill)
  }
  p.px(x0 + 3, y0 + h - 1, fill); p.px(x0 + 4, y0 + h - 1, fill); p.px(x0 + 3, y0 + h, fill)
  p.px(x0 + 2, y0 + h, ink); p.px(x0 + 4, y0 + h, ink); p.px(x0 + 3, y0 + h + 1, ink)
  GLYPH[glyph].forEach((r, y) => [...r].forEach((ch, x) => { if (ch === '#') p.px(x0 + 3 + x, y0 + 2 + y, gl) }))
}

function zz(p: Painter, x: number, y: number): void {
  const Z = ['###', '..#', '.#.', '#..', '###']
  for (const [dx, dy, a] of [[0, 0, 1], [5, -7, 0.7], [9, -13, 0.45]] as const) {
    p.alpha = a
    Z.forEach((r, yy) => [...r].forEach((ch, xx) => { if (ch === '#') p.px(x + dx + xx, y + dy + yy, '#5b7bd5') }))
  }
  p.alpha = 1
}

const GOLD = '#ffd84a'
const EYES: [number, number][] = [[4, 6], [9, 6], [4, 7], [9, 7]]

// An arm held up, centred on column cx of the avatar (13 is the right arm, 0 the left): same drawing as the raised hand of a permission wait.
function armUp(q: (dx: number, dy: number, c: string) => void, cx: number, skin: string): void {
  for (let y = 7; y <= 15; y++) { q(cx - 1, y, INK); q(cx, y, skin); q(cx + 1, y, INK) }
  for (const [dx, dy] of [[-1, 4], [0, 4], [1, 4], [-2, 5], [2, 5], [-2, 6], [2, 6]]) q(cx + dx, dy, INK)
  for (const [dx, dy] of [[-1, 5], [0, 5], [1, 5], [-1, 6], [0, 6], [1, 6]]) q(cx + dx, dy, skin)
}

// Frame-dependent pixels drawn over the base avatar. x0,y0 is the sprite's top-left, flip mirrors it like the sprite.
export function overlay(p: Painter, pose: Pose, t: number, x0: number, y0: number, look: Look, flip: boolean, back = false): void {
  if (back) return // seen from behind there is no face and no hand in front of the body: writing on the board is the raised arm of the sprite itself
  const q = (dx: number, dy: number, c: string) => p.px(x0 + (flip ? 13 - dx : dx), y0 + dy, c)
  const skin = look.skin
  const eyes = (shift: number) => {
    for (const [x, y] of EYES) q(x, y, skin)
    for (const x of [4, 9]) { q(x + shift, 6, INK); q(x + shift, 7, INK) }
  }
  switch (pose) {
    case 'idle': {
      if (blinking(t)) { for (const [x, y] of EYES) q(x, y, skin); q(4, 7, INK); q(9, 7, INK) }
      const act = idleAct(t)
      if (act === 'left') eyes(-1)
      else if (act === 'right') eyes(1)
      else if (act === 'stretch') { armUp(q, 13, skin); armUp(q, 0, skin) }
      break
    }
    case 'type': {
      const f = typingHand(t)
      for (const [bx, up] of [[3, f === 0], [9, f === 1]] as const) {
        const y = up ? 15 : 16
        for (let dx = 0; dx < 2; dx++) { q(bx + dx, y, skin); q(bx + dx, y + 1, skin); q(bx + dx, y + 2, INK) }
      }
      break
    }
    case 'think':
      // a fist under the chin, a shade darker than the face so it reads against it
      for (const x of [9, 10]) { q(x, 9, INK); q(x, 12, INK) }
      for (const y of [10, 11]) { q(8, y, INK); q(11, y, INK) }
      for (const [x, y] of [[9, 10], [10, 10], [9, 11], [10, 11]]) q(x, y, shade(skin, 0.86))
      q(9, 10, shade(skin, 1.08))
      break
    case 'read': {
      for (let y = 13; y <= 17; y++) for (let x = 4; x <= 9; x++) q(x, y, y === 13 || y === 17 || x === 4 || x === 9 ? INK : '#e8dcc0')
      for (let y = 14; y <= 16; y++) q(6, y, '#8a5a36')
      const page = pageFrame(t)
      for (let y = 14; y <= 15; y++) q(7 + (page % 2), y, '#ffffff')
      if (page >= 2) q(5, 16, '#ffffff')
      break
    }
    case 'sip': {
      // The cup is held out at chest height, and for a moment raised to the mouth.
      const up = sipping(t)
      const dx = up ? -2 : 1, dy = up ? 0 : 5
      for (const [x, y] of [[10, 8], [11, 8], [10, 9], [11, 9]]) q(x + dx, y + dy, '#ffffff')
      for (const [x, y] of [[9, 8], [9, 9], [12, 8], [12, 9], [10, 7], [11, 7], [10, 10], [11, 10]]) q(x + dx, y + dy, INK)
      q(10 + dx, 11 + dy, skin)
      q(11 + dx, 11 + dy, skin)
      const s = steam(t)
      p.alpha = 0.8
      q(10 + dx, 6 + dy - (s % 3), '#ffffff')
      q(11 + dx, 4 + dy - ((s + 1) % 3), '#ffffff')
      p.alpha = 1
      break
    }
    default:
      break // walk, still, wave (the raised hand is the sprite's own) and web (a one pixel lean) draw nothing here
  }
}

function accessory(p: Painter, kind: string, x: number, y: number): void {
  const A: Record<string, [string[], Record<string, string>]> = {
    explore: [['.##..', '#..#.', '#..#.', '.##..', '...##'], { '#': INK }],
    builder: [['#.#..', '###..', '.#...', '.#...', '.#...'], { '#': '#8d96a8' }],
    researcher: [['####.', '#ww#.', '#ww#.', '####.'], { '#': '#c0392b', w: '#fff6e0' }],
  }
  const a = A[kind]
  if (!a) return
  a[0].forEach((r, yy) => [...r].forEach((ch, xx) => { if (ch !== '.') p.px(x + xx, y + yy, a[1][ch]) }))
}

function kindOf(type: string): string {
  const t = type.toLowerCase()
  if (t.includes('explore')) return 'explore'
  if (t.includes('build')) return 'builder'
  if (t.includes('research')) return 'researcher'
  return ''
}

// A subagent wears a badge on its chest in the colour of its session's rug: a 4 by 3 patch, outlined so it shows on a top of any colour.
function chestBadge(p: Painter, x0: number, y0: number, c: string): void {
  for (let x = 3; x <= 6; x++) p.px(x0 + x, y0 + 8, INK)
  for (let y = 9; y <= 10; y++) { p.px(x0 + 3, y0 + y, INK); p.px(x0 + 6, y0 + y, INK); p.px(x0 + 4, y0 + y, c); p.px(x0 + 5, y0 + y, c) }
}
const rugColorOf = (repo: string | null | undefined): string | null => (repo ? rugColor(repo) : null)

function plane(p: Painter, x: number, y: number, left: boolean): void {
  const rows = ['O.......', 'OWO.....', 'OWWOO...', 'OWWWWOO.', 'OWWwwwwO', 'OWwwOO..', 'OwO.....', 'O.......']
  rows.forEach((r, yy) => [...r].forEach((ch, xx) => { if (ch !== '.') p.px(x + (left ? 7 - xx : xx), y + yy, ch === 'O' ? INK : ch === 'W' ? '#ffffff' : '#c9d6e8') }))
}

// ---------- one frame ----------
const deskDepth = (d: { gx: number; gy: number }): number => d.gx + 1 + d.gy + 0.5

export type Hit = { key: string; pid: number; box: Box; label: { x: number; y: number }; name: string; kind: 'session' | 'agent'; status: Status; task?: string }

const masks = new Map<number, Mask>() // the furniture's shadows, baked on first use, one per number of tables shown
export type FrameOpts = { light?: Light; effects?: Effects; selected?: number | null; floor?: number }
export const HALO = '#fff3a0'

// By night the monitor of a typist lights the face and the desk, and a lit lamp the desk top. Drawn after the tint, so it stays bright.
function nightLights(p: Painter, typists: Map<number, Actor>, night: number): void {
  for (const [seat, a] of typists) {
    const d = DESKS[seat] as (typeof DESKS)[number]
    const [fx, fy] = at(a.pos.gx, a.pos.gy)
    glow(p, fx, fy - 17, 5, 5, '#8fd8ff', 0.16 * night)
    glow(p, ...at(d.gx + 0.8, d.gy + 0.45, 12), 11, 4, '#8fd8ff', 0.14 * night)
  }
  SEAT_ITEMS.forEach((its, seat) => {
    if (!its.includes('lamp')) return
    const d = DESKS[seat] as (typeof DESKS)[number]
    glow(p, ...at(d.gx + 1.04, d.gy + 0.45, 12), 12, 5, '#ffd27a', 0.22 * night)
  })
}

export function drawFrame(p: Painter, scene: Scene, sessions: Map<number, SessionView>, now: number, names: ReadonlyMap<number, string> = new Map(), opts: FrameOpts = {}): Hit[] {
  const items: Item[] = []
  const overlays: (() => void)[] = []
  const hits: Hit[] = []
  const floor = opts.floor ?? 0
  const here = [...sessions.values()].filter((s) => s.floor === floor)
  const repos = rugRepos(here)
  drawRugs(p, repos)
  meetingRugs(p, floor)
  const tables = tablesOn(floor)
  let mask = masks.get(tables)
  if (!mask) masks.set(tables, (mask = buildMask(CANVAS_W, CANVAS_H, tables)))
  applyMask(p, mask)
  const typists = new Map<number, Actor>() // seat -> whoever types at that desk
  let sipper = false
  for (const a of scene.actors.values()) {
    const s = sessions.get(a.pid)
    if (!s || s.seat === null || a.path.length > 0 || a.leaving || a.floor !== floor) continue
    if (a.place === 'coffee') sipper = true
    if (a.place === 'desk' && poseOf({ status: s.status, tool: s.tool, place: a.place, walking: false }) === 'type') typists.set(s.seat, a)
  }
  const bySeat = new Map<number, SessionView>()
  for (const s of here) if (s.seat !== null) bySeat.set(s.seat, s)
  const night = opts.light?.night ?? 0
  DESKS.forEach((d, i) => items.push({ depth: deskDepth(d), draw: () => {
    const typist = typists.get(i)
    const s = bySeat.get(i)
    desk(p, d.gx, d.gy, {
      seat: i, mode: screenMode(s), clock: now + (s ? phaseOf(s.pid) : 0), night: night > 0.35,
      typing: typist === undefined ? null : { t: now + phaseOf(typist.pid), skin: lookOf(typist.key, typist.family).skin },
    })
  } }))
  for (const make of DECOR) items.push(make(p, sipper ? steam(now) : null))
  for (let i = 0; i < tables; i++) {
    const t = TABLES[i] as GridPt
    items.push({ depth: t.gx + 1 + t.gy + 0.5, draw: () => meetingTable(p, t) })
    for (let k = 0; k < MEETING_SEATS; k++) {
      const at0 = (CHAIRS[i] as GridPt[])[k] as GridPt
      items.push({ depth: at0.gx + at0.gy - 0.05, draw: () => chair(p, at0.gx, at0.gy) })
    }
  }
  for (const a of scene.actors.values()) {
    if (a.floor !== floor) continue
    const s = sessions.get(a.pid)
    const look = lookOf(a.key, a.family)
    const status: Status = s?.status ?? 'idle'
    const walking = a.path.length > 0
    const { flip, back } = facingOf(a)
    avatarShadow(p, ...at(a.pos.gx, a.pos.gy), 6, 2)
    items.push({ depth: a.pos.gx + a.pos.gy, draw: () => {
      const [fx, fy] = at(a.pos.gx, a.pos.gy)
      if (status === 'stale') { p.alpha = 0.55; p.grey = true }
      const t = now + phaseOf(a.pid)
      const pose = poseOf({ status, tool: s?.tool, place: a.place, walking })
      const lx = pose === 'web' ? lean(t) * (flip ? -1 : 1) : 0
      const rows = avatarRows(look, back ? 'back' : 'front', walking ? gaitOf(t) : 'stand')
      const writing = pose === 'type' && back
      const box = sprite(p, rows, fx + lx, fy, look, pose === 'wave' || writing, flip, writing ? typingHand(t) : waveHand(t), pose === 'idle' && idleAct(t) === 'stretch', opts.selected === a.pid ? HALO : '', 1)
      overlay(p, pose, t, box.x, box.y, look, flip, back)
      p.alpha = 1
      p.grey = false
      hits.push({ key: `session:${a.pid}`, pid: a.pid, box, label: { x: fx + 5, y: box.y - 1 }, name: names.get(a.pid) ?? s?.displayName ?? '', kind: 'session', status })
      const eff = opts.effects?.of(a.pid, now)
      if (eff && s) {
        if (eff.kind !== 'smoke') overlays.push(() => drawEffect(p, eff.kind, eff.age, box.x + 7, box.y))
        else if (s.seat !== null) { const d = DESKS[s.seat] as (typeof DESKS)[number]; const [mx, my] = at(d.gx + 1.7, d.gy + 0.2, 26); overlays.push(() => drawEffect(p, 'smoke', eff.age, mx, my)) }
      }
      if (walking || !s) return
      if (status === 'working') { const g = s.tool ? glyphOf(s.tool) : `think${dots(t)}`; overlays.push(() => bubble(p, fx + 10, box.y + 2, g)) }
      if (status === 'waiting_perm' && Math.floor(now / 400) % 3 !== 2) overlays.push(() => bubble(p, fx + 13, box.y - 1, 'bang', '#ff9a1f', INK, '#ffffff'))
      if (status === 'idle' && a.place === 'desk') { const lift = Math.floor(now / 300) % 3; overlays.push(() => zz(p, fx + 8, box.y - 2 - lift)) }
    } })
  }
  for (const h of scene.helpers.values()) {
    if (h.floor !== floor) continue
    const s = sessions.get(h.pid)
    const ag: AgentView | undefined = s?.agents.find((x) => x.id === h.agentId) ?? (h.leaving ? { id: h.agentId, type: h.type, desc: '', startedAt: 0 } : undefined)
    if (!ag || (!s && !h.leaving)) continue
    const look = miniLook(lookOf(h.agentId, h.family))
    const { flip, back } = facingOf(h)
    const walking = h.path.length > 0
    avatarShadow(p, ...at(h.pos.gx, h.pos.gy), 4, 1.5)
    const badge = s && s.seat !== null ? rugColorOf(repos[islandOf(s.seat)]) ?? look.shirt : look.shirt
    // The left-side spots sort before their own desk: at home, a subagent is drawn just after the desk so its top cannot cover it.
    const desk = s && s.seat !== null && h.place === 'desk' ? (DESKS[s.seat] as (typeof DESKS)[number]) : null
    const depth = desk ? Math.max(h.pos.gx + h.pos.gy, deskDepth(desk) + 0.01) : h.pos.gx + h.pos.gy
    items.push({ depth, draw: () => {
      const [x, y] = at(h.pos.gx, h.pos.gy)
      const box = sprite(p, miniRows(back ? 'back' : 'front', walking ? gaitOf(now + phaseOfKey(h.agentId)) : 'stand'), x, y, look, false, flip, 0, false, opts.selected === h.pid ? HALO : '', 0.55)
      chestBadge(p, box.x, box.y, badge)
      const kind = kindOf(ag.type)
      accessory(p, kind, box.x + box.w - 1, box.y + 8)
      if (kind) box.w += 4
      if (ag.tool) { const g = glyphOf(ag.tool); overlays.push(() => bubble(p, x + 8, box.y + 1, g)) }
      hits.push({ key: `agent:${h.pid}:${h.agentId}`, pid: h.pid, box, label: { x: x + 5, y: box.y - 1 }, name: ag.type, kind: 'agent', status: s?.status ?? 'idle', task: ag.task || ag.desc })
    } })
  }
  items.sort((a, b) => a.depth - b.depth).forEach((i) => i.draw())
  if (opts.light) {
    tint(p, opts.light.mul)
    if (night > 0.35) nightLights(p, typists, night)
  }
  overlays.forEach((f) => f())
  for (const f of scene.flights) {
    if (now - f.t0 > FLIGHT_MS || f.fromFloor !== floor || f.toFloor !== floor) continue
    const t = Math.min(1, Math.max(0, (now - f.t0) / FLIGHT_MS))
    const a = at(f.from.gx, f.from.gy, 34), b = at(f.to.gx, f.to.gy, 34)
    const x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t - Math.sin(Math.PI * t) * 12
    for (let k = 1; k <= 4; k++) {
      const tt = Math.max(0, t - k * 0.05)
      p.px(a[0] + (b[0] - a[0]) * tt, a[1] + (b[1] - a[1]) * tt - Math.sin(Math.PI * tt) * 12, '#ffffff')
    }
    plane(p, x - 4, y - 4, b[0] < a[0])
  }
  return hits
}
