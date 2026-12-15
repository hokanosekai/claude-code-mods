// Builds the argv that launches a crew session. Pure: no $.
import { checkArgs, EPHEMERAL, SLUG, validName } from './config'

export type LineInput = {
  scope: string
  claude: string
  envDrop: string[]
  env: Record<string, string>
  agent?: string
  model?: string
  args: string[]
  nonce?: string
}

export const INBOUND = '{"crossSessionInbound":"accept"}'

const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/

export function launchLine(i: LineInput): string[] {
  if (!SLUG.test(i.scope) && !EPHEMERAL.test(i.scope)) throw new Error(`invalid scope: ${i.scope}`)
  if (i.agent !== undefined && !validName(i.agent)) throw new Error(`invalid agent: ${i.agent}`)
  if (i.model !== undefined && !validName(i.model)) throw new Error(`invalid model: ${i.model}`)
  if (!i.claude.startsWith('/')) throw new Error(`claude path must be absolute: ${i.claude}`)
  const argErr = checkArgs(i.args)
  if (argErr) throw new Error(argErr)
  if (i.nonce !== undefined && !/^[0-9a-f]{32}$/.test(i.nonce)) throw new Error('invalid nonce')
  const CTRL = /[\0\n]/
  if (CTRL.test(i.claude)) throw new Error('claude path contains NUL or newline')
  for (const [k, v] of Object.entries(i.env)) if (CTRL.test(v)) throw new Error(`env value for ${k} contains NUL or newline`)
  for (const v of i.envDrop) if (!ENV_NAME.test(v)) throw new Error(`invalid env name: ${v}`)
  for (const k of Object.keys(i.env)) {
    if (!ENV_NAME.test(k)) throw new Error(`invalid env name: ${k}`)
    if (k.startsWith('CREW_')) throw new Error(`reserved env name: ${k}`)
  }
  return [
    '/usr/bin/env',
    '-u',
    'CREW_SCOPE',
    '-u',
    'CREW_NONCE',
    ...i.envDrop.flatMap((v) => ['-u', v]),
    `CREW_SCOPE=${i.scope}`,
    ...(i.nonce ? [`CREW_NONCE=${i.nonce}`] : []),
    ...Object.keys(i.env).sort().map((k) => `${k}=${i.env[k]}`),
    i.claude,
    '-n',
    i.scope,
    '--settings',
    INBOUND,
    ...(i.agent ? ['--agent', i.agent] : []),
    ...(i.model ? ['--model', i.model] : []),
    ...i.args,
  ]
}
