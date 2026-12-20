// The mini building on the right edge: one isometric slab per floor, a raised hand on a slab in alert. Text only through attributes.
import { slabTitle, type Slab } from './floors'

const NS = 'http://www.w3.org/2000/svg'
let last = ''

function node(tag: string, attrs: Record<string, string>): SVGElement {
  const e = document.createElementNS(NS, tag)
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v)
  return e as SVGElement
}

// Rebuilt only when the slabs change, so a hover tooltip is not torn down every frame.
export function renderBuilding(root: HTMLElement, slabs: readonly Slab[], pick: (n: number) => void): void {
  const key = JSON.stringify(slabs)
  if (key === last) return
  last = key
  root.replaceChildren()
  for (const s of slabs) {
    const b = document.createElement('button')
    b.className = `slab${s.current ? ' current' : ''}${s.alert ? ' alert' : ''}`
    b.title = slabTitle(s)
    b.setAttribute('aria-label', `${slabTitle(s)}${s.current ? ', shown' : ''}${s.alert ? ', needs attention' : ''}`)
    b.addEventListener('click', () => pick(s.n))
    const svg = node('svg', { viewBox: '0 0 44 26', width: '66', height: '39' })
    svg.append(
      node('polygon', { class: 'l', points: '2,14 22,22 22,26 2,18' }),
      node('polygon', { class: 'r', points: '22,22 42,14 42,18 22,26' }),
      node('polygon', { class: 'top', points: '22,6 42,14 22,22 2,14' }),
    )
    if (s.alert) {
      svg.append(
        node('rect', { class: 'hand', x: '28', y: '2', width: '5', height: '3' }),
        node('rect', { class: 'hand', x: '28', y: '0', width: '1', height: '2' }),
        node('rect', { class: 'hand', x: '30', y: '-1', width: '1', height: '3' }),
        node('rect', { class: 'hand', x: '32', y: '0', width: '1', height: '2' }),
      )
    }
    b.append(svg)
    root.append(b)
  }
}
