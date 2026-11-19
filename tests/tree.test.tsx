import { expect, mock, test } from 'claude-code/testing'

import { stampEdits, observe } from '../hooks/model'
import { toRootRelative, touchedPaths } from '../hooks/diff'
import type { Workbench } from '../types'

const CWD = '/work'
const PLUGIN = 'smartworkbench'
const PANE = {
  component: 'Pane',
  requestId: 'smartworkbench',
  props: { title: 'SmartWorkbench', isFocused: true, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
} as const

const snap = (head: string, stats: Record<string, string>) => ({ head, stats: new Map(Object.entries(stats)) })

test('touchedPaths: a changed, new or deleted file counts; a committed file left as it was does not; a clean file that a checkout changed does', () => {
  const before = snap('h1', { 'a.ts': '5:100', 'b.ts': '7:100' })
  expect(touchedPaths(before, snap('h1', { 'a.ts': '5:100', 'b.ts': '7:100' }))).toEqual([])
  expect(touchedPaths(before, snap('h1', { 'a.ts': '6:200', 'b.ts': '7:100' }))).toEqual(['a.ts'])
  expect(touchedPaths(before, snap('h1', { 'a.ts': '5:100', 'b.ts': '7:100', 'c.ts': '1:300' }))).toEqual(['c.ts'])
  expect(touchedPaths(before, snap('h1', { 'a.ts': 'gone', 'b.ts': '7:100' }))).toEqual(['a.ts'])
  // Committed: git stops listing the file, the look at it shows the same size and time.
  expect(touchedPaths(before, snap('h2', { 'a.ts': '5:100', 'b.ts': '7:100' }))).toEqual([])
  // A checkout: a file that was clean before is named by the diff between the commits; one that was already changed is left to its own look.
  expect(touchedPaths(before, snap('h2', { 'a.ts': '5:100', 'b.ts': '7:100' }), ['z.ts', 'a.ts'])).toEqual(['z.ts'])
})

test('toRootRelative keeps a path from the session folder and drops one outside it', () => {
  expect(toRootRelative(['pkg/a.ts', 'pkg/src/b.ts', 'other/c.ts'], 'pkg/')).toEqual(['a.ts', 'src/b.ts'])
  expect(toRootRelative(['a.ts'], '')).toEqual(['a.ts'])
})

test('stampEdits records the time, moves a file edited again to the end, and keeps the newest when the record is full', () => {
  const wb = { changed: { files: [], edits: {}, hunks: {}, added: 0, removed: 0 }, context: { observed: [], pins: [] } } as unknown as Workbench
  const once = stampEdits(wb, ['a.ts', 'b.ts'], 10)
  expect(once.changed.files).toEqual(['a.ts', 'b.ts'])
  const again = stampEdits(once, ['a.ts'], 20)
  expect(Object.keys(again.changed.edits ?? {})).toEqual(['b.ts', 'a.ts'])
  expect(again.changed.edits).toEqual({ 'b.ts': 10, 'a.ts': 20 })
  expect(stampEdits(again, [], 30)).toBe(again)

  const many = stampEdits(wb, Array.from({ length: 520 }, (_, i) => `f${i}.ts`), 5)
  expect(many.changed.files.length).toBe(500)
  expect(Object.keys(many.changed.edits ?? {}).length).toBe(500)
  // An edit by a tool moves the file to the end as well, so the newest edit is the last one the cap would drop.
  const edited = observe(many, 'Edit', 'f20.ts', 9)
  expect(Object.keys(edited.changed.edits ?? {}).pop()).toBe('f20.ts')
})

// A work tree git can describe: what `git status` lists, each file's size and time, HEAD, and what a checkout changed.
type Tree = { dirty: string[]; stats: Record<string, string>; head: string; names: string[]; isRepo: boolean; prefix?: string; slowMs?: number }

function setup(on: Parameters<Parameters<typeof test>[1]>[1], tree: Tree, calls: string[][]) {
  const store: Record<string, unknown> = {}
  const clock = mock.clock(on, { now: 1000 })
  let slow = 0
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
  on('process.run', async (_$, e) => {
    const argv = [...e.argv]
    calls.push(argv)
    const out = (stdout: string, exitCode = 0) => ({ value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
    if (argv[0] === 'node') {
      const lines = (e.init?.stdin ?? '').split('\n').filter(Boolean)
      return out(lines.map(path => `${path}\t${tree.stats[path] ?? 'gone'}`).join('\n'))
    }
    if (argv[0] !== 'git') return out('')
    if (argv.includes('status') && tree.slowMs) {
      slow += tree.slowMs
      await clock.set(1000 + slow)
    }
    if (argv.includes('status')) return tree.isRepo ? out(tree.dirty.map(path => ` M ${path}\0`).join('')) : out('', 128)
    if (argv.includes('--show-toplevel')) return out(CWD)
    if (argv.includes('--show-prefix')) return out(`${tree.prefix ?? ''}\n`)
    if (argv.includes('HEAD') && argv.includes('rev-parse')) return out(`${tree.head}\n`)
    if (argv.includes('--name-only')) return out(tree.names.join('\0'))
    return out('')
  })
  on('turn.complete', ($, e) => ({ text: e.answer }))

  return { workbench: () => store[`ws:${CWD}`] as Workbench, clock }
}

const newTree = (): Tree => ({ dirty: ['src/auth.ts'], stats: { 'src/auth.ts': '10:100' }, head: 'h1', names: [], isRepo: true })
const statusCalls = (calls: string[][]) => calls.filter(argv => argv.includes('status')).length

async function contract($: any) {
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', ...PANE })
  await ui.press({ key: 'tab-intent' })
  await ui.input({ key: 'goal', text: 'Fix it' })
  await ui.input({ key: 'add-condition', text: 'Tests pass' })
  await ui.unmount()
}

test('a Bash command that changes a file after a passing test makes the condition need a re-run', async ($, on) => {
  const tree = newTree()
  const calls: string[][] = []
  const { workbench, clock } = setup(on, tree, calls)
  on('tool.call', ($, e) => {
    if (e.tool === 'Bash' && e.command.startsWith('sed -i')) tree.stats['src/auth.ts'] = '11:300'
    return { result: { stdout: 'ok', stderr: '', interrupted: false } }
  })
  await contract($)

  await $.tool.call({ tool: 'Edit', file_path: `${CWD}/src/auth.ts`, old_string: 'a', new_string: 'b' })
  await clock.set(2000)
  await $.tool.call({ tool: 'Bash', command: 'npm test' })
  expect(workbench().task.status).toBe('complete')

  await clock.set(3000)
  await $.tool.call({ tool: 'Bash', command: "sed -i 's/a/b/' src/auth.ts" })
  expect(workbench().task.status).toBe('verifying')
  expect(Object.keys(workbench().changed.edits ?? {})).toEqual(['src/auth.ts'])
})

test('a test run that writes a snapshot file stays passed; a plain look (git status, ls) takes no look at the tree; a command that changes nothing does not stale a pass', async ($, on) => {
  const tree = newTree()
  const calls: string[][] = []
  const { workbench, clock } = setup(on, tree, calls)
  on('tool.call', ($, e) => {
    if (e.tool === 'Bash' && e.command === 'npm test') {
      tree.dirty.push('src/__snapshots__/a.snap')
      tree.stats['src/__snapshots__/a.snap'] = '3:500'
    }
    return { result: { stdout: 'ok', stderr: '', interrupted: false } }
  })
  await contract($)

  await $.tool.call({ tool: 'Edit', file_path: `${CWD}/src/auth.ts`, old_string: 'a', new_string: 'b' })
  await clock.set(2000)
  await $.tool.call({ tool: 'Bash', command: 'npm test' })
  expect(workbench().task.status).toBe('complete')

  await clock.set(3000)
  const before = statusCalls(calls)
  await $.tool.call({ tool: 'Bash', command: 'git status' })
  await $.tool.call({ tool: 'Bash', command: 'ls -la' })
  expect(statusCalls(calls)).toBe(before)
  expect(workbench().task.status).toBe('complete')

  await $.tool.call({ tool: 'Bash', command: 'node -v && echo hi' })
  expect(workbench().task.status).toBe('complete')
})

test('a commit that leaves the files as they were does not stale a pass; a checkout that changes a clean file does', async ($, on) => {
  const tree = newTree()
  const calls: string[][] = []
  const { workbench, clock } = setup(on, tree, calls)
  on('tool.call', ($, e) => {
    if (e.tool === 'Bash' && e.command.startsWith('git commit')) {
      tree.dirty = []
      tree.head = 'h2'
      // The commit also holds the mod's own audit log, which is not the task's work.
      tree.names = ['src/auth.ts', '.claude/smartworkbench-audit.jsonl']
    }
    if (e.tool === 'Bash' && e.command.startsWith('git checkout')) {
      tree.head = 'h3'
      tree.stats['src/auth.ts'] = '12:900'
      tree.names = ['src/auth.ts']
    }
    return { result: { stdout: 'ok', stderr: '', interrupted: false } }
  })
  await contract($)

  await $.tool.call({ tool: 'Edit', file_path: `${CWD}/src/auth.ts`, old_string: 'a', new_string: 'b' })
  await clock.set(2000)
  await $.tool.call({ tool: 'Bash', command: 'npm test' })
  await clock.set(3000)
  await $.tool.call({ tool: 'Bash', command: 'git commit -am x' })
  expect(workbench().task.status).toBe('complete')
  expect(Object.keys(workbench().changed.edits ?? {})).toEqual(['src/auth.ts'])

  await clock.set(4000)
  await $.tool.call({ tool: 'Bash', command: 'git checkout other' })
  expect(workbench().task.status).toBe('verifying')
})

test('outside a git repository the check is quiet and the behaviour is the one it had', async ($, on) => {
  const tree = { ...newTree(), isRepo: false }
  const calls: string[][] = []
  const { workbench, clock } = setup(on, tree, calls)
  on('tool.call', () => ({ result: { stdout: 'ok', stderr: '', interrupted: false } }))
  await contract($)

  await $.tool.call({ tool: 'Edit', file_path: `${CWD}/src/auth.ts`, old_string: 'a', new_string: 'b' })
  await clock.set(2000)
  await $.tool.call({ tool: 'Bash', command: 'npm test' })
  await clock.set(3000)
  await $.tool.call({ tool: 'Bash', command: "sed -i 's/a/b/' src/auth.ts" })
  expect(workbench().task.status).toBe('complete')
})

test('a file written outside a tool is stamped at the end of the turn; a pass that ran after the last edit stays fresh through the end of the turn', async ($, on) => {
  const tree = newTree()
  const calls: string[][] = []
  const { workbench, clock } = setup(on, tree, calls)
  on('tool.call', () => ({ result: { stdout: 'ok', stderr: '', interrupted: false } }))
  await contract($)

  await $.tool.call({ tool: 'Edit', file_path: `${CWD}/src/auth.ts`, old_string: 'a', new_string: 'b' })
  await clock.set(2000)
  await $.tool.call({ tool: 'Bash', command: 'npm test' })
  await clock.set(3000)
  await $.turn.complete({ answer: 'done', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
  expect(workbench().task.status).toBe('complete')

  // A background run or an editor writes the file after the last command; the next end of a turn sees it.
  tree.stats['src/auth.ts'] = '12:900'
  await clock.set(4000)
  await $.turn.complete({ answer: 'done', durationMs: 1, isAborted: false, turnId: 't2', reason: 'answer' })
  expect(workbench().task.status).toBe('verifying')
  expect(workbench().changed.edits?.['src/auth.ts']).toBe(4000)
})

test('in a folder below the top of the repository a change is kept by the folder-relative path', async ($, on) => {
  const tree: Tree = { dirty: ['pkg/src/auth.ts', 'other/x.ts'], stats: { 'pkg/src/auth.ts': '10:100', 'other/x.ts': '1:1' }, head: 'h1', names: [], isRepo: true, prefix: 'pkg/' }
  const calls: string[][] = []
  const { workbench, clock } = setup(on, tree, calls)
  on('tool.call', ($, e) => {
    if (e.tool === 'Bash' && e.command.startsWith('sed -i')) {
      tree.stats['pkg/src/auth.ts'] = '11:300'
      tree.stats['other/x.ts'] = '2:300'
    }
    return { result: { stdout: 'ok', stderr: '', interrupted: false } }
  })
  await contract($)

  await $.tool.call({ tool: 'Bash', command: 'npm test' })
  await clock.set(3000)
  await $.tool.call({ tool: 'Bash', command: "sed -i 's/a/b/' src/auth.ts" })
  expect(Object.keys(workbench().changed.edits ?? {})).toEqual(['src/auth.ts'])
})

test('the check is left off for the session after two slow looks in a row', async ($, on) => {
  const tree: Tree = { ...newTree(), slowMs: 2000 }
  const calls: string[][] = []
  const { workbench } = setup(on, tree, calls)
  on('tool.call', ($, e) => {
    if (e.tool === 'Bash' && e.command.startsWith('sed -i')) tree.stats['src/auth.ts'] = '11:300'
    return { result: { stdout: 'ok', stderr: '', interrupted: false } }
  })
  await contract($)

  // The look before the command and the look after it are both slow: two in a row, so the check is off and later changes are not looked for.
  await $.tool.call({ tool: 'Edit', file_path: `${CWD}/src/auth.ts`, old_string: 'a', new_string: 'b' })
  await $.tool.call({ tool: 'Bash', command: 'npm test' })
  const looked = statusCalls(calls)
  expect(looked).toBeGreaterThan(0)
  await $.tool.call({ tool: 'Bash', command: "sed -i 's/a/b/' src/auth.ts" })
  expect(statusCalls(calls)).toBe(looked)
  expect(workbench().task.status).toBe('complete')
})

test('a folder that is not a repository is looked at three times, then left alone', async ($, on) => {
  const tree = { ...newTree(), isRepo: false }
  const calls: string[][] = []
  setup(on, tree, calls)
  on('tool.call', () => ({ result: { stdout: 'ok', stderr: '', interrupted: false } }))
  await contract($)

  for (let i = 0; i < 6; i++) await $.tool.call({ tool: 'Bash', command: `npm run build${i}` })
  expect(statusCalls(calls)).toBe(3)
})
