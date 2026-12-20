// Living desks: the few things on a desk (seeded by seat), and what its monitor shows (by the tool of the session that sits there).
import { fnv1a } from '../shared/hash'
import { toolKind } from '../shared/tools'
import type { SessionView } from '../shared/wire'
import { at } from './proj'
import type { Painter } from './sprites'

export const DESK_ITEMS = ['mug', 'plant', 'paper', 'sticky', 'lamp'] as const
export type DeskItem = (typeof DESK_ITEMS)[number]

// 0 to 2 distinct items, stable per desk (the seat), not per session: a desk keeps its mug when its session leaves.
export function deskItems(seat: number): DeskItem[] {
  const h = fnv1a(`desk:${seat}`)
  const n = h % 3
  const out: DeskItem[] = []
  for (let i = 0; out.length < n; i++) {
    const it = DESK_ITEMS[fnv1a(`desk:${seat}:${i}`) % DESK_ITEMS.length] as DeskItem
    if (!out.includes(it)) out.push(it)
  }
  return out
}
export const MUGS = ['#e24b4b', '#3d7be0', '#3cb371', '#f4c430', '#e07bd1']
export const mugColor = (seat: number): string => MUGS[fnv1a(`mug:${seat}`) % MUGS.length] as string

export type ScreenMode = 'off' | 'saver' | 'scroll' | 'code' | 'term' | 'web'

// The monitor follows the session's own tool (the main thread): a subagent's tools never reach SessionView.tool.
export function screenMode(s: Pick<SessionView, 'status' | 'tool'> | undefined): ScreenMode {
  if (!s || s.status === 'stale') return 'off'
  if (s.status !== 'working') return 'saver'
  const t = s.tool
  if (!t) return 'scroll'
  if (/^(Edit|MultiEdit|Write|NotebookEdit)$/.test(t)) return 'code'
  if (t === 'Bash' || t === 'BashOutput' || t === 'PowerShell') return 'term'
  if (toolKind(t) === 'web') return 'web'
  return 'scroll'
}

// ---------- art ----------
// The floor of each item on the desk top, in desk-local grid units. Two items of one desk never overlap whatever the pair: the spec checks it.
export const DESK_SLOTS: Record<DeskItem, { gx: number; gy: number; w: number; d: number }> = {
  paper: { gx: 0.3, gy: 0.52, w: 0.42, d: 0.3 },
  sticky: { gx: 0.74, gy: 0.54, w: 0.29, d: 0.26 },
  mug: { gx: 1.05, gy: 0.58, w: 0.18, d: 0.18 },
  plant: { gx: 1.3, gy: 0.6, w: 0.22, d: 0.22 },
  lamp: { gx: 0.9, gy: 0.1, w: 0.3, d: 0.2 },
}
const PLANT: readonly (readonly [number, number, string])[] = [[0, -1, '#2f8a3e'], [-1, -2, '#3fa34d'], [1, -2, '#3fa34d'], [0, -2, '#57bd5f'], [0, -3, '#57bd5f'], [-1, -1, '#2f8a3e'], [1, -1, '#2f8a3e']]
// A note lying flat: a 4 wide parallelogram of 2 rows, a darker shade on the lower edge only.
function note(p: Painter, x: number, y: number, fill: string, edge: string): void {
  for (let i = 0; i < 4; i++) { p.px(x + i, y, fill); p.px(x + i - 1, y + 1, fill); p.px(x + i - 1, y + 2, edge) }
}
export function deskItem(p: Painter, gx: number, gy: number, item: DeskItem, seat: number, lit: boolean): void {
  switch (item) {
    case 'mug': {
      // A 3 by 4 cup with an ink outline, a coffee top row, a colour band and a 1 pixel handle on the right.
      const [x, y] = at(gx + 1.14, gy + 0.67, 12)
      const ink = '#1c2033'
      for (let j = -1; j <= 4; j++) for (let i = -1; i <= 3; i++) p.px(x + i, y + j, ink)
      for (let j = 0; j < 4; j++) for (let i = 0; i < 3; i++) p.px(x + i, y + j, j === 0 ? '#6b3f1f' : j === 2 ? mugColor(seat) : '#f4efe0')
      p.px(x + 4, y + 1, ink)
      p.px(x + 4, y + 2, ink)
      break
    }
    case 'plant': {
      p.box(gx + 1.3, gy + 0.6, 0.22, 0.22, 12, 3, '#7a3f22', '#c8653a', '#a84f2a')
      const [x, y] = at(gx + 1.41, gy + 0.71, 15)
      for (let i = 0; i < PLANT.length; i++) { const l = PLANT[i] as readonly [number, number, string]; p.px(x + l[0], y + l[1], l[2]) }
      break
    }
    case 'paper': {
      p.box(gx + 0.3, gy + 0.52, 0.42, 0.3, 12, 1, '#ffffff', '#dcdce6', '#c4c4d0')
      const [x, y] = at(gx + 0.36, gy + 0.6, 14)
      for (let i = 0; i < 4; i++) p.px(x + i, y + (i >> 1), '#9a9aae')
      break
    }
    case 'sticky': {
      const [x1, y1] = at(gx + 0.76, gy + 0.56, 12)
      note(p, x1, y1, '#fff6a8', '#d9c95c')
      const [x2, y2] = at(gx + 0.9, gy + 0.74, 12)
      note(p, x2, y2, '#ffb3c7', '#d98aa3')
      break
    }
    case 'lamp': {
      p.box(gx + 0.95, gy + 0.14, 0.18, 0.18, 12, 1, '#5a5148', '#3a3d4a', '#2c2f3b')
      const [x, y] = at(gx + 1.04, gy + 0.23, 13)
      for (let i = 0; i < 6; i++) p.px(x, y - i, '#3a3d4a')
      p.box(gx + 0.9, gy + 0.1, 0.3, 0.2, 19, 2, lit ? '#fff3a0' : '#f4c430', lit ? '#ffe27a' : '#d9a81c', lit ? '#ffd84a' : '#b88e15')
      break
    }
  }
}

