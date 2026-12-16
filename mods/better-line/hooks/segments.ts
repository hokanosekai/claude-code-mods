// Pure: a snapshot of what the engine said, as the segments of the line.
import type { Repo, Sample, Snapshot, UsageWindow } from '../types'
import { DROP } from './layout'
import type { Part, Segment } from './layout'
import { bar, colorFor, contextColor, countdown, projectEta, resetTime, visibleWindows } from './usage'

const LABELS: Record<string, string> = { five_hour: '5h', seven_day: '7d' }

// claude-opus-5-5 -> "opus 5.5"; an alias or an unknown id is shown as it comes.
export function shortModel(id: string): string {
  const m = /^(?:claude-)?(opus|sonnet|haiku)-(\d+)(?:-(\d{1,2})(?!\d))?/.exec(id)
  if (!m) return id.replace(/^claude-/, '').replace(/\[.*\]$/, '')
  return m[3] ? `${m[1]} ${m[2]}.${m[3]}` : `${m[1]} ${m[2]}`
}

function repoSegment(repo: Repo): Segment {
  const parts: Part[] = [{ text: '⎇ ', dim: true }]
  // Without a branch label the name is all there is: it gets no drop step.
  parts.push({ id: 'name', text: repo.branch ? `${repo.name} · ` : repo.name, dim: true, drop: repo.branch ? DROP.repoName : undefined })
  if (repo.branch) parts.push({ text: repo.branch })
  if (repo.dirty) parts.push({ text: '*', color: 'yellow' })
  return { id: 'repo', parts }
}

function modelSegment(model: string, effort: string | null): Segment {
  const parts: Part[] = [{ text: shortModel(model) }]
  if (effort) parts.push({ id: 'effort', text: ` · ${effort}`, dim: true, drop: DROP.effort })
  return { id: 'model', parts }
}

function contextSegment(percent: number): Segment {
  const shown = Math.min(Math.max(Math.round(percent), 0), 100) // the colour reads what the label says
  const color = contextColor(shown)
  return {
    id: 'ctx',
    parts: [
      { text: 'ctx ', dim: true },
      { text: bar(percent), color },
      { text: ` ${shown}%`, color },
    ],
  }
}

function windowSegment(w: UsageWindow, now: number, samples: readonly Sample[]): Segment {
  const id = LABELS[w.kind] ?? w.kind
  const color = colorFor(w.percentUsed)
  const parts: Part[] = [
    { text: `${id} `, dim: true },
    { text: bar(w.percentUsed), color },
    { text: ` ${Math.round(w.percentUsed)}%`, color },
  ]
  const resetMs = resetTime(w)
  const eta = w.kind === 'five_hour' ? projectEta(samples, w, now) : null
  if (eta !== null) parts.push({ id: 'eta', text: ` ⚠${countdown(eta)}`, color: eta < 30 * 60_000 ? 'red' : 'yellow', drop: DROP.eta })
  if (resetMs > 0) {
    parts.push({ id: 'reset', text: ` ↻${countdown(resetMs - now)}`, dim: true, drop: w.kind === 'five_hour' ? DROP.fiveHourReset : undefined })
  }
  return { id, drop: w.kind === 'seven_day' ? DROP.week : undefined, parts }
}

function costSegment(usd: number): Segment {
  return { id: 'cost', drop: DROP.cost, parts: [{ text: `$${usd.toFixed(2)}`, dim: true }] }
}

// A builder that throws hides its own segment, never the line.
function safely(build: () => Segment): Segment[] {
  try {
    return [build()]
  } catch {
    return []
  }
}

export function buildSegments(snap: Snapshot, effort: string | null, now: number, samples: readonly Sample[] = []): Segment[] {
  const out: Segment[] = []
  const { repo, model, contextPercent, costUsd } = snap
  if (repo) out.push(...safely(() => repoSegment(repo)))
  if (model) out.push(...safely(() => modelSegment(model, effort)))
  if (contextPercent !== undefined && Number.isFinite(contextPercent)) out.push(...safely(() => contextSegment(contextPercent)))
  try {
    for (const w of visibleWindows(snap.windows, now)) out.push(...safely(() => windowSegment(w, now, samples)))
  } catch {
    // an unreadable window list hides the windows only
  }
  if (costUsd !== undefined && costUsd > 0) out.push(...safely(() => costSegment(costUsd)))
  return out
}
