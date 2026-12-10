// What the engine says, one source at a time: a source that rejects hides its own segment, nothing else.
import type { EngineInterface, SessionContextUsage, SessionCost, SessionRateLimit } from 'claude-code'

import type { Repo, Snapshot } from '../types'

export type UsageReading = Pick<Snapshot, 'contextPercent' | 'windows' | 'costUsd'>

// Called per source with the error, or null when the source answered: lets the caller log a failure once.
export type Report = (source: 'repo' | 'model' | 'usage', error: unknown) => void

async function settled<T>(read: () => Promise<T>): Promise<T | undefined> {
  try {
    return await read()
  } catch {
    return undefined
  }
}

async function reported<T>(source: Parameters<Report>[0], report: Report | undefined, read: () => Promise<T>): Promise<T | undefined> {
  try {
    const value = await read()
    report?.(source, null)
    return value
  } catch (error) {
    report?.(source, error)
    return undefined
  }
}

// Rejects when the folder or the detection fails; refresh() turns that into "no repo segment".
export async function loadRepo($: EngineInterface): Promise<Repo | undefined> {
  const cwd = await $.session.cwd()
  const copy = await $.vcs.detect({ path: cwd })
  if (!copy) return undefined
  const name = copy.root.split('/').filter(Boolean).pop() ?? copy.root
  // A diff that fails, or is refused (`unknown`), only means we cannot tell: not dirty.
  const diff = await settled(() => $.vcs.diff({ path: copy.root, vcs: copy.vcs, base: 'head', isStatOnly: true }))
  const dirty = (diff?.files?.length ?? 0) > 0
  return { name, branch: copy.branch ?? copy.revision?.slice(0, 7) ?? undefined, dirty }
}

export async function loadModel($: EngineInterface): Promise<string | undefined> {
  const model = await $.session.model()
  return model || undefined
}

export function readUsage(u: { context: Pick<SessionContextUsage, 'percent'>; rateLimits: readonly SessionRateLimit[]; cost?: Pick<SessionCost, 'usd'> }): UsageReading {
  const finite = (n: number | undefined) => (n !== undefined && Number.isFinite(n) ? n : undefined)
  return {
    contextPercent: finite(u.context.percent),
    windows: u.rateLimits
      .filter(w => Number.isFinite(w.percentUsed))
      .map(w => ({ kind: w.kind, percentUsed: w.percentUsed, resetsAt: w.resetsAt })),
    costUsd: finite(u.cost?.usd),
  }
}

export async function loadUsage($: EngineInterface): Promise<UsageReading> {
  return readUsage(await $.session.usage())
}

// Each source on its own: the three reads run together, none can sink the others.
export async function refresh($: EngineInterface, report?: Report): Promise<Snapshot> {
  const [repo, model, usage] = await Promise.all([
    reported('repo', report, () => loadRepo($)),
    reported('model', report, () => loadModel($)),
    reported('usage', report, () => loadUsage($)),
  ])
  return { repo, model, windows: usage?.windows ?? [], contextPercent: usage?.contextPercent, costUsd: usage?.costUsd }
}

export function refreshRepo($: EngineInterface, report?: Report): Promise<Repo | undefined> {
  return reported('repo', report, () => loadRepo($))
}