const CODE = ['#ff7ab6', '#7dd3fc', '#ffd84a', '#a3e635']
const SAVER_PATH: [number, number][] = [[2, 2], [3, 3], [4, 4], [3, 5], [2, 4], [2, 3]]
const BG: Record<Exclude<ScreenMode, 'off'>, string> = { saver: '#10142b', scroll: '#171a26', code: '#1e2233', term: '#0b120c', web: '#e9eef7' }

// The monitor face is 5 pixels wide and 7 tall inside its outline. (u, v) = (1..5, 1..7) from the top left of the face; the face leans 1 pixel down every 2 across.
export function screen(p: Painter, gx: number, gy: number, mode: ScreenMode, t: number): void {
  if (mode === 'off') return
  const [bx, by] = at(gx + 1.45, gy + 0.27, 24)
  const dot = (u: number, v: number, c: string) => p.px(bx + u, by + v + ((u + 1) >> 1), c)
  const bar = (u0: number, u1: number, v: number, c: string) => { for (let u = u0; u <= u1; u++) dot(u, v, c) }
  for (let v = 1; v <= 7; v++) bar(1, 5, v, BG[mode])
  switch (mode) {
    case 'scroll': {
      const sc = Math.floor(t / 140) % 6
      for (let i = 0; i < 3; i++) bar(1 + (i % 2), 3 + (i % 2) + (i === 1 ? 1 : 0), 1 + ((i * 2 + sc) % 7), '#7dff9a')
      break
    }
    case 'code': {
      const sc = Math.floor(t / 260) % 7
      for (let k = 0; k < 4; k++) {
        const v = 1 + ((k * 2 + sc) % 8)
        if (v > 7) continue
        const ind = (k * 2) % 3
        bar(1 + ind, 2 + ind, v, CODE[k % 4] as string)
        bar(3 + ind, Math.min(5, 3 + ind + (k % 2)), v, CODE[(k + 1) % 4] as string)
      }
      break
    }
    case 'term': {
      const sc = Math.floor(t / 600) % 3
      for (let k = 0; k < 3; k++) bar(1, 1 + [3, 1, 2][(k + sc) % 3]!, 1 + k * 2, '#7dff9a')
      dot(1, 7, '#ffffff')
      if (Math.floor(t / 400) % 2 === 0) bar(3, 4, 7, '#ffffff')
      break
    }
    case 'web': {
      bar(1, 5, 1, '#3d7be0')
      for (let v = 2; v <= 4; v++) bar(1, 3, v, '#cfd8ff')
      dot(2, 3, '#7a8fdc')
      bar(4, 5, 3, '#9aa3b8')
      bar(4, 5, 5, '#9aa3b8')
      bar(1, 1 + (Math.floor(t / 250) % 5), 7, '#3cb371')
      break
    }
    case 'saver': {
      const i = Math.floor(t / 700) % SAVER_PATH.length
      const prev = SAVER_PATH[(i + SAVER_PATH.length - 1) % SAVER_PATH.length] as [number, number]
      const cur = SAVER_PATH[i] as [number, number]
      dot(prev[0], prev[1], '#2a3366')
      dot(cur[0], cur[1], '#8da2ff')
      break
    }
  }
}
