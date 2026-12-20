// Who is where in the room: actors and subagents walking to their desk, to a spot by kind of work, or to the door; paper planes in flight.
import { fnv1a } from '../shared/hash'
import { toolKind } from '../shared/tools'
import type { SessionView } from '../shared/wire'
import { DOOR_POS, LIFT_POS, seatSpots, walkable, type GridPt } from './layout'
import { lookKey, modelFamily, type Family } from './look'
import { destOf, inMeeting, pickTable, type Slot } from './meeting'
import { Hysteresis } from './moves'
import { bfs } from './path'
import { SPOTS, type Place } from './spots'

export const SPEED = 2.5 // cells per second
export const FLIGHT_MS = 1500
export const COFFEE_MS = 10 * 60_000 // an idle session this old may take its first coffee break (plus a per-session jitter)
export const JITTER_MS = 5 * 60_000 // each session starts its first break 0 to JITTER_MS later, so they do not all leave together
export const BREAK_MS = 3 * 60_000 // a break lasts this long, then the avatar walks back to its desk
export const MEETING_GRACE_MS = 2000 // a meeting ends once its condition has been false this long (a parallel tool call must not break it)
export const PERIOD_MS = 45 * 60_000 // further breaks start this long after the previous start

// When the first break of a session starts, in idle time: COFFEE_MS plus a stable jitter drawn from the pid. scale shrinks every duration alike (debug).
export function breakStart(pid: number, scale = 1): number {
  return Math.round((COFFEE_MS + (fnv1a(String(pid)) % JITTER_MS)) * scale)
}

// Pure function of how long the session has been idle: true during a break, false before the first one and between breaks.
export function onBreak(idleFor: number, pid: number, scale = 1): boolean {
  const t = idleFor - breakStart(pid, scale)
  if (t < 0) return false
  return t % Math.round(PERIOD_MS * scale) < Math.round(BREAK_MS * scale)
}

export type Walker = { pos: GridPt; path: GridPt[]; target: GridPt; home: GridPt; place: Place; spot: number | null; hyst: Hysteresis; floor: number; riding: number | null; repo: string }
// key and family feed the look (see look.ts); they are kept here so an avatar that is walking out after its session is gone keeps its look.
export type Actor = Walker & { pid: number; leaving: boolean; key: string; keyPinned: boolean; family: Family }
export type Helper = Walker & { pid: number; agentId: string; type: string; leaving: boolean; family: Family }
export type PlaneFlight = { from: GridPt; to: GridPt; t0: number; fromFloor: number; toFloor: number }

const cellOf = (p: GridPt) => ({ x: Math.floor(p.gx), y: Math.floor(p.gy) })
const same = (a: GridPt, b: GridPt) => a.gx === b.gx && a.gy === b.gy
const spotKey = (floor: number, i: number): string => `${floor}:${i}`

export function route(from: GridPt, to: GridPt): GridPt[] {
  const cells = bfs(walkable, cellOf(from), cellOf(to))
  if (!cells) return [{ ...to }]
  const pts = cells.slice(1).map((c) => ({ gx: c.x + 0.5, gy: c.y + 0.5 }))
  pts.pop()
  pts.push({ ...to })
  return pts
}

export class Scene {
  actors = new Map<number, Actor>()
  helpers = new Map<string, Helper>() // subagents, key "<pid>:<agentId>"
  flights: PlaneFlight[] = []
  private taken = new Map<string, Walker>() // floor:index into SPOTS -> who holds it
  private view = 0 // floor on screen: only there walks are played
  private meets = new Map<number, Slot>() // pid -> the table its meeting holds
  private metOff = new Map<number, number>() // pid -> since when its meeting condition is false
  private coffeeMs: number

  constructor(opts: { coffeeMs?: number } = {}) {
    this.coffeeMs = opts.coffeeMs ?? COFFEE_MS
  }

