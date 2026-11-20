import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { isPerson, mayEdit, originKind, parseDoneAdd, refIndex, splitWord } from '../hooks/commands'
import * as model from '../hooks/model'
import type { Workbench } from '../types'

const CWD = '/work'
const COMPOSER = { origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 } } as const
const SDK = { origin: { kind: 'sdk' }, presentation: { isFullscreen: false, columns: 160 } } as const
const PLUGIN_ORIGIN = { origin: { kind: 'plugin' }, presentation: { isFullscreen: false, columns: 160 } } as const

test('who may do what: the person and their host everything, a Remote Control client edits but is asked before it loosens, the rest only read', () => {
  expect([isPerson('composer'), isPerson('sdk'), isPerson('bridge'), isPerson('plugin')]).toEqual([true, true, false, false])
  expect([mayEdit('composer'), mayEdit('sdk'), mayEdit('bridge'), mayEdit('plugin'), mayEdit('task-notification'), mayEdit('unclassified')]).toEqual([true, true, true, false, false, false])
  // A host that gives no origin is not taken for the person.
  expect(originKind(undefined)).toBe('unknown')
  expect([isPerson('unknown'), mayEdit('unknown')]).toEqual([false, false])
})

test('an item is named by its number in the list or by its id, and a wrong one is said', () => {
  const ids = ['c-a', 'c-b', 'c-c']
  expect(refIndex('2', ids, 'constraint', '/swb constraint list')).toEqual({ index: 1 })
  expect(refIndex('c-c', ids, 'constraint', '/swb constraint list')).toEqual({ index: 2 })
  expect(refIndex('4', ids, 'constraint', '/swb constraint list')).toEqual({ error: 'No constraint 4 (there are 3; /swb constraint list).' })
  expect(refIndex('0', ids, 'constraint', 'l')).toHaveProperty('error')
  expect(refIndex('', ids, 'constraint', 'l')).toHaveProperty('error')
  expect(refIndex('zz', ids, 'constraint', 'l')).toHaveProperty('error')
  expect(refIndex('1', [], 'pin', '/swb pin list')).toEqual({ error: 'No pin 1 (there are 0; /swb pin list).' })
})

test('done add reads a link only at the end and only a known kind', () => {
  expect(parseDoneAdd('Tests pass')).toEqual({ text: 'Tests pass' })
  expect(parseDoneAdd('Tests pass --link test')).toEqual({ text: 'Tests pass', link: 'test' })
  expect(parseDoneAdd('Tests pass --link=none')).toEqual({ text: 'Tests pass', link: 'none' })
  expect(parseDoneAdd('Tests pass --link docs')).toHaveProperty('error')
  expect(parseDoneAdd('--link test')).toHaveProperty('error')
  expect(parseDoneAdd('use --link test in the docs')).toEqual({ text: 'use --link test in the docs' })
  expect(splitWord('  Add  some text ')).toEqual({ word: 'add', rest: 'some text' })
})

function world(on: On, store: Record<string, unknown> = {}) {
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

  return () => store[`ws:${CWD}`] as Workbench
}

