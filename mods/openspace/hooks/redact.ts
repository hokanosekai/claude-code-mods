// Everything text-like that leaves the mod goes through here: no control characters, no secrets, bounded length.
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g
const PEM = /-----BEGIN [A-Z0-9 ]+-----[\s\S]*?-----END [A-Z0-9 ]+-----/g
const MAX_IN = 4096
const URL_USERINFO = /(?<![a-z0-9+.-])([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi
// A home folder names its owner: /home/x/, /Users/x/ and C:\Users\x\ become ~/
const HOME_POSIX = /(?<![A-Za-z0-9_.-])\/(?:home|Users)\/[^/\s]+(?=\/|$|\s)/g
const HOME_WIN = /\b[A-Za-z]:\\Users\\[^\\/\s]+(?:[\\/]|$)/gi
const SECRETS: RegExp[] = [
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}/g,
  /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{10,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bglpat-[A-Za-z0-9_-]{16,}/g,
  /\bnpm_[A-Za-z0-9]{30,}/g,
  /\bAIza[0-9A-Za-z_-]{35,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
  /(?<![A-Za-z0-9_])[A-Za-z0-9_]*(?:password|passwd|secret|token|api[_-]?key)\s*[:=]\s*\S+/gi,
  /\b[A-Fa-f0-9]{32,}\b/g,
]

export function redact(s: string, max = 80): string {
  // bound the work first: cut by code point, never in the middle of a pair
  const head = s.length > MAX_IN * 2 ? s.slice(0, MAX_IN * 2) : s
  const bounded = Array.from(head).slice(0, MAX_IN).join('')
  let out = bounded.replace(HOME_POSIX, '~').replace(HOME_WIN, (m) => (/[\\/]$/.test(m) ? '~/' : '~')).replace(PEM, '***').replace(CONTROL, ' ').replace(URL_USERINFO, '$1***@')
  for (const re of SECRETS) out = out.replace(re, '***')
  out = out.replace(/\s+/g, ' ').trim()
  const cps = Array.from(out)
  return cps.length > max ? `${cps.slice(0, max - 1).join('')}…` : out
}

export function lastSegment(path: string): string {
  const parts = path.split(/[\\/]+/).filter(Boolean)
  return parts[parts.length - 1] ?? ''
}
