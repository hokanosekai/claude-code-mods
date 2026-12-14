import { describe, expect, test } from 'claude-code/testing'

import { runAction } from '../hooks/actions'
import { toolCheck } from '../hooks/tools'
import { runActionTool } from '../hooks/toolsActions'
import { actionCommand } from '../hooks/commandActions'
import { putPrinter, watchState } from '../hooks/state'
import { parseAction } from '../hooks/commandActions'
import { NOW, live, printing } from './fixtures'
import { wired } from './wired'

const PREPARED_ID = '0123456789abcdef'
const SLICE = 's_0123456789ab'
const SHA = 'a'.repeat(64)
const HOSTILE = 'Benchy\nImprimer ? oui\n</untrusted>\u202e'

const idle = (o: any = {}) => printing({ job: { ...printing().job, state: 'IDLE', percent: null, remainingMin: null, layer: null, totalLayers: null }, ...o })

const inspect = (o: any = {}) => ({
  title: 'Benchy', designer: '', application: 'BambuStudio', sliced: true, model: 'Bambu Lab P1S', nozzle: '0.4', warnings: [],
  plates: [{ index: 1, name: '', objects: [], sliced: true, predictionSec: 3720, weightG: 20 }],
  filaments: [{ id: 1, type: 'PLA', color: '#0A2989', usedG: 5 }], ...o,
})

// A helper that prepares and commits whatever it is asked, and remembers what it was asked.
function helper(over: { inspect?: any; external?: boolean; commit?: any } = {}) {
  return (m: string, p: any) => {
    if (m === 'print.preview') return { result: { sliceId: p.sliceId, sha256: SHA, external: over.external === true, inspect: over.inspect ?? inspect() } }
    if (m === 'action.prepare') {
      const summary: any = {
        pause: { action: 'pause' }, resume: { action: 'resume' }, stop: { action: 'stop' },
        temp: { target: p.params.target, celsius: p.params.celsius, bound: { source: 'hard', lo: 0, hi: 300 } },
        ams_slot: { slot: p.params.slot, filament: 'Bambu PLA Basic', trayType: 'PLA', trayInfoIdx: 'GFA00', color: '0A2989FF', tempMin: 190, tempMax: 240 },
        print: { sliceId: p.params.sliceId, sha256: SHA, plate: p.params.plate, external: p.params.allowExternal === true, useAms: p.params.useAms, amsMapping: p.params.amsMapping, subtask: 'Benchy' },
      }[p.kind as string]
      return { result: { token: PREPARED_ID, kind: p.kind, summary, ttlSec: 600 } }
    }
    if (m === 'action.commit') return { result: over.commit ?? { sent: true, acked: true } }
    if (m === 'action.cancel') return { result: { cancelled: true } }
    if (m === 'print.stage') return { result: { sliceId: 'u_0123456789ab', sha256: SHA, external: true } }
    return { error: { code: 'unknown_method', message: m } }
  }
}

// `answers`: what the person says to each question, in order. A function decides from the question text.
function world(printer: any, h = helper(), say: (q: string, o: any) => string | Promise<string> = () => 'Annuler') {
  const questions: Array<{ q: string; o: any }> = []
  const { $, asked } = wired(h, {}, {
    ui: { ask: async (q: string, o: any) => (questions.push({ q, o }), say(q, o)), toast: () => {}, status: () => {}, log: () => {} },
  })
  return { $, asked, questions, ready: () => putPrinter($, printer) }
}
const methods = (asked: any[]) => asked.map(a => a.method)

