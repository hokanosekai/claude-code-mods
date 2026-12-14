// The one gate in front of every write to the printer: a question the person answers, and an exact match.
// Anything but the exact label of the action is a refusal: another option, free text typed under "Other", a close
// spelling, a dismissed dialog, a session with nobody to ask (-p). Nothing is sent in any of those cases.
import type { EngineInterface } from 'claude-code'

import { clean } from './sanitize'

export const CANCEL = 'Annuler'
export const REFUSED = 'refusé par l’utilisateur, rien n’a été envoyé'
export const NOBODY = 'pas de réponse (session sans interface ou dialogue fermé), rien n’a été envoyé'

export type Verdict = { ok: true } | { ok: false; reason: string }

// One confirmation at a time: a second one is refused, never queued behind the first.
let asking = false
export const isAsking = (): boolean => asking

const MAX_QUESTION = 1800

// Lines are cleaned one by one (a line can never hold a line break), bounded, then joined: a value coming from a
// file or from the model cannot write a second question or push the real action out of sight. The action line is first.
export function question(lines: readonly string[]): string {
  const body = lines.map(l => clean(l, 200)).filter(Boolean).join('\n')
  const q = Array.from(body).length > MAX_QUESTION ? Array.from(body).slice(0, MAX_QUESTION - 1).join('') + '…' : body
  return q.endsWith('?') ? q : q + ' ?'
}

export async function confirm($: EngineInterface, q: string, label: string, header: string): Promise<Verdict> {
  if (asking) return { ok: false, reason: 'une autre confirmation bambu est déjà en attente, rien n’a été envoyé' }
  asking = true
  try {
    const answer = await $.ui.ask(q, { options: [CANCEL, label], header: header.slice(0, 12) })
    // Free text under "Other" that is exactly the label counts as yes: typing the whole word is the person's own act,
    // and nothing else (a close spelling, extra space, another option) passes.
    return answer === label ? { ok: true } : { ok: false, reason: REFUSED }
  } catch {
    return { ok: false, reason: NOBODY }
  } finally {
    asking = false
  }
}
