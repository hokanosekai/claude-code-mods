// Avatar pixel art. A grid is 14 wide and 26 tall: the head is rows 0 to 11, the body rows 12 to 25. Every map row is exactly 14 characters.
// Letters: O outline, E eye, H hair, h hair shade, S skin, s skin shade, m mouth, T top, t top shade, P pants, B shoes,
// A accent (beanie, headphone cups), a accent shade, K dark grey, W white, U cream, D beard, L lens. '.' is empty in a head or body map and "keep what is there" in a patch; '_' erases.
import type { Gait } from './anim'
import { ACCESSORIES, HAIR_STYLES, TOP_STYLES, type Accessory, type HairStyle, type Look, type TopStyle } from './look'

export const AW = 14
export const AH = 26
export type View = 'front' | 'back'

const HEAD_FRONT: Record<HairStyle, string[]> = {
  short: [
    '....OOOOOO....',
    '...OHHHHHHO...',
    '..OHHHHHHHHO..',
    '.OHHHHHHHHHhO.',
    '.OHHSSSSSSHhO.',
    '.OHSSSSSSSShO.',
    '.OSSESSSSESsO.',
    '.OSSESSSSESsO.',
    '.OSSSSSSSSSsO.',
    '.OsSSSSmmSSsO.',
    '..OsSSSSSSsO..',
    '...OOsSSsOO...',
  ],
  long: [
    '....OOOOOO....',
    '...OHHHHHHO...',
    '..OHHHHHHHHO..',
    '.OHHHHHHHHHhO.',
    '.OHHSSSSSSHhO.',
    '.OHSSSSSSSShO.',
    '.OHSESSSSESHO.',
    '.OHSESSSSESHO.',
    '.OHSSSSSSSSHO.',
    '.OHsSSSmmSsHO.',
    '..OHSSSSSSHO..',
    '...OOSSSSOO...',
  ],
  bun: [
    '.....OOOO.....',
    '....OHHHHO....',
    '...OOHhHHOO...',
    '..OHHHHHHHHO..',
    '.OHHHHHHHHHhO.',
    '.OHHSSSSSSHhO.',
    '.OSSESSSSESsO.',
    '.OSSESSSSESsO.',
    '.OSSSSSSSSSsO.',
    '.OsSSSSmmSSsO.',
    '..OsSSSSSSsO..',
    '...OOsSSsOO...',
  ],
  curly: [
    '...OOOOOOOO...',
    '..OHhHHHHhHO..',
    '.OHHHHhHHHHHO.',
    'OHHhHHHHHHhHHO',
    'OHHHSSSSSSHHHO',
    'OhHHSSSSSSHHhO',
    '.OHSESSSSESHO.',
    '.OHSESSSSESHO.',
    '.OHSSSSSSSSHO.',
    '..OsSSSmmSSsO.',
    '..OsSSSSSSsO..',
    '...OOsSSsOO...',
  ],
  buzz: [
    '....OOOOOO....',
    '...OhhhhhhO...',
    '..OhhhhhhhhO..',
    '.OhhhhhhhhhhO.',
    '.OhSSSSSSSShO.',
    '.OSSSSSSSSSsO.',
    '.OSSESSSSESsO.',
    '.OSSESSSSESsO.',
    '.OSSSSSSSSSsO.',
    '.OsSSSSmmSSsO.',
    '..OsSSSSSSsO..',
    '...OOsSSsOO...',
  ],
  quiff: [
    '.....OOOO.....',
    '...OOHHHHOO...',
    '..OhHHHHHHhO..',
    '.OhhHHHHHHhhO.',
    '.OhSHHHHHHShO.',
    '.OSSSHHHHSSsO.',
    '.OSSESSSSESsO.',
    '.OSSESSSSESsO.',
    '.OSSSSSSSSSsO.',
    '.OsSSSSmmSSsO.',
    '..OsSSSSSSsO..',
    '...OOsSSsOO...',
  ],
}