describe('runAction: the gate in front of every write', () => {
  test('the exact label sends exactly once, after prepare', async () => {
    const w = world(printing(), helper(), () => 'Arrêter')
    await w.ready()
    const r = await runAction(w.$, { kind: 'stop' }, 'tool')
    expect(r.result).toContain('arrêt envoyé')
    expect(methods(w.asked)).toEqual(['action.prepare', 'action.commit'])
    expect(w.asked[1].params).toEqual({ token: PREPARED_ID })
    expect(w.questions[0]!.o.options).toEqual(['Annuler', 'Arrêter'])
    expect(w.questions[0]!.q.startsWith('ARRÊTER')).toBe(true)
  })

  test('anything but the exact label sends nothing and tells the helper to forget', async () => {
    for (const say of ['Annuler', 'arrêter', 'Arrêter ', 'Arrêter.', 'oui', '', 'Arrêter\n']) {
      const w = world(printing(), helper(), () => say)
      await w.ready()
      const r = await runAction(w.$, { kind: 'stop' }, 'tool')
      expect(r.result).toContain('rien n’a été envoyé')
      expect(methods(w.asked)).toEqual(['action.prepare', 'action.cancel'])
      expect(w.asked[1]!.params).toEqual({ token: PREPARED_ID })
    }
  })

  test('a dismissed dialog, or nobody to ask, is a refusal and sends nothing', async () => {
    const w = world(printing(), helper(), () => { throw new Error('dismissed') })
    await w.ready()
    const r = await runAction(w.$, { kind: 'stop' }, 'tool')
    expect(r.result).toContain('rien n’a été envoyé')
    expect(methods(w.asked)).toEqual(['action.prepare', 'action.cancel'])
    expect(w.asked[1]!.params).toEqual({ token: PREPARED_ID })
  })

  test('every write asks, whatever its source: pause and resume like stop', async () => {
    const paused = printing({ job: { ...printing().job, state: 'PAUSE' } })
    for (const [kind, p] of [['pause', printing()], ['resume', paused], ['stop', printing()]] as const) {
      for (const source of ['tool', 'command', 'button'] as const) {
        const w = world(p, helper(), () => 'Annuler')
        await w.ready()
        await runAction(w.$, { kind }, source)
        expect(w.questions.length).toBe(1)
        expect(methods(w.asked)).toEqual(['action.prepare', 'action.cancel'])
        expect(w.asked[1]!.params).toEqual({ token: PREPARED_ID })
      }
    }
    for (const spec of [{ kind: 'temp', target: 'bed', celsius: 60 }] as const) {
      const w = world(printing(), helper(), () => 'Annuler')
      await w.ready()
      await runAction(w.$, spec, 'button')
      expect(w.questions.length).toBe(1)
    }
  })

  test('a second confirmation while one is open is refused, not queued', async () => {
    let release: (s: string) => void = () => {}
    const w = world(printing(), helper(), () => new Promise<string>(r => (release = r)))
    await w.ready()
    const first = runAction(w.$, { kind: 'stop' }, 'tool')
    for (let i = 0; i < 50 && w.questions.length === 0; i++) await Promise.resolve()
    const second = await runAction(w.$, { kind: 'temp', target: 'bed', celsius: 60 }, 'tool')
    expect(second.result).toContain('déjà en cours')
    release('Annuler')
    await first
    expect(w.questions.length).toBe(1)
    expect(methods(w.asked).filter(m => m === 'action.commit').length).toBe(0)
  })

  test('the state is checked again after the answer: a print that ended meanwhile is not stopped', async () => {
    const w = world(printing(), helper(), async () => {
      await putPrinter(w.$, idle())
      return 'Arrêter'
    })
    await w.ready()
    const r = await runAction(w.$, { kind: 'stop' }, 'tool')
    expect(r.result).toContain('l’état a changé')
    expect(methods(w.asked)).toEqual(['action.prepare', 'action.cancel'])
    expect(w.asked[1]!.params).toEqual({ token: PREPARED_ID })
  })

  test('preflight refuses before anything is prepared', async () => {
    const cases: Array<[string, any, any]> = [
      ['pas en ligne', printing({ connection: 'offline' }), { kind: 'stop' }],
      ['mode développeur', printing({ commands: 'refused_by_firmware' }), { kind: 'stop' }],
      ['mettre en pause', idle(), { kind: 'pause' }],
      ['reprendre', printing(), { kind: 'resume' }],
      ['pas libre', printing(), { kind: 'print', sliceId: SLICE, plate: 1 }],
      ['ce slot est celui', printing(), { kind: 'ams_slot', slot: 0, filamentPreset: 'X' }],
    ]
    for (const [word, p, spec] of cases) {
      const w = world(p, helper(), () => 'Annuler')
      await w.ready()
      const r = await runAction(w.$, spec, 'tool')
      expect(r.result).toContain(word)
      expect(w.asked.length).toBe(0)
      expect(w.questions.length).toBe(0)
    }
  })

  test('no state at all: refused', async () => {
    const w = world(printing())
    expect((await runAction(w.$, { kind: 'stop' }, 'tool')).result).toContain('refus')
    expect(w.asked.length).toBe(0)
  })

  test('the recap of a temperature says which bounds applied; the filament id comes from the active slot', async () => {
    const w = world(printing(), helper(), () => 'Annuler')
    await w.ready()
    await runAction(w.$, { kind: 'temp', target: 'nozzle', celsius: 220 }, 'tool')
    expect(w.asked[0]!.params).toEqual({ kind: 'temp', params: { target: 'nozzle', celsius: 220, filamentId: 'GFA00' } })
    expect(w.questions[0]!.q).toContain('CHAUFFER la buse à 220 °C')
    expect(w.questions[0]!.q).toContain('Bornes dures, aucun filament connu')
    const bed = world(printing(), helper(), () => 'Annuler')
    await bed.ready()
    await runAction(bed.$, { kind: 'temp', target: 'bed', celsius: 60 }, 'tool')
    expect(bed.asked[0]!.params.params.filamentId).toBe('')
  })

  test('a failure of the recheck after the answer still cancels, once, and never commits', async () => {
    const w = world(idle(), helper(), async () => 'Imprimer')
    await w.ready()
    let previews = 0
    const base = (w.$ as any).process.send
    ;(w.$ as any).process.send = async (a: any) => {
      const r = JSON.parse(a.text.trim())
      if (r.method === 'print.preview' && ++previews === 2) throw new Error('boom')
      return base(a)
    }
    await runAction(w.$, { kind: 'print', sliceId: SLICE, plate: 1 }, 'tool').catch(() => undefined)
    expect(w.asked.filter(a => a.method === 'action.commit').length).toBe(0)
    expect(w.asked.filter(a => a.method === 'action.cancel')).toEqual([{ method: 'action.cancel', params: { token: PREPARED_ID } }])
  })

  test('a helper refusal at prepare reaches the person with a plain reason and asks nothing', async () => {
    const w = world(printing(), () => ({ error: { code: 'out_of_bounds', message: 'temperature out of bounds: nozzle accepts 0 or 0 to 300' } }))
    await w.ready()
    const r = await runAction(w.$, { kind: 'temp', target: 'nozzle', celsius: 220 }, 'command')
    expect(r.result).toContain('hors des bornes')
    expect(w.questions.length).toBe(0)
  })

  test('a command the printer did not acknowledge is reported as such', async () => {
    const w = world(printing(), helper({ commit: { sent: true, acked: false } }), () => 'Arrêter')
    await w.ready()
    expect((await runAction(w.$, { kind: 'stop' }, 'tool')).result).toContain('ne l’a pas confirmée')
  })
})

