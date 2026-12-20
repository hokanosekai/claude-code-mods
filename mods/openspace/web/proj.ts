// Grid to screen at the room's origin: the one projection the room art uses.
import { toScreen } from './iso'
import { ORIGIN } from './layout'

export type P = [number, number]
export const at = (gx: number, gy: number, z = 0): P => {
  const q = toScreen(gx, gy, z, ORIGIN)
  return [q.x, q.y]
}
