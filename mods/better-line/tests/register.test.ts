import { describe, expect, test } from 'claude-code/testing'

import { complete, engine, line, measure, mount, start, step, at, world, REPO, HOUR, MIN } from './harness'

describe('better-line', () => {
  for (const surface of ['terminal', 'desktop'] as const) {
    test(`draws every segment (${surface})`, async ($, on) => {
      engine(on, world())
      await start($)
      const ui = await mount($, 120, surface)
      expect(await line(ui)).toBe('⎇ dotfiles · main   opus 5.5   ctx ▅▁▁▁ 14%   5h ▄▁▁▁ 10% ↻2h45   7d ███▄ 86% ↻1d20   $0.30')
      expect(await ui.find({ type: 'Text', text: /engine band/ })).toBeDefined() // stacked, not replaced
      expect((await ui.find({ type: 'Text', text: /^ 14%$/ }))?.props?.color).toBe('green')
      expect((await ui.find({ type: 'Text', text: /^ 10%$/ }))?.props?.color).toBe('green')
      expect((await ui.find({ type: 'Text', text: /^ 86%$/ }))?.props?.color).toBe('yellow')
      await ui.unmount()
    })
  }

  test('a measurement redraws context, windows and cost', async ($, on) => {
    engine(on, world())
    await start($)
    const ui = await mount($)
    await measure($, [{ kind: 'five_hour', percentUsed: 42, resetsAt: at(2 * HOUR + 10 * MIN) }], 4.32, 55)
    const text = await line(ui)
    expect(text).toContain('ctx ██▂▁ 55%')
    expect(text).toContain('5h █▆▁▁ 42% ↻2h10')
    expect(text).toContain('$4.32')
    expect(text).not.toContain('7d')
    expect((await ui.find({ type: 'Text', text: /^ 55%$/ }))?.props?.color).toBe('yellow')
    await measure($, [{ kind: 'five_hour', percentUsed: 90, resetsAt: at(HOUR) }], 4.32, 80)
    expect((await ui.find({ type: 'Text', text: /^ 90%$/ }))?.props?.color).toBe('red')
    expect((await ui.find({ type: 'Text', text: /^ 80%$/ }))?.props?.color).toBe('red')
    await ui.unmount()
  })

  test('measurements build the 5h history: the ETA shows once 5 minutes of rise are known', async ($, on) => {
    const { clock } = engine(on, world())
    await start($)
    const ui = await mount($)
    const limit = (pct: number) => [{ kind: 'five_hour', percentUsed: pct, resetsAt: at(2 * HOUR + 45 * MIN) }]
    await measure($, limit(60), 1, 14)
    expect(await line(ui)).not.toContain('⚠')
    await clock.advance(10 * MIN)
    await measure($, limit(70), 1, 14)
    expect(await line(ui)).toContain('70% ⚠5m ↻2h35') // from the 10 % read at start: 6 points/min, 30 left
    await measure($, limit(5), 1, 14) // the window reset: history starts over
    expect(await line(ui)).not.toContain('⚠')
    await ui.unmount()
  })

  test('yields the band to a survey', async ($, on) => {
    engine(on, world())
    await start($)
    const ui = await $.ui.mount({
      plugin: 'better-line',
      surface: 'terminal',
      component: 'AbovePrompt',
      props: { hasSurvey: true, isWorking: false, maxRows: 10, bodyColumns: 120 },
    } as any)
    expect(await line(ui)).toBe('')
    expect(await ui.find({ type: 'Text', text: /engine band/ })).toBeDefined()
    await ui.unmount()
  })

  test('no subscription: no 5h and no 7d, the rest stays', async ($, on) => {
    engine(on, world({ usage: { rateLimits: [], cost: { usd: 1.5 }, context: { percent: 14 } } }))
    await start($)
    const ui = await mount($)
    expect(await line(ui)).toBe('⎇ dotfiles · main   opus 5.5   ctx ▅▁▁▁ 14%   $1.50')
    await ui.unmount()
  })

  test('outside a repository the repo segment is absent', async ($, on) => {
    engine(on, world({ copy: null }))
    await start($)
    const ui = await mount($)
    expect(await line(ui)).toMatch(/^opus 5\.5 {3}ctx/)
    await ui.unmount()
  })

  test('nothing to show: the line hides', async ($, on) => {
    engine(on, world({ copy: null, model: null, usage: { rateLimits: [], cost: { usd: 0 } } }))
    await start($)
    const ui = await mount($)
    expect(await line(ui)).toBe('')
    expect(await ui.find({ type: 'Text', text: /engine band/ })).toBeDefined()
    await ui.unmount()
  })
  test('the end of a turn recomputes everything: a model change shows', async ($, on) => {
    const w = world()
    engine(on, w)
    await start($)
    const ui = await mount($)
    expect(await line(ui)).toContain('opus 5.5')
    w.model = 'claude-sonnet-4-6'
    w.files = ['a.ts']
    await complete($)
    const text = await line(ui)
    expect(text).toContain('sonnet 4.6')
    expect(text).toContain('main*')
    await ui.unmount()
  })

  test('a subagent turn does not trigger a refresh', async ($, on) => {
    const w = world()
    engine(on, w)
    await start($)
    const ui = await mount($)
    w.model = 'claude-sonnet-4-6'
    await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't', agentId: 'sub-1', reason: 'answer' })
    expect(await line(ui)).toContain('opus 5.5')
    await ui.unmount()
  })

  test('every 30 s the git state and the countdowns move', async ($, on) => {
    const w = world()
    const { clock } = engine(on, w)
    await start($)
    const ui = await mount($)
    expect(await line(ui)).toContain('main   ')
    expect(await line(ui)).toContain('↻2h45')

    w.files = ['a.ts'] // a file changed since the last look
    await clock.advance(30_000)
    expect(await line(ui)).toContain('main*')

    await clock.advance(4 * 30_000) // 2 minutes 30 in all
    expect(await line(ui)).toContain('↻2h43')
    await ui.unmount()
  })

  test('a window past its reset time hides until a fresh reading', async ($, on) => {
    const { clock } = engine(
      on,
      world({ usage: { rateLimits: [{ kind: 'five_hour', percentUsed: 96, resetsAt: at(10 * MIN) }], cost: { usd: 2 }, context: { percent: 14 } } }),
    )
    await start($)
    const ui = await mount($)
    expect(await line(ui)).toContain('5h ███▇ 96% ↻10m')
    await clock.advance(11 * MIN)
    expect(await line(ui)).not.toContain('5h')
    expect(await line(ui)).toContain('$2.00')
    await ui.unmount()
  })

  test('a second session.start does not stack a second timer', async ($, on) => {
    const w = world()
    const { clock } = engine(on, w)
    await start($)
    await start($)
    const ui = await mount($)
    w.files = ['a.ts']
    await clock.advance(30_000)
    expect(await line(ui)).toContain('main*')
    await ui.unmount()
  })
  test('a model source that rejects hides only the model', async ($, on) => {
    engine(on, world({ model: null }))
    await start($)
    const ui = await mount($)
    const text = await line(ui)
    expect(text).not.toContain('opus')
    expect(text).toBe('⎇ dotfiles · main   ctx ▅▁▁▁ 14%   5h ▄▁▁▁ 10% ↻2h45   7d ███▄ 86% ↻1d20   $0.30')
    await ui.unmount()
  })

  test('a usage source that rejects hides context, 5h, 7d and cost, not repo and model', async ($, on) => {
    engine(on, world({ usage: null }))
    await start($)
    const ui = await mount($)
    expect(await line(ui)).toBe('⎇ dotfiles · main   opus 5.5')
    await ui.unmount()
  })

  test('a source that fails later hides its segment at the next refresh, the others stay', async ($, on) => {
    const w = world()
    engine(on, w)
    await start($)
    const ui = await mount($)
    expect(await line(ui)).toContain('opus 5.5')
    w.model = null
    await complete($)
    const text = await line(ui)
    expect(text).not.toContain('opus')
    expect(text).toContain('ctx')
    expect(text).toContain('⎇ dotfiles')
    await ui.unmount()
  })

  test('every source down: the line hides, the engine band stays', async ($, on) => {
    engine(on, world({ model: null, usage: null, copy: null }))
    await start($)
    const ui = await mount($)
    expect(await line(ui)).toBe('')
    expect(await ui.find({ type: 'Text', text: /engine band/ })).toBeDefined()
    await ui.unmount()
  })
  test('before the first model request there is no effort: the model alone', async ($, on) => {
    engine(on, world())
    await start($)
    const ui = await mount($)
    expect(await line(ui)).toContain('opus 5.5   ctx')
    await ui.unmount()
  })

  test('the effort of the main loop shows after the model once a step carried it', async ($, on) => {
    engine(on, world())
    await start($)
    const ui = await mount($)
    await step($, { effort: 'medium' })
    expect(await line(ui)).toContain('opus 5.5 · medium   ctx')
    await step($, { effort: 'xhigh' })
    expect(await line(ui)).toContain('opus 5.5 · xhigh   ctx')
    await ui.unmount()
  })

  test('a step of a subagent does not change the effort', async ($, on) => {
    engine(on, world())
    await start($)
    const ui = await mount($)
    await step($, { effort: 'medium' })
    await step($, { effort: 'max', agentId: 'sub-1' })
    expect(await line(ui)).toContain('opus 5.5 · medium   ctx')
    await ui.unmount()
  })

  test('a step with no effort (a model that takes none) or a numeric budget hides it', async ($, on) => {
    engine(on, world())
    await start($)
    const ui = await mount($)
    await step($, { effort: 'high' })
    expect(await line(ui)).toContain('opus 5.5 · high')
    await step($, {})
    expect(await line(ui)).toContain('opus 5.5   ctx')
    await step($, { effort: 'low' })
    await step($, { effort: 8000 })
    expect(await line(ui)).toContain('opus 5.5   ctx')
    await ui.unmount()
  })
  test('narrow terminals drop 7d, cost, effort, repo name, then the 5h countdown; context and branch stay', async ($, on) => {
    engine(on, world({ files: ['a.ts'] }))
    await start($)
    await step($, { effort: 'medium' })
    const steps: [number, string][] = [
      [101, '⎇ dotfiles · main*   opus 5.5 · medium   ctx ▅▁▁▁ 14%   5h ▄▁▁▁ 10% ↻2h45   7d ███▄ 86% ↻1d20   $0.30'],
      [81, '⎇ dotfiles · main*   opus 5.5 · medium   ctx ▅▁▁▁ 14%   5h ▄▁▁▁ 10% ↻2h45   $0.30'],
      [73, '⎇ dotfiles · main*   opus 5.5 · medium   ctx ▅▁▁▁ 14%   5h ▄▁▁▁ 10% ↻2h45'],
      [64, '⎇ dotfiles · main*   opus 5.5   ctx ▅▁▁▁ 14%   5h ▄▁▁▁ 10% ↻2h45'],
      [53, '⎇ main*   opus 5.5   ctx ▅▁▁▁ 14%   5h ▄▁▁▁ 10% ↻2h45'],
      [47, '⎇ main*   opus 5.5   ctx ▅▁▁▁ 14%   5h ▄▁▁▁ 10%'],
      [20, '⎇ main*   opus 5.5   ctx ▅▁▁▁ 14%   5h ▄▁▁▁ 10%'], // nothing left to drop
    ]
    for (const [columns, expected] of steps) {
      const ui = await mount($, columns + 2)
      expect(await line(ui)).toBe(expected)
      await ui.unmount()
    }
  })

  test('a throwing measurement leaves the host result intact and the line up', async ($, on) => {
    engine(on, world())
    await start($)
    const ui = await mount($)
    const result = await $.session.measure({ context: undefined, rateLimits: [], changed: ['context'] } as any)
    expect(result).toEqual({ changed: ['context'] })
    expect(await line(ui)).toContain('opus 5.5')
    await ui.unmount()
  })

  test('a measurement that lands while a load is in flight is not overwritten by it', async ($, on) => {
    const w = world()
    engine(on, w)
    await start($)
    const ui = await mount($)
    let release!: () => void
    w.usageGate = new Promise<void>(r => (release = r))
    const pending = complete($) // load starts, its usage read waits on the gate
    await measure($, [{ kind: 'five_hour', percentUsed: 42, resetsAt: at(2 * HOUR + 10 * MIN) }], 4.32, 55)
    release()
    await pending
    const text = await line(ui)
    expect(text).toContain('ctx ██▂▁ 55%')
    expect(text).toContain('$4.32')
    expect(text).not.toContain('7d')
    await ui.unmount()
  })

  test('a new session forgets the effort of the last one', async ($, on) => {
    engine(on, world())
    await start($)
    const ui = await mount($)
    await step($, { effort: 'medium' })
    expect(await line(ui)).toContain('opus 5.5 · medium')
    await start($)
    expect(await line(ui)).toContain('opus 5.5   ctx')
    await ui.unmount()
  })

  test('outside a repository the 30 s pulse does not look for one again', async ($, on) => {
    const w = world({ copy: null })
    const { clock, calls } = engine(on, w)
    await start($)
    const ui = await mount($)
    const before = calls.detect
    expect(before).toBeGreaterThan(0)
    await clock.advance(3 * 30_000)
    expect(calls.detect).toBe(before)
    expect(calls.diff).toBe(0)
    w.copy = REPO
    await complete($) // a turn end looks again
    expect(await line(ui)).toContain('⎇ dotfiles')
    await ui.unmount()
  })

  test('inside a repository the 30 s pulse still reads the diff', async ($, on) => {
    const { clock, calls } = engine(on, world())
    await start($)
    const before = calls.diff
    await clock.advance(2 * 30_000)
    expect(calls.diff).toBe(before + 2)
  })

  test('a slow load whose repo read began before a newer pulse result is dropped', async ($, on) => {
    const w = world({ copy: { ...REPO, branch: 'old' } })
    const { clock } = engine(on, w)
    await start($)
    const ui = await mount($)
    let release!: () => void
    let entered!: () => void
    const seen = new Promise<void>(r => (entered = r))
    w.detectGate = new Promise<void>(r => (release = r))
    w.onDetect = entered
    const pending = complete($) // load reads 'old' and waits on the gate
    await seen
    w.onDetect = undefined
    w.copy = { ...REPO, branch: 'new' }
    await clock.advance(30_000) // a pulse reads 'new' and lands first
    expect(await line(ui)).toContain('· new')
    release()
    await pending
    expect(await line(ui)).toContain('· new')
    await ui.unmount()
  })

  test('a repo read that fails is retried at the next pulse, unlike "no repository"', async ($, on) => {
    const w = world({ detectFails: 1 })
    const { clock, calls } = engine(on, w)
    await start($)
    const ui = await mount($)
    expect(await line(ui)).not.toContain('⎇')
    const before = calls.detect
    await clock.advance(30_000)
    expect(calls.detect).toBe(before + 1)
    expect(await line(ui)).toContain('⎇ dotfiles · main')
    await ui.unmount()
  })

  test('a pulse does not start while the previous one is still running', async ($, on) => {
    const w = world()
    const { clock, calls } = engine(on, w)
    await start($)
    const ui = await mount($)
    const before = calls.detect
    let release!: () => void
    w.detectGate = new Promise<void>(r => (release = r))
    await clock.advance(30_000) // pulse 1 waits on its detect
    await clock.advance(30_000) // pulse 2 returns early
    expect(calls.detect).toBe(before + 1)
    release()
    await clock.advance(30_000) // pulse 3 runs
    expect(calls.detect).toBe(before + 2)
    await ui.unmount()
  })

  test('a failing source is logged once, not at every refresh, and again after it recovers', async ($, on) => {
    const w = world({ model: null })
    engine(on, w)
    const logs: string[] = []
    on('ui.log', (_$: any, e: any) => {
      logs.push(e.text)
      return { value: undefined }
    })
    await start($)
    await complete($)
    await complete($)
    expect(logs.filter(t => t.includes('model source failed'))).toHaveLength(1)
    w.model = 'claude-opus-5-5'
    await complete($)
    w.model = null
    await complete($)
    expect(logs.filter(t => t.includes('model source failed'))).toHaveLength(2)
  })
})
