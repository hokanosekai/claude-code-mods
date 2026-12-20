// A readable stable name for a session, derived from its id: "amber otter". Original word lists.
import { fnv1a } from './hash'

export const ADJ = [
  'amber', 'brisk', 'calm', 'dusty', 'eager', 'faint', 'gentle', 'hazy', 'icy', 'jolly',
  'keen', 'lazy', 'mellow', 'nimble', 'odd', 'plucky', 'quiet', 'rusty', 'sleepy', 'tidy',
  'upbeat', 'vivid', 'witty', 'zesty', 'bold', 'cosy', 'dizzy', 'fuzzy', 'giddy', 'humble',
  'ivory', 'jaunty', 'lucky', 'misty', 'noble', 'proud', 'rapid', 'sunny', 'tame', 'wild',
]
export const NOUN = [
  'otter', 'heron', 'lynx', 'panda', 'moth', 'newt', 'owl', 'pika', 'quail', 'robin',
  'seal', 'tern', 'vole', 'wren', 'yak', 'zebu', 'badger', 'crane', 'dingo', 'egret',
  'finch', 'gecko', 'hare', 'ibex', 'koala', 'lemur', 'mole', 'narwhal', 'ocelot', 'puffin',
  'raven', 'stoat', 'tapir', 'urchin', 'viper', 'walrus', 'xerus', 'bison', 'civet', 'drake',
]

export function pseudoOf(sid: string): string {
  return `${ADJ[fnv1a(`a:${sid}`) % ADJ.length]} ${NOUN[fnv1a(`n:${sid}`) % NOUN.length]}`
}

export type Named = { pid: number; sid: string; arrivedAt: number }

// Names are given once and kept while the session lives: the older of two equal pseudos keeps the plain one, the other gets "#2",
// and the "#2" does not turn plain when the older leaves (same rule as the v1 display name).
export class Pseudos {
  private kept = new Map<number, { key: string; name: string }>()

  assign(sessions: Iterable<Named>): Map<number, string> {
    const list = [...sessions].sort((a, b) => a.arrivedAt - b.arrivedAt || a.pid - b.pid)
    const live = new Set(list.map((s) => s.pid))
    for (const pid of [...this.kept.keys()]) if (!live.has(pid)) this.kept.delete(pid)
    for (const s of list) {
      const key = s.sid || String(s.pid)
      if (this.kept.get(s.pid)?.key === key) continue
      this.kept.delete(s.pid)
      const base = pseudoOf(key)
      const taken = new Set([...this.kept.values()].map((k) => k.name))
      let name = base
      for (let n = 2; taken.has(name); n++) name = `${base} #${n}`
      this.kept.set(s.pid, { key, name })
    }
    return new Map([...this.kept].map(([pid, k]) => [pid, k.name]))
  }
}
