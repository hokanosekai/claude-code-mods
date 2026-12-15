import type { Exec } from './types'

const DEFAULT_TIMEOUT_MS = 5000

export async function execOf($: any): Promise<Exec> {
  return async (argv, opts) => {
    try {
      const init: { cwd?: string; timeoutMs: number } = { timeoutMs: opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS }
      if (opts?.cwd !== undefined) init.cwd = opts.cwd
      const r = await $.process.run(argv, init)
      return { exitCode: r.exitCode, stdout: String(r.stdout ?? ''), stderr: String(r.stderr ?? '') }
    } catch (e) {
      return { exitCode: -1, stdout: '', stderr: e instanceof Error ? e.message : String(e) }
    }
  }
}
