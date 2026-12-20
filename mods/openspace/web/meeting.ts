// Meeting rooms: when a session is in one, which table it takes, and where each participant goes. Pure.
import type { SessionView } from '../shared/wire'
import { TABLES, tablesOn, type GridPt } from './layout'
import { MEETING_SEATS, SPOTS, STANDING, meetingSpot } from './spots'

const MEETING_TOOLS = new Set(['Agent', 'Task'])

// The main thread waits on Agent (or the older Task) and at least one subagent is live. A background subagent never starts one: the session is not running Agent then.
export const inMeeting = (s: Pick<SessionView, 'status' | 'tool' | 'agents'>): boolean =>
  s.status !== 'stale' && s.tool !== undefined && MEETING_TOOLS.has(s.tool) && s.agents.length > 0

export type Slot = { table: number; seated: boolean; floor: number }

// A meeting takes a whole table: the lowest free one of its floor. None free: it stands around table 0.
export function pickTable(floor: number, used: ReadonlySet<number>): Slot {
  for (let t = 0; t < tablesOn(floor); t++) if (!used.has(t)) return { table: t, seated: true, floor }
  return { table: 0, seated: false, floor }
}

export type Dest = { spot: number | null; at: GridPt }

// Participant k of a meeting (0 is the session at the head, then its subagents in start order): a seat while there is one, else a cell around the table.
export function destOf(slot: Slot, k: number): Dest {
  if (slot.seated && k < MEETING_SEATS) {
    const i = meetingSpot(slot.table, k)
    return { spot: i, at: { ...(SPOTS[i] as (typeof SPOTS)[number]).at } }
  }
  const j = (slot.seated ? k - MEETING_SEATS : k) % STANDING.length
  const d = STANDING[j] as (typeof STANDING)[number]
  const t = TABLES[slot.table] as GridPt
  return { spot: null, at: { gx: t.gx + d.dx, gy: t.gy + d.dy } }
}
