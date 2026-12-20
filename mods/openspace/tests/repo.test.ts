import { describe, expect, test } from 'claude-code/testing'

import { repoName } from '../hooks/repo'

const has = (...found: string[]) => async (p: string) => found.includes(p)

describe('repoName', () => {
  test('the nearest ancestor holding .git names the repo', async () => {
    expect(await repoName(has('/work/mono/.git'), '/work/mono/pkg/app')).toBe('mono')
  })
  test('the nearest wins over a farther one, and the cwd itself counts', async () => {
    expect(await repoName(has('/work/.git', '/work/mono/.git'), '/work/mono/pkg')).toBe('mono')
    expect(await repoName(has('/work/mono/pkg/.git'), '/work/mono/pkg')).toBe('pkg')
  })
  test('no .git anywhere: the base name of the cwd', async () => {
    expect(await repoName(has(), '/tmp/scratch')).toBe('scratch')
    expect(await repoName(has(), '/work/mono/')).toBe('mono')
  })
  test('a refused probe is a miss, never an error', async () => {
    expect(await repoName(async () => { throw new Error('refused') }, '/a/b')).toBe('b')
  })
  test('a .git at the filesystem root falls back to the cwd name', async () => {
    expect(await repoName(has('/.git'), '/work/app')).toBe('app')
  })
  test('windows separators and a drive root', async () => {
    expect(await repoName(has('C:\\code\\app/.git'), 'C:\\code\\app\\src')).toBe('app')
    expect(await repoName(has(), 'C:\\code')).toBe('code')
  })
  test('a very deep path is walked at most 64 levels', async () => {
    let probes = 0
    const deep = `/${Array.from({ length: 200 }, (_, i) => `d${i}`).join('/')}`
    await repoName(async () => (probes++, false), deep)
    expect(probes).toBeLessThanOrEqual(64)
  })
})