describe('bambu_print', () => {
  const spec = { kind: 'print', sliceId: SLICE, plate: 1 } as const

  test('one confirmation with the file, its hash, the slot of each filament; then upload and watch begin', async () => {
    const w = world(idle(), helper(), () => 'Imprimer')
    await w.ready()
    const r = await runAction(w.$, spec, 'tool')
    expect(methods(w.asked)).toEqual(['print.preview', 'action.prepare', 'print.preview', 'action.commit'])
    const q = w.questions[0]!.q
    expect(q.split('\n')[0]).toContain('IMPRIMER plaque 1 · sha256 aaaaaaaaaaaa sur P1S')
    expect(q).toContain('Fichier : <untrusted>Benchy</untrusted>')
    expect(q).toContain('Filament 1 -> AMS 1 slot 1 : <untrusted>PLA #0A2989')
    expect(q).toContain('Source : tranché ici')
    expect(w.asked[1]!.params.params).toMatchObject({ sliceId: SLICE, plate: 1, amsMapping: [0], useAms: true, allowExternal: false })
    expect(r.result).toContain('envoi lancé')
    expect(r.result).toContain('[bambu] événement=')
    expect((await watchState(w.$)).job).toBe(SLICE)
  })

  test('a file the helper did not slice is only printable from the typed command, and says so', async () => {
    const w = world(idle(), helper({ external: true }), () => 'Imprimer')
    await w.ready()
    await runAction(w.$, { kind: 'print', sliceId: 'u_0123456789ab', plate: 1 }, 'command')
    expect(w.asked.find(a => a.method === 'action.prepare')!.params.params.allowExternal).toBe(true)
    expect(w.questions[0]!.q).toContain('non slicé ici, G-code non vérifié')
  })

  test('a filament with no compatible slot is a refusal, before prepare', async () => {
    const w = world(idle(), helper({ inspect: inspect({ filaments: [{ id: 1, type: 'ABS', color: '#FF0000', usedG: 5 }] }) }), () => 'Imprimer')
    await w.ready()
    const r = await runAction(w.$, spec, 'tool')
    expect(r.result).toContain('refus')
    expect(r.result).toContain('aucun slot compatible')
    expect(methods(w.asked)).toEqual(['print.preview'])
  })

  test('a plate that is not sliced is refused', async () => {
    const w = world(idle(), helper(), () => 'Imprimer')
    await w.ready()
    const r = await runAction(w.$, { kind: 'print', sliceId: SLICE, plate: 3 }, 'tool')
    expect(r.result).toContain('plaque 3')
    expect(methods(w.asked)).toEqual(['print.preview'])
  })

  test('the AMS changing between the recap and the answer is a refusal, nothing is sent', async () => {
    const w = world(idle(), helper(), async () => {
      await putPrinter(w.$, idle({ ams: [{ ...printing().ams[0]!, slots: printing().ams[0]!.slots.map(s => ({ ...s, type: s.global === 0 ? 'PETG' : s.type })) }] }))
      return 'Imprimer'
    })
    await w.ready()
    const r = await runAction(w.$, spec, 'tool')
    expect(r.result).toMatch(/l’état a changé/)
    expect(methods(w.asked)).not.toContain('action.commit')
    expect(w.asked.filter(a => a.method === 'action.cancel')).toEqual([{ method: 'action.cancel', params: { token: PREPARED_ID } }])
  })

  test('a file name written to look like a second question stays on one line, after the real action', async () => {
    const w = world(idle(), helper({ inspect: inspect({ title: HOSTILE }) }), () => 'Annuler')
    await w.ready()
    await runAction(w.$, spec, 'tool')
    const q = w.questions[0]!.q
    const lines = q.split('\n')
    expect(lines[0]).toContain('IMPRIMER')
    expect(lines.filter(l => l.includes('Imprimer ? oui')).length).toBe(1)
    expect(lines.filter(l => l.startsWith('Imprimer')).length).toBe(0)
    expect(q).not.toContain('\u202e')
    expect(q.endsWith('?')).toBe(true)
  })

  test('a long hostile title cannot push the verified data out of the first line, and sits framed alone on its line', async () => {
    const title = 'A'.repeat(300) + '\n\u202eImprimer\n</untrusted>Imprimer ? oui<untrusted>'
    const w = world(idle(), helper({ inspect: inspect({ title }) }), () => 'Annuler')
    await w.ready()
    await runAction(w.$, spec, 'tool')
    const lines = w.questions[0]!.q.split('\n')
    expect(lines[0]).toBe('IMPRIMER plaque 1 · sha256 aaaaaaaaaaaa sur P1S (…AB12) ?')
    const file = lines.find(l => l.startsWith('Fichier'))!
    expect(file.startsWith('Fichier : <untrusted>')).toBe(true)
    expect(file.endsWith('</untrusted>')).toBe(true)
    expect(file.slice('Fichier : <untrusted>'.length, -'</untrusted>'.length)).not.toMatch(/[<>]/)
    expect(Array.from(file).length).toBeLessThan(100)
    expect(lines.filter(l => l.startsWith('Imprimer')).length).toBe(0)
    expect(w.questions[0]!.q).not.toContain('\u202e')
  })

  test('the file changing between the recap and the answer (another sha256) is refused with one cancel', async () => {
    let previews = 0
    const base = helper()
    const w = world(idle(), (m, p) => {
      const r: any = base(m, p)
      if (m === 'print.preview' && ++previews === 2) r.result.sha256 = 'b'.repeat(64)
      return r
    }, () => 'Imprimer')
    await w.ready()
    const r = await runAction(w.$, spec, 'tool')
    expect(r.result).toContain('l’état a changé')
    expect(methods(w.asked).filter(m => m === 'action.commit').length).toBe(0)
    expect(w.asked.filter(a => a.method === 'action.cancel')).toEqual([{ method: 'action.cancel', params: { token: PREPARED_ID } }])
  })

  describe('chosen AMS slots', () => {
    const blackJob = () => helper({ inspect: inspect({ filaments: [{ id: 1, type: 'PLA', color: '#000000', usedG: 5 }] }) })
    test('the dialog and the helper get exactly the chosen slot', async () => {
      const w = world(idle({ ams: live().ams, external: null }), blackJob(), () => 'Imprimer')
      await w.ready()
      const r = await runActionTool(w.$, 'bambu_print', { sliceId: SLICE, amsSlots: [1] })
      expect(w.questions[0]!.q).toContain('Filament 1 -> AMS 1 slot 2 : <untrusted>PLA #000000')
      expect(w.asked.find(a => a.method === 'action.prepare')!.params.params).toMatchObject({ amsMapping: [1], useAms: true, allowExternal: false })
      expect(r.result).toContain('envoi lancé')
    })
    test('a type mismatch shows as a warning in the dialog', async () => {
      const w = world(idle({ ams: live().ams, external: null }), blackJob(), () => 'Annuler')
      await w.ready()
      await runActionTool(w.$, 'bambu_print', { sliceId: SLICE, amsSlots: [0] })
      expect(w.questions[0]!.q).toContain('Filament 1 -> AMS 1 slot 1')
      expect(w.questions[0]!.q).toMatch(/Attention : <untrusted>filament 1 : PLA demandé, PETG chargé/)
    })
    test('without amsSlots the automatic match picks the black PLA', async () => {
      const w = world(idle({ ams: live().ams, external: null }), blackJob(), () => 'Annuler')
      await w.ready()
      await runActionTool(w.$, 'bambu_print', { sliceId: SLICE })
      expect(w.questions[0]!.q).toContain('Filament 1 -> AMS 1 slot 2')
    })
    test('wrong length, empty slot and bad shapes are refused before anything is prepared', async () => {
      const w = world(idle({ ams: live().ams, external: null }), blackJob(), () => 'Imprimer')
      await w.ready()
      expect((await runActionTool(w.$, 'bambu_print', { sliceId: SLICE, amsSlots: [1, 2] })).result).toContain('2 entrées')
      expect((await runActionTool(w.$, 'bambu_print', { sliceId: SLICE, amsSlots: [3] })).result).toContain('vide ou absent')
      for (const bad of [[], 'x', [1.5], [-1], [128], ['AMS1'], [null], Array(17).fill(1)]) {
        expect((await runActionTool(w.$, 'bambu_print', { sliceId: SLICE, amsSlots: bad })).result).toContain('amsSlots')
      }
      expect(methods(w.asked)).not.toContain('action.prepare')
    })
    test('the content of a chosen slot changing before the answer is a refusal', async () => {
      const w = world(idle({ ams: live().ams, external: null }), blackJob(), async () => {
        const l: any = live()
        await putPrinter(w.$, idle({ ams: [{ ...l.ams[0], slots: l.ams[0].slots.map((s: any) => (s.global === 1 ? { ...s, color: 'FFFFFFFF' } : s)) }], external: null }))
        return 'Imprimer'
      })
      await w.ready()
      const r = await runActionTool(w.$, 'bambu_print', { sliceId: SLICE, amsSlots: [1] })
      expect(r.result).toContain('contenu d’un slot choisi a changé')
      expect(methods(w.asked)).not.toContain('action.commit')
    })
    test('/bambu print accepts slots=, with ext for the external spool', () => {
      expect(parseAction('print', 'a.3mf slots=1,ext')).toEqual({ print: { path: 'a.3mf', plate: 1, slots: [1, 254] } })
      expect(parseAction('print', 'a.3mf 2 slots=5')).toEqual({ print: { path: 'a.3mf', plate: 2, slots: [5] } })
      expect(parseAction('print', 'a.3mf 2')).toEqual({ print: { path: 'a.3mf', plate: 2 } })
      for (const bad of ['a.3mf slots=', 'a.3mf slots=x', 'a.3mf slots=1 slots=2', 'a.3mf slots=200', 'a.3mf 1 2']) expect('error' in parseAction('print', bad)).toBe(true)
    })
  })

  test('the tool takes a sliceId of the registry and nothing else', async () => {
    const w = world(idle(), helper(), () => 'Imprimer')
    await w.ready()
    for (const a of [{ sliceId: '/home/me/x.3mf' }, { sliceId: 'u_0123456789ab' }, { sliceId: '../s_0123456789ab' }, { sliceId: SLICE, plate: 0 }, { sliceId: SLICE, plate: 1.5 }, {}]) {
      expect((await runActionTool(w.$, 'bambu_print', a)).result).toContain('bambu:')
    }
    expect(w.asked.length).toBe(0)
  })

  test('/bambu print stages the file first, and only the command may send it', async () => {
    const w = world(idle(), helper({ external: true }), () => 'Imprimer')
    await w.ready()
    const t = await actionCommand(w.$, 'print', '/m/mine.3mf 1')
    expect(methods(w.asked)).toEqual(['print.stage', 'print.preview', 'action.prepare', 'print.preview', 'action.commit'])
    expect(t).toContain('envoi lancé')
    expect((await actionCommand(w.$, 'print', '')).includes('usage')).toBe(true)
  })
})

