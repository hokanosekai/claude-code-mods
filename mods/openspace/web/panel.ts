// The floating detail panel. Text only through textContent.
import type { SessionView } from '../shared/wire'

const STATUS: Record<SessionView['status'], string> = { working: 'working', waiting_perm: 'waiting for permission', idle: 'idle', stale: 'no signal' }

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}

function time(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

// The name a session goes by: its label or folder when it has one, else the pseudo from its id.
export function headingOf(s: Pick<SessionView, 'cwdName' | 'displayName'>, pseudo: string): string {
  return s.cwdName ? s.displayName : pseudo
}

export function renderPanel(root: HTMLElement, s: SessionView | null, pseudo: string, onClose: () => void): void {
  root.replaceChildren()
  root.hidden = s === null
  if (!s) return
  const head = el('div', 'panel-head')
  head.append(el('h2', '', headingOf(s, pseudo)))
  const close = el('button', 'close', 'x')
  close.setAttribute('aria-label', 'Close the panel')
  close.addEventListener('click', onClose)
  head.append(close)

  const body = el('div', 'panel-body')
  const dl = el('dl')
  for (const [k, v] of [['Pseudo', pseudo || '—'], ['Folder', s.cwdName || '—'], ['Repo', s.repo || '—'], ['Model', s.model || '—'], ['Status', s.tool && s.status === 'working' ? `${STATUS[s.status]} · ${s.tool}` : STATUS[s.status]], ['Cost', `$${s.cost.toFixed(2)}`]] as const) {
    dl.append(el('dt', '', k), el('dd', '', v))
  }
  body.append(dl)

  if (s.ctxWindow > 0) {
    const gauge = el('div', 'gauge')
    const pct = Math.min(100, Math.round((s.ctxTokens / s.ctxWindow) * 100))
    const top = el('div', 'gauge-top')
    top.append(el('span', '', 'Context'), el('span', '', `${Math.round(s.ctxTokens / 1000)}k / ${Math.round(s.ctxWindow / 1000)}k`))
    const bar = el('div', 'gauge-bar')
    const fill = el('div', 'gauge-fill')
    fill.style.width = `${pct}%`
    bar.append(fill)
    gauge.append(top, bar)
    body.append(gauge)
  }

  body.append(el('h3', '', `Subagents (${s.agents.length})`))
  for (const a of s.agents) {
    const row = el('div', 'agent')
    row.append(el('span', 'agent-type', a.type), el('span', 'agent-desc', a.desc), el('span', 'agent-tool', a.tool ?? ''))
    if (a.task) row.append(el('div', 'agent-task', a.task))
    body.append(row)
  }

  body.append(el('h3', '', 'Recent events'))
  const ol = el('ol', 'recent')
  for (const r of s.recent) {
    const li = el('li')
    li.append(el('span', 'at', time(r.at)), el('span', '', r.text))
    ol.append(li)
  }
  body.append(ol, el('p', 'note', 'Read only: this page drives no session.'))
  root.append(head, body)
}
