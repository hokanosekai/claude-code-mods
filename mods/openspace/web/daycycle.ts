// The day, from the browser's local time. Pure: minutes since midnight in, a phase blend and the colours that go with it out.
export type Phase = 'night' | 'dawn' | 'day' | 'dusk'
export type Blend = { a: Phase; b: Phase; k: number } // k 0 is all a, 1 is all b

export const HALF_WINDOW = 15 // minutes either side of a boundary: the blend lasts 30 minutes
const BOUNDS: { at: number; from: Phase; to: Phase }[] = [
  { at: 6 * 60, from: 'night', to: 'dawn' },
  { at: 8 * 60, from: 'dawn', to: 'day' },
  { at: 18 * 60, from: 'day', to: 'dusk' },
  { at: 21 * 60, from: 'dusk', to: 'night' },
]

export function phaseOfMinute(m: number): Phase {
  if (m >= 21 * 60 || m < 6 * 60) return 'night'
  if (m < 8 * 60) return 'dawn'
  if (m < 18 * 60) return 'day'
  return 'dusk'
}

export function blendAt(minutes: number): Blend {
  const m = ((minutes % 1440) + 1440) % 1440
  for (const b of BOUNDS) if (m >= b.at - HALF_WINDOW && m < b.at + HALF_WINDOW) return { a: b.from, b: b.to, k: (m - (b.at - HALF_WINDOW)) / (2 * HALF_WINDOW) }
  const p = phaseOfMinute(m)
  return { a: p, b: p, k: 0 }
}

// The phase the HUD shows: the one the blend is closer to.
export const phaseNow = (minutes: number): Phase => {
  const { a, b, k } = blendAt(minutes)
  return k < 0.5 ? a : b
}

export type Light = {
  top: string // sky colour at the top and at the horizon
  bottom: string
  mul: readonly [number, number, number] // the room tint: every pixel of the frame is multiplied by it
  night: number // 0 by day, 1 at night: stars, lamps and screens glow from about 0.35
  minutes: number
}

const IDX: Record<Phase, number> = { night: 0, dawn: 1, day: 2, dusk: 3 }
const STEPS = 6 // the blend is rebuilt in 6 steps, not every frame
// Changes only when the picture has to change: a new phase or the next step of a blend.
export const lightKey = (minutes: number): number => {
  const { a, b, k } = blendAt(minutes)
  return IDX[a] * 100 + IDX[b] * 10 + Math.round(k * STEPS)
}

const PAL: Record<Phase, { top: string; bottom: string; mul: [number, number, number]; night: number }> = {
  night: { top: '#0b1030', bottom: '#26356b', mul: [0.56, 0.62, 0.86], night: 1 },
  dawn: { top: '#7a86d8', bottom: '#ffb98a', mul: [1, 0.93, 0.88], night: 0.25 },
  day: { top: '#6cc4f2', bottom: '#bfe9ff', mul: [1, 1, 1], night: 0 },
  dusk: { top: '#5a4a9c', bottom: '#ff8a5c', mul: [1, 0.82, 0.7], night: 0.4 },
}

const hexv = (h: string, i: number): number => parseInt(h.slice(1 + i * 2, 3 + i * 2), 16)
export const mixHex = (x: string, y: string, k: number): string => {
  const c = (i: number) => Math.round(hexv(x, i) + (hexv(y, i) - hexv(x, i)) * k).toString(16).padStart(2, '0')
  return `#${c(0)}${c(1)}${c(2)}`
}

// The light of a minute, the blend rounded to its step so that the same key always gives the same picture.
export function lightAt(minutes: number): Light {
  const { a, b, k: raw } = blendAt(minutes)
  const k = Math.round(raw * STEPS) / STEPS
  const A = PAL[a], B = PAL[b]
  const lerp = (x: number, y: number) => x + (y - x) * k
  return {
    top: mixHex(A.top, B.top, k), bottom: mixHex(A.bottom, B.bottom, k),
    mul: [lerp(A.mul[0], B.mul[0]), lerp(A.mul[1], B.mul[1]), lerp(A.mul[2], B.mul[2])],
    night: lerp(A.night, B.night), minutes: ((minutes % 1440) + 1440) % 1440,
  }
}

export const DAY_LIGHT: Light = lightAt(12 * 60)

// Where the sun or the moon is along its arc: 0 rises, 1 sets, null while it is below the horizon.
export const sunT = (minutes: number): number | null => {
  const m = ((minutes % 1440) + 1440) % 1440
  return m >= 6 * 60 && m <= 18 * 60 ? (m - 6 * 60) / (12 * 60) : null
}
export const moonT = (minutes: number): number | null => {
  const m = ((minutes % 1440) + 1440) % 1440
  const n = m >= 18 * 60 ? m - 18 * 60 : m + 6 * 60
  return n <= 12 * 60 ? n / (12 * 60) : null
}

// Colour divided by the room tint, so that a pixel baked into the room background comes out as the colour itself once the frame is tinted (sky in the windows glows).
export function lit(c: string, mul: readonly [number, number, number]): string {
  const f = (i: number) => Math.min(255, Math.round(hexv(c, i) / (mul[i] as number))).toString(16).padStart(2, '0')
  return `#${f(0)}${f(1)}${f(2)}`
}
