import { describe, expect, test } from 'claude-code/testing'

import { ensureHelper, parseHash, platformFrom } from '../hooks/bootstrap'
import { port, portWorld } from './port'

const SHA = 'a'.repeat(64)
const PIN = {
  version: '0.1.0', tag: 'bambu-helper-v0.1.0', base: 'https://example.test/dl',
  assets: { 'linux-amd64': { file: 'bambu-helper_linux_amd64', sha256: SHA } },
}
const FINAL = '/data/bin/0.1.0/bambu-helper_linux_amd64'

const uname = (out = 'Linux x86_64') => (argv: readonly string[]) => (argv[0] === 'uname' ? { exitCode: 0, stdout: out + '\n', stderr: '' } : undefined)
const sha = (hash: string) => (argv: readonly string[]) => (argv[0] === 'sha256sum' ? { exitCode: 0, stdout: `${hash}  ${argv[1]}\n`, stderr: '' } : undefined)
const ok = (name: string) => (argv: readonly string[]) => (argv[0] === name ? { exitCode: 0, stdout: '', stderr: '' } : undefined)

describe('platformFrom', () => {
  test('maps uname output', () => {
    expect(platformFrom('Linux x86_64')).toBe('linux-amd64')
    expect(platformFrom('Linux aarch64')).toBe('linux-arm64')
    expect(platformFrom('Darwin arm64')).toBe('darwin-arm64')
    expect(platformFrom('Darwin x86_64')).toBe('darwin-amd64')
    expect(platformFrom('FreeBSD amd64')).toBe(null)
  })
})

describe('parseHash', () => {
  test('sha256sum, shasum and certutil outputs', () => {
    expect(parseHash(`${SHA}  /x\n`)).toBe(SHA)
    expect(parseHash(`SHA256 hash of x:\n${'ab '.repeat(32).trim()}\nCertUtil: -hashfile command completed successfully.\n`)).toBe('ab'.repeat(32))
    expect(parseHash('nothing')).toBe(null)
  })
})

describe('ensureHelper', () => {
  test('helper_path wins and is not hashed', async () => {
    const w = portWorld({ files: new Set(['/opt/h']) })
    const r = await ensureHelper(port(w), '/opt/h', PIN)
    expect(r).toEqual({ ok: true, path: '/opt/h', pinned: null })
    expect(w.calls).toEqual([])
  })
  test('a missing helper_path is an error', async () => {
    const r = await ensureHelper(port(portWorld()), '/nope', PIN)
    expect(r.ok).toBe(false)
  })
  test('cached binary with the right hash is reused, nothing downloaded', async () => {
    const w = portWorld({ files: new Set([FINAL]), runs: [uname(), sha(SHA)] })
    const r = await ensureHelper(port(w), '', PIN)
    expect(r).toEqual({ ok: true, path: FINAL, pinned: { platform: 'linux-amd64', sha256: SHA } })
    expect(w.calls.some(c => c.startsWith('curl'))).toBe(false)
  })
  test('downloads to a temp file, checks, chmods, renames', async () => {
    const w = portWorld({ runs: [uname(), sha(SHA), ok('chmod'), (argv) => (argv[0] === 'curl' ? (w.files.add(argv[argv.indexOf('-o') + 1]!), { exitCode: 0, stdout: '', stderr: '' }) : undefined)] })
    const r = await ensureHelper(port(w), '', PIN)
    expect(r.ok).toBe(true)
    const curl = w.calls.find(c => c.startsWith('curl'))!
    expect(curl).toContain('-fsSL')
    expect(curl).toContain('--proto =https')
    expect(curl).toContain('https://example.test/dl/bambu-helper-v0.1.0/bambu-helper_linux_amd64')
    expect(w.calls.some(c => c.startsWith('chmod +x'))).toBe(true)
    expect(w.calls.some(c => c.startsWith(`mv `) && c.endsWith(FINAL))).toBe(true)
  })
  test('a wrong hash deletes the download and refuses', async () => {
    const w = portWorld({ runs: [uname(), sha('b'.repeat(64)), (argv) => (argv[0] === 'curl' ? (w.files.add(argv[argv.indexOf('-o') + 1]!), { exitCode: 0, stdout: '', stderr: '' }) : undefined)] })
    const r = await ensureHelper(port(w), '', PIN)
    expect(r).toEqual({ ok: false, reason: 'hash du helper invalide, rien n’est exécuté' })
    expect(w.calls.some(c => c.startsWith('rm '))).toBe(true)
    expect(w.calls.some(c => c.startsWith('mv '))).toBe(false)
    expect(w.calls.some(c => c.startsWith('chmod'))).toBe(false)
  })
  test('no asset for the platform: explains helper_path', async () => {
    const w = portWorld({ runs: [uname('Linux aarch64')] })
    const r = await ensureHelper(port(w), '', PIN)
    expect(r.ok).toBe(false)
    expect(!r.ok && r.reason).toContain('helper_path')
  })
})
