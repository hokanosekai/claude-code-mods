// The weather of the page, from the quota: thresholds, the chip text, the rain and the lightning. Pure except drawRain.
import { fnv1a } from '../shared/hash'
import type { Weather } from '../shared/wire'

export type WeatherKind = 'clear' | 'cloudy' | 'rain' | 'storm'

export const weatherOf = (pct: number): WeatherKind => (pct >= 90 ? 'storm' : pct >= 75 ? 'rain' : pct >= 50 ? 'cloudy' : 'clear')

// sun, cloud, umbrella, bolt (BMP symbols, not emoji)
const ICON: Record<WeatherKind, string> = { clear: '☀', cloudy: '☁', rain: '☂', storm: '⚡' }

// 40m, 3h40, 2j03
export function untilText(ms: number): string {
  const min = Math.max(0, Math.ceil(ms / 60_000))
  if (min < 60) return `${min}m`
  const h = Math.floor(min / 60)
  if (h < 24) return `${h}h${String(min % 60).padStart(2, '0')}`
  return `${Math.floor(h / 24)}j${String(h % 24).padStart(2, '0')}`
}

export type Chip = { text: string; tone: 'grey' | 'orange' | 'red' }

// "sun 5h 23 % · reset 3h40": icon by weather, the deciding window, the percentage, the time to reset (left out when unknown or past).
export function chipOf(w: Weather, now: number): Chip {
  const kind = weatherOf(w.pct)
  const reset = w.resetsAt !== undefined && w.resetsAt > now ? ` · ↻ ${untilText(w.resetsAt - now)}` : ''
  return { text: `${ICON[kind]} ${w.kind === 'five_hour' ? '5h' : '7j'} ${Math.round(w.pct)} %${reset}`, tone: kind === 'storm' ? 'red' : kind === 'rain' ? 'orange' : 'grey' }
}

// ?usage=<0..100> forces the percentage (page only, like ?time=); null when absent or not a number.
export function usageParam(search: string): number | null {
  const v = new URLSearchParams(search).get('usage')
  if (v === null || v.trim() === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : null
}

export const dropCount = (k: WeatherKind): number => (k === 'rain' ? 40 : k === 'storm' ? 70 : 0)

// The i-th drop at time t (ms), in room pixels of a w by h box: it falls on a slant and comes back at the top.
export function dropAt(i: number, t: number, w: number, h: number, slow = false): { x: number; y: number } {
  const hh = fnv1a(`rain:${i}`)
  const speed = (slow ? 25 : 70) + (hh % 40) // px per second
  const total = ((hh >>> 8) % h) + (t / 1000) * speed
  return { x: (((hh >>> 16) % w) + 0.35 * total) % w, y: total % h }
}

export const LIGHTNING_MIN = 20_000
export const LIGHTNING_SPAN = 20_000
export const FLASH_MS = 120

// One faint flash at a random interval of 20 to 40 s while it storms; never two at once, none with reduced motion.
export class Lightning {
  private next = 0
  private start = Number.NEGATIVE_INFINITY

  tick(now: number, storm: boolean, reduced: boolean, rand: () => number = Math.random): boolean {
    if (!storm || reduced) {
      this.next = 0
      return false
    }
    if (this.next === 0) this.next = now + LIGHTNING_MIN + rand() * LIGHTNING_SPAN
    if (now >= this.next) {
      this.start = now
      this.next = now + LIGHTNING_MIN + rand() * LIGHTNING_SPAN
    }
    return now - this.start < FLASH_MS
  }
}

// The overlay: a few dozen slanted drops (2 px each) and, during a flash, a white veil. w and h are the sky buffer in room pixels.
export function drawRain(ctx: CanvasRenderingContext2D, w: number, h: number, kind: WeatherKind, t: number, slow: boolean, flash: boolean, night: number): void {
  ctx.clearRect(0, 0, w, h)
  const n = dropCount(kind)
  if (n > 0) {
    ctx.fillStyle = night > 0.5 ? 'rgba(190, 210, 255, 0.75)' : 'rgba(70, 100, 170, 0.7)'
    for (let i = 0; i < n; i++) {
      const d = dropAt(i, t, w, h, slow)
      ctx.fillRect(Math.round(d.x), Math.round(d.y), 1, 2)
      ctx.fillRect(Math.round(d.x) - 1, Math.round(d.y) - 2, 1, 2)
    }
  }
  if (flash) {
    ctx.fillStyle = 'rgba(255, 255, 255, 0.35)'
    ctx.fillRect(0, 0, w, h)
  }
}
