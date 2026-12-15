import { describe, expect, test } from 'claude-code/testing'

import { quote, shellKind, type ShellKind } from '../hooks/quote'

// Test-only parser implementing the exact single-quote rules of each shell.
function unquote(kind: ShellKind, s: string): string[] {
  const out: string[] = []
  let cur: string | null = null
  let i = 0
  while (i < s.length) {
    const c = s[i]
    if (c === ' ' && cur !== null) {
      out.push(cur)
      cur = null
      i++
    } else if (c === "'") {
      cur = cur ?? ''
      i++
      while (i < s.length && s[i] !== "'") {
        if (kind === 'fish' && s[i] === '\\' && (s[i + 1] === '\\' || s[i + 1] === "'")) {
          cur += s[i + 1]
          i += 2
        } else cur += s[i++]
      }
      if (i >= s.length) throw new Error('unterminated quote')
      i++
    } else if (kind === 'posix' && c === '\\') {
      cur = (cur ?? '') + s[i + 1]
      i += 2
    } else throw new Error(`unquoted char ${c} at ${i}`)
  }
  if (cur !== null) out.push(cur)
  return out
}

function mulberry32(seed: number) {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

describe('shellKind', () => {
  test('fish by basename', () => {
    expect(shellKind('/usr/bin/fish')).toBe('fish')
    expect(shellKind('fish')).toBe('fish')
  })
  test('others are posix', () => {
    expect(shellKind('/bin/bash')).toBe('posix')
    expect(shellKind('/usr/bin/zsh')).toBe('posix')
  })
})

describe('quote vectors', () => {
  test('posix plain', () => expect(quote('posix', ['env', 'A=1'])).toBe("'env' 'A=1'"))
  test('posix apostrophe', () => expect(quote('posix', ["it's"])).toBe("'it'\\''s'"))
  test('fish apostrophe', () => expect(quote('fish', ["it's"])).toBe("'it\\'s'"))
  test('fish backslash', () => expect(quote('fish', ['a\\b'])).toBe("'a\\\\b'"))
  test('dash arg', () => {
    expect(quote('posix', ['-n'])).toBe("'-n'")
    expect(quote('fish', ['-n'])).toBe("'-n'")
  })
  test('empty arg', () => {
    expect(quote('posix', [''])).toBe("''")
    expect(quote('fish', [''])).toBe("''")
  })
})

describe('quote fuzz', () => {
  const alphabet = [...'abcdefghijklmnopqrstuvwxyz'].concat([';', '&', '|', '$', '`', "'", '"', '\\', '\n', '%', '^', ' ', '-', '*'])
  for (const kind of ['posix', 'fish'] as ShellKind[]) {
    test(`${kind} round trip`, () => {
      const rnd = mulberry32(1234)
      for (let n = 0; n < 200; n++) {
        const argv: string[] = []
        const count = 1 + Math.floor(rnd() * 5)
        for (let k = 0; k < count; k++) {
          let a = ''
          const len = Math.floor(rnd() * 13)
          for (let j = 0; j < len; j++) a += alphabet[Math.floor(rnd() * alphabet.length)]
          argv.push(a)
        }
        expect(unquote(kind, quote(kind, argv))).toEqual(argv)
      }
    })
  }
})
