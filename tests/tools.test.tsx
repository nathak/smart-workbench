import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const CWD = '/work'

function world(on: On) {
  const store: Record<string, unknown> = {}
  mock.clock(on, { now: 1000 })
  on('store.get', ($, e) => ({ value: store[e.key] }))
  on('store.set', ($, e) => {
    store[e.key] = JSON.parse(JSON.stringify(e.value))
    return { value: undefined }
  })
  on('store.keys', () => ({ value: Object.keys(store) }))
  on('session.cwd', () => ({ value: CWD }))
  on('session.root', () => ({ value: CWD }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200000 }, rateLimits: [] } }))
  on('fs.read', ($, e) => {
    throw new Error(`ENOENT: ${e.path}`)
  })
  on('fs.stat', ($, e) => {
    throw new Error(`ENOENT: ${e.path}`)
  })
  on('fs.exists', () => ({ value: false }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.log', () => ({ value: undefined }))
  on('process.run', () => ({ value: { exitCode: 128, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('session.start', ($, e) => ({ cwd: e.cwd }))
}

type Spec = Record<string, unknown> & { name: string }

test('the tools this plugin registers carry what Claude Code may know of them: the import graph only reads and may run beside other tools, the others change the contract', async ($, on) => {
  world(on)
  const specs: Spec[] = []
  on('tool.register', (_$, e) => {
    specs.push(e as unknown as Spec)
    return { value: { tool: `mcp__smartworkbench__${(e as unknown as Spec).name}` } }
  })
  await $.session.start({ cwd: CWD, surface: 'terminal', isInteractive: false })

  const byName = Object.fromEntries(specs.map(one => [one.name, one]))
  expect(Object.keys(byName).sort()).toEqual(['import_graph', 'propose_contract_change', 'set_condition_expectation', 'set_done_conditions'])
  // An engine before 2.1.333 does not know the fields and hands the hook a spec without them: then only what it reads is checked (below).
  const known = 'isReadOnly' in (byName.import_graph as object) || 'title' in (byName.import_graph as object)
  if (known) expect(byName.import_graph).toMatchObject({ isReadOnly: true, isConcurrencySafe: true })
  // A flag is given only when it is true: the engine takes `true` or no field, and drops a `false` with a notice.
  for (const one of specs) for (const flag of ['isDestructive', 'runsCode']) expect(flag in one).toBe(false)
  for (const name of ['propose_contract_change', 'set_condition_expectation', 'set_done_conditions']) {
    expect('isReadOnly' in (byName[name] as object)).toBe(false)
    expect('isConcurrencySafe' in (byName[name] as object)).toBe(false)
  }
  for (const one of specs) {
    if (known) {
      expect(typeof one.title).toBe('string')
      expect(typeof one.searchHint).toBe('string')
      expect(typeof one.whenToUse).toBe('string')
    }
    // What an older engine reads is untouched.
    expect(typeof one.description).toBe('string')
    expect(one.inputSchema).toBeTruthy()
  }
})

test('an engine that refuses the extra fields still gets every tool, without them', async ($, on) => {
  world(on)
  const accepted: Spec[] = []
  on('tool.register', (_$, e) => {
    const spec = e as unknown as Spec
    if ('isReadOnly' in spec || 'title' in spec) throw new Error('takes { name, description, inputSchema?, isDeferred? }')
    accepted.push(spec)
    return { value: { tool: `mcp__smartworkbench__${spec.name}` } }
  })
  await $.session.start({ cwd: CWD, surface: 'terminal', isInteractive: false })

  expect(accepted.map(one => one.name).sort()).toEqual(['import_graph', 'propose_contract_change', 'set_condition_expectation', 'set_done_conditions'])
  expect(accepted.every(one => !('isReadOnly' in one) && !('whenToUse' in one))).toBe(true)
})
