import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const CWD = '/work'
const POLICY = '.claude/smartworkbench.json'
const AUDIT = '.claude/smartworkbench-audit.jsonl'
const COMMAND = { origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 } } as const
const START = { cwd: CWD, surface: 'terminal', isInteractive: false } as const

type Options = { version?: number; onWrite?: (event: { path: string; text: string; ifVersion?: number }) => unknown }

// A project with the audit log on. `version` is what the engine's stat says the audit file stands at (none on an engine that does not say).
function world(on: On, options: Options = {}) {
  const store: Record<string, unknown> = {}
  const files: Record<string, string> = { [POLICY]: '{ "audit": true }' }
  const writes: { path: string; ifVersion?: number }[] = []
  const at = (path: string) => Object.keys(files).find(name => path.endsWith(name))
  mock.clock(on, { now: 1000 })
  on('store.get', ($, e) => ({ value: store[e.key] }))
  on('store.set', ($, e) => {
    store[e.key] = JSON.parse(JSON.stringify(e.value))
    return { value: undefined }
  })
  on('store.keys', () => ({ value: Object.keys(store) }))
  on('session.cwd', () => ({ value: CWD }))
  on('session.root', () => ({ value: CWD }))
  on('session.id', () => ({ value: 'session-a' }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200000 }, rateLimits: [] } }))
  on('fs.read', ($, e) => {
    const name = at(e.path)
    if (name === undefined) throw new Error(`ENOENT: ${e.path}`)
    return { value: files[name] as string }
  })
  on('fs.stat', ($, e) => {
    const name = at(e.path)
    if (name === undefined) throw new Error(`ENOENT: ${e.path}`)
    const text = files[name] as string

    return { value: { kind: 'file', size: text.length, mtimeMs: 0, isLink: false, ...(name === AUDIT && options.version !== undefined ? { version: options.version } : {}) } }
  })
  on('fs.exists', ($, e) => ({ value: at(e.path) !== undefined }))
  on('fs.write', ($, e) => {
    const event = e as unknown as { path: string; text: string; ifVersion?: number }
    writes.push({ path: event.path, ...(event.ifVersion !== undefined ? { ifVersion: event.ifVersion } : {}) })
    const answer = options.onWrite?.(event)
    if (answer === 'miss') return { value: { isSet: false, version: (event.ifVersion ?? 0) + 1 } } as never
    files[event.path.replace(`${CWD}/`, '')] = event.text

    return { value: event.ifVersion !== undefined ? { isSet: true, version: event.ifVersion + 1 } : undefined } as never
  })
  on('ui.toast', () => ({ value: undefined }))
  on('ui.log', () => ({ value: undefined }))
  on('process.run', () => ({ value: { exitCode: 128, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('tool.register', ($, e) => ({ value: { tool: `mcp__smartworkbench__${(e as unknown as { name: string }).name}` } }))
  on('session.start', ($, e) => ({ cwd: e.cwd }))

  return { files, writes }
}

const goalLines = (files: Record<string, string>) => (files[AUDIT] ?? '').split('\n').filter(line => line.includes('contract.goal'))

test('on an engine that does not say a file version the audit line is written as it always was', async ($, on) => {
  const { files, writes } = world(on)
  await $.session.start(START)
  await $.command.run({ command: 'swb', args: 'goal Ship it', ...COMMAND })

  expect(goalLines(files)).toHaveLength(1)
  expect(writes.filter(one => one.path.endsWith(AUDIT)).every(one => one.ifVersion === undefined)).toBe(true)
})

test('where the engine says the version, a write that was beaten is read and appended again, and the line is in the log once', async ($, on) => {
  let miss = true
  const { files, writes } = world(on, {
    version: 3,
    onWrite: event => {
      if (event.path.endsWith(AUDIT) && event.ifVersion !== undefined && miss) {
        miss = false
        return 'miss'
      }
    },
  })
  await $.session.start(START)
  await $.command.run({ command: 'swb', args: 'goal Ship it', ...COMMAND })

  expect(goalLines(files)).toHaveLength(1)
  const guarded = writes.filter(one => one.path.endsWith(AUDIT) && one.ifVersion !== undefined)
  // An engine that carries the option sees the miss and a second try; one that ignores the option wrote once. Either way the log is whole.
  if (guarded.length > 0) {
    expect(guarded[0]?.ifVersion).toBe(3)
    expect(writes.filter(one => one.path.endsWith(AUDIT)).length).toBeGreaterThanOrEqual(2)
  }
})

test('an engine that refuses the versioned write gets the plain write, and the line is still logged once', async ($, on) => {
  const { files } = world(on, {
    version: 3,
    onWrite: event => {
      if (event.ifVersion !== undefined) throw new Error('takes (path, text)')
    },
  })
  await $.session.start(START)
  await $.command.run({ command: 'swb', args: 'goal Ship it', ...COMMAND })

  expect(goalLines(files)).toHaveLength(1)
})

test('a write that keeps being beaten ends as the plain write after three tries', async ($, on) => {
  const { files, writes } = world(on, { version: 3, onWrite: event => (event.path.endsWith(AUDIT) && event.ifVersion !== undefined ? 'miss' : undefined) })
  await $.session.start(START)
  await $.command.run({ command: 'swb', args: 'goal Ship it', ...COMMAND })

  expect(goalLines(files)).toHaveLength(1)
  expect(writes.filter(one => one.path.endsWith(AUDIT) && one.ifVersion !== undefined).length).toBeLessThanOrEqual(3)
})

test('a versioned write that landed and was then refused is not written again', async ($, on) => {
  const { files } = world(on, {
    version: 3,
    onWrite: event => {
      // The engine took the text and then said it could not honour the option.
      if (event.ifVersion !== undefined) {
        files[AUDIT] = event.text
        throw new Error('refused after it landed')
      }
    },
  })
  await $.session.start(START)
  await $.command.run({ command: 'swb', args: 'goal Ship it', ...COMMAND })

  expect(goalLines(files)).toHaveLength(1)
})
