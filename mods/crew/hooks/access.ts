// Who may message whom: the target's accept_from against the sender. Pure.
import type { Config, ScopeConf } from './config'
import type { Owner } from './registry'

export type Sender = { owner: Owner; scope: string | null; isLead: boolean }

const globMatch = (pattern: string, name: string): boolean => {
  const i = pattern.indexOf('*')
  if (i < 0) return pattern === name
  const head = pattern.slice(0, i)
  const tail = pattern.slice(i + 1)
  return name.length >= head.length + tail.length && name.startsWith(head) && name.endsWith(tail)
}

// true, or the refusal text. A session crew did not start and that is not the lead is `user-session`: only `*` matches it.
export function mayReach(sender: Pick<Sender, 'scope' | 'isLead'>, target: string, cfg: Config): true | string {
  if (target === 'lead') return true
  const conf: ScopeConf | undefined = Object.hasOwn(cfg.scopes, target) ? cfg.scopes[target] : undefined
  const accept = conf ? conf.acceptFrom : ['lead']
  const names = [...(sender.scope ? [sender.scope] : []), ...(sender.isLead ? ['lead'] : [])]
  if (names.length === 0) names.push('user-session')
  const ok = accept.some((a) => a === '*' || names.some((n) => (n === 'user-session' ? false : globMatch(a, n))))
  return ok ? true : `${target} does not accept messages from ${names[0]} (accept_from: ${accept.join(', ') || 'nobody'}); ask the lead or the person`
}

