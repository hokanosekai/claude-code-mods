// Server-sent events to every open page.
export class Hub {
  private clients = new Set<ReadableStreamDefaultController<Uint8Array>>()
  private enc = new TextEncoder()

  stream(signal?: AbortSignal): ReadableStream<Uint8Array> {
    let ctrl: ReadableStreamDefaultController<Uint8Array> | undefined
    return new ReadableStream<Uint8Array>({
      start: (c) => {
        ctrl = c
        if (signal?.aborted) {
          c.close()
          return
        }
        this.clients.add(c)
        signal?.addEventListener('abort', () => this.clients.delete(c), { once: true })
        c.enqueue(this.enc.encode(': open\n\n'))
      },
      cancel: () => {
        if (ctrl) this.clients.delete(ctrl)
      },
    })
  }

  send(event: string, data: unknown): void {
    const msg = this.enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
    for (const c of this.clients) {
      try {
        c.enqueue(msg)
      } catch {
        this.clients.delete(c)
      }
    }
  }

  get size(): number {
    return this.clients.size
  }
}