test('the goal, constraints, non-goals and done conditions are set, listed, changed and removed by number or id', async ($, on) => {
  const workbench = world(on)
  const run = async (args: string, how: typeof COMPOSER | typeof SDK | typeof PLUGIN_ORIGIN = COMPOSER) => $.command.run({ command: 'swb', args, ...how })

  expect((await run('goal Ship the thing')).text).toBe('Goal set: "Ship the thing".')
  expect(workbench().task.goal).toBe('Ship the thing')
  expect((await run('constraint add Keep the API')).text).toBe('Constraint 1 added (hard): "Keep the API".')
  expect((await run('constraint add s: Keep it small')).text).toBe('Constraint 2 added (soft): "Keep it small".')
  expect((await run('constraint list')).text).toMatch(/^Constraints:\n1\. c-\S+ \[hard\] Keep the API\n2\. c-\S+ \[soft\] Keep it small$/)
  expect((await run('constraint off 2')).text).toBe('Constraint 2 off.')
  expect((await run('constraint off 2')).text).toBe('Constraint 2 is already off.')
  expect(workbench().task.constraints[1]?.isActive).toBe(false)
  expect((await run('constraint remove 9')).text).toBe('No constraint 9 (there are 2; /swb constraint list).')
  expect((await run(`constraint remove ${workbench().task.constraints[0]?.id}`)).text).toBe('Constraint 1 removed: "Keep the API".')
  expect(workbench().task.constraints.map(one => one.text)).toEqual(['Keep it small'])

  expect((await run('nongoal add No rewrite')).text).toBe('Non-goal 1 added: "No rewrite".')
  expect((await run('nongoal')).text).toBe('Non-goals:\n1. No rewrite')
  expect((await run('nongoal remove 1')).text).toBe('Non-goal 1 removed.')

  expect((await run('done add Docs are updated')).text).toMatch(/^Done condition dc-1 added \(by hand\): "Docs are updated"\.$/)
  // The project here has no check: a link to one is refused with what was found, a link of none is a condition by hand.
  expect((await run('done add Tests pass --link test')).text).toMatch(/^Not added: link "test" has no check in this project/)
  expect(workbench().task.doneConditions.length).toBe(1)
  expect((await run('done')).text).toBe('Done conditions:\n1. dc-1 Docs are updated (by hand)')
  expect((await run('done remove 1')).text).toBe('Done condition dc-1 removed.')

  expect((await run('goal clear')).text).toBe('Goal cleared.')
  expect(workbench().task.goal).toBe('')
  // A host that runs the session (claude -p) may do the same, and says so with an exit code.
  expect(await run('goal From the host', SDK)).toMatchObject({ text: 'Goal set: "From the host".', exitCode: 0 })
  expect(await run('constraint remove 9', SDK)).toMatchObject({ exitCode: 1 })
})

test('a locked contract refuses an edit and says how; an origin that is not the person only reads', async ($, on) => {
  const workbench = world(on)
  const run = async (args: string, how: typeof COMPOSER | typeof SDK | typeof PLUGIN_ORIGIN = COMPOSER) => $.command.run({ command: 'swb', args, ...how })
  await run('goal Locked goal')
  await run('constraint add One')
  await run('lock')
  const locked = 'The contract is locked; unlock it (/swb unlock) to edit it, or approve a proposal.'
  for (const args of ['goal Another', 'goal clear', 'constraint add Two', 'constraint remove 1', 'nongoal add x', 'done add Something']) expect([args, (await run(args)).text]).toEqual([args, locked])
  expect(workbench().task.goal).toBe('Locked goal')
  expect(workbench().task.constraints.length).toBe(1)

  await run('unlock')
  // Another plugin, a task notification or a scheduled prompt may list but not change anything.
  expect((await run('constraint list', PLUGIN_ORIGIN)).text).toMatch(/^Constraints:\n1\. c-\S+ \[hard\] One$/)
  for (const args of ['goal Hijack', 'constraint add Two', 'pin note x', 'pause', 'reject 1']) {
    const result = await run(args, PLUGIN_ORIGIN)
    expect([args, result.text.startsWith(`/swb ${args.split(' ')[0]} changes the contract or the guard and runs only when typed by you (origin: plugin).`)]).toEqual([args, true])
  }
  expect(workbench().task.goal).toBe('Locked goal')
  expect(workbench().execution.isPaused).toBe(false)
})

