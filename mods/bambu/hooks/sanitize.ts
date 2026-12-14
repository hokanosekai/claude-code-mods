// Strings that come from the printer or a file are untrusted: cleaned, bounded, framed before Claude reads them.

// C0/C1 controls, soft hyphen, Arabic letter mark, zero-width and directional marks, line/paragraph separators,
// bidi embeddings/overrides/isolates, word joiner and invisible operators, BOM, the tag block, the combining grapheme
// joiner, Hangul and Mongolian fillers, interlinear annotation marks and variation selectors supplement.
const CONTROL =
  /[\u{0}-\u{1f}\u{7f}-\u{9f}\u{ad}\u{61c}\u{200b}-\u{200f}\u{2028}\u{2029}\u{202a}-\u{202e}\u{2060}-\u{2064}\u{2066}-\u{2069}\u{feff}\u{e0000}-\u{e007f}\u{34f}\u{115f}\u{1160}\u{180e}\u{3164}\u{ffa0}\u{fff9}-\u{fffb}\u{e0100}-\u{e01ef}]/gu

export function clean(s: string | null | undefined, max = 120): string {
  if (typeof s !== 'string') return ''
  const t = s.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim()
  // Count and cut by code point: a cut must not split a surrogate pair.
  const chars = Array.from(t)
  return chars.length > max ? chars.slice(0, max - 1).join('') + '…' : t
}

// For tool results only: the value reads as data, and cannot close its own frame.
export function untrusted(field: string, s: string | null | undefined, max = 120): string {
  const v = clean(s, max).replace(/</g, '‹').replace(/>/g, '›')
  return `<untrusted field="${field}">${v}</untrusted>`
}

// For a line of a confirmation question: one untrusted value on its own line, cleaned, bounded, unable to close its frame.
export function framed(s: string | null | undefined, max = 60): string {
  return `<untrusted>${clean(s, max).replace(/[<>]/g, '')}</untrusted>`
}

// Replaces each secret (4+ characters) by ***, longest first so a secret inside another leaves nothing behind.
// Short or empty values are ignored.
export function mask(text: string, secrets: readonly string[]): string {
  let out = text
  const todo = [...new Set(secrets)].filter(s => s.length >= 4).sort((a, b) => b.length - a.length)
  for (const s of todo) out = out.split(s).join('***')
  return out
}
