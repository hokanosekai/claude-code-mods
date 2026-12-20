// The phase icon of the HUD: 9 by 9 pixel maps. M moon, Y sun, y sun core, R low sun, o horizon.
import type { Phase } from './daycycle'

export const SUN = ['....Y....', '.Y..Y..Y.', '..YYYYY..', '..YYYYY..', 'YYYYyYYYY', '..YYYYY..', '..YYYYY..', '.Y..Y..Y.', '....Y....']
export const MOON = ['....M....', '..MM.....', '.MM......', 'MMM......', 'MMM......', 'MMMM.....', '.MMMM....', '.MMMMMMM.', '...MMM...']
export const HORIZON = ['....R....', '.R..R..R.', '..RRRRR..', '.RRRRRRR.', 'RRRRRRRRR', 'ooooooooo', '.........', '.........', '.........']
const COLORS: Record<string, string> = { M: '#f4f1d0', Y: '#f4c430', y: '#fff2a0', R: '#ff9a4d', o: '#ffbf80' }

export const iconFor = (phase: Phase): string[] => (phase === 'night' ? MOON : phase === 'day' ? SUN : HORIZON)

export function drawIcon(ctx: CanvasRenderingContext2D, rows: readonly string[]): void {
  ctx.clearRect(0, 0, 9, 9)
  rows.forEach((r, y) => [...r].forEach((ch, x) => { const c = COLORS[ch]; if (c) { ctx.fillStyle = c; ctx.fillRect(x, y, 1, 1) } }))
}