  sync(sessions: Iterable<SessionView>, instant = false): void {
    const list = [...sessions]
    const seen = new Set<number>()
    for (const s of list) {
      if (s.seat === null) continue
      seen.add(s.pid)
      const spot = seatSpots(s.seat).stand
      const a = this.actors.get(s.pid)
      const inst = instant || s.floor !== this.view
      if (a) {
        // The look never changes mid-session: the key is the pid until the first session id arrives, then that id for good.
        if (!a.keyPinned && s.sid) {
          a.key = s.sid
          a.keyPinned = true
        }
        a.family = modelFamily(s.model)
        if ((a.riding ?? a.floor) !== s.floor) {
          a.leaving = false
          if (!instant && this.renumbered(a, s.floor, s.repo)) this.renumber(a, s.floor, s.pid)
          else this.changeFloor(a, s.floor, spot, instant)
        }
        a.repo = s.repo
      }
      if (!a) {
        this.actors.set(s.pid, {
          pid: s.pid, key: lookKey(s), keyPinned: s.sid !== '', family: modelFamily(s.model), pos: inst ? { ...spot } : { ...DOOR_POS }, path: inst ? [] : route(DOOR_POS, spot), target: spot, home: spot,
          place: 'desk', spot: null, hyst: new Hysteresis(), leaving: false, floor: s.floor, riding: null, repo: s.repo,
        })
      } else if (a.riding !== null) {
        a.home = spot // a rider keeps walking to the lift; arrive uses the new home
      } else if (a.leaving || !same(a.home, spot)) {
        this.release(a)
        a.hyst = new Hysteresis()
        a.leaving = false
        a.home = spot
        a.place = 'desk'
        a.target = spot
        a.path = route(a.pos, spot)
      }
    }
    for (const a of this.actors.values()) {
      if (!seen.has(a.pid) && !a.leaving) {
        this.release(a)
        a.riding = null
        a.leaving = true
        a.target = DOOR_POS
        a.path = route(a.pos, DOOR_POS)
      }
    }
    this.syncHelpers(list, instant)
  }

  // Called once per frame with the epoch clock: each walker's tool feeds its hysteresis and may change where it goes.
  tick(sessions: ReadonlyMap<number, SessionView>, wall: number, mono: number = wall): void {
    this.syncHelpers(sessions.values())
    this.syncMeetings(sessions, mono)
    for (const a of this.actors.values()) {
      const s = sessions.get(a.pid)
      if (a.leaving || a.riding !== null || !s || s.status === 'stale') continue
      const slot = this.meets.get(a.pid)
      if (slot) {
        this.meetGo(a, slot, 0)
        continue
      }
      if (s.status === 'waiting_perm') {
        a.hyst = new Hysteresis()
        this.go(a, 'desk')
        continue
      }
      const kind = s.status === 'working' && s.tool ? toolKind(s.tool) : null
      const settled = a.hyst.observe(kind, mono)
      const coffee = s.status === 'idle' && s.idleSince !== null && onBreak(wall - s.idleSince, a.pid, this.coffeeMs / COFFEE_MS)
      this.go(a, coffee ? 'coffee' : settled)
    }
    for (const h of this.helpers.values()) {
      const s = sessions.get(h.pid)
      const ag = s?.agents.find((x) => x.id === h.agentId)
      if (h.leaving || h.riding !== null || !s || !ag || s.status === 'stale') continue
      const slot = this.meets.get(h.pid)
      if (slot) {
        this.meetGo(h, slot, 1 + s.agents.findIndex((x) => x.id === h.agentId))
        continue
      }
      this.go(h, h.hyst.observe(s.status === 'working' && ag.tool ? toolKind(ag.tool) : null, mono))
    }
  }

  step(dtMs: number): void {
    const d = (SPEED * dtMs) / 1000
    for (const a of [...this.actors.values()]) {
      this.advance(a, d)
      if (a.riding !== null && a.path.length === 0) this.arrive(a, a.riding)
      if (a.leaving && a.path.length === 0) this.actors.delete(a.pid)
    }
    for (const [key, h] of [...this.helpers]) {
      this.advance(h, d)
      if (h.riding !== null && h.path.length === 0) this.arrive(h, h.riding)
      if (h.leaving && h.path.length === 0) this.helpers.delete(key)
    }
  }

  addFlight(from: GridPt, to: GridPt, now: number, fromFloor = 0, toFloor = fromFloor): void {
    this.flights.push({ from: { ...from }, to: { ...to }, t0: now, fromFloor, toFloor })
  }

  prune(now: number): void {
    this.flights = this.flights.filter((f) => now - f.t0 <= FLIGHT_MS)
  }

  private advance(w: Walker, d: number): void {
    let left = d
    while (left > 0 && w.path.length > 0) {
      const t = w.path[0] as GridPt
      const dx = t.gx - w.pos.gx
      const dy = t.gy - w.pos.gy
      const dist = Math.hypot(dx, dy)
      if (dist <= left) {
        w.pos = { ...t }
        w.path.shift()
        left -= dist
      } else {
        w.pos = { gx: w.pos.gx + (dx / dist) * left, gy: w.pos.gy + (dy / dist) * left }
        left = 0
      }
    }
  }

