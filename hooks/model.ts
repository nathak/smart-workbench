// Pure state transitions: no engine access, so the engine-facing code in
// register.tsx stays the only place `$` is used.
import type {
  ConditionSuggestion,
  ContextPin,
  EvidenceKind,
  EvidenceRecord,
  Expectation,
  GuardProfile,
  IssueRef,
  LineRange,
  Live,
  ManualMark,
  Proposal,
  Snapshot,
  Task,
  TaskStatus,
  TeamTemplate,
  Template,
  ToolCallRecord,
  Workbench,
} from '../types'
import { parsePinSpec, rangeLabel } from './context'
import { lastCheckedEdit, type ParsedDiff } from './diff'
import { completionOf, guessLink } from './evidence'
import { categoryOf } from './files'
import { effectiveProfile } from './risk'

export const MAX_CALLS = 100
export const MAX_EVIDENCE = 200
export const MAX_OBSERVED = 50

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])

export function newId(prefix: string): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 8)}`
}

export function emptyTask(): Task {
  return { id: newId('task'), status: 'draft', locked: false, goal: '', constraints: [], nonGoals: [], doneConditions: [] }
}

export function emptyWorkbench(): Workbench {
  return {
    schemaVersion: 1,
    task: emptyTask(),
    context: { pins: [], observed: [], excluded: [] },
    execution: { profile: 'balanced', isPaused: false, recentCalls: [] },
    evidence: [],
    changed: emptyChanged(),
  }
}

export function emptyChanged(): Workbench['changed'] {
  return { files: [], added: 0, removed: 0, edits: {}, hunks: {} }
}

export const EMPTY_LIVE: Live = { activeTab: 'intent', isPreviewOpen: false, pinWarnings: [] }

export function isWorkbench(value: unknown): value is Workbench {
  return typeof value === 'object' && value !== null && (value as Workbench).schemaVersion === 1
}

// Fields added in later versions are filled in for state saved by an earlier one.
export function fill(saved: unknown): Workbench {
  const empty = emptyWorkbench()

  return isWorkbench(saved)
    ? { ...empty, ...saved, context: { ...empty.context, ...saved.context }, changed: { ...empty.changed, ...saved.changed } }
    : empty
}

// Another session saved after this one last did: its copy is the one to build on.
export function isNewerElsewhere(saved: unknown, mine: Workbench, sessionId: string | undefined): saved is Workbench {
  return isWorkbench(saved) && (saved.rev ?? 0) > (mine.rev ?? 0) && saved.savedBy !== sessionId
}

// A session's own copy of the project's workbench: the contract, pins, guard profile and team come along, while what was
// checked or changed belongs to the tree another session worked on and is left behind.
export function sessionCopy(wb: Workbench, sessionId: string, now: number, keepEvidence = false): Workbench {
  const copy: Workbench = {
    ...wb,
    context: { ...wb.context, observed: keepEvidence ? wb.context.observed : [] },
    execution: { ...wb.execution, recentCalls: keepEvidence ? wb.execution.recentCalls : [] },
    evidence: keepEvidence ? wb.evidence : [],
    changed: keepEvidence ? wb.changed : emptyChanged(),
    rev: 0,
    savedBy: sessionId,
    savedAt: now,
  }

  return withStatus(copy)
}

// What a saved workbench becomes on load: a call still running when the session ended never finished.
export function restore(saved: unknown): Workbench {
  const wb = fill(saved)
  const recentCalls = wb.execution.recentCalls.map(one => (one.outcome === 'running' ? { ...one, outcome: 'error' as const } : one))

  return withStatus({ ...wb, execution: { ...wb.execution, recentCalls } })
}

// Complete only when every condition is verified or waived; never from the model's words.
export function withStatus(wb: Workbench): Workbench {
  const { task } = wb
  const { isComplete } = completionOf(task, wb.evidence, lastCheckedEdit(wb.changed))
  const isVerifying = task.doneConditions.some(one => one.manual || (one.link && wb.evidence.some(ev => ev.kind === one.link)))
  const status: TaskStatus = task.goal.trim() === '' ? 'draft' : isComplete ? 'complete' : isVerifying ? 'verifying' : 'active'

  return status === task.status ? wb : { ...wb, task: { ...task, status } }
}

// Every intent edit goes through here: a locked contract is read-only until unlocked.
function editTask(wb: Workbench, change: (task: Task) => Task): Workbench {
  return wb.task.locked ? wb : { ...wb, task: change(wb.task) }
}

export function setGoal(wb: Workbench, goal: string): Workbench {
  return editTask(wb, task => ({ ...task, goal: goal.trim().slice(0, 500) }))
}

// "s: keep it small" adds a soft constraint; anything else is hard.
export function addConstraint(wb: Workbench, text: string): Workbench {
  const priority = /^\s*\[?s\]?\s*[:：]/i.test(text) ? 'soft' : 'hard'
  const clean = text.replace(/^\s*\[?[hs]\]?\s*[:：]\s*/i, '').trim()

  return clean === ''
    ? wb
    : editTask(wb, task => ({ ...task, constraints: [...task.constraints, { id: newId('c'), text: clean, priority, isActive: true }] }))
}

export function toggleConstraint(wb: Workbench, id: string): Workbench {
  return editTask(wb, task => ({
    ...task,
    constraints: task.constraints.map(one => (one.id === id ? { ...one, isActive: !one.isActive } : one)),
  }))
}

export function flipPriority(wb: Workbench, id: string): Workbench {
  return editTask(wb, task => ({
    ...task,
    constraints: task.constraints.map(one => (one.id === id ? { ...one, priority: one.priority === 'hard' ? 'soft' : 'hard' } : one)),
  }))
}

export function removeConstraint(wb: Workbench, id: string): Workbench {
  return editTask(wb, task => ({ ...task, constraints: task.constraints.filter(one => one.id !== id) }))
}

export function addNonGoal(wb: Workbench, text: string): Workbench {
  return text.trim() === '' ? wb : editTask(wb, task => ({ ...task, nonGoals: [...task.nonGoals, text.trim()] }))
}

export function removeNonGoal(wb: Workbench, index: number): Workbench {
  return editTask(wb, task => ({ ...task, nonGoals: task.nonGoals.filter((_, i) => i !== index) }))
}

// `given` null = no link at all: the wording is not guessed at (a condition Claude wrote without a link is one only the person can verify).
export function addCondition(wb: Workbench, text: string, given?: EvidenceKind | null): Workbench {
  if (text.trim() === '') {
    return wb
  }

  return editTask(wb, task => {
    const n = task.doneConditions.reduce((max, one) => Math.max(max, Number(one.id.replace('dc-', '')) || 0), 0) + 1
    const link = given === null ? undefined : (given ?? guessLink(text))

    return { ...task, doneConditions: [...task.doneConditions, { id: `dc-${n}`, text: text.trim(), ...(link ? { link } : {}) }] }
  })
}

// A locked contract refuses each add (editTask), so nothing changes.
// A suggestion the contract already holds (a second press on a stale list) is not added twice.
export function addSuggestions(wb: Workbench, list: readonly ConditionSuggestion[]): Workbench {
  const same = (a: string, b: string) => a.trim().toLowerCase().replace(/\s+/g, ' ') === b.trim().toLowerCase().replace(/\s+/g, ' ')

  return list.reduce((now, one) => (now.task.doneConditions.some(item => same(item.text, one.text)) ? now : addCondition(now, one.text, one.link)), wb)
}

// What Claude's set_done_conditions writes: the goal only when there is none, each condition with its link or none. A locked contract refuses each add.
export function setAutoConditions(wb: Workbench, input: { goal: string; conditions: readonly { text: string; link?: EvidenceKind }[] }): Workbench {
  const withGoal = wb.task.goal.trim() === '' ? setGoal(wb, input.goal) : wb

  return input.conditions.reduce((now, one) => addCondition(now, one.text, one.link ?? null), withGoal)
}

export function removeCondition(wb: Workbench, id: string): Workbench {
  return editTask(wb, task => ({ ...task, doneConditions: task.doneConditions.filter(one => one.id !== id) }))
}

// Linking evidence and marking results is verification, allowed while locked.
export function linkCondition(wb: Workbench, id: string, link: EvidenceKind | 'none'): Workbench {
  const doneConditions = wb.task.doneConditions.map(one => {
    if (one.id !== id) return one
    // The same link again changes nothing, and so keeps what Claude expects of it.
    if (link === (one.link ?? 'none')) return one
    const { link: _old, ...kept } = one
    // Claude's expectation was meant for the old check; the person's stays unless its test counts no longer apply.
    const drops = kept.expect?.setBy === 'claude' || (kept.expect?.tests !== undefined && link !== 'test')
    const rest = drops ? (({ expect: _expect, ...others }) => others)(kept) : kept

    return link === 'none' ? rest : { ...rest, link }
  })

  return { ...wb, task: { ...wb.task, doneConditions } }
}

// An expectation is a stricter check, not a verification: setting or clearing one is allowed while locked. Changing what a condition
// is linked to drops an expectation Claude set (its numbers were meant for the old check); the person's own stays.
export function setExpectation(wb: Workbench, id: string, expect: Expectation): Workbench {
  const doneConditions = wb.task.doneConditions.map(one => (one.id === id ? { ...one, expect } : one))

  return { ...wb, task: { ...wb.task, doneConditions } }
}

export function clearExpectation(wb: Workbench, id: string): Workbench {
  const doneConditions = wb.task.doneConditions.map(one => {
    if (one.id !== id) return one
    const { expect: _gone, ...rest } = one

    return rest
  })

  return { ...wb, task: { ...wb.task, doneConditions } }
}

// A manual mark always carries a note and a time: the audit trail for a hand-set status.
export function markCondition(wb: Workbench, id: string, status: ManualMark['status'] | 'auto', note: string, at: number): Workbench {
  const doneConditions = wb.task.doneConditions.map(one => {
    if (one.id !== id) return one
    const { manual: _old, ...rest } = one

    return status === 'auto' ? rest : { ...rest, manual: { status, note, at } }
  })

  return { ...wb, task: { ...wb.task, doneConditions } }
}

export function toggleLock(wb: Workbench): Workbench {
  return { ...wb, task: { ...wb.task, locked: !wb.task.locked } }
}

// Open proposals name conditions by id, and ids start again with every task, so a new task starts with none.
export function newTask(wb: Workbench): Workbench {
  return { ...wb, task: emptyTask(), evidence: [], changed: emptyChanged(), proposals: [] }
}

// Team mode and its Codex consent belong to the person's setup, not to the task, and survive a clear.
export function clearAll(wb: Workbench): Workbench {
  return { ...emptyWorkbench(), execution: { ...wb.execution, recentCalls: [] }, ...(wb.team ? { team: wb.team } : {}) }
}

// A pinned file goes into every prompt without a question, so it must be a path inside the project and not a secrets file.
type PinProblem = 'empty' | 'absolute' | 'up' | 'secret'

function pinProblem(path: string): PinProblem | undefined {
  if (path === '') return 'empty'
  if (/^([A-Za-z]:|[\\/])/.test(path)) return 'absolute'
  if (path.split(/[\\/]/).includes('..')) return 'up'

  return categoryOf(path) === 'secret' ? 'secret' : undefined
}

export function pinAllowed(path: string): boolean {
  return pinProblem(path) === undefined
}

const PIN_WHY: Record<Exclude<PinProblem, 'empty'>, string> = {
  absolute: 'is an absolute path that is not inside the project folder; only files inside the project can be pinned (pin a note for anything else)',
  up: 'leaves the project folder with ".."; pin a path inside the project',
  secret: 'looks like a secrets file, which is never pinned',
}

function hasPin(wb: Workbench, path: string, lines: LineRange | undefined): boolean {
  return wb.context.pins.some(one => one.kind === 'file' && one.path === path && rangeLabel(one.lines) === rangeLabel(lines))
}

// Why a typed or clicked file pin would not be added (nothing to say for an empty one), so the person is told instead of the input just vanishing.
export function pinRefusal(wb: Workbench, spec: string): { problem: Exclude<PinProblem, 'empty'> | 'duplicate'; message: string } | undefined {
  const { path, lines } = parsePinSpec(spec)
  const problem = pinProblem(path)
  if (problem === 'empty') return undefined
  if (problem !== undefined) return { problem, message: `${cut(path, 80)} ${PIN_WHY[problem]}` }

  return hasPin(wb, path, lines) ? { problem: 'duplicate', message: `${cut(path, 80)} is already pinned` } : undefined
}

// An absolute path inside the project folder is the same file as its relative form ("C:\proj\src\a.ts" in "c:/proj"): the part after the folder, or nothing.
export function relativeToRoot(path: string, root: string): string | undefined {
  const fold = (text: string) => text.replace(/\\/g, '/').replace(/\/+$/, '')
  const full = fold(path)
  const base = fold(root)
  if (base === '' || !/^([A-Za-z]:|\/)/.test(full)) return undefined
  const head = full.slice(0, base.length)
  const same = /^[A-Za-z]:/.test(base) ? head.toLowerCase() === base.toLowerCase() : head === base

  return same && full.length > base.length + 1 && full[base.length] === '/' ? full.slice(base.length + 1) : undefined
}

// Pins that come from a file or a template (not typed by the person now) are held to the same rule.
function safePins(pins: readonly ContextPin[]): ContextPin[] {
  return pins.filter(one => one.kind === 'note' || pinAllowed(one.path))
}

export function pinFile(wb: Workbench, spec: string): Workbench {
  const { path, lines } = parsePinSpec(spec)
  if (!pinAllowed(path) || hasPin(wb, path, lines)) {
    return wb
  }
  const pin: ContextPin = { id: newId('p'), kind: 'file', path, mode: 'live', ...(lines ? { lines } : {}) }

  return { ...wb, context: { ...wb.context, pins: [...wb.context.pins, pin] } }
}

// Snapshot keeps the text and hash as pinned; Live drops them and reads at send time.
export function setPinMode(wb: Workbench, id: string, snapshot: Snapshot | undefined): Workbench {
  const pins = wb.context.pins.map(one => {
    if (one.id !== id || one.kind !== 'file') return one
    const { snapshot: _old, ...rest } = one

    return snapshot ? { ...rest, mode: 'snapshot' as const, snapshot } : { ...rest, mode: 'live' as const }
  })

  return { ...wb, context: { ...wb.context, pins } }
}

export function pinNote(wb: Workbench, text: string): Workbench {
  if (text.trim() === '') {
    return wb
  }
  const pin: ContextPin = { id: newId('p'), kind: 'note', text: text.trim() }

  return { ...wb, context: { ...wb.context, pins: [...wb.context.pins, pin] } }
}

export function unpin(wb: Workbench, id: string): Workbench {
  return { ...wb, context: { ...wb.context, pins: wb.context.pins.filter(one => one.id !== id) } }
}

export function toTemplate(wb: Workbench, name: string, savedAt: number): Template {
  const { task } = wb

  return {
    name,
    savedAt,
    goal: task.goal,
    constraints: task.constraints,
    nonGoals: task.nonGoals,
    doneConditions: task.doneConditions.map(one => ({ text: one.text, ...(one.link ? { link: one.link } : {}) })),
    pins: wb.context.pins,
    profile: wb.execution.profile,
  }
}

// A fresh, unlocked task from the template: results never carry over.
export function applyTemplate(wb: Workbench, template: Template): Workbench {
  const task: Task = {
    ...emptyTask(),
    goal: template.goal,
    constraints: template.constraints.map(one => ({ ...one, id: newId('c') })),
    nonGoals: template.nonGoals,
    doneConditions: template.doneConditions.map((one, i) => ({ id: `dc-${i + 1}`, text: one.text, ...(one.link ? { link: one.link } : {}) })),
  }

  return {
    ...wb,
    task,
    context: { ...wb.context, pins: safePins(template.pins).map(one => ({ ...one, id: newId('p') })) },
    // A saved template never turns the guard off.
    execution: { ...wb.execution, profile: template.profile === 'off' ? wb.execution.profile : template.profile },
    evidence: [],
    changed: emptyChanged(),
    proposals: [],
  }
}

// A context set adds its pins to the current ones, skipping any already pinned.
export function applySet(wb: Workbench, pins: readonly ContextPin[]): Workbench {
  const key = (one: ContextPin) => (one.kind === 'file' ? `f:${one.path}${rangeLabel(one.lines)}` : `n:${one.text}`)
  const have = new Set(wb.context.pins.map(key))
  const added = safePins(pins).filter(one => !have.has(key(one))).map(one => ({ ...one, id: newId('p') }))

  return { ...wb, context: { ...wb.context, pins: [...wb.context.pins, ...added] } }
}

// A team template starts a fresh, unlocked task; pins and the guard profile stay as they are.
export function applyTeamTemplate(wb: Workbench, template: TeamTemplate): Workbench {
  const task: Task = {
    ...emptyTask(),
    goal: template.goal ?? '',
    constraints: template.constraints.map(one => ({ id: newId('c'), text: one.text, priority: one.priority, isActive: true })),
    nonGoals: template.nonGoals,
    doneConditions: template.doneConditions.map((one, i) => {
      const link = one.link ?? guessLink(one.text)
      return { id: `dc-${i + 1}`, text: one.text, ...(link ? { link } : {}) }
    }),
  }

  return { ...wb, task, evidence: [], changed: emptyChanged(), proposals: [] }
}

// The issue is part of the contract, so it changes only while unlocked.
export function setIssue(wb: Workbench, issue: IssueRef | undefined): Workbench {
  return editTask(wb, ({ issue: _old, ...task }) => ({
    ...task,
    ...(issue ? { issue } : {}),
    goal: task.goal.trim() === '' && issue?.title ? issue.title : task.goal,
  }))
}

// A task shared from another machine: contract, manual marks and pins come over; checks are re-run here.
export function applyShare(wb: Workbench, shared: { task: Task; pins: readonly ContextPin[] }): Workbench {
  // A task that arrives from a file is never locked: a locked contract is injected into every prompt, so the person locks it after reading it.
  const task: Task = {
    ...emptyTask(),
    ...shared.task,
    locked: false,
    constraints: Array.isArray(shared.task.constraints) ? shared.task.constraints : [],
    nonGoals: Array.isArray(shared.task.nonGoals) ? shared.task.nonGoals : [],
  }

  return {
    ...wb,
    task,
    context: { ...wb.context, pins: safePins(shared.pins).map(one => ({ ...one, id: newId('p') })) },
    evidence: [],
    changed: emptyChanged(),
    proposals: [],
  }
}

// A CI run seen again (queued, then finished) updates its own record; other history stays.
export function addCiEvidence(wb: Workbench, records: readonly EvidenceRecord[]): Workbench {
  return upsertEvidence(wb, records)
}

export const MAX_PROPOSALS = 20

// Claude's proposals are kept as made; the person applies or rejects each one.
export function addProposal(wb: Workbench, proposal: Proposal): Workbench {
  return { ...wb, proposals: [...(wb.proposals ?? []), proposal].slice(-MAX_PROPOSALS) }
}

// Approval is the person's explicit decision, so it applies even to a locked contract.
export function decideProposal(wb: Workbench, id: string, approve: boolean): Workbench {
  const proposal = (wb.proposals ?? []).find(one => one.id === id && one.status === 'open')
  if (!proposal) return wb

  const proposals = (wb.proposals ?? []).map(one => (one.id === id ? { ...one, status: approve ? ('approved' as const) : ('rejected' as const) } : one))
  if (!approve) return { ...wb, proposals }

  const unlocked = { ...wb, task: { ...wb.task, locked: false } }
  const text = proposal.text ?? ''
  const target = proposal.target ?? ''
  const changed =
    proposal.change === 'set_goal'
      ? setGoal(unlocked, text)
      : proposal.change === 'add_constraint'
        ? addConstraint(unlocked, text)
        : proposal.change === 'remove_constraint'
          ? removeConstraint(unlocked, target)
          : proposal.change === 'add_done_condition'
            ? addCondition(unlocked, text)
            : proposal.change === 'remove_done_condition'
              ? removeCondition(unlocked, target)
              : addNonGoal(unlocked, text)

  return { ...changed, task: { ...changed.task, locked: wb.task.locked }, proposals }
}

// Replaces a record with the same id (a CI run seen again, a row counted by hand) and keeps the rest.
export function upsertEvidence(wb: Workbench, records: readonly EvidenceRecord[]): Workbench {
  const ids = new Set(records.map(one => one.id))
  const kept = wb.evidence.filter(one => !ids.has(one.id))

  return { ...wb, evidence: [...kept, ...records].slice(-MAX_EVIDENCE) }
}

export function setProfile(wb: Workbench, profile: GuardProfile): Workbench {
  return { ...wb, execution: { ...wb.execution, profile } }
}

export function togglePause(wb: Workbench): Workbench {
  return { ...wb, execution: { ...wb.execution, isPaused: !wb.execution.isPaused } }
}

export function clearHistory(wb: Workbench): Workbench {
  return { ...wb, execution: { ...wb.execution, recentCalls: [] } }
}

export function recordCall(wb: Workbench, call: ToolCallRecord): Workbench {
  const others = wb.execution.recentCalls.filter(one => one.id !== call.id)

  return { ...wb, execution: { ...wb.execution, recentCalls: [...others, call].slice(-MAX_CALLS) } }
}

export function addEvidence(wb: Workbench, record: EvidenceRecord): Workbench {
  return { ...wb, evidence: [...wb.evidence, record].slice(-MAX_EVIDENCE) }
}

// What a long task records of its changes stays bounded; the newest are kept.
const MAX_CHANGED = 500

export function observe(wb: Workbench, tool: string, path: string, at: number): Workbench {
  const how = EDIT_TOOLS.has(tool) ? 'edited' : 'read'
  const was = wb.context.observed.find(one => one.path === path)
  const others = wb.context.observed.filter(one => one.path !== path)
  const seen = { path, how: was?.how === 'edited' ? 'edited' : how, count: (was?.count ?? 0) + 1, lastAt: at } as const
  const observed = [...others, seen].slice(-MAX_OBSERVED)

  if (how !== 'edited') {
    return { ...wb, context: { ...wb.context, observed } }
  }

  const stamped = stampEdits(wb, [path], at)

  return { ...stamped, context: { ...stamped.context, observed } }
}

// Files a command changed (a Bash run, a checkout): each gets the time of the change, so a check that ran before it is no longer fresh.
// A file edited again moves to the end of the record, so the cap drops the files untouched the longest.
export function stampEdits(wb: Workbench, paths: readonly string[], at: number): Workbench {
  if (paths.length === 0) return wb

  const known = new Set(wb.changed.files)
  const files = [...wb.changed.files, ...paths.filter(one => !known.has(one))].slice(-MAX_CHANGED)
  const edits: Record<string, number> = { ...wb.changed.edits }
  for (const one of paths) {
    delete edits[one]
    edits[one] = at
  }

  return { ...wb, changed: { ...wb.changed, files, edits: Object.fromEntries(Object.entries(edits).slice(-MAX_CHANGED)) } }
}

// Hides a file from Suggested; Unhide brings it back.
export function toggleExcluded(wb: Workbench, path: string): Workbench {
  const excluded = wb.context.excluded ?? []
  const next = excluded.includes(path) ? excluded.filter(one => one !== path) : [...excluded, path]

  return { ...wb, context: { ...wb.context, excluded: next } }
}

// The diff against HEAD replaces the last one; files changed outside the tools join the list.
export function applyDiff(wb: Workbench, diff: ParsedDiff): Workbench {
  const files = [...new Set([...wb.changed.files, ...Object.keys(diff.hunks)])].slice(-MAX_CHANGED)

  return { ...wb, changed: { ...wb.changed, files, hunks: diff.hunks, added: diff.added, removed: diff.removed } }
}

export function isEditTool(tool: string): boolean {
  return EDIT_TOOLS.has(tool)
}

export function cut(text: string, width: number): string {
  return text.length <= width ? text : `${text.slice(0, Math.max(1, width - 1))}…`
}

export function guardLabel(wb: Workbench, live: Live): string {
  const profile = effectiveProfile(wb.execution.profile, live.policy?.profile)

  return wb.execution.isPaused ? 'PAUSED' : `${profile.toUpperCase()}${live.policy ? '*' : ''}`
}

export function bandText(wb: Workbench, live: Live): string {
  const { met, total } = completionOf(wb.task, wb.evidence, lastCheckedEdit(wb.changed))
  const dot = wb.task.locked ? '●' : '○'
  const title = wb.task.goal.trim() === '' ? 'No goal set' : wb.task.goal.trim()
  const ctx = live.contextPercent === undefined ? '' : ` · ${live.contextPercent}%`
  const warn = live.pinWarnings.length > 0 ? ` ⚠${live.pinWarnings.length}` : ''

  const team = wb.team?.enabled ? ' │ Team' : ''

  return `WB ${dot} ${cut(title, 28)} │ Ctx +${wb.context.pins.length} pins${ctx}${warn} │ Done ${met}/${total} │ Guard ${guardLabel(wb, live)}${team}`
}

const TRUNK = new Set(['main', 'master', 'HEAD', 'develop', 'dev', 'trunk'])

// A first goal for /swb new: the last prompt's first line, else a feature branch's name
// ("fix/PROJ-12-login-expiry" → "Login expiry"). The person edits it before locking.
export function goalDraft(lastPrompt: string | undefined, branch: string | undefined): string | undefined {
  const line = lastPrompt
    ?.split('\n')
    .map(one => one.trim())
    .find(Boolean)
  if (line && !line.startsWith('/') && !line.startsWith('<')) {
    return line.slice(0, 200)
  }

  const name = branch?.trim()
  if (!name || TRUNK.has(name)) return undefined
  const words = (name.split('/').pop() ?? '')
    .replace(/^[A-Za-z]+-\d+[-_]?/, '')
    .replace(/[-_]+/g, ' ')
    .trim()

  return words ? `${words[0]?.toUpperCase() ?? ''}${words.slice(1)}` : undefined
}
