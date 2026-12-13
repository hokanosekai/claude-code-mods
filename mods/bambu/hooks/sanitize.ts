// Strings that come from the printer or a file are untrusted: cleaned, bounded, framed before Claude reads them.

// C0/C1 controls, line/paragraph separators, bidi overrides and isolates.
const CONTROL = /[\u{0}-\u{1f}\u{7f}-\u{9f}\u{2028}\u{2029}\u{202a}-\u{202e}\u{2066}-\u{2069}]/gu

export function clean(s: string | null | undefined, max = 120): string {
  if (typeof s !== 'string') return ''
  const t = s.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim()
  return t.length > max ? t.slice(0, max - 1) + '…' : t
}

// For tool results only: the value reads as data, and cannot close its own frame.
export function untrusted(field: string, s: string | null | undefined): string {
  const v = clean(s).replace(/</g, '‹').replace(/>/g, '›')
  return `<untrusted field="${field}">${v}</untrusted>`
}

// Replaces each secret (4+ characters) by ***. Short or empty values are ignored.
export function mask(text: string, secrets: readonly string[]): string {
  let out = text
  for (const s of secrets) if (s.length >= 4) out = out.split(s).join('***')
  return out
}
