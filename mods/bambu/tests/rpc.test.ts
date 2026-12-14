import { describe, expect, test } from 'claude-code/testing'

import { rpcAttach, rpcCall, rpcDetach, rpcLiveToken, rpcOnResult } from '../hooks/rpc'

const never = () => new Promise<void>(() => {})

function fake(onSend: (req: any) => void, sleep: () => Promise<void> = never) {
  const sent: any[] = []
  const $: any = {
    clock: { sleep },
    process: { send: async ({ token, text }: any) => { const r = JSON.parse(text.trim()); sent.push({ token, r }); onSend(r) } },
  }
  return { $, sent }
}

describe('rpc', () => {
  test('a result answers the call that asked', async () => {
    rpcAttach('t1')
    const { $, sent } = fake(r => rpcOnResult({ id: r.id, result: { x: 1 } }))
    expect(await rpcCall($, 'm', { a: 1 })).toEqual({ ok: true, result: { x: 1 } })
    expect(sent[0].token).toBe('t1')
    expect(sent[0].r.method).toBe('m')
    expect(sent[0].r.params).toEqual({ a: 1 })
  })
  test('an error answer is normalized and bounded', async () => {
    rpcAttach('t1')
    const { $ } = fake(r => rpcOnResult({ id: r.id, error: { code: 'busy', message: 'x'.repeat(1000) } }))
    const o = await rpcCall($, 'm', {})
    expect(o.ok).toBe(false)
    if (!o.ok) {
      expect(o.error.code).toBe('busy')
      expect(o.error.message.length).toBe(300)
    }
  })
  test('no answer in time: timeout', async () => {
    rpcAttach('t1')
    const { $ } = fake(() => {}, async () => {})
    const o = await rpcCall($, 'm', {}, 50)
    expect(o).toMatchObject({ ok: false, error: { code: 'timeout' } })
  })
  test('without a child: helper_gone, nothing sent', async () => {
    rpcDetach()
    const { $, sent } = fake(() => {})
    expect(await rpcCall($, 'm', {})).toMatchObject({ ok: false, error: { code: 'helper_gone' } })
    expect(sent.length).toBe(0)
    expect(rpcLiveToken()).toBeNull()
  })
  test('the child ending fails the waiting call at once', async () => {
    rpcAttach('t1')
    const { $ } = fake(() => rpcDetach())
    expect(await rpcCall($, 'm', {})).toMatchObject({ ok: false, error: { code: 'helper_gone' } })
  })
  test('an answer nobody asked for is ignored', async () => {
    rpcAttach('t1')
    rpcOnResult({ id: 'r999', result: 1 })
    const { $ } = fake(r => { rpcOnResult({ id: 'forged', result: 0 }); rpcOnResult({ id: r.id, result: 2 }) })
    expect(await rpcCall($, 'm', {})).toEqual({ ok: true, result: 2 })
  })
  test('a send that throws is helper_gone', async () => {
    rpcAttach('t1')
    const $: any = { clock: { sleep: never }, process: { send: async () => { throw new Error('closed') } } }
    expect(await rpcCall($, 'm', {})).toMatchObject({ ok: false, error: { code: 'helper_gone' } })
  })
})

describe('rpc hostile answers', () => {
  test('a res with neither result nor error is bad_response', async () => {
    rpcAttach('t1')
    const { $ } = fake(r => rpcOnResult({ id: r.id }))
    expect(await rpcCall($, 'm', {})).toMatchObject({ ok: false, error: { code: 'bad_response' } })
  })
  test('error code and message are control-cleaned', async () => {
    rpcAttach('t1')
    const { $ } = fake(r => rpcOnResult({ id: r.id, error: { code: 'bu‮sy', message: 'a\nb​c' } }))
    const o = await rpcCall($, 'm', {})
    expect(o).toMatchObject({ ok: false, error: { code: 'bu sy', message: 'a b c' } })
  })
})