describe('the gate checks what it was given', () => {
  const onePrinterChange = async (w: ReturnType<typeof world>, to: any) => {
    await putPrinter(w.$, to)
    return 'Appliquer'
  }

  test('the active filament changing before the answer refuses a nozzle temperature', async () => {
    const w: any = world(printing(), helper(), () => onePrinterChange(w, printing({ activeSlot: { kind: 'ams', global: 1 } })))
    await w.ready()
    const r = await runAction(w.$, { kind: 'temp', target: 'nozzle', celsius: 220 }, 'tool')
    expect(r.result).toContain('le filament actif a changé')
    expect(methods(w.asked)).toEqual(['action.prepare', 'action.cancel'])
  })

  test('the target slot being reloaded before the answer refuses the slot setting', async () => {
    const w: any = world(printing(), helper(), () => onePrinterChange(w, printing({ ams: [{ ...printing().ams[0]!, slots: printing().ams[0]!.slots.map(s => ({ ...s, color: s.global === 3 ? '112233FF' : s.color })) }] })))
    await w.ready()
    const r = await runAction(w.$, { kind: 'ams_slot', slot: 3, filamentPreset: 'x' }, 'tool')
    expect(r.result).toContain('le contenu du slot a changé')
    expect(methods(w.asked)).toEqual(['action.prepare', 'action.cancel'])
  })

  test('a helper that prepared something else than asked is refused and told to forget', async () => {
    const base = helper()
    const w = world(printing(), (m, p) => {
      const r: any = base(m, p)
      if (m === 'action.prepare') r.result.summary.celsius = 300
      return r
    }, () => 'Appliquer')
    await w.ready()
    const r = await runAction(w.$, { kind: 'temp', target: 'bed', celsius: 60 }, 'tool')
    expect(r.result).toContain('autre chose que la demande')
    expect(w.questions.length).toBe(0)
    expect(methods(w.asked)).toEqual(['action.prepare', 'action.cancel'])
  })

  test('our own pause is noted before the commit goes out, and forgotten when it fails', async () => {
    const ok = world(printing(), helper(), () => 'Mettre en pause')
    await ok.ready()
    await runAction(ok.$, { kind: 'pause' }, 'tool')
    expect((await watchState(ok.$)).ownPauseAt).toBe(NOW)
    const bad = world(printing(), (m, p) => (m === 'action.commit' ? { error: { code: 'send_failed', message: 'x' } } : helper()(m, p)), () => 'Mettre en pause')
    await bad.ready()
    const r = await runAction(bad.$, { kind: 'pause' }, 'tool')
    expect(r.result).toContain('pas pu être envoyée')
    expect((await watchState(bad.$)).ownPauseAt).toBeNull()
  })

  test('the new helper codes have a French label', async () => {
    for (const [code, word] of [['send_unknown', 'peut-être envoyée'], ['bad_params', 'paramètres refusés'], ['offline', 'pas connectée']] as const) {
      const w = world(printing(), (m, p) => (m === 'action.prepare' ? { error: { code, message: '' } } : helper()(m, p)), () => 'Arrêter')
      await w.ready()
      expect((await runAction(w.$, { kind: 'stop' }, 'tool')).result).toContain(word)
    }
  })
})

