import { describe, expect, test } from 'claude-code/testing'

import { SPECS, runHelperTool } from '../hooks/tools'
import { onEvent } from '../hooks/register'
import { putSlice, slices } from '../hooks/state'
import { JOB, wired } from './wired'

describe('helper tools: slicing', () => {
  test('a helper refusal reaches Claude with a plain reason', async () => {
    const { $ } = wired(() => ({ error: { code: 'override_refused', message: 'machine_start_gcode: not allowed' } }))
    const r = (await runHelperTool($, 'bambu_slice', {
      path: '/m/a.stl', machine: 'M', process: 'P', filaments: ['F'], overrides: { machine_start_gcode: { value: 'M104 S300', reason: 'x' } },
    })).result
    expect(r).toContain('réglage refusé')
    expect(r).toContain('<untrusted field="helper">machine_start_gcode: not allowed</untrusted>')
  })
  test('bambu_slice checks its own input before asking the helper', async () => {
    const { $, asked } = wired(() => ({ result: { jobId: JOB } }))
    const bad = [
      { path: '/m/a.stl', machine: 'M', process: 'P', filaments: [] },
      { path: '/m/a.stl', machine: 'M', process: 'P', filaments: [1] },
      { path: '/m/a.stl', machine: 5, process: 'P', filaments: ['F'] },
      { path: '/m/a.stl', machine: 'M', process: 'P', filaments: ['F'], overrides: { layer_height: { value: { a: 1 } } } },
    ]
    for (const a of bad) expect((await runHelperTool($, 'bambu_slice', a)).result).toContain('bambu:')
    expect(asked.length).toBe(0)
  })
  test('bambu_slice starts, bambu_slice_status reports and the panel atom follows', async () => {
    const done = { jobId: JOB, state: 'done', percent: 100, message: 'done', error: null,
      result: { sliceId: 's_0123456789ab', sha256: 'a'.repeat(64), plates: [{ index: 1, timeSec: 3720, grams: [20.1], warnings: [] }], machine: 'M', process: 'P', filaments: ['F'], overrides: [{ key: 'layer_height', value: '0.12', reason: 'detail' }], warnings: [] } }
    const { $, asked } = wired(m => (m === 'slice.start' ? { result: { jobId: JOB } } : { result: done }))
    const s = (await runHelperTool($, 'bambu_slice', { path: '/m/a.stl', machine: 'M', process: 'P', filaments: ['F'], overrides: { layer_height: { value: 0.12, reason: 'detail' } } })).result
    expect(s).toContain(JOB)
    expect(asked[0]!.params.overrides.layer_height).toEqual({ value: 0.12, reason: 'detail' })
    expect((await slices($))[JOB]!.state).toBe('running')
    const r = (await runHelperTool($, 'bambu_slice_status', { jobId: JOB })).result
    expect(r).toContain('1h02')
    expect(r).toContain('20.1 g')
    expect(r).toContain('s_0123456789ab')
    expect((await slices($))[JOB]!.state).toBe('done')
    expect((await runHelperTool($, 'bambu_slice_status', { jobId: '../x' })).result).toContain('jobId invalide')
  })
  test('a job event from the helper updates the stored job', async () => {
    const { $ } = wired(() => ({ result: {} }))
    await onEvent($, { t: 'job', job: { jobId: JOB, state: 'running', percent: 42, message: 'Generating G-code', error: null, result: null } }, [])
    expect((await slices($))[JOB]).toMatchObject({ percent: 42 })
    await onEvent($, { t: 'job', job: { jobId: 'bad' } }, [])
    expect(Object.keys(await slices($))).toEqual([JOB])
  })
  test('only the four newest jobs are kept', async () => {
    const { $ } = wired(() => ({ result: {} }))
    for (let i = 0; i < 6; i++) await onEvent($, { t: 'job', job: { jobId: `000000000000000${i}`, state: 'running', percent: i } }, [])
    expect(Object.keys(await slices($))).toEqual(['0000000000000002', '0000000000000003', '0000000000000004', '0000000000000005'])
  })

  test('more than 20 overrides or 16 filaments are refused, not cut', async () => {
    const { $, asked } = wired(() => ({ result: { jobId: JOB } }))
    const many: Record<string, unknown> = {}
    for (let i = 0; i < 21; i++) many[`k${i}`] = { value: 1 }
    const base = { path: '/m/a.stl', machine: 'M', process: 'P', filaments: ['F'] }
    expect((await runHelperTool($, 'bambu_slice', { ...base, overrides: many })).result).toContain('20 au plus')
    expect((await runHelperTool($, 'bambu_slice', { ...base, filaments: Array(17).fill('F') })).result).toContain('1 à 16')
    expect(asked.length).toBe(0)
  })

  test('names and keys that are too long are refused, not cut', async () => {
    const { $, asked } = wired(() => ({ result: { jobId: JOB } }))
    const base = { path: '/m/a.stl', machine: 'M', process: 'P', filaments: ['F'] }
    const long = (n: number) => 'x'.repeat(n)
    for (const a of [
      { ...base, machine: long(201) },
      { ...base, process: long(201) },
      { ...base, filaments: [long(201)] },
      { ...base, overrides: { [long(61)]: { value: 1 } } },
    ]) expect((await runHelperTool($, 'bambu_slice', a)).result).toContain('trop long')
    expect(asked.length).toBe(0)
    expect((await runHelperTool($, 'bambu_slice', { ...base, machine: long(200), overrides: { [long(60)]: { value: 1 } } })).result).toContain(JOB)
  })
  test('the description names every source extension', () => {
    const d = SPECS.find(s => s.name === 'bambu_slice')!.description
    for (const ext of ['.stl', '.obj', '.3mf', '.step', '.stp']) expect(d).toContain(ext)
  })

  test('a job the helper no longer knows is stored as failed, not running forever', async () => {
    const run = { jobId: JOB, state: 'running', percent: 10, message: 'x', error: null, result: null }
    for (const code of ['unknown_job', 'helper_gone']) {
      const { $ } = wired(() => ({ error: { code, message: 'gone' } }))
      await putSlice($, run as any)
      await runHelperTool($, 'bambu_slice_status', { jobId: JOB })
      expect((await slices($))[JOB]).toMatchObject({ state: 'failed', error: { code: 'helper_gone' } })
    }
  })
  test('the new error codes have a French label', async () => {
    const { $ } = wired(() => ({ error: { code: 'slicer_timeout', message: 'm' } }))
    const r = (await runHelperTool($, 'bambu_slice_status', { jobId: JOB })).result
    expect(r).toContain('délai')
    for (const c of ['slicer_failed', 'slicer_refused', 'no_export', 'cancelled', 'unknown_job', 'reply_too_large', 'internal']) {
      const w = wired(() => ({ error: { code: c, message: '' } }))
      expect((await runHelperTool(w.$, 'bambu_slice_status', { jobId: JOB })).result).not.toContain('erreur ' + c)
    }
  })
})
