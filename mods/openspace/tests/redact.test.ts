import { describe, expect, test } from 'claude-code/testing'

import { lastSegment, redact } from '../hooks/redact'

describe('redact', () => {
  test('control characters become spaces and runs of space collapse', () => expect(redact('a\u0000\nb\t\tc')).toBe('a b c'))
  test('API keys, GitHub tokens and JWTs are masked', () => {
    expect(redact('use sk-ant-abcdefghijklmnopqrstu now')).toBe('use *** now')
    expect(redact('ghp_abcdefghijklmnopqrstuvwxyz0123')).toBe('***')
    expect(redact('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.abcdefghijklmn')).toBe('***')
  })
  test('credentials in URLs and key=value secrets are masked', () => {
    expect(redact('clone https://bob:hunter2@git.example/x')).toBe('clone https://***@git.example/x')
    expect(redact('password=hunter2 then')).toBe('*** then')
  })
  test('long hex strings are masked', () => expect(redact('id 0123456789abcdef0123456789abcdef')).toBe('id ***'))
  test('cut to the limit with an ellipsis', () => expect(redact('x'.repeat(100), 10)).toBe(`${'x'.repeat(9)}…`))
  test('lastSegment keeps the folder name only', () => {
    expect(lastSegment('/home/me/code/infra/')).toBe('infra')
    expect(lastSegment('C:\\work\\tensai')).toBe('tensai')
    expect(lastSegment('')).toBe('')
  })
  test('home folders become ~/, at the end of the string too', () => {
    expect(redact('/home/bob/code/app')).toBe('~/code/app')
    expect(redact('open /Users/alice/x.ts now')).toBe('open ~/x.ts now')
    expect(redact('C:\\Users\\carol\\src')).toBe('~/src')
    expect(redact('/home/bob')).toBe('~')
    expect(redact('/Users/alice/')).toBe('~/')
    expect(redact('/srv/home/bob/x')).toBe('/srv/home/bob/x')
  })
})
