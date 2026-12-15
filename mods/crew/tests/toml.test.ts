import { describe, expect, test } from 'claude-code/testing'

import { parseToml } from '../hooks/toml'

const ok = (text: string) => {
  const r = parseToml(text)
  if (!r.ok) throw new Error(`unexpected error line ${r.error.line}: ${r.error.message}`)
  return r.value
}
const err = (text: string) => {
  const r = parseToml(text)
  if (r.ok) throw new Error('expected an error')
  return r.error
}

describe('parseToml values', () => {
  test('a trailing comment after a value', () => expect(ok('a = "x" # c')).toEqual({ a: 'x' }))
  test('a table with an array', () => expect(ok('[defaults]\ncommand = ["claude"]')).toEqual({ defaults: { command: ['claude'] } }))
  test('a dotted table with a literal string', () => expect(ok("[scope.infra]\ncwd = '~/i'")).toEqual({ scope: { infra: { cwd: '~/i' } } }))
  test('a quote escape and a # inside a string', () => expect(ok('s = "a\\"b#c"')).toEqual({ s: 'a"b#c' }))
  test('non-ascii text and a newline escape', () => expect(ok('s = "é\\n"')).toEqual({ s: 'é\n' }))
  test('other escapes', () => expect(ok('s = "\\\\\\t\\u00e9"')).toEqual({ s: '\\\té' }))
  test('a literal string keeps backslashes', () => expect(ok("s = 'a\\nb'")).toEqual({ s: 'a\\nb' }))
  test('a negative integer and a boolean', () => expect(ok('n = -8\nb = true\nc = false')).toEqual({ n: -8, b: true, c: false }))
  test('a multi-line array with comments and a trailing comma', () => {
    expect(ok('a = [\n "x", # one\n "y",\n]')).toEqual({ a: ['x', 'y'] })
  })
  test('an inline table', () => expect(ok('env = { A = "1", B_2 = "x" }')).toEqual({ env: { A: '1', B_2: 'x' } }))
  test('nested arrays are a value, not a table header', () => expect(ok('a = [[1,2],[3]]')).toEqual({ a: [[1, 2], [3]] }))
})

describe('parseToml structure', () => {
  test('empty input', () => expect(ok('')).toEqual({}))
  test('blank and comment-only lines are ignored', () => expect(ok('\n# hi\n  \n# yo\na = 1\n')).toEqual({ a: 1 }))
  test('[a.b] then [a] merge', () => expect(ok('[a.b]\nx = 1\n[a]\ny = 2')).toEqual({ a: { b: { x: 1 }, y: 2 } }))
  test('a header followed by a comment', () => expect(ok('[a] # c\nx = 1')).toEqual({ a: { x: 1 } }))
})

describe('parseToml errors', () => {
  test('table declared twice', () => expect(err('[a]\nx=1\n[a]')).toEqual({ line: 3, message: 'duplicate table a' }))
  test('duplicate key', () => expect(err('x = 1\nx = 2')).toEqual({ line: 2, message: 'duplicate key x' }))
  test('quoted key', () => expect(err('"q" = 1')).toEqual({ line: 1, message: 'quoted keys are not supported' }))
  test('date', () => expect(err('d = 2026-12-15')).toEqual({ line: 1, message: 'dates are not supported' }))
  test('float', () => expect(err('f = 1.5')).toEqual({ line: 1, message: 'floats are not supported' }))
  test('multi-line string', () => expect(err('s = """x"""')).toEqual({ line: 1, message: 'multi-line strings are not supported' }))
  test('array of tables', () => expect(err('[[t]]')).toEqual({ line: 1, message: 'arrays of tables are not supported' }))
  test('unterminated string', () => expect(err('s = "abc')).toEqual({ line: 1, message: 'unterminated string' }))
  test('unterminated array', () => expect(err('a = [1,\n2')).toEqual({ line: 1, message: 'unterminated array' }))
  test('invalid escape', () => expect(err('s = "\\q"')).toEqual({ line: 1, message: 'invalid escape' }))
  test('underscores in numbers', () => {
    expect(err('n = 1_000')).toEqual({ line: 1, message: 'underscores in numbers are not supported' })
  })
  test('text after a value', () => expect(err('k = "x" y')).toEqual({ line: 1, message: 'unexpected text after value' }))
  test('the line points at the construct start', () => expect(err('a = 1\n\nb = [\n1,\n"x"')).toEqual({ line: 3, message: 'unterminated array' }))
})