test('pins by path or by note are listed and removed; a refused one says why', async ($, on) => {
  const workbench = world(on)
  const run = async (args: string) => $.command.run({ command: 'swb', args, ...COMPOSER })
  expect((await run('pin note Remember the migration')).text).toBe('Note pinned (1).')
  expect((await run('pin .env')).text).toMatch(/^Not pinned: .*secrets file/)
  expect((await run('pin ../x.ts')).text).toMatch(/^Not pinned: /)
  expect((await run('pin')).text).toMatch(/^Pins:\n1\. \S+ note: Remember the migration$/)
  expect(workbench().context.pins.length).toBe(1)
  expect((await run('unpin 3')).text).toBe('No pin 3 (there is 1; /swb pin list).')
  expect((await run('unpin 1')).text).toBe('Unpinned 1: note: Remember the migration.')
  expect((await run('pin')).text).toBe('No pins.')
})

test('a proposal is listed and rejected or approved; a locked contract needs --locked where nobody can be asked; resume and pause move the guard', async ($, on) => {
  const base = model.addProposal(model.emptyWorkbench(), { id: 'pr-a', change: 'add_constraint', text: 'Keep it simple', reason: 'the diff grew', at: 1, status: 'open' })
  const withTwo = model.addProposal(base, { id: 'pr-b', change: 'add_non_goal', text: 'No new files', reason: 'scope', at: 2, status: 'open' })
  const workbench = world(on, { [`ws:${CWD}`]: JSON.parse(JSON.stringify(withTwo)) })
  const run = async (args: string, how: typeof COMPOSER | typeof SDK | typeof PLUGIN_ORIGIN = COMPOSER) => $.command.run({ command: 'swb', args, ...how })
  // A run nobody watches (claude -p): the stored workbench is loaded and no question can be asked.
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('tool.register', ($, e) => ({ value: { tool: `mcp__smartworkbench__${e.name}` } }))
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: CWD, surface: 'terminal', isInteractive: false })

  expect((await run('proposals')).text).toBe('Open proposals:\n1. pr-a add constraint: "Keep it simple" - the diff grew\n2. pr-b add non goal: "No new files" - scope')
  expect((await run('reject 2')).text).toBe('Proposal pr-b rejected.')
  expect(workbench().proposals?.map(one => one.status)).toEqual(['open', 'rejected'])
  // A plugin or a notification cannot approve, resume or reject.
  expect((await run('approve 1', PLUGIN_ORIGIN)).text).toContain('only when typed by you')
  expect(workbench().proposals?.[0]?.status).toBe('open')

  await run('goal G')
  await run('lock')
  // The host that runs the session cannot be asked: it says so with --locked.
  const hostBare = await run('approve 1', SDK)
  expect(hostBare.text).toBe('The contract is locked and approving changes it: run /swb approve 1 --locked to confirm.')
  expect(workbench().proposals?.[0]?.status).toBe('open')
  expect((await run('approve 1 --locked', SDK)).text).toBe('Proposal pr-a approved: add constraint: "Keep it simple".')
  expect(workbench().task.constraints.map(one => one.text)).toEqual(['Keep it simple'])
  expect(workbench().task.locked).toBe(true)
  expect((await run('approve pr-a --locked', SDK)).text).toBe('No proposal "pr-a" (/swb proposals).')

  expect((await run('pause')).text).toMatch(/^Guard paused/)
  expect(workbench().execution.isPaused).toBe(true)
  expect((await run('pause')).text).toBe('The guard is already paused.')
  expect((await run('resume', PLUGIN_ORIGIN)).text).toContain('only when typed by you')
  expect(workbench().execution.isPaused).toBe(true)
  expect((await run('resume')).text).toBe('Guard resumed.')
  expect(workbench().execution.isPaused).toBe(false)
})

