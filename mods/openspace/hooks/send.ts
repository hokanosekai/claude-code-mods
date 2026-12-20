// Buffers wire events and sends them to the daemon. A failure drops the batch: the next heartbeat resynchronises.
import type { Body, WireEvent } from '../shared/wire'
import type { Tracker } from './tracker'

export const CAP = 500

export type Ctx = { tracker: Tracker; outbox: Outbox; port: number; token: string; lastOk: boolean | null; flushing: boolean; again?: boolean; sid: string }

export class Outbox {
  private buf: WireEvent[] = []
  private seq = 0
  overflow = 0

  constructor(readonly pid: number, readonly epoch: number) {}

  push(sid: string, b: Body | null): void {
    if (!b) return
    this.buf.push({ ...b, pid: this.pid, sid, epoch: this.epoch, seq: this.seq++ } as WireEvent)
    if (this.buf.length > CAP) {
      const extra = this.buf.length - CAP
      this.buf.splice(0, extra)
      this.overflow += extra
    }
  }

  take(): WireEvent[] {
    const out = this.buf
    this.buf = []
    return out
  }

  get size(): number {
    return this.buf.length
  }
}

export async function addDropped($: any, n: number): Promise<void> {
  try {
    const v = Number((await $.store.get('dropped')) ?? 0)
    await $.store.set('dropped', (Number.isFinite(v) ? v : 0) + n)
  } catch {
    // a counter that cannot be stored is not worth a failure
  }
}

// A flush asked for while another is in flight runs once more when that one ends, so a late batch is not left behind.
export async function flush($: any, ctx: Ctx): Promise<void> {
  if (ctx.flushing) {
    ctx.again = true
    return
  }
  ctx.flushing = true
  try {
    await flushOnce($, ctx)
  } finally {
    ctx.flushing = false
  }
  if (ctx.again) {
    ctx.again = false
    if (ctx.outbox.size > 0) await flush($, ctx)
  }
}

async function flushOnce($: any, ctx: Ctx): Promise<void> {
  if (ctx.outbox.overflow > 0) {
    const n = ctx.outbox.overflow
    ctx.outbox.overflow = 0
    await addDropped($, n)
  }
  if (ctx.outbox.size === 0) return
  const batch = ctx.outbox.take()
  try {
    const r = await $.http.fetch(`http://127.0.0.1:${ctx.port}/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Openspace-Token': ctx.token },
      body: JSON.stringify(batch),
      timeoutMs: 2000,
    })
    ctx.lastOk = r.status === 204
    if (!ctx.lastOk) await addDropped($, batch.length)
  } catch {
    ctx.lastOk = false
    await addDropped($, batch.length)
  }
}
