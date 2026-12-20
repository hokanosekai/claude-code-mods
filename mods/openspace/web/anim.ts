// Which pose an avatar is in and which frame of it, from state and the page clock. Pure: `t` is `now + phaseOf(pid)`.
import { fnv1a } from '../shared/hash'
import type { Status } from '../shared/wire'
import type { Place } from './spots'

export type Pose = 'still' | 'walk' | 'wave' | 'type' | 'think' | 'read' | 'web' | 'sip' | 'idle'
export type PoseIn = { status: Status; tool?: string; place: Place; walking: boolean }

export function poseOf(i: PoseIn): Pose {
  if (i.status === 'stale') return 'still'
  if (i.walking) return 'walk'
  if (i.status === 'waiting_perm') return 'wave'
  if (i.place === 'meeting') return 'think' // at the table: no monitor, no keys
  if (i.place === 'coffee') return 'sip'
  if (i.place === 'read') return 'read'
  if (i.place === 'web') return 'web'
  if (i.place === 'plan') return 'type' // writing on the board: the same hand motion, without monitor or keys
  if (i.status === 'working') return i.tool ? 'type' : 'think'
  return 'idle'
}

export const phaseOfKey = (key: string): number => fnv1a(`phase:${key}`) % 12_000
export const phaseOf = (pid: number): number => phaseOfKey(String(pid))

export const typingHand = (t: number): 0 | 1 => (Math.floor(t / 160) % 2) as 0 | 1
export const keyLit = (t: number): number => Math.floor(t / 110) % 6
export const scroll = (t: number): number => Math.floor(t / 140) % 6
export const pageFrame = (t: number): number => Math.floor(t / 600) % 4
export const lean = (t: number): 0 | 1 => (Math.floor(t / 1100) % 2) as 0 | 1
export const blinking = (t: number): boolean => t % 3400 < 140
export const steam = (t: number): number => Math.floor(t / 260) % 3
export const sipping = (t: number): boolean => t % 6000 < 800
export const waveHand = (t: number): 0 | 1 => (Math.floor(t / 220) % 2) as 0 | 1
export type Gait = 'stand' | 'stepL' | 'stepR'
export const GAITS: readonly Gait[] = ['stand', 'stepL', 'stand', 'stepR']
export const walkFrame = (t: number): number => Math.floor(t / 150) % 4 // 4 frames, ~150 ms each
export const gaitOf = (t: number): Gait => GAITS[walkFrame(t)] as Gait
export const dots = (t: number): number => (Math.floor(t / 380) % 3) + 1

export type IdleAct = 'none' | 'stretch' | 'left' | 'right'
export function idleAct(t: number): IdleAct {
  const c = t % 12_000
  if (c >= 8000 && c < 8900) return 'stretch'
  if (c >= 10_000 && c < 10_450) return 'left'
  if (c >= 10_450 && c < 10_900) return 'right'
  return 'none'
}
