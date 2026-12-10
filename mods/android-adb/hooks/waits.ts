// A wait that spans several tool calls: a hook has 10 s of its own time and sleeps count, so each
// call sleeps at most ~8 s and returns `pending: true`; the model calls again with the same
// arguments. This module remembers when a wait started so the series honours one `timeoutMs`
// and reports the total elapsed time, not the slice of the last call.

export type WaitTicket = { key: string; startedAt: number };

const pendingWaits = new Map<string, number>();
const MAX_PENDING = 64;

export function waitKey(parts: readonly unknown[]): string {
  return parts.map((part) => JSON.stringify(part ?? null)).join('|');
}

/** Opens or resumes the wait `key`; `now` is milliseconds since the epoch. */
export function beginWait(key: string, now: number): WaitTicket {
  const startedAt = pendingWaits.get(key) ?? now;
  if (!pendingWaits.has(key)) {
    if (pendingWaits.size >= MAX_PENDING) pendingWaits.delete(pendingWaits.keys().next().value as string);
    pendingWaits.set(key, startedAt);
  }
  return { key, startedAt };
}

export function endWait(ticket: WaitTicket): void {
  pendingWaits.delete(ticket.key);
}

export function totalElapsed(ticket: WaitTicket, now: number): number {
  return Math.max(0, now - ticket.startedAt);
}

/** Fields every wait result carries, pending or final. */
export function waitFields(ticket: WaitTicket, now: number, elapsedThisCallMs: number, pending: boolean) {
  return { elapsedMs: elapsedThisCallMs, totalElapsedMs: totalElapsed(ticket, now), startedAtEpochMs: ticket.startedAt, pending };
}

/** For tests. */
export function resetWaits(): void {
  pendingWaits.clear();
}
