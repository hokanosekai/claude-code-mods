// A SessionView for the specs: idle at a seat, override what the test is about.
import type { SessionView } from '../shared/wire'

export const sv = (pid: number, seat: number | null, over: Partial<SessionView> = {}): SessionView => ({
  pid, sid: `sid-${pid}`, displayName: `s${pid}`, cwdName: '', repo: '', model: '', status: 'idle', seat, floor: 0, agents: [],
  ctxTokens: 0, ctxWindow: 0, cost: 0, arrivedAt: 0, idleSince: null, lastToolFailedAt: null, recent: [], ...over,
})
