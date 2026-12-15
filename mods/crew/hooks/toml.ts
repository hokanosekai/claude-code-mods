// Strict TOML subset parser, no dependency. Pure: no `$`, no engine calls.
// Supported: [a.b] tables, bare keys, one-line inline tables, basic/literal strings, integers, booleans,
// arrays (multi-line, trailing comma, comments). Everything else is a located error, never a silent guess.

export type TomlValue = string | number | boolean | TomlValue[] | { [k: string]: TomlValue }
export type TomlError = { line: number; message: string }
type Table = { [k: string]: TomlValue }

class Fail {
  constructor(readonly at: number, readonly message: string) {}
}

const has = (t: Table, k: string) => Object.prototype.hasOwnProperty.call(t, k)
const put = (t: Table, k: string, v: TomlValue) => Object.defineProperty(t, k, { value: v, enumerable: true, writable: true, configurable: true })
const isBare = (c: string) => c !== '' && /[A-Za-z0-9_-]/.test(c)
const isControl = (c: string) => c !== '' && ((c < ' ' && c !== '\t') || c === '\x7f')
const ESCAPES = new Map([['"', '"'], ['\\', '\\'], ['n', '\n'], ['t', '\t'], ['b', '\b'], ['f', '\f'], ['r', '\r']])
const MAX_DEPTH = 64