  // The page shows another floor: its walkers stop where they were going, so nothing is caught mid-way between two furniture.
  // settle false: the floor on screen was only renumbered (a lower floor dissolved), nothing moves.
  setView(floor: number, settle = true): void {
    this.view = floor
    if (settle) this.settle(floor)
  }

  settle(floor: number): void {
    for (const w of [...this.actors.values(), ...this.helpers.values()]) {
      if (w.riding === floor) this.arrive(w, floor) // arrives where it was going
      if (w.floor !== floor) continue
      w.pos = { ...w.target }
      w.path = []
    }
  }

  // A pure renumber: the walker was on a repo floor (or is riding to one) and still is, of the same repo. The sessions arrive before the floor list of the same batch, so only the walker's own repo tells.
  private renumbered(w: Walker, to: number, repo: string): boolean {
    return (w.riding ?? w.floor) !== 0 && to !== 0 && w.repo === repo
  }

  // The same floor under another number: nothing walks. Its spot key, a riding target and its meeting slot follow.
  private renumber(w: Walker, to: number, pid: number): void {
    if (w.riding !== null) {
      w.riding = to
      return
    }
    if (w.spot !== null) {
      const old = spotKey(w.floor, w.spot)
      if (this.taken.get(old) === w) this.taken.delete(old)
      this.taken.set(spotKey(to, w.spot), w)
    }
    w.floor = to
    const slot = this.meets.get(pid)
    if (slot) this.meets.set(pid, { ...slot, floor: to })
  }

  // The floor of a session changed. On screen the avatar walks to the lift and is gone from its floor on arrival; the new floor, if it is on screen, shows it coming out of the lift.
  // A floor not on screen plays nothing.
  private changeFloor(w: Walker, to: number, home: GridPt, instant = false): void {
    this.release(w)
    w.hyst = new Hysteresis()
    w.home = home
    w.place = 'desk'
    if (instant) {
      // reload or reconnect: no ride
      w.floor = to
      w.riding = null
      w.target = home
      w.pos = { ...home }
      w.path = []
      return
    }
    if (to === w.floor) {
      // it came back before the lift took it
      w.riding = null
      w.target = home
      w.path = route(w.pos, home)
      return
    }
    if (w.floor === this.view) {
      if (w.riding === null) {
        w.target = LIFT_POS
        w.path = route(w.pos, LIFT_POS)
      }
      w.riding = to
      return
    }
    this.arrive(w, to)
  }

  private arrive(w: Walker, to: number): void {
    w.floor = to
    w.riding = null
    w.target = w.home
    if (to === this.view) {
      w.pos = { ...LIFT_POS }
      w.path = route(LIFT_POS, w.home)
    } else {
      w.pos = { ...w.home }
      w.path = []
    }
  }

  private release(w: Walker): void {
    if (w.spot !== null && this.taken.get(spotKey(w.floor, w.spot)) === w) this.taken.delete(spotKey(w.floor, w.spot))
    w.spot = null
  }

  private nearestFree(kind: Place, from: GridPt, floor: number): number | null {
    let best: number | null = null
    let bestD = Infinity
    SPOTS.forEach((s, i) => {
      if (s.kind !== kind || this.taken.has(spotKey(floor, i))) return
      const d = Math.hypot(s.at.gx - from.gx, s.at.gy - from.gy)
      if (d < bestD) {
        best = i
        bestD = d
      }
    })
    return best
  }

  // Send a walker to a place: back to its home, or to the nearest free spot of that kind (none free: it stays, and the next tick tries again).
  private go(w: Walker, want: Place): void {
    if (want === 'desk') {
      if (w.place === 'desk') return
      this.release(w)
      w.place = 'desk'
      w.target = w.home
      w.path = route(w.pos, w.home)
      return
    }
    if (w.place === want && w.spot !== null) return
    const i = this.nearestFree(want, w.pos, w.floor)
    if (i === null) {
      if (w.place === 'meeting') this.go(w, 'desk') // leaving a table with nowhere else to go
      return
    }
    this.release(w)
    this.taken.set(spotKey(w.floor, i), w)
    w.spot = i
    w.place = want
    w.target = (SPOTS[i] as (typeof SPOTS)[number]).at
    w.path = route(w.pos, w.target)
  }

