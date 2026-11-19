import { expect, mock, test } from 'claude-code/testing'

import { coverageOf } from '../hooks/diff'
import { evidenceKindsOf, leavesProject } from '../hooks/evidence'
import { ranNoTests } from '../hooks/expect'
import type { Changed, EvidenceRecord, Workbench } from '../types'

const CWD = '/work'
const PLUGIN = 'smartworkbench'
const PANE = {
  component: 'Pane',
  requestId: 'smartworkbench',
  props: { title: 'SmartWorkbench', isFocused: true, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
} as const

test('a check run in another folder is not this project\'s evidence; one in a folder of the project is', () => {
  for (const command of ['cd /tmp/x && npm test', 'npm --prefix /e test', '(cd ../o && npm test)', 'cd ~ && npm test', 'cd - && npm test', 'cd $HOME && npm test', 'pnpm -C /elsewhere test', 'yarn --cwd=../o test', 'cd && npm test']) {
    expect([command, evidenceKindsOf(command, CWD)]).toEqual([command, []])
  }
  for (const command of ['cd sub && npm test', 'cd /work/sub && npm test', 'npm --prefix sub test', 'npm test', 'cd /work && npm test']) {
    expect([command, evidenceKindsOf(command, CWD)]).toEqual([command, ['test']])
  }
  // A quoted path with a space is one argument, and every directory option counts: the last one is the one the tool uses.
  expect(evidenceKindsOf('cd "/work/my project" && npm test', '/work/my project')).toEqual(['test'])
  expect(evidenceKindsOf("cd '/tmp/my project' && npm test", '/work/my project')).toEqual([])
  expect(evidenceKindsOf('npm --prefix sub --prefix /tmp/other test', CWD)).toEqual([])
  expect(evidenceKindsOf('npm --prefix /tmp/other --prefix sub test', CWD)).toEqual([])
  // Without a root nothing is judged (other callers ask only what kind a command is).
  expect(evidenceKindsOf('cd /tmp/x && npm test')).toEqual(['test'])
  expect(leavesProject('cd /work/../other && npm test', CWD)).toBe(true)
})

test('a test run that says it ran no tests is told from one that ran some', () => {
  const none: [string, string][] = [
    ['npm test', '# tests 0\n# pass 0\n# fail 0\n'],
    ['bun test', ' 0 pass\n 0 fail\n'],
    ['cargo test nofilter', 'running 0 tests\n\ntest result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out\n'],
    ['mocha --grep nomatch', '\n  0 passing (2ms)\n'],
    ['go test -run NoSuchTest ./...', 'testing: warning: no tests to run\nPASS\nok  \texample.com/a\t0.002s [no tests to run]\n'],
  ]
  for (const [command, out] of none) expect([command, ranNoTests(command, [out])]).toEqual([command, true])
  const some: [string, string][] = [
    ['npm test', '# tests 3\n# pass 3\n# fail 0\n'],
    ['cargo test', 'running 2 tests\n\ntest result: ok. 2 passed; 0 failed; 0 ignored\n'],
    ['mocha', '\n  3 passing (9ms)\n'],
    ['go test ./...', 'ok  \texample.com/a\t0.002s [no tests to run]\nok  \texample.com/b\t0.010s\n'],
    ['go test ./...', '--- PASS: TestX (0.00s)\nPASS\nok  \texample.com/a\t0.002s\n'],
  ]
  for (const [command, out] of some) expect([command, ranNoTests(command, [out])]).toEqual([command, false])
})

test('a passing lint alone does not prove a changed file; a passing test, type check or build does', () => {
  const changed = { files: ['src/a.ts'], edits: { 'src/a.ts': 100 }, hunks: { 'src/a.ts': [{ from: 1, to: 2, added: 1, removed: 0 }] }, added: 1, removed: 0 } as Changed
  const record = (kind: EvidenceRecord['kind'], at: number): EvidenceRecord => ({ id: `${kind}${at}`, kind, command: kind, ok: true, at })
  const state = (evidence: EvidenceRecord[]) => coverageOf(changed, evidence)[0]?.state
  expect(state([record('lint', 200)])).toBe('unproven')
  expect(state([record('test', 200)])).toBe('proven')
  expect(state([record('typecheck', 200)])).toBe('proven')
  expect(state([record('build', 200)])).toBe('proven')
  // A test that ran before the edit (at 100) proves nothing of it, and the lint after it does not either.
  expect(state([record('test', 50), record('lint', 200)])).toBe('unproven')
  expect(state([record('test', 150), record('lint', 200)])).toBe('proven')
})

function world(on: Parameters<Parameters<typeof test>[1]>[1]) {
  const store: Record<string, unknown> = {}
  const clock = mock.clock(on, { now: 1000 })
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
  on('ui.toast', () => ({ value: undefined }))
  on('ui.log', () => ({ value: undefined }))
  // Not a git repository: the staleness look stays out of these tests.
  on('process.run', () => ({ value: { exitCode: 128, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('turn.complete', ($, e) => ({ text: e.answer }))

  return { workbench: () => store[`ws:${CWD}`] as Workbench, clock }
}

async function contract($: any) {
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', ...PANE })
  await ui.press({ key: 'tab-intent' })
  await ui.input({ key: 'goal', text: 'Fix it' })
  await ui.input({ key: 'add-condition', text: 'Tests pass' })
  await ui.unmount()
}

test('a test run that ran no test leaves the condition unverified; one that ran tests verifies it', async ($, on) => {
  const { workbench, clock } = world(on)
  let out = '# tests 0\n# pass 0\n# fail 0\n'
  on('tool.call', () => ({ result: { stdout: out, stderr: '', interrupted: false } }))
  await contract($)

  await $.tool.call({ tool: 'Edit', file_path: `${CWD}/src/a.ts`, old_string: 'a', new_string: 'b' })
  await clock.set(2000)
  await $.tool.call({ tool: 'Bash', command: 'npm test -- --test-name-pattern=zzz' })
  expect(workbench().task.status).not.toBe('complete')

  out = '# tests 3\n# pass 3\n# fail 0\n'
  await clock.set(3000)
  await $.tool.call({ tool: 'Bash', command: 'npm test' })
  expect(workbench().task.status).toBe('complete')
})

test('a test run in another folder does not verify this project; one in a folder of it does', async ($, on) => {
  const { workbench, clock } = world(on)
  on('tool.call', () => ({ result: { stdout: '', stderr: '', interrupted: false } }))
  await contract($)

  await $.tool.call({ tool: 'Edit', file_path: `${CWD}/src/a.ts`, old_string: 'a', new_string: 'b' })
  await clock.set(2000)
  await $.tool.call({ tool: 'Bash', command: 'cd /tmp/other && npm test' })
  expect(workbench().task.status).not.toBe('complete')

  await clock.set(3000)
  await $.tool.call({ tool: 'Bash', command: 'cd sub && npm test' })
  expect(workbench().task.status).toBe('complete')
})
