import { describe, expect, test } from 'claude-code/testing'

describe('smoke', () => {
  test('the mod loads and a session starts with it', async ($, on) => {
    on('session.start', async () => ({ cwd: '/work' }))
    const r: any = await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
    expect(r).toBeDefined()
  })
})
