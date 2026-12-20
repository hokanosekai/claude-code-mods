import { describe, expect, test } from 'claude-code/testing'

import { Tracker } from '../hooks/tracker'

// tool.judge said ask and a permission dialog showed
const ask = (t: Tracker, id: string, tool: string, agentId?: string) => {
  t.check(id, tool, 'ask', agentId)
  return t.requested(tool, agentId, id)
}

describe('Tracker', () => {
  test('start sends the folder name and the repo, redacted, and the label', () => {
    const t = new Tracker()
    expect(t.start('/home/me/code/infra', 'lead')).toEqual({ kind: 'session', cwdName: 'infra', repo: 'infra', label: 'lead' })
    expect(new Tracker().start('/home/me/code/infra/app', undefined, 'infra')).toEqual({ kind: 'session', cwdName: 'app', repo: 'infra' })
  })
  test('the repo is redacted and cut to 60, and rides on the heartbeat', () => {
    const t = new Tracker()
    t.start('/w/app', undefined, 'mono token=abc123')
    expect((t.heartbeat() as any).repo).toBe('mono ***')
    expect(Array.from((new Tracker().start('/w/app', undefined, 'r'.repeat(90)) as any).repo).length).toBe(60)
  })
  test('a progress label different from the description becomes one task body, only when it changes', () => {
    const t = new Tracker()
    const row = (label: string) => [{ id: 'a1', type: 'Explore', description: 'find walls', label, status: 'running' }]
    expect(t.reconcile(row('find walls'))).toEqual([{ kind: 'agent', phase: 'start', agentId: 'a1', type: 'Explore', desc: 'find walls' }])
    expect(t.reconcile(row('Reading the router and its tests'))).toEqual([{ kind: 'agent', phase: 'task', agentId: 'a1', text: 'Reading the router and its tests' }])
    expect(t.reconcile(row('Reading the router and its tests'))).toEqual([])
    expect(t.reconcile(row('Writing the summary'))).toEqual([{ kind: 'agent', phase: 'task', agentId: 'a1', text: 'Writing the summary' }])
    expect((t.heartbeat() as any).agents[0].task).toBe('Writing the summary')
  })
  test('the task is redacted, flattened to one line and cut to 80 code points', () => {
    const t = new Tracker()
    t.agentStart('a1', 'Explore', 'd')
    const out: any = t.reconcile([{ id: 'a1', type: 'Explore', description: 'd', label: 'calling the api\nwith token=abc123 now', status: 'running' }])
    expect(out[0].text).toBe('calling the api with *** now')
    const long: any = t.reconcile([{ id: 'a1', type: 'Explore', description: 'd', label: 'z'.repeat(200), status: 'running' }])
    expect(Array.from(long[0].text).length).toBe(80)
    expect(long[0].text.endsWith('…')).toBe(true)
  })
  test('an agent with no label or description sends no task, and the label wins over a missing description', () => {
    const t = new Tracker()
    t.agentStart('a1', 'x', '')
    expect(t.reconcile([{ id: 'a1', type: 'x', description: '', status: 'running' }])).toEqual([])
    expect(t.reconcile([{ id: 'a1', type: 'x', description: '', label: 'doing it', status: 'running' }])).toEqual([{ kind: 'agent', phase: 'task', agentId: 'a1', text: 'doing it' }])
  })
  test('an ended or unknown agent gets no task', () => {
    const t = new Tracker()
    t.agentEnd('done', 'answer')
    expect(t.reconcile([{ id: 'done', type: 'x', description: 'd', label: 'late text', status: 'running' }])).toEqual([])
  })
  test('a turn end reports the cost added since its start and clears pending asks', () => {
    const t = new Tracker()
    t.turnStart(1.0)
    ask(t, 'p1', 'Bash')
    expect(t.turnEnd('answer', 1.234)).toEqual([
      { kind: 'perm', phase: 'settled', id: 'p1', denied: true },
      { kind: 'turn', phase: 'end', reason: 'answer', costAdded: 0.23, cost: 1.23 },
    ])
    expect(t.heartbeat()).toMatchObject({ pendingPerms: [], turnActive: false, cost: 1.234 })
  })
  test('only an ask with a dialog becomes a perm event', () => {
    const t = new Tracker()
    expect(t.check('p1', 'Bash', 'allow')).toBeNull()
    expect(t.check('p2', 'Bash', 'deny')).toBeNull()
    expect(t.check('p3', 'Bash', 'ask')).toBeNull()
    expect(t.requested('Bash', undefined, 'p3')).toEqual({ kind: 'perm', phase: 'ask', id: 'p3', tool: 'Bash' })
  })
  test('a call settles its pending ask and reports whether it was refused', () => {
    const t = new Tracker()
    ask(t, 'c1', 'Bash')
    t.callStart('c1', 'Bash', undefined, undefined)
    expect(t.callEnd('c1', true)).toEqual([
      { kind: 'perm', phase: 'settled', id: 'c1', denied: true },
      { kind: 'tool', phase: 'end', id: 'c1', tool: 'Bash', ok: false },
    ])
  })
  test('a call that errored or was refused ends with ok false, a call that went well carries no flag', () => {
    const t = new Tracker()
    t.callStart('a', 'Bash', undefined, undefined)
    t.callStart('b', 'Bash', undefined, undefined)
    t.callStart('c', 'Read', 'ag1', undefined)
    expect(t.callEnd('a', false, true)).toEqual([{ kind: 'tool', phase: 'end', id: 'a', tool: 'Bash', ok: false }])
    expect(t.callEnd('b', false, false)).toEqual([{ kind: 'tool', phase: 'end', id: 'b', tool: 'Bash' }])
    expect(t.callEnd('c', false, true)).toEqual([{ kind: 'tool', phase: 'end', id: 'c', tool: 'Read', agentId: 'ag1', ok: false }])
    expect(JSON.stringify(t.callEnd('zz', false, true))).toBe('[]')
  })
  test('a subagent tool is tracked on the agent and cleared at the end', () => {
    const t = new Tracker()
    t.agentStart('a1', 'Explore', 'find walls')
    t.callStart('c1', 'Grep', 'a1', undefined)
    expect(t.heartbeat()).toMatchObject({ agents: [{ agentId: 'a1', type: 'Explore', desc: 'find walls', tool: 'Grep' }] })
    t.callEnd('c1', false)
    expect((t.heartbeat() as any).agents[0].tool).toBeUndefined()
    expect(t.agentEnd('a1', 'answer')).toEqual([{ kind: 'agent', phase: 'end', agentId: 'a1', reason: 'answer' }])
    expect(t.agentEnd('a1', 'answer')).toEqual([])
  })
  test('SendMessage carries its target, other tools never carry input', () => {
    const t = new Tracker()
    expect(t.callStart('m1', 'SendMessage', undefined, 'tensai')).toEqual([{ kind: 'tool', phase: 'start', id: 'm1', tool: 'SendMessage', to: 'tensai' }])
    expect(t.callStart('b1', 'Bash', undefined, 'ignored')).toEqual([{ kind: 'tool', phase: 'start', id: 'b1', tool: 'Bash' }])
  })
  test('subagent steps are ignored, main steps carry model and context', () => {
    const t = new Tracker()
    expect(t.step('a1', 'haiku', 10, 200)).toBeNull()
    expect(t.step(undefined, 'opus', 1200, 200000)).toEqual({ kind: 'step', model: 'opus', ctxTokens: 1200, ctxWindow: 200000 })
  })
  test('bye clear forgets agents and asks', () => {
    const t = new Tracker()
    t.agentStart('a1', 'x', '')
    ask(t, 'p1', 'Bash')
    expect(t.bye('clear')).toEqual({ kind: 'bye', reason: 'clear' })
    expect(t.heartbeat()).toMatchObject({ agents: [], pendingPerms: [] })
  })
  test('descriptions are redacted and cut to 80', () => {
    const t = new Tracker()
    const b: any = t.agentStart('a1', 'builder', `deploy with token=abc ${'x'.repeat(200)}`)
    expect(b.desc.startsWith('deploy with ***')).toBe(true)
    expect(b.desc.length).toBe(80)
  })
  test('a main turn end settles a refused call but leaves subagent asks and calls alone', () => {
    const t = new Tracker()
    t.agentStart('a1', 'Explore', 'x')
    t.turnStart(0)
    ask(t, 'm1', 'Bash')
    t.callStart('m1', 'Bash', undefined, undefined)
    ask(t, 's1', 'Bash', 'a1')
    t.callStart('s1', 'Bash', 'a1', undefined)
    expect(t.turnEnd('answer', 0)).toEqual([
      { kind: 'perm', phase: 'settled', id: 'm1', denied: true },
      { kind: 'tool', phase: 'end', id: 'm1', tool: 'Bash' },
      { kind: 'turn', phase: 'end', reason: 'answer', costAdded: 0, cost: 0 },
    ])
    expect(t.heartbeat()).toMatchObject({ pendingPerms: ['s1'], agents: [{ agentId: 'a1', tool: 'Bash' }] })
  })
  test('an agent end settles that agent only, then ends it', () => {
    const t = new Tracker()
    t.agentStart('a1', 'Explore', 'x')
    t.agentStart('a2', 'Explore', 'y')
    ask(t, 's1', 'Bash', 'a1')
    t.callStart('s1', 'Bash', 'a1', undefined)
    ask(t, 's2', 'Bash', 'a2')
    expect(t.agentEnd('a1', 'answer')).toEqual([
      { kind: 'perm', phase: 'settled', id: 's1', denied: true },
      { kind: 'tool', phase: 'end', id: 's1', tool: 'Bash', agentId: 'a1' },
      { kind: 'agent', phase: 'end', agentId: 'a1', reason: 'answer' },
    ])
    expect(t.heartbeat()).toMatchObject({ pendingPerms: ['s2'] })
  })
  test('an agent end settles the asks of an agent it never saw, and says nothing else', () => {
    const t = new Tracker()
    ask(t, 's1', 'Bash', 'ghost')
    expect(t.agentEnd('ghost', 'answer')).toEqual([{ kind: 'perm', phase: 'settled', id: 's1', denied: true }])
  })
  test('an agent that already ended is not started again', () => {
    const t = new Tracker()
    t.agentEnd('a1', 'answer')
    expect(t.agentStart('a1', 'Explore', 'x')).toBeNull()
    expect((t.heartbeat() as any).agents).toEqual([])
  })
  test('parallel asked calls on main are both settled denied at the next main step', () => {
    const t = new Tracker()
    t.callStart('m1', 'Bash', undefined, undefined)
    ask(t, 'm1', 'Bash')
    t.callStart('m2', 'Bash', undefined, undefined)
    ask(t, 'm2', 'Bash')
    expect(t.stepStart()).toEqual([
      { kind: 'perm', phase: 'settled', id: 'm1', denied: true },
      { kind: 'perm', phase: 'settled', id: 'm2', denied: true },
      { kind: 'tool', phase: 'end', id: 'm1', tool: 'Bash' },
      { kind: 'tool', phase: 'end', id: 'm2', tool: 'Bash' },
    ])
  })
  test('a call that ended before the step leaves nothing to settle', () => {
    const t = new Tracker()
    t.callStart('m1', 'Bash', undefined, undefined)
    ask(t, 'm1', 'Bash')
    t.callEnd('m1', false)
    expect(t.stepStart()).toEqual([])
  })
  test('an agent step settles that agent only, a main step leaves agents alone', () => {
    const t = new Tracker()
    t.agentStart('a1', 'x', '')
    t.callStart('m1', 'Bash', undefined, undefined)
    ask(t, 'm1', 'Bash')
    t.callStart('s1', 'Bash', 'a1', undefined)
    ask(t, 's1', 'Bash', 'a1')
    expect(t.stepStart('a1')).toEqual([
      { kind: 'perm', phase: 'settled', id: 's1', denied: true },
      { kind: 'tool', phase: 'end', id: 's1', tool: 'Bash', agentId: 'a1' },
    ])
    expect((t.heartbeat() as any).pendingPerms).toEqual(['m1'])
    expect(t.stepStart().map((b: any) => b.id)).toEqual(['m1', 'm1'])
    expect((t.heartbeat() as any).agents.length).toBe(1)
  })
  test('the model is redacted wherever it is stored', () => {
    const t = new Tracker()
    t.step(undefined, 'opus' + ' password=hunter2', 1, 2)
    expect((t.heartbeat() as any).model).toBe('opus ***')
    expect((t.agentStart('a2', 'x', '', 'm token=abc') as any).model).toBe('m ***')
  })
  test('a received message is a bare msg in', () => {
    const t = new Tracker()
    expect(t.received()).toEqual({ kind: 'msg', phase: 'in' })
    expect(t.received('a1')).toEqual({ kind: 'msg', phase: 'in', agentId: 'a1' })
  })
  test('reconcile adds a running unknown agent, drops a vanished one, ignores an ended id', () => {
    const t = new Tracker()
    t.agentStart('old', 'x', '')
    ask(t, 'p1', 'Bash', 'old')
    t.agentEnd('done', 'answer')
    const out = t.reconcile([
      { id: 'new', type: '', name: 'helper', description: 'does token=abc things', status: 'running' },
      { id: 'old', type: 'x', description: '', status: 'completed' },
      { id: 'done', type: 'x', description: '', status: 'running' },
    ])
    expect(out).toEqual([
      { kind: 'perm', phase: 'settled', id: 'p1', denied: true },
      { kind: 'agent', phase: 'end', agentId: 'old', reason: 'gone' },
      { kind: 'agent', phase: 'start', agentId: 'new', type: 'helper', desc: 'does *** things' },
    ])
    expect(t.reconcile([{ id: 'new', type: 'helper', description: '', status: 'running' }])).toEqual([])
    expect(t.reconcile([{ id: 'new', type: 'helper', description: '', status: 'failed' }])).toEqual([{ kind: 'agent', phase: 'end', agentId: 'new', reason: 'gone' }])
  })
  test('first sight starts a listed running agent once, never an ended or unlisted one', () => {
    const t = new Tracker()
    const list = [{ id: 'a1', type: 'Explore', description: 'd', status: 'running' }]
    expect(t.unseen('a1')).toBe(true)
    expect(t.firstSight('a1', list)).toEqual([{ kind: 'agent', phase: 'start', agentId: 'a1', type: 'Explore', desc: 'd' }])
    expect(t.firstSight('a1', list)).toEqual([])
    expect(t.firstSight('zz', list)).toEqual([])
    t.agentEnd('a1', 'answer')
    expect(t.firstSight('a1', list)).toEqual([])
  })
  test('a classifier verdict settles an ask now: allow not denied, deny denied, ask stays', () => {
    const t = new Tracker()
    ask(t, 'j1', 'Bash')
    ask(t, 'j2', 'Bash')
    ask(t, 'j3', 'Bash')
    expect(t.judged('j1', 'allow')).toEqual([{ kind: 'perm', phase: 'settled', id: 'j1', denied: false }])
    expect(t.judged('j2', 'deny')).toEqual([{ kind: 'perm', phase: 'settled', id: 'j2', denied: true }])
    expect(t.judged('j3', 'ask')).toEqual([])
    expect(t.judged('j1', 'allow')).toEqual([])
    expect(t.judged('nope', 'allow')).toEqual([])
    expect((t.heartbeat() as any).pendingPerms).toEqual(['j3'])
  })
  test('an ask nobody was shown (auto mode) leaves no perm event at all', () => {
    const t = new Tracker()
    t.check('q1', 'mcp__x__y', 'ask')
    t.callStart('q1', 'mcp__x__y', undefined, undefined)
    expect(t.callEnd('q1', false)).toEqual([{ kind: 'tool', phase: 'end', id: 'q1', tool: 'mcp__x__y' }])
    expect((t.heartbeat() as any).pendingPerms).toEqual([])
    t.check('q2', 'Bash', 'ask')
    expect(t.stepStart()).toEqual([])
    expect(t.requested('Bash')).toMatchObject({ kind: 'perm', phase: 'ask' })
  })
  test('a dialog on a checked call raises the hand, a refusal settles it denied at the next step', () => {
    const t = new Tracker()
    t.callStart('r1', 'Bash', undefined, undefined)
    t.check('r1', 'Bash', 'ask')
    expect(t.requested('Bash')).toEqual({ kind: 'perm', phase: 'ask', id: 'r1', tool: 'Bash' })
    expect(t.stepStart()).toEqual([
      { kind: 'perm', phase: 'settled', id: 'r1', denied: true },
      { kind: 'tool', phase: 'end', id: 'r1', tool: 'Bash' },
    ])
  })
  test('a dialog with no prior check takes its id from the event fields, or a made-up one', () => {
    const t = new Tracker()
    expect(t.requested('Edit', 'a1', 'evt-1')).toEqual({ kind: 'perm', phase: 'ask', id: 'evt-1', tool: 'Edit' })
    const b: any = new Tracker().requested('Edit', 'a1')
    expect(b.id.startsWith('req-')).toBe(true)
    expect(t.stepStart('a1').length).toBe(1)
  })
  test('a classifier verdict clears a silent candidate without any event', () => {
    const t = new Tracker()
    t.check('z1', 'Bash', 'ask')
    expect(t.judged('z1', 'allow')).toEqual([])
    expect((t.requested('Bash', undefined, undefined) as { id: string } | null)?.id.startsWith('req-')).toBe(true)
  })
  test('ran clears a silent candidate without an event, and settles a raised ask as allowed', () => {
    const t = new Tracker()
    t.check('g1', 'Bash', 'ask')
    expect(t.ran('g1')).toEqual([])
    expect(t.promote('g1')).toBeNull()
    t.check('g2', 'Bash', 'ask')
    expect(t.promote('g2')).toEqual({ kind: 'perm', phase: 'ask', id: 'g2', tool: 'Bash' })
    expect(t.ran('g2')).toEqual([{ kind: 'perm', phase: 'settled', id: 'g2', denied: false }])
  })
  test('a candidate judged before the grace delay is not promoted', () => {
    const t = new Tracker()
    t.check('g3', 'Bash', 'ask')
    t.judged('g3', 'allow')
    expect(t.isCandidate('g3')).toBe(false)
    expect(t.promote('g3')).toBeNull()
  })
  test('tool names and end reasons are redacted and cut', () => {
    const t = new Tracker()
    const [start]: any = t.callStart('c1', 'mcp__x__token=abc123', undefined, undefined)
    expect(start.tool).toBe('***')
    expect((t.callEnd('c1', false).at(-1) as any).tool).toBe('***')
    expect((t.turnEnd('/home/me/x token=abc123', 0).at(-1) as any).reason).toBe('~/x ***')
    expect((t.bye('r'.repeat(90)) as any).reason.length).toBe(40)
  })
  test('the heartbeat carries the limits when there are some, and no field when there are none', () => {
    const t = new Tracker()
    expect('limits' in (t.heartbeat() as object)).toBe(false)
    t.limits = [{ kind: 'five_hour', pct: 23, resetsAt: 1797769652192 }]
    expect((t.heartbeat() as any).limits).toEqual([{ kind: 'five_hour', pct: 23, resetsAt: 1797769652192 }])
    t.limits = []
    expect('limits' in (t.heartbeat() as object)).toBe(false)
  })
})
