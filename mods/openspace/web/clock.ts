// The page's idea of "now": the browser's local time, or a fixed time from ?time=HH:MM (page only, the daemon never sees it).
export function parseTimeParam(v: string | null): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(v ?? '')
  if (!m) return null
  const h = Number(m[1]), min = Number(m[2])
  return h < 24 && min < 60 ? h * 60 + min : null
}

export const minutesOf = (d: Date): number => d.getHours() * 60 + d.getMinutes()

// Hand angles in radians, 0 at twelve o'clock, clockwise.
export function handAngles(minutes: number): { hour: number; minute: number } {
  const m = ((minutes % 1440) + 1440) % 1440
  return { hour: ((m % 720) / 720) * Math.PI * 2, minute: ((m % 60) / 60) * Math.PI * 2 }
}