  // A meeting starts with the session and its live subagents and ends once either condition has failed for MEETING_GRACE_MS (or at once if the session is gone or changed floor).
  // It takes the lowest free table of its floor; a table is free only when nobody still sits at it. A standing meeting takes a table as soon as one frees.
  private syncMeetings(sessions: ReadonlyMap<number, SessionView>, mono: number): void {
    for (const [pid, slot] of [...this.meets]) {
      const s = sessions.get(pid)
      let over = !s || s.floor !== slot.floor
      if (s && !over) {
        if (inMeeting(s)) this.metOff.delete(pid)
        else {
          const since = this.metOff.get(pid) ?? mono
          this.metOff.set(pid, since)
          over = mono - since >= MEETING_GRACE_MS
        }
      }
      if (over) {
        this.meets.delete(pid)
        this.metOff.delete(pid)
      }
    }
    const occupied = (floor: number): Set<number> => {
      const used = new Set<number>()
      for (const slot of this.meets.values()) if (slot.seated && slot.floor === floor) used.add(slot.table)
      for (const w of [...this.actors.values(), ...this.helpers.values()]) {
        const sp = w.spot === null ? undefined : SPOTS[w.spot]
        if (w.place === 'meeting' && w.floor === floor && sp && sp.table !== undefined) used.add(sp.table)
      }
      return used
    }
    const candidates = [...sessions.values()]
      .filter((s) => {
        const a = this.actors.get(s.pid)
        const slot = this.meets.get(s.pid)
        return inMeeting(s) && (!slot || !slot.seated) && a !== undefined && !a.leaving && a.riding === null
      })
      .sort((a, b) => a.arrivedAt - b.arrivedAt)
    for (const s of candidates) this.meets.set(s.pid, pickTable(s.floor, occupied(s.floor)))
  }

  // Participant k (0 is the session) of a meeting goes to its seat, or stands around the table.
  private meetGo(w: Walker, slot: Slot, k: number): void {
    const d = destOf(slot, k)
    if (w.place === 'meeting' && w.spot === d.spot && same(w.target, d.at)) return
    this.release(w)
    w.hyst = new Hysteresis()
    w.place = 'meeting'
    w.spot = d.spot
    w.target = d.at
    w.path = route(w.pos, d.at)
  }

  private syncHelpers(sessions: Iterable<SessionView>, instant = false): void {
    const want = new Map<string, { owner: Actor; pid: number; agentId: string; type: string; home: GridPt; floor: number; repo: string }>()
    for (const s of sessions) {
      const owner = this.actors.get(s.pid)
      if (!owner || owner.leaving || s.seat === null) continue
      const homes = seatSpots(s.seat).agents
      s.agents.slice(0, homes.length).forEach((ag, i) => want.set(`${s.pid}:${ag.id}`, { owner, pid: s.pid, agentId: ag.id, type: ag.type, home: homes[i] as GridPt, floor: s.floor, repo: s.repo }))
    }
    for (const [key, h] of [...this.helpers]) {
      if (want.has(key) || h.leaving) continue
      this.release(h)
      if (this.actors.get(h.pid)?.leaving) {
        h.riding = null
        h.leaving = true
        h.place = 'desk'
        h.target = DOOR_POS
        h.path = route(h.pos, DOOR_POS)
      } else this.helpers.delete(key)
    }
    for (const [key, w] of want) {
      const h = this.helpers.get(key)
      if (h) h.family = w.owner.family
      if (h && (h.riding ?? h.floor) !== w.floor) {
        h.leaving = false
        if (!instant && this.renumbered(h, w.floor, w.repo)) this.renumber(h, w.floor, h.pid)
        else this.changeFloor(h, w.floor, w.home, instant)
      }
      if (h) h.repo = w.repo
      if (!h) {
        if (w.owner.path.length > 0) continue
        this.helpers.set(key, { pid: w.pid, agentId: w.agentId, type: w.type, family: w.owner.family, leaving: false, pos: { ...w.home }, path: [], target: w.home, home: w.home, place: 'desk', spot: null, hyst: new Hysteresis(), floor: w.floor, riding: null, repo: w.repo })
      } else if (h.riding !== null) {
        h.home = w.home
      } else if (h.leaving) {
        h.leaving = false
        h.hyst = new Hysteresis()
        h.home = w.home
        h.target = w.home
        h.path = route(h.pos, w.home)
      } else if (!same(h.home, w.home)) {
        h.home = w.home
        if (h.place === 'desk') {
          h.target = w.home
          h.path = route(h.pos, w.home)
        }
      }
    }
  }
}
