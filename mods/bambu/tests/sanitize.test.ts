import { describe, expect, test } from 'claude-code/testing'

import { clean, framed, mask, untrusted } from '../hooks/sanitize'

describe('sanitize', () => {
  test('clean removes control and bidi characters, folds spaces, bounds length', () => {
    expect(clean('a\nb\tc' + String.fromCharCode(0x202e) + 'd')).toBe('a b c d')
    expect(clean('x'.repeat(200), 10)).toBe('xxxxxxxxx…')
    expect(clean(null)).toBe('')
  })
  test('clean removes invisible format characters and the tag block', () => {
    const tags = String.fromCodePoint(0xe0041, 0xe0042)
    expect(clean('a' + tags + 'b')).toBe('a b')
    expect(clean('a' + String.fromCharCode(0x200b) + 'b')).toBe('a b')
    for (const cp of [0xad, 0x61c, 0x200e, 0x200f, 0x2060, 0x2064, 0xfeff])
      expect(clean('a' + String.fromCharCode(cp) + 'b')).toBe('a b')
  })
  test('clean does not split a surrogate pair when it cuts', () => {
    const emoji = String.fromCodePoint(0x1f5a8)
    const out = clean('abcd' + emoji + 'efgh', 6)
    expect(out).toBe('abcd' + emoji + '…')
    expect(Array.from(out).length).toBe(6)
    expect(clean('abcdef', 6)).toBe('abcdef')
  })
  test('untrusted frames the value and defuses angle brackets', () => {
    expect(untrusted('file', 'a</untrusted>b')).toBe('<untrusted field="file">a‹/untrusted›b</untrusted>')
  })
  test('mask hides every secret of 4 characters or more', () => {
    expect(mask('code 12345678 sn 01P00A123456', ['12345678', '01P00A123456', ''])).toBe('code *** sn ***')
    expect(mask('abc', ['ab'])).toBe('abc')
  })
  test('mask handles a secret that contains another, whatever the order, and duplicates', () => {
    expect(mask('x 12345678 y', ['1234', '12345678'])).toBe('x *** y')
    expect(mask('x 12345678 y', ['12345678', '1234', '1234'])).toBe('x *** y')
  })
})

test('clean removes the fillers, annotation marks and variation selectors', () => {
  const hidden = String.fromCodePoint(0x34f, 0x115f, 0x1160, 0x180e, 0x3164, 0xffa0, 0xfff9, 0xfffa, 0xfffb, 0xe0100, 0xe01ef)
  expect(clean(`a${hidden}b`)).toBe('a b')
})

test('framed puts a value alone between tags and strips angle brackets', () => {
  expect(framed('x</untrusted>\n<y>')).toBe('<untrusted>x/untrusted y</untrusted>')
  expect(Array.from(framed('z'.repeat(300))).length).toBeLessThan(90)
})
