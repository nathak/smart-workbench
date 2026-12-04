import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const CWD = '/work'
const COMMAND = { origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 } } as const
const POLICY = '.claude/smartworkbench.json'

// The world beneath the plugin, with what a start does counted: how often the guard file was read, how many tools and commands were registered.
function world(on: On) {
  const store: Record<string, unknown> = {}
  const seen = { policyReads: 0, tools: 0, commands: 0, removed: 0, sessionId: 'session-a', noId: false }
  mock.clock(on, { now: 1000 })
  on('store.get', ($, e) => ({ value: store[e.key] }))
  on('store.set', ($, e) => {
    store[e.key] = JSON.parse(JSON.stringify(e.value))
    return { value: undefined }
  })
  on('store.keys', () => ({ value: Object.keys(store) }))
  on('session.cwd', () => ({ value: CWD }))
  on('session.root', () => ({ value: CWD }))
  on('session.id', () => {
    if (seen.noId) throw new Error('no id')
    return { value: seen.sessionId }
  })
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200000 }, rateLimits: [] } }))
  on('fs.read', ($, e) => {
    if (e.path.endsWith(POLICY)) seen.policyReads++
    throw new Error(`ENOENT: ${e.path}`)
  })
  on('fs.stat', ($, e) => {
    throw new Error(`ENOENT: ${e.path}`)
  })
  on('fs.exists', () => ({ value: false }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.log', () => ({ value: undefined }))
  on('process.run', () => ({ value: { exitCode: 128, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('command.register', ($, e) => {
    seen.commands++
    return { value: { command: e.name } }
  })
  on('tool.register', ($, e) => {
    seen.tools++
    return { value: { tool: `mcp__smartworkbench__${(e as unknown as { name: string }).name}` } }
  })
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('session.end', ($, e) => ({ sessionId: e.sessionId }))

  return seen
}

const START = { cwd: CWD, surface: 'terminal', isInteractive: false } as const

test('a second session.start for the same session registers again and changes nothing else: a running loop and the guard file are left alone', async ($, on) => {
  const seen = world(on)
  await $.session.start(START)
  const first = { policyReads: seen.policyReads, tools: seen.tools, commands: seen.commands }
  expect(first.tools).toBe(4)
  expect(first.commands).toBe(3)
  expect(first.policyReads).toBeGreaterThan(0)

  await $.command.run({ command: 'swb', args: 'loop 2 first; second', ...COMMAND })
  const before = (await $.command.run({ command: 'swb', args: 'loop status', ...COMMAND })).text
  expect(before).not.toContain('No loop')

  await $.session.start(START)
  expect(seen.tools).toBe(8)
  expect(seen.commands).toBe(6)
  expect(seen.policyReads).toBe(first.policyReads)
  expect((await $.command.run({ command: 'swb', args: 'loop status', ...COMMAND })).text).toBe(before)
})

test('two starts at the same time for one session run the start once', async ($, on) => {
  const seen = world(on)
  await Promise.all([$.session.start(START), $.session.start(START)])
  const once = seen.policyReads
  expect(once).toBeGreaterThan(0)
  await $.session.start(START)
  expect(seen.policyReads).toBe(once)
})

test('a start for another session (a new id, as after /clear) is a whole start again, as before', async ($, on) => {
  const seen = world(on)
  await $.session.start(START)
  const once = seen.policyReads
  await $.command.run({ command: 'swb', args: 'loop 2 first; second', ...COMMAND })

  seen.sessionId = 'session-b'
  await $.session.start(START)
  expect(seen.policyReads).toBe(once * 2)
  expect((await $.command.run({ command: 'swb', args: 'loop status', ...COMMAND })).text).toContain('No loop')
})

test('a session that ended starts whole again; session.end with another reason than unload stops nothing', async ($, on) => {
  const seen = world(on)
  await $.session.start(START)
  const once = seen.policyReads
  await $.session.end({ reason: 'other', sessionId: 'session-a', resume: {} } as never)
  await $.session.start(START)
  expect(seen.policyReads).toBe(once * 2)
  // The unloaded plugin ends without a live view to stop and without an error.
  await $.session.end({ reason: 'unload', sessionId: 'session-a', resume: {} } as never)
})

test('without a session id every start is a whole one', async ($, on) => {
  const seen = world(on)
  seen.noId = true
  await $.session.start(START)
  const once = seen.policyReads
  await $.session.start(START)
  expect(seen.policyReads).toBe(once * 2)
})

test('a late end of an earlier session leaves the newer session\'s start in place', async ($, on) => {
  const seen = world(on)
  await $.session.start(START)
  const once = seen.policyReads
  await $.session.end({ reason: 'clear', sessionId: 'session-old', resume: {} } as never)
  await $.session.start(START)
  expect(seen.policyReads).toBe(once)
})