export function parseToml(input: string): { ok: true; value: Record<string, TomlValue> } | { ok: false; error: TomlError } {
  const text = input.charAt(0) === '\uFEFF' ? input.slice(1) : input
  let i = 0
  let depth = 0
  const root: Table = {}
  const declared = new Set<string>() // dotted paths of tables declared by a header
  const sealed = new WeakSet<object>() // inline tables: no later header may extend them

  const fail = (message: string, at = i): never => { throw new Fail(at, message) }
  const eof = () => i >= text.length
  const skipSpaces = () => { while (text[i] === ' ' || text[i] === '\t' || text[i] === '\r') i++ }
  const skipComment = () => { if (text[i] === '#') while (!eof() && text[i] !== '\n') i++ }
  // spaces, newlines and comments: what may sit between statements or array elements
  const skipBlank = () => {
    for (;;) {
      skipSpaces(); skipComment()
      if (text[i] === '\n') i++; else return
    }
  }
  const endOfLine = () => {
    skipSpaces(); skipComment()
    if (!eof() && text[i] !== '\n') fail('unexpected text after value')
  }

  function key(): string {
    if (text[i] === '"' || text[i] === "'") fail('quoted keys are not supported')
    const start = i
    while (isBare(text.charAt(i))) i++
    if (i === start) fail('invalid key')
    return text.slice(start, i)
  }

  function basicString(): string {
    const start = i
    let out = ''
    i++
    for (;;) {
      const c = text.charAt(i)
      if (c === '' || c === '\n' || (c === '\r' && text[i + 1] === '\n')) fail('unterminated string', start)
      if (c === '"') { i++; return out }
      if (c !== '\\') {
        if (isControl(c)) fail('control characters must be escaped')
        out += c; i++; continue
      }
      const e = text.charAt(i + 1)
      const plain = ESCAPES.get(e)
      if (plain !== undefined) { out += plain; i += 2; continue }
      if (e !== 'u') fail('invalid escape')
      const code = hex4(i + 2)
      if (code < 0) fail('invalid escape')
      if (code >= 0xd800 && code <= 0xdbff) { // a high surrogate must be followed by an escaped low one
        const low = text.startsWith('\\u', i + 6) ? hex4(i + 8) : -1
        if (low < 0xdc00 || low > 0xdfff) fail('invalid unicode escape')
        out += String.fromCharCode(code, low)
        i += 12
        continue
      }
      if (code >= 0xdc00 && code <= 0xdfff) fail('invalid unicode escape')
      out += String.fromCharCode(code)
      i += 6
    }
  }

  const hex4 = (at: number) => /^[0-9A-Fa-f]{4}$/.test(text.slice(at, at + 4)) ? parseInt(text.slice(at, at + 4), 16) : -1

  function literalString(): string {
    const start = i
    const close = text.indexOf("'", i + 1)
    const nl = text.indexOf('\n', i + 1)
    if (close < 0 || (nl >= 0 && nl < close)) fail('unterminated string', start)
    const out = text.slice(i + 1, close)
    if (out.split('').some(isControl)) fail('control characters must be escaped')
    i = close + 1
    return out
  }

  function scalar(): TomlValue {
    const start = i
    while (!eof() && !' \t\r\n,]}#'.includes(text.charAt(i))) i++
    const tok = text.slice(start, i)
    if (tok === 'true') return true
    if (tok === 'false') return false
    if (/^[+-]?0[0-9]+$/.test(tok)) fail('leading zeros are not supported', start)
    if (/^[+-]?[0-9]+$/.test(tok)) return Number.isSafeInteger(Number(tok)) ? Number(tok) : fail('integer out of range', start)
    if (/^[+-]?[0-9_]+$/.test(tok) && /[0-9]/.test(tok)) fail('underscores in numbers are not supported', start)
    if (/^\d{4}-\d\d-\d\d/.test(tok) || /^\d\d:\d\d/.test(tok)) fail('dates are not supported', start)
    if (/^[+-]?(\d+\.\d+([eE][+-]?\d+)?|\d+[eE][+-]?\d+|inf|nan)$/.test(tok)) fail('floats are not supported', start)
    return fail('invalid value', start)
  }

  function array(): TomlValue[] {
    const start = i
    if (++depth > MAX_DEPTH) fail('nesting too deep', start)
    const out: TomlValue[] = []
    i++
    for (;;) {
      skipBlank()
      if (eof()) fail('unterminated array', start)
      if (text[i] === ']') { i++; depth--; return out }
      out.push(value())
      skipBlank()
      if (eof()) fail('unterminated array', start)
      if (text[i] === ',') i++
      else if (text[i] !== ']') fail('expected "," or "]" in array')
    }
  }

  function inlineTable(): Table {
    const start = i
    const out: Table = {}
    if (++depth > MAX_DEPTH) fail('nesting too deep', start)
    sealed.add(out)
    i++
    skipSpaces()
    if (text[i] === '}') { i++; depth--; return out }
    for (;;) {
      skipSpaces()
      if (eof() || text[i] === '\n') fail('unterminated inline table', start)
      const at = i
      const k = key()
      if (has(out, k)) fail(`duplicate key ${k}`, at)
      skipSpaces()
      if (text[i] !== '=') fail('expected "="')
      i++
      put(out, k, value())
      skipSpaces()
      if (text[i] === ',') { i++; continue }
      if (text[i] === '}') { i++; depth--; return out }
      fail('unterminated inline table', start)
    }
  }

  function value(): TomlValue {
    skipSpaces()
    const c = text[i]
    if (c === '"') return text.startsWith('"""', i) ? fail('multi-line strings are not supported') : basicString()
    if (c === "'") return text.startsWith("'''", i) ? fail('multi-line strings are not supported') : literalString()
    if (c === '[') return array()
    if (c === '{') return inlineTable()
    return scalar()
  }

  function header(): { table: Table; path: string[] } {
    if (text[i + 1] === '[') fail('arrays of tables are not supported')
    i++
    const path: string[] = []
    for (;;) {
      skipSpaces()
      path.push(key())
      skipSpaces()
      if (text[i] === '.') { i++; continue }
      if (text[i] === ']') { i++; break }
      fail('invalid table header')
    }
    const table = path.reduce<Table>((t, seg) => {
      if (has(t, seg) && (typeof t[seg] !== 'object' || Array.isArray(t[seg]) || sealed.has(t[seg] as Table))) fail(`duplicate key ${seg}`)
      if (!has(t, seg)) put(t, seg, {})
      return t[seg] as Table
    }, root)
    return { table, path }
  }

  try {
    let current = root
    for (;;) {
      skipBlank()
      if (eof()) return { ok: true, value: root }
      if (text[i] === '[') {
        const at = i
        const h = header()
        const name = h.path.join('.')
        if (declared.has(name)) fail(`duplicate table ${name}`, at)
        declared.add(name)
        current = h.table
      } else {
        const at = i
        const k = key()
        if (has(current, k)) fail(`duplicate key ${k}`, at)
        skipSpaces()
        if (text[i] !== '=') fail('expected "="')
        i++
        put(current, k, value())
      }
      endOfLine()
    }
  } catch (e) {
    if (!(e instanceof Fail)) throw e
    return { ok: false, error: { line: text.slice(0, e.at).split('\n').length, message: e.message } }
  }
}