const HEAD_BACK: Record<HairStyle, string[]> = {
  short: [
    '....OOOOOO....',
    '...OHHHHHHO...',
    '..OHHHHHHHHO..',
    '.OHHHHHHHHHhO.',
    '.OHHHHHHHHHhO.',
    '.OHHHHHHHHHhO.',
    '.OHHHHHHHHHhO.',
    '.OSHHHHHHHHsO.',
    '.OSHHHHHHHHsO.',
    '..OHHHHHHHhO..',
    '..OhHHHHHHhO..',
    '...OOsSSsOO...',
  ],
  long: [
    '....OOOOOO....',
    '...OHHHHHHO...',
    '..OHHHHHHHHO..',
    '.OHHHHHHHHHhO.',
    '.OHHHHHHHHHhO.',
    '.OHHHHHHHHHhO.',
    '.OHHHHHHHHHhO.',
    '.OHHHHHHHHHhO.',
    '.OHHHHHHHHHhO.',
    '.OHHHHHHHHHhO.',
    '..OHHHHHHHhO..',
    '...OOHHHHOO...',
  ],
  bun: [
    '.....OOOO.....',
    '....OHHHHO....',
    '...OOHhHHOO...',
    '..OHHHHHHHHO..',
    '.OHHHHHHHHHhO.',
    '.OHHHHHHHHHhO.',
    '.OHHHHHHHHHhO.',
    '.OSHHHHHHHHsO.',
    '.OSHHHHHHHHsO.',
    '..OHHHHHHHhO..',
    '..OhHHHHHHhO..',
    '...OOsSSsOO...',
  ],
  curly: [
    '...OOOOOOOO...',
    '..OHhHHHHhHO..',
    '.OHHHHhHHHHHO.',
    'OHHhHHHHHHhHHO',
    'OHHHHHHHHHHHHO',
    'OhHHHhHHHHhHhO',
    '.OHHHHHHHHHHO.',
    '.OHHhHHHHhHHO.',
    '.OHHHHHHHHHHO.',
    '..OHHHhHHHHO..',
    '..OhHHHHHHhO..',
    '...OOsSSsOO...',
  ],
  buzz: [
    '....OOOOOO....',
    '...OhhhhhhO...',
    '..OhhhhhhhhO..',
    '.OhhhhhhhhhhO.',
    '.OhhhhhhhhhhO.',
    '.OhhhhhhhhhhO.',
    '.OhhhhhhhhhhO.',
    '.OShhhhhhhhsO.',
    '.OShhhhhhhhsO.',
    '..OhhhhhhhhO..',
    '..OhhhhhhhhO..',
    '...OOsSSsOO...',
  ],
  quiff: [
    '.....OOOO.....',
    '...OOHHHHOO...',
    '..OhHHHHHHhO..',
    '.OhhHHHHHHhhO.',
    '.OhhHHHHHHhhO.',
    '.OhhHHHHHHhhO.',
    '.OhhHHHHHHhhO.',
    '.OShHHHHHHhsO.',
    '.OShHHHHHHhsO.',
    '..OhHHHHHHhO..',
    '..OhHHHHHHhO..',
    '...OOsSSsOO...',
  ],
}

