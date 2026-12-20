import { describe, expect, test } from 'claude-code/testing'

import { commandText } from '../hooks/command'
import { Outbox } from '../hooks/send'

const $of = (status: number | null, dropped = 0) => ({
  http: { fetch: async () => { if (status === null) throw new Error('refused'); return { status, ok: false, headers: {}, text: '' } } },
  store: { get: async () => dropped },
})
const ctx = (token: string) => ({ tracker: null as any, outbox: new Outbox(1, 1), port: 7477, token, lastOk: null, flushing: false, sid: 's' })

describe('/openspace', () => {
  test('a 401 from /state means the daemon runs', async () => {
    const text = await commandText($of(401, 3), ctx('abc'))
    expect(text).toContain('daemon: running on 127.0.0.1:7477')
    expect(text).toContain('token: read')
    expect(text).toContain('events dropped: 3')
  })
  test('never prints the token or a pairing link', async () => {
    const text = await commandText($of(401), ctx('secret-token-value'))
    expect(text).not.toContain('secret-token-value')
    expect(text).not.toContain('/pair')
  })
  test('unreachable daemon and missing token are said plainly', async () => {
    const text = await commandText($of(null), ctx(''))
    expect(text).toContain('daemon: unreachable')
    expect(text).toContain('token: missing')
  })
  test('no context: the mod did not start here', async () => expect(await commandText($of(401), null)).toContain('not running in this session'))
})
