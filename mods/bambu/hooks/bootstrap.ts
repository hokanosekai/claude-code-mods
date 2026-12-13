// Gets the helper binary: the user's helper_path, or the pinned release downloaded with curl and checked by sha256.
// $.http.fetch only returns text and $.fs.write stops at 4 MiB, hence curl through $.process.run (spec §5).
import type { EngineInterface } from 'claude-code'

export type Platform = 'linux-amd64' | 'linux-arm64' | 'darwin-amd64' | 'darwin-arm64' | 'windows-amd64'
export type Pin = { version: string; tag: string; base: string; assets: Partial<Record<Platform, { file: string; sha256: string }>> }
export type Resolved =
  | { ok: true; path: string; pinned: { platform: Platform; sha256: string } | null }
  | { ok: false; reason: string }

export function platformFrom(uname: string): Platform | null {
  const [os, arch] = uname.trim().split(/\s+/)
  const a = arch === 'x86_64' || arch === 'amd64' ? 'amd64' : arch === 'aarch64' || arch === 'arm64' ? 'arm64' : null
  if (!a) return null
  if (os === 'Linux') return `linux-${a}` as Platform
  if (os === 'Darwin') return `darwin-${a}` as Platform
  return null
}

export async function detectPlatform($: EngineInterface): Promise<Platform | null> {
  try {
    const r = await $.process.run(['uname', '-sm'], { timeoutMs: 5_000 })
    const p = r.exitCode === 0 ? platformFrom(r.stdout) : null
    if (p) return p
  } catch {}
  const os = await $.env.get('OS')
  const arch = await $.env.get('PROCESSOR_ARCHITECTURE')
  return os === 'Windows_NT' && arch === 'AMD64' ? 'windows-amd64' : null
}

// A line that is only the hash (certutil, possibly as spaced hex pairs), else a first line that
// starts with the hash (sha256sum, shasum). Never a 64-hex token found inside a path or header.
export function parseHash(stdout: string): string | null {
  const lines = stdout.split(/\r?\n/)
  for (const line of lines) {
    const t = line.trim()
    if (/^[0-9a-fA-F]{64}$/.test(t) || /^([0-9a-fA-F]{2} ){31}[0-9a-fA-F]{2}$/.test(t)) return t.replace(/ /g, '').toLowerCase()
  }
  const m = /^([0-9a-fA-F]{64})\s/.exec(lines[0] ?? '')
  return m ? m[1]!.toLowerCase() : null
}

export async function sha256Of($: EngineInterface, path: string, platform: Platform): Promise<string | null> {
  const argv =
    platform.startsWith('linux') ? ['sha256sum', path]
    : platform.startsWith('darwin') ? ['shasum', '-a', '256', path]
    : ['certutil', '-hashfile', path, 'SHA256']
  try {
    const r = await $.process.run(argv, { timeoutMs: 30_000 })
    return r.exitCode === 0 ? parseHash(r.stdout) : null
  } catch {
    return null
  }
}

const BAD_HASH = 'hash du helper invalide, rien n’est exécuté'

export async function ensureHelper($: EngineInterface, helperPath: string, pin: Pin): Promise<Resolved> {
  try {
    return await resolve($, helperPath, pin)
  } catch {
    return { ok: false, reason: 'erreur interne pendant l’installation du helper' }
  }
}

async function makeExecutable($: EngineInterface, path: string, platform: Platform): Promise<boolean> {
  if (platform.startsWith('windows')) return true
  const c = await $.process.run(['chmod', '+x', path], { timeoutMs: 5_000 }).catch(() => ({ exitCode: 1 }))
  return c.exitCode === 0
}

async function resolve($: EngineInterface, helperPath: string, pin: Pin): Promise<Resolved> {
  if (helperPath) {
    return (await $.fs.exists(helperPath))
      ? { ok: true, path: helperPath, pinned: null }
      : { ok: false, reason: `helper_path introuvable : ${helperPath}` }
  }
  const platform = await detectPlatform($)
  if (!platform) return { ok: false, reason: 'plateforme non reconnue : compile le helper et renseigne helper_path' }
  const asset = pin.assets[platform]
  if (!asset) return { ok: false, reason: `pas de binaire publié pour ${platform} : compile le helper et renseigne helper_path` }

  const data = (await $.process.hookEnv()).CLAUDE_PLUGIN_DATA
  if (!data) return { ok: false, reason: 'dossier de données du plugin indisponible' }
  const final = `${data}/bin/${pin.version}/${asset.file}`
  const pinned = { platform, sha256: asset.sha256 }

  if (await $.fs.exists(final)) {
    if ((await sha256Of($, final, platform)) === asset.sha256) {
      await makeExecutable($, final, platform) // best effort: a failure shows up when the helper starts
      return { ok: true, path: final, pinned }
    }
    await $.fs.remove(final).catch(() => {})
  }

  const tmp = `${final}.${Math.random().toString(36).slice(2, 10)}.tmp`
  const url = `${pin.base}/${pin.tag}/${asset.file}`
  const curl = platform.startsWith('windows') ? 'curl.exe' : 'curl'
  let r: { exitCode: number }
  try {
    r = await $.process.run([curl, '-fsSL', '--proto', '=https', '--max-filesize', '64M', '--create-dirs', '-o', tmp, url], { timeoutMs: 120_000 })
  } catch {
    return { ok: false, reason: 'curl introuvable : installe curl ou renseigne helper_path' }
  }
  if (r.exitCode !== 0) {
    await $.fs.remove(tmp).catch(() => {})
    return { ok: false, reason: 'téléchargement du helper échoué (réseau ?)' }
  }
  if ((await sha256Of($, tmp, platform)) !== asset.sha256) {
    await $.fs.remove(tmp).catch(() => {})
    return { ok: false, reason: BAD_HASH }
  }
  if (!(await makeExecutable($, tmp, platform))) {
    await $.fs.remove(tmp).catch(() => {})
    return { ok: false, reason: 'chmod du helper échoué' }
  }
  try {
    await $.fs.rename(tmp, final)
  } catch {
    // Another session may have installed the same file first: accept it only if its hash is right.
    await $.fs.remove(tmp).catch(() => {})
    if ((await $.fs.exists(final)) && (await sha256Of($, final, platform)) === asset.sha256) return { ok: true, path: final, pinned }
    return { ok: false, reason: 'installation du helper échouée (déplacement du fichier)' }
  }
  return { ok: true, path: final, pinned }
}

// Re-checks the pinned hash right before each start. A user-chosen helper_path is not checked.
export function verifier($: EngineInterface, r: Extract<Resolved, { ok: true }>): () => Promise<boolean> {
  return async () => (r.pinned === null ? true : (await sha256Of($, r.path, r.pinned.platform)) === r.pinned.sha256)
}
