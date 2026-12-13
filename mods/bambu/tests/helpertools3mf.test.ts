import { describe, expect, test } from 'claude-code/testing'

import { helperCommand } from '../hooks/command'
import { runHelperTool } from '../hooks/tools'
import { putPrinter } from '../hooks/state'
import { printing } from './fixtures'
import { wired } from './wired'

describe('helper tools: 3MF and models', () => {
  test('bambu_inspect_3mf resolves a relative path against the project and matches slots', async () => {
    const { $, asked } = wired(() => ({
      result: { title: 't', designer: '', application: 'BambuStudio', sliced: false, model: 'Bambu Lab P1S', nozzle: '0.4', warnings: [],
        plates: [{ index: 1, name: '', objects: [], sliced: false, predictionSec: null, weightG: null }],
        filaments: [{ id: 1, type: 'PLA', color: '#0A2989', usedG: null }, { id: 2, type: 'ABS', color: '#FFFFFF', usedG: null }] },
    }))
    await putPrinter($, printing())
    const r = (await runHelperTool($, 'bambu_inspect_3mf', { path: 'models/a.3mf' })).result
    expect(asked[0]!.params.path).toBe('/proj/models/a.3mf')
    expect(r).toContain('slot 0 (exact)')
    expect(r).toContain('aucun slot')
    expect(r).toContain('attention')
  })
  test('with no printer state the report says the AMS is unknown', async () => {
    const { $ } = wired(() => ({
      result: { title: 't', designer: '', application: 'a', sliced: false, model: '', nozzle: '', warnings: [],
        plates: [{ index: 1, name: '', objects: ['Body', 'Lid'], sliced: false, predictionSec: null, weightG: null }],
        filaments: [{ id: 1, type: 'PLA', color: '#0A2989', usedG: null }] },
    }))
    const r = (await runHelperTool($, 'bambu_inspect_3mf', { path: '/a.3mf' })).result
    expect(r).toContain('AMS inconnue, correspondance non vérifiée')
    expect(r).toContain('<untrusted field="object">Body</untrusted>')
  })
  test('a relative path with no project folder is refused before anything is sent', async () => {
    const { $, asked } = wired(() => ({ result: {} }), { CLAUDE_PROJECT_DIR: '' })
    expect((await runHelperTool($, 'bambu_analyze', { path: 'a.stl' })).result).toContain('chemin invalide')
    expect(asked.length).toBe(0)
  })

  test('paths through a folder of credentials are refused before anything is sent', async () => {
    const { $, asked } = wired(() => ({ result: {} }))
    for (const p of ['/home/u/.ssh/model.stl', '/home/u/.gnupg/a.3mf', 'sub/../.aws/x.stl', 'C:\\Users\\u\\.ssh\\m.stl', '/home/u/.SSH/m.stl', '/home/u/.Aws/m.stl']) {
      expect((await runHelperTool($, 'bambu_analyze', { path: p })).result).toContain('chemin invalide')
    }
    expect(asked.length).toBe(0)
  })

  test('/bambu inspect resolves the path, frees the strings of framing, and refuses a bad path', async () => {
    const { $, asked } = wired(() => ({
      result: { title: 'x\u202e', designer: '', application: 'a', sliced: false, model: '', nozzle: '', warnings: [], plates: [], filaments: [] },
    }))
    const r = await helperCommand($, 'inspect', 'models/a.3mf')
    expect(asked[0]!.params.path).toBe('/proj/models/a.3mf')
    expect(r).not.toContain('<untrusted')
    expect(await helperCommand($, 'inspect', '/home/u/.ssh/a.3mf')).toContain('usage')
    expect(asked.length).toBe(1)
  })
})