describe('parseToml strings and escapes', () => {
  test('; inside a string', () => expect(ok('s = "a;b"')).toEqual({ s: 'a;b' }))
  test("' inside a basic string", () => expect(ok('s = "it\'s"')).toEqual({ s: "it's" }))
  test('" inside a literal string', () => expect(ok("s = 'say \"hi\"'")).toEqual({ s: 'say "hi"' }))
  test('# inside a literal string', () => expect(ok("s = 'a#b' # c")).toEqual({ s: 'a#b' }))
  test('a backslash before the closing quote', () => expect(ok('s = "a\\\\"')).toEqual({ s: 'a\\' }))
  test('\\b \\f \\r escapes', () => expect(ok('s = "\\b\\f\\r"')).toEqual({ s: '\b\f\r' }))
  test('a valid surrogate pair', () => expect(ok('s = "\\ud83d\\ude00"')).toEqual({ s: '\u{1F600}' }))
  test('a lone high surrogate', () => expect(err('s = "\\ud83d"')).toEqual({ line: 1, message: 'invalid unicode escape' }))
  test('a lone low surrogate', () => expect(err('s = "\\ude00"')).toEqual({ line: 1, message: 'invalid unicode escape' }))
  test('a raw control character in a basic string', () => {
    expect(err('s = "a\u0001b"')).toEqual({ line: 1, message: 'control characters must be escaped' })
    expect(err('s = "a\u007fb"')).toEqual({ line: 1, message: 'control characters must be escaped' })
  })
  test('a raw control character in a literal string', () => {
    expect(err("s = 'a\u0000b'")).toEqual({ line: 1, message: 'control characters must be escaped' })
  })
  test('a raw tab in a string is fine', () => expect(ok('s = "a\tb"')).toEqual({ s: 'a\tb' }))
})

describe('parseToml input shapes', () => {
  test('CRLF input', () => expect(ok('a = 1\r\n[t]\r\nb = "x" # c\r\nc = [1,\r\n2]\r\n')).toEqual({ a: 1, t: { b: 'x', c: [1, 2] } }))
  test('an unterminated string before CRLF', () => expect(err('s = "abc\r\n')).toEqual({ line: 1, message: 'unterminated string' }))
  test('a leading BOM', () => expect(ok('﻿a = 1')).toEqual({ a: 1 }))
  test('empty array and inline tables', () => expect(ok('a = []\nb = {}\nc = { }')).toEqual({ a: [], b: {}, c: {} }))
  test('tabs as whitespace', () => expect(ok('\t[t]\t\n\ta\t=\t1\t# c\n')).toEqual({ t: { a: 1 } }))
  test('__proto__ and constructor stay own properties', () => {
    const v = ok('[__proto__]\nx = 1\n[constructor]\ny = 2\n__proto__ = 3') as any
    expect(Object.keys(v)).toEqual(['__proto__', 'constructor'])
    expect(Object.getPrototypeOf(v)).toBe(Object.prototype)
    expect(({} as any).x).toBeUndefined()
    expect(Object.prototype.hasOwnProperty.call(v, '__proto__')).toBe(true)
    expect(Object.keys(v.constructor)).toEqual(['y', '__proto__'])
  })
})

describe('parseToml inline tables and arrays', () => {
  test('an unterminated inline table', () => expect(err('a = { x = 1')).toEqual({ line: 1, message: 'unterminated inline table' }))
  test('a trailing comma in an inline table', () => expect(err('a = { x = 1, }').line).toBe(1))
  test('a duplicate key in an inline table', () => expect(err('a = { x = 1, x = 2 }')).toEqual({ line: 1, message: 'duplicate key x' }))
  test('a header extending an inline table', () => expect(err('a = { x = 1 }\n[a]').line).toBe(2))
  test('an error inside a later element of a multi-line array', () => {
    expect(err('a = [\n1,\n2.5,\n]')).toEqual({ line: 3, message: 'floats are not supported' })
  })
})

describe('parseToml numbers and depth', () => {
  test('an out-of-range integer', () => expect(err('n = 9007199254740993')).toEqual({ line: 1, message: 'integer out of range' }))
  test('the largest safe integer', () => expect(ok('n = 9007199254740991')).toEqual({ n: 9007199254740991 }))
  test('leading zeros', () => {
    expect(err('n = 01')).toEqual({ line: 1, message: 'leading zeros are not supported' })
    expect(err('n = -01')).toEqual({ line: 1, message: 'leading zeros are not supported' })
    expect(ok('n = 0')).toEqual({ n: 0 })
  })
  test('info is not a float', () => expect(err('n = info')).toEqual({ line: 1, message: 'invalid value' }))
  test('inf is a float', () => expect(err('n = inf')).toEqual({ line: 1, message: 'floats are not supported' }))
  test('depth 64 parses, 65 is an error', () => {
    expect(parseToml('a = ' + '['.repeat(64) + ']'.repeat(64)).ok).toBe(true)
    expect(err('a = ' + '['.repeat(65) + ']'.repeat(65))).toEqual({ line: 1, message: 'nesting too deep' })
    expect(err('a = ' + '{ a = '.repeat(65) + '1' + ' }'.repeat(65)).message).toBe('nesting too deep')
  })
  test('absurd depth never throws', () => expect(parseToml('a = ' + '['.repeat(100000)).ok).toBe(false))
})
