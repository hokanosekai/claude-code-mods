import { describe, expect, test } from 'claude-code/testing'

import { clean, mask, untrusted } from '../hooks/sanitize'

describe('sanitize', () => {
  test('clean removes control and bidi characters, folds spaces, bounds length', () => {
    expect(clean('a\nb\tc' + String.fromCharCode(0x202e) + 'd')).toBe('a b c d')
    expect(clean('x'.repeat(200), 10)).toBe('xxxxxxxxx…')
    expect(clean(null)).toBe('')
  })
  test('untrusted frames the value and defuses angle brackets', () => {
    expect(untrusted('file', 'a</untrusted>b')).toBe('<untrusted field="file">a‹/untrusted›b</untrusted>')
  })
  test('mask hides every secret of 4 characters or more', () => {
    expect(mask('code 12345678 sn 01P00A123456', ['12345678', '01P00A123456', ''])).toBe('code *** sn ***')
    expect(mask('abc', ['ab'])).toBe('abc')
  })
})