// Rows 12 to 25. Walking alternates the legs and the arms: the lifted foot is one row up, the arm swinging forward is shorter, the one swinging back is longer.
const BODY: Record<Gait, string[]> = {
  stand: [
    '..OTTTSSTTTO..',
    '.OTTTTTTTTTtO.',
    '.OTTTTTTTTTtO.',
    'OSOTTTTTTTtOSO',
    'OSOTTTTTTTtOSO',
    'OsOTTTTTTTtOsO',
    '.OOPPPPPPPPOO.',
    '..OPPPPPPPPO..',
    '..OPPPPOPPPO..',
    '..OPPPO.OPPO..',
    '..OPPPO.OPPO..',
    '..OBBBO.OBBO..',
    '.OBBBBO.OBBBO.',
    '.OOOOOO.OOOOO.',
  ],
  stepL: [
    '..OTTTSSTTTO..',
    '.OTTTTTTTTTtO.',
    '.OTTTTTTTTTtO.',
    'OSOTTTTTTTtOSO',
    'OSOTTTTTTTtOSO',
    'OsOTTTTTTTtOO.',
    'OSOPPPPPPPPO..',
    '.OOPPPPPPPPO..',
    '..OPPPPOPPPO..',
    '..OPPPO.OPPO..',
    '..OBBBO.OPPO..',
    '.OBBBBO.OBBO..',
    '.OOOOOO.OBBBO.',
    '........OOOOO.',
  ],
  stepR: [
    '..OTTTSSTTTO..',
    '.OTTTTTTTTTtO.',
    '.OTTTTTTTTTtO.',
    'OSOTTTTTTTtOSO',
    'OSOTTTTTTTtOSO',
    '.OOTTTTTTTtOsO',
    '..OPPPPPPPPOSO',
    '..OPPPPPPPPOO.',
    '..OPPPPOPPPO..',
    '..OPPPO.OPPO..',
    '..OPPPO.OBBO..',
    '..OBBBO.OBBBO.',
    '.OBBBBO.OOOOO.',
    '.OOOOOO.......',
  ],
}

// Patches: rows applied from the top of the grid (or from row 12 for tops), '.' keeps, '_' erases.
const TOP_FRONT: Record<TopStyle, string[]> = {
  tee: [],
  hoodie: [
    '..OTTOSSOTTO..',
    '.....U..U.....',
    '.....U..U.....',
    '.....U..U.....',
    '....tttttt....',
    '....t....t....',
  ],
  shirt: [
    '..OTTWSSWTTO..',
    '.....WSSW.....',
    '......tW......',
    '......t.......',
    '......tW......',
    '......t.......',
  ],
}
const TOP_BACK: Record<TopStyle, string[]> = {
  tee: [],
  hoodie: [
    '..OttttttttO..',
    '...tttttttt...',
    '.....tttt.....',
  ],
  shirt: [
    '..............',
    '...tttttttt...',
  ],
}

// Hair that hangs over the shoulders (long), drawn after the top.
const HAIR_EXTRA_FRONT: Partial<Record<HairStyle, string[]>> = {
  long: ['..OHTTSSTTHO..', '.OHHTTTTTTHHO.', '.OHHTTTTTTHHO.'],
}
const HAIR_EXTRA_BACK: Partial<Record<HairStyle, string[]>> = {
  long: ['..OTTHHHHTTO..', '.OTTHHHHHHTtO.', '.OTTHHHHHHTtO.', 'OSOTHHHHHHtOSO', 'OSOTTHHHHTtOSO'],
}

const ACC_FRONT: Record<Accessory, string[]> = {
  none: [],
  glasses: ['..............', '..............', '..............', '..............', '..............', '...KKK..KKK...', '...K.KKKK.K...', '...K.K..K.K...', '...KKK..KKK...'],
  headphones: ['..............', '...KKKKKKKK...', '..K........K..', '.K..........K.', 'KK..........KK', 'KA..........AK', 'KA..........AK', 'KA..........AK', 'KK..........KK'],
  beanie: ['____OOOOOO____', '___OAAAAAAO___', '__OAAAAAAAAO__', '_OaAaAaAaAaAO_', '_OAaAaAaAaAaO_'],
  beard: ['..............', '..............', '..............', '..............', '..............', '..............', '..............', '..............', '..DD......DD..', '..DDD....DDD..', '...DDDDDDDD...', '.....DDDD.....', '.....OOOO.....'],
}
const ACC_BACK: Record<Accessory, string[]> = { ...ACC_FRONT, glasses: [], beard: [] }

