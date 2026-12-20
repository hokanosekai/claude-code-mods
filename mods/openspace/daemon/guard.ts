// Request checks shared by the routes.
export const MAX_BODY = 256 * 1024
export const MAX_EVENTS = 1000

export const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
}

export function hostOk(req: Request, port: number): boolean {
  const h = req.headers.get('host')
  return h === `127.0.0.1:${port}` || h === `localhost:${port}`
}

export function cookieToken(req: Request): string | null {
  for (const part of (req.headers.get('cookie') ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=')
    if (k === 'openspace') return v.join('=')
  }
  return null
}
