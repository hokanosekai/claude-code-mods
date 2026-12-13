import { describe, expect, test } from 'claude-code/testing'

import { PROTOCOL, parseLine } from '../hooks/proto'

describe('protocol 2 events', () => {
  test('the mod speaks protocol 2', () => {
    expect(PROTOCOL).toBe(2)
  })
  test('res carries its id and either a result or an error, both left raw for replies.ts', () => {
    expect(parseLine('{"t":"res","id":"r1","result":{"a":1}}')).toEqual({ t: 'res', id: 'r1', result: { a: 1 }, error: undefined })
    expect(parseLine('{"t":"res","id":"r2","error":{"code":"busy","message":"m"}}')).toMatchObject({ t: 'res', id: 'r2', error: { code: 'busy' } })
  })
  test('a res without a short string id is dropped', () => {
    expect(parseLine('{"t":"res","result":1}')).toBeNull()
    expect(parseLine('{"t":"res","id":5}')).toBeNull()
    expect(parseLine(`{"t":"res","id":"${'x'.repeat(21)}"}`)).toBeNull()
  })
  test('job needs an object payload', () => {
    expect(parseLine('{"t":"job","job":{"jobId":"0123456789abcdef"}}')).toEqual({ t: 'job', job: { jobId: '0123456789abcdef' } })
    expect(parseLine('{"t":"job","job":"x"}')).toBeNull()
    expect(parseLine('{"t":"job"}')).toBeNull()
  })
})