const MINI_HEAD_FRONT = ['..OOOOOO..', '.OHHHHHHO.', 'OHHHHHHHhO', 'OHSSSSSShO', 'OSESSSSESO', 'OSSSSSSSsO', '.OsSmmSsO.', '..OOSSOO..']
const MINI_HEAD_BACK = ['..OOOOOO..', '.OHHHHHHO.', 'OHHHHHHHhO', 'OHHHHHHHhO', 'OHHHHHHHhO', 'OHHHHHHHhO', '.OHHHHhhO.', '..OOSSOO..']
const MINI_BODY: Record<Gait, string[]> = {
  stand: ['.OTTTTTTO.', 'OSTTTTTtSO', 'OSTTTTTtSO', '.OPPPPPPO.', '.OPPOOPPO.', '.OPO..OPO.', '.OBO..OBO.', '.OOO..OOO.'],
  stepL: ['.OTTTTTTO.', 'OSTTTTTtSO', 'OSTTTTTtSO', '.OPPPPPPO.', '.OPPOOPPO.', '.OBO..OPO.', '.OOO..OBO.', '......OOO.'],
  stepR: ['.OTTTTTTO.', 'OSTTTTTtSO', 'OSTTTTTtSO', '.OPPPPPPO.', '.OPPOOPPO.', '.OPO..OBO.', '.OBO..OOO.', '.OOO......'],
}
export const MW = 10
export const MH = 16

function apply(grid: string[][], y0: number, rows: readonly string[]): void {
  rows.forEach((r, dy) => {
    const row = grid[y0 + dy]
    if (!row) return
    for (let x = 0; x < r.length; x++) {
      const c = r[x] as string
      if (c === '_') row[x] = '.'
      else if (c !== '.') row[x] = c
    }
  })
}

// Keys are small integers (style, top, accessory, view and gait indices packed together): a lookup builds no string.
const cache = new Map<number, string[]>()
const GAIT_INDEX: Record<Gait, number> = { stand: 0, stepL: 1, stepR: 2 }
const grid = (rows: readonly string[]): string[][] => rows.map((r) => [...r])

// The 26 rows of an avatar: head, body for the gait, then the top, the hanging hair and the accessory on top of each other.
export function avatarRows(look: Pick<Look, 'style' | 'top' | 'acc'>, view: View, gait: Gait): string[] {
  const id = ((((HAIR_STYLES.indexOf(look.style) * 3 + TOP_STYLES.indexOf(look.top)) * 5 + ACCESSORIES.indexOf(look.acc)) * 2 + (view === 'front' ? 0 : 1)) * 3 + GAIT_INDEX[gait]) * 2
  let rows = cache.get(id)
  if (!rows) {
    const front = view === 'front'
    const g = grid([...(front ? HEAD_FRONT : HEAD_BACK)[look.style], ...BODY[gait]])
    apply(g, 12, (front ? TOP_FRONT : TOP_BACK)[look.top])
    apply(g, 12, ((front ? HAIR_EXTRA_FRONT : HAIR_EXTRA_BACK)[look.style]) ?? [])
    apply(g, 0, (front ? ACC_FRONT : ACC_BACK)[look.acc])
    rows = g.map((r) => r.join(''))
    cache.set(id, rows)
  }
  return rows
}

export function miniRows(view: View, gait: Gait): string[] {
  const id = ((view === 'front' ? 0 : 1) * 3 + GAIT_INDEX[gait]) * 2 + 1
  let rows = cache.get(id)
  if (!rows) {
    rows = [...(view === 'front' ? MINI_HEAD_FRONT : MINI_HEAD_BACK), ...MINI_BODY[gait]]
    cache.set(id, rows)
  }
  return rows
}

export const _maps = { HEAD_FRONT, HEAD_BACK, BODY, TOP_FRONT, TOP_BACK, HAIR_EXTRA_FRONT, HAIR_EXTRA_BACK, ACC_FRONT, ACC_BACK, MINI_HEAD_FRONT, MINI_HEAD_BACK, MINI_BODY }