test('an approval is checked against the contract as it is written: a lock another session set meanwhile still needs --locked', async ($, on) => {
  const seeded = model.addProposal(model.emptyWorkbench(), { id: 'pr-a', change: 'add_constraint', text: 'Keep it simple', reason: 'r', at: 1, status: 'open' })
  const store: Record<string, unknown> = { [`ws:${CWD}`]: JSON.parse(JSON.stringify(seeded)) }
  const workbench = world(on, store)
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('tool.register', ($, e) => ({ value: { tool: `mcp__smartworkbench__${e.name}` } }))
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: CWD, surface: 'terminal', isInteractive: false })
  const run = async (args: string) => $.command.run({ command: 'swb', args, ...SDK })
  // Only a workbench shared by every session of the project takes another session's save.
  await $.command.run({ command: 'swb', args: 'scope project', ...COMPOSER })

  expect((await run('proposals')).text).toContain('pr-a')
  // Another session locks the shared contract and saves it; this one has not loaded that yet.
  const saved = JSON.parse(JSON.stringify(store[`ws:${CWD}`])) as Workbench & { rev?: number }
  saved.task.locked = true
  saved.rev = (saved.rev ?? 0) + 10
  ;(saved as { savedBy?: string }).savedBy = 'another-session'
  store[`ws:${CWD}`] = saved

  const refused = await run('approve 1')
  expect(refused).toMatchObject({ exitCode: 1 })
  expect(refused.text).toContain('run /swb approve 1 --locked to confirm')
  expect(workbench().proposals?.[0]?.status).toBe('open')
  expect(workbench().task.constraints.length).toBe(0)
  expect((await run('approve 1 --locked')).text).toBe('Proposal pr-a approved: add constraint: "Keep it simple".')
})

test('unlock and a lower guard level need the person or their host like resume does; a higher level and lock need nobody', async ($, on) => {
  const workbench = world(on)
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('tool.register', ($, e) => ({ value: { tool: `mcp__smartworkbench__${e.name}` } }))
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: CWD, surface: 'terminal', isInteractive: false })
  const run = async (args: string, how: typeof COMPOSER | typeof SDK | typeof PLUGIN_ORIGIN = COMPOSER) => $.command.run({ command: 'swb', args, ...how })
  await run('goal G')
  await run('lock')

  const refused = (await run('unlock', PLUGIN_ORIGIN)).text
  expect(refused).toContain('only when typed by you (origin: plugin)')
  expect(workbench().task.locked).toBe(true)
  expect((await run('guard low', PLUGIN_ORIGIN)).text).toContain('only when typed by you (origin: plugin)')
  expect(workbench().execution.profile).toBe('balanced')
  // Raising the level and locking only tighten.
  expect((await run('guard high', PLUGIN_ORIGIN)).text).toContain('high')
  expect(workbench().execution.profile).toBe('strict')
  // The host that runs the session may do it (the nested claude -p of a tool call is what the guard blocks).
  expect((await run('unlock', SDK)).text).toContain('unlocked')
  expect(workbench().task.locked).toBe(false)
})

test('a duplicate done condition, a text over 500 characters and a long goal are told; a decision already made is told', async ($, on) => {
  const seeded = model.addProposal(model.emptyWorkbench(), { id: 'pr-a', change: 'add_constraint', text: 'X', reason: 'r', at: 1, status: 'open' })
  const workbench = world(on, { [`ws:${CWD}`]: JSON.parse(JSON.stringify(seeded)) })
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('tool.register', ($, e) => ({ value: { tool: `mcp__smartworkbench__${e.name}` } }))
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: CWD, surface: 'terminal', isInteractive: false })
  const run = async (args: string) => $.command.run({ command: 'swb', args, ...SDK })

  expect((await run(`goal ${'g'.repeat(600)}`)).text).toMatch(/\(cut to 500 characters\)\.$/)
  expect(workbench().task.goal.length).toBe(500)
  expect((await run('done add Docs are updated')).text).toMatch(/added/)
  expect((await run('done add  docs   ARE updated')).text).toBe('Not added: dc-1 already says that.')
  expect((await run(`constraint add ${'c'.repeat(501)}`)).text).toBe('Not added: a constraint is at most 500 characters.')
  expect((await run('constraint add line one\nline two')).text).toBe('Constraint 1 added (hard): "line one line two".')
  expect((await run('reject 1')).text).toBe('Proposal pr-a rejected.')
  expect((await run('reject pr-a')).text).toBe('No proposal "pr-a" (/swb proposals).')
})
