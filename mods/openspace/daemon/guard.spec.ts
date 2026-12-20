import { describe, expect, test } from 'bun:test'

import { cookieToken, hostOk } from './guard'

const req = (headers: Record<string, string>) => new Request('http://127.0.0.1:7477/state', { headers })

describe('guard', () => {
  test('only 127.0.0.1 and localhost on our port pass', () => {
    expect(hostOk(req({ host: '127.0.0.1:7477' }), 7477)).toBe(true)
    expect(hostOk(req({ host: 'localhost:7477' }), 7477)).toBe(true)
    expect(hostOk(req({ host: 'evil.example:7477' }), 7477)).toBe(false)
    expect(hostOk(req({ host: '127.0.0.1:9999' }), 7477)).toBe(false)
  })
  test('the openspace cookie is read among others', () => {
    expect(cookieToken(req({ cookie: 'a=1; openspace=abc=; b=2' }))).toBe('abc=')
    expect(cookieToken(req({}))).toBeNull()
  })
})
