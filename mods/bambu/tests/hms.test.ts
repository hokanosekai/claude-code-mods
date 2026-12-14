import { describe, expect, test } from 'claude-code/testing'

import { loadHms, meaningOf, normCode, setStudioDir } from '../hooks/hms'
import { runErrorInfo } from '../hooks/tools'
import { statusReport } from '../hooks/render'
import { NOW, printing } from './fixtures'

const table = (hms: [string, string][], err: [string, string][] = []) =>
  JSON.stringify({ data: { device_hms: { en: hms.map(([ecode, intro]) => ({ ecode, intro })) }, device_error: { en: err.map(([ecode, intro]) => ({ ecode, intro })) } }, result: 0 })

// A fake $ over an in-memory folder: only fs.list, fs.read, env.get and a process.run that never finds uname.
function fake(files: Record<string, string | { size: number }>, env: Record<string, string> = { HOME: '/h' }) {
  const reads: string[] = []
  const $: any = {
    env: { get: async (n: string) => env[n] },
    process: { run: async () => { throw new Error('no uname') } },
    fs: {
      list: async (dir: string) => {
        const names = Object.keys(files).filter(f => f.startsWith(dir + '/')).map(f => f.slice(dir.length + 1))
        if (names.length === 0) throw new Error('ENOENT')
        return names.map(name => {
          const v = files[`${dir}/${name}`]!
          return { name, kind: 'file', size: typeof v === 'string' ? v.length : v.size, mtimeMs: 0, isLink: false }
        })
      },
      read: async (p: string) => {
        reads.push(p)
        const v = files[p]
        if (typeof v !== 'string') throw new Error('ENOENT')
        return v
      },
    },
  }
  return { $, reads }
}

const DIR = '/h/.config/BambuStudio/hms'
const t = (name: string, fn: () => unknown) => test(name, async () => { setStudioDir(''); await fn() })

describe('hms', () => {
  t('code normalisation', () => {
    expect(normCode('0300_0100_0001_0007')).toBe('0300010000010007')
    expect(normCode('0700_8012')).toBe('07008012')
    expect(normCode('07038012')).toBe('07038012')
    expect(normCode('0300_0100_0001_000g')).toBeNull()
    expect(normCode('0300')).toBeNull()
    expect(normCode(12345678)).toBeNull()
  })

  t('a good file gives the meaning of an HMS code and of a print error', async () => {
    const f = fake({ [`${DIR}/hms_en_01S.json`]: table([['0704220000020025', 'AMS E slot 3 feed resistance is too high.']], [['07038012', 'Failed to get AMS mapping table.']]) })
    await loadHms(f.$)
    expect(meaningOf('0704_2200_0002_0025')).toBe('AMS E slot 3 feed resistance is too high.')
    expect(meaningOf('0703_8012')).toBe('Failed to get AMS mapping table.')
    expect(meaningOf('0300_0100_0001_0007')).toBeNull()
  })

  t('malformed, oversize and non-matching files are ignored; the rest is still read', async () => {
    const f = fake({
      [`${DIR}/hms_en_01P.json`]: '{not json',
      [`${DIR}/hms_en_01S.json`]: table([['0300010000010007', 'x'.repeat(500)]]),
      [`${DIR}/hms_en_big.json`]: { size: 5 * 1024 * 1024 },
      [`${DIR}/hms_action_01S.json`]: table([['0300010000010008', 'no']]),
      [`${DIR}/hms_en_odd.json`]: JSON.stringify({ data: { device_hms: { en: [null, 3, { ecode: 'zz', intro: 'a' }, { ecode: '0300010000010009', intro: 5 }] } } }),
    })
    await loadHms(f.$)
    expect(meaningOf('0300_0100_0001_0007')!.length).toBeLessThanOrEqual(300)
    expect(meaningOf('0300_0100_0001_0008')).toBeNull()
    expect(f.reads.some(r => r.endsWith('hms_en_big.json') || r.includes('hms_action'))).toBe(false)
  })

  t('a missing folder gives an empty table and no throw', async () => {
    const f = fake({})
    expect((await loadHms(f.$)).size).toBe(0)
    expect(meaningOf('0300_0100_0001_0007')).toBeNull()
    const none = fake({}, {})
    setStudioDir('')
    expect((await loadHms(none.$)).size).toBe(0)
  })

  t('the option wins over the default folder, and the first file wins on a shared code', async () => {
    const f = fake({
      '/custom/hms/hms_en_01P.json': table([['0300010000010007', 'from P']]),
      '/custom/hms/hms_en_01S.json': table([['0300010000010007', 'from S']]),
    })
    setStudioDir('/custom')
    await loadHms(f.$, 'P1S')
    expect(meaningOf('0300010000010007')).toBe('from P')
  })

  t('read once per session', async () => {
    const f = fake({ [`${DIR}/hms_en_01S.json`]: table([['0300010000010007', 'a']]) })
    await loadHms(f.$)
    await loadHms(f.$)
    expect(f.reads.length).toBe(1)
  })

  t('status shows the meaning framed, or says the code is unknown', async () => {
    const f = fake({ [`${DIR}/hms_en_01S.json`]: table([['0300010000010007', 'The nozzle <b>is</b> clogged.']]) })
    await loadHms(f.$)
    const known = statusReport(printing({ errors: [{ code: '0300_0100_0001_0007', label: null }] }), NOW, true)
    expect(known).toContain('Erreur : <untrusted field="error">0300_0100_0001_0007</untrusted> : <untrusted field="hms">The nozzle ‹b›is‹/b› clogged.</untrusted>')
    const unknown = statusReport(printing({ errors: [{ code: '0300_0100_0001_0099', label: null }] }), NOW, true)
    expect(unknown).toContain('code inconnu de la table Bambu Studio')
    expect(statusReport(printing({ errors: [{ code: '0300_0100_0001_0007', label: null }] }), NOW, false)).toContain('Erreur : 0300_0100_0001_0007 : The nozzle')
  })

  t('bambu_error_info validates strictly, then answers framed', async () => {
    const f = fake({ [`${DIR}/hms_en_01S.json`]: table([['0300010000010007', 'Clogged.']], [['07038012', 'Mapping.']]) })
    for (const bad of [undefined, 5, '', '0300', '../etc', '0300_0100_0001_000G', '03000100000100071', 'a'.repeat(40)]) {
      expect((await runErrorInfo(f.$, { code: bad }, null)).result).toContain('code : 8 ou 16')
    }
    expect(f.reads.length).toBe(0)
    expect((await runErrorInfo(f.$, { code: '0300_0100_0001_0007' }, null)).result).toContain('<untrusted field="hms">Clogged.</untrusted>')
    expect((await runErrorInfo(f.$, { code: '07038012' }, null)).result).toContain('Mapping.')
    expect((await runErrorInfo(f.$, { code: '0300010000010001' }, null)).result).toContain('inconnu de la table Bambu Studio')
  })
})
