// Shortest path on the cell grid, 4 directions.
export type Cell = { x: number; y: number }

export function bfs(walk: (x: number, y: number) => boolean, from: Cell, to: Cell): Cell[] | null {
  if (!walk(to.x, to.y)) return null
  const key = (c: Cell) => `${c.x},${c.y}`
  const prev = new Map<string, Cell | null>([[key(from), null]])
  const queue: Cell[] = [from]
  while (queue.length > 0) {
    const c = queue.shift()!
    if (c.x === to.x && c.y === to.y) {
      const out: Cell[] = []
      let k: Cell | null = c
      while (k) {
        out.unshift(k)
        k = prev.get(key(k)) ?? null
      }
      return out
    }
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const n = { x: c.x + dx, y: c.y + dy }
      if (!prev.has(key(n)) && walk(n.x, n.y)) {
        prev.set(key(n), c)
        queue.push(n)
      }
    }
  }
  return null
}