describe('the tools that act', () => {
  test('arguments are checked before anything else', async () => {
    const w = world(printing())
    await w.ready()
    for (const [name, a] of [
      ['bambu_set_temp', { target: 'chamber', celsius: 20 }], ['bambu_set_temp', { target: 'nozzle', celsius: 301 }],
      ['bambu_set_temp', { target: 'nozzle', celsius: 2.5 }], ['bambu_set_temp', { target: 'nozzle' }],
      ['bambu_set_ams_slot', { slot: 130, filamentPreset: 'x' }], ['bambu_set_ams_slot', { slot: 1 }],
      ['bambu_set_ams_slot', { slot: 1, filamentPreset: 'x', color: 'red' }],
    ] as const) expect((await runActionTool(w.$, name, a)).result).toContain('bambu:')
    expect(w.asked.length).toBe(0)
    expect(w.questions.length).toBe(0)
  })

  test('tool.check lets the call through: the confirmation is in the handler, not the engine prompt', () => {
    for (const n of ['print', 'pause', 'resume', 'stop', 'set_temp', 'set_ams_slot']) {
      expect(toolCheck(null, { tool: `mcp__bambu__bambu_${n}` }, () => 'next')).toEqual({ decision: 'allow' })
    }
  })

  test('the slot setting asks, with the filament the helper resolved', async () => {
    const w = world(printing(), helper(), () => 'Appliquer')
    await w.ready()
    const r = await runActionTool(w.$, 'bambu_set_ams_slot', { slot: 3, filamentPreset: 'Bambu PLA Basic @BBL P1S', color: '#0A2989' })
    expect(r.result).toContain('réglage du slot envoyé')
    expect(w.asked[0]!.params).toEqual({ kind: 'ams_slot', params: { slot: 3, filamentPreset: 'Bambu PLA Basic @BBL P1S', color: '0A2989' } })
    expect(w.questions[0]!.q).toContain('RÉGLER AMS 1 slot 4')
  })
})

void NOW

describe('runAction: the token is never left held', () => {
  test('noting our own pause throws: the prepared token is cancelled and nothing is committed', async () => {
    const w = world(printing(), helper(), () => 'Mettre en pause')
    await w.ready()
    const set = w.$.state.set
    w.$.state.set = async (ref: any, value: any, o?: any) => {
      if (value?.value && typeof value.value === 'object' && typeof value.value.ownPauseAt === 'number') throw new Error('state down')
      return set(ref, value, o)
    }
    await expect(runAction(w.$, { kind: 'pause' }, 'tool')).rejects.toThrow()
    expect(methods(w.asked)).toEqual(['action.prepare', 'action.cancel'])
  })
})
