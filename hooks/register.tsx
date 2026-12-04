import { atom, read, update } from 'claude-code'
import type { Elements, EngineInterface, Register, RenderElement } from 'claude-code'

import type { ConditionStatus, ConditionSuggestion, ContextPin, DoneCondition, ProjectCheck, EvidenceKind, EvidenceRecord, GuardProfile, Live, Proposal, ProposalChange, Tab, TeamRoleName, Template, ToolCallRecord, Track, Workbench } from '../types'
import * as codex from './codex'
import * as crew from './crew'
import * as loop from './loop'
import { LEDGER_TEXT_MAX, LEDGER_VERSION, editedTurns, isGitCommit, isOwnCommit, ledgerLine, locate, commitBase, frameData, isSharedEvent, maskPersonal, mergeLedgers, mergeNote, mergeNotes, parseLedger, parseSearch, personalHits, publishEvents, pushOutcome, searchLedger, sessionNote, sharedPaths, turnReport, whyTarget, wikiMerge, wikiPage, wikiProject, wikiTarget, type Found, type LedgerEvent } from './ledger'
import { editPolicy, isPolicyEditOp, type PolicyEditOp } from './policy-edit'
import { applyOps, feedStateOf, isSettingOp, needsAnswer, rateWindowsOf, snapshotText, type AskView, type DeskOp, type SettingOp } from './desktop'
import { backgroundOf, notificationsOf } from './background'
import { GRAPH_DESCRIPTION, GRAPH_TOOL, graphAnswer, graphDataOf, queryPath, type GraphData } from './graph'
import { PROPOSE_TOOL } from './intent'
import { estimateTokens, injectionOf, parsePinSpec, pinText, rangeLabel, sha256, sliceLines, type Injection, type PinContent } from './context'
import { coverageOf, hunkLabel, lastCheckedEdit, lastEdit as lastAnyEdit, parseDiff, toRootRelative, touchedPaths, type Coverage, type TreeSnap } from './diff'
import { checkOutcome, completionOf, evidenceKindsOf, expectText, isStale, judgeOf, latestOf, markOf, outcomeFromOutput, statusOf, turnSummary } from './evidence'
import { canSet, checkExpectInput, EXPECT_DESCRIPTION, EXPECT_TOOL, expectOf, ranNoTests, readTestRun } from './expect'
import { affectsChecks, categoryOf, suggestionsOf } from './files'
import * as commands from './commands'
import { statVersion, writeOutcome } from './compat'
import * as model from './model'
import * as suggest from './suggest'
import * as vhdb from './vhdb'
import { AUDIT_PATH, POLICY_PATH, POLICY_TEMPLATE, applyRule, matchRule, parsePolicy, repoPath } from './policy'
import { SHARE_PATH, appendAudit, auditLine, ciEvidence, ciSummary, formatAudit, issueRef, parseIssueArg, readAudit, readShare, shareText, type GhRun } from './team'
import { badgeOf, handoffMarkdown } from './report'
import { ALWAYS_ASK, HIDDEN_SUMMARY, classify, decide, effectiveProfile, hidesCommand, redact, sessionScope, summarize } from './risk'
import { workflowOf } from './workflow'

type $ = EngineInterface
type Els = Elements['terminal'] | Elements['desktop'] | Elements['vscode']
type View = { els: Els; wb: Workbench; live: Live; width: number; room: number }

const PANE = 'smartworkbench'
const TABS: readonly Tab[] = ['intent', 'context', 'run', 'evidence', 'team']
const TAB_LABEL: Record<Tab, string> = { intent: 'Intent', context: 'Context', run: 'Run', evidence: 'Evidence', team: 'Team' }
const TAB_ARGS: Record<string, Tab> = { intent: 'intent', context: 'context', run: 'run', verify: 'evidence', evidence: 'evidence' }
const LINKS: readonly (EvidenceKind | 'none')[] = ['none', 'test', 'build', 'typecheck', 'lint', 'ci']
const STATUS_COLOR: Record<ConditionStatus, string | undefined> = {
  pending: undefined,
  observed: 'warning',
  verified: 'success',
  failed: 'error',
  waived: 'inactive',
}
const HELP = [
  'SmartWorkbench commands:',
  '  /smartworkbench            open the panel',
  '  /smartworkbench new        start a new task contract',
  '  /smartworkbench intent     open the Intent tab',
  '  /smartworkbench context    open the Context tab',
  '  /smartworkbench run        open the Run tab',
  '  /smartworkbench verify     open the Evidence tab (also: evidence)',
  '  /smartworkbench lock | unlock   lock the contract (added to every prompt) or unlock it to edit',
  '  /smartworkbench goal <text> | goal clear   set or clear the goal',
  '  /smartworkbench constraint add [s:]<text> | remove <n> | on|off <n> | list   (n: the number in the list, or the id)',
  '  /smartworkbench nongoal add <text> | remove <n> | list',
  '  /smartworkbench done add <text> [--link test|build|typecheck|lint|ci|none] | remove <n> | list',
  '  /smartworkbench pin <path[:a-b]> | pin note <text> | pin list | unpin <n>',
  '  /smartworkbench proposals | approve <n> [--locked] | reject <n>   decide a change Claude proposed',
  '  /smartworkbench pause | resume   pause the guard (every call that is not low-risk is asked again) or resume it',
  '  /smartworkbench team [on|off]   team mode: Opus designs and reviews, Sonnet builds, Haiku explores',
  '  /smartworkbench team <lead|explorer|advisor> <model> [effort]   set a role\'s model and effort',
  '  /smartworkbench team codex on|off|check|review on|off|rescue on|off   optional Codex second opinion',
  '  /smartworkbench vhdb [status|on|off]   upload of the vhdb records and the decision ledger to the team server (vhdb plugin)',
  '  /smartworkbench live [port|stop] [--no-prompts]   live web view of the request flow (stop: off)',
  '  /smartworkbench advise [topic]  ask the Opus advisor now',
  '  /smartworkbench loop <count|inf> <item>[; <item>...]   repeat a task; works with team mode (loop stop | loop status)',
  '  /smartworkbench status     text summary (works without UI)',
  '  /smartworkbench preview    show the context added to each prompt',
  '  /smartworkbench save <name>      save the contract, pins and guard as a template',
  '  /smartworkbench load <name>      start a task from a template',
  '  /smartworkbench templates        list templates and context sets',
  '  /smartworkbench export [path]    write a Markdown handoff (default .claude/smartworkbench-handoff.md)',
  '  /smartworkbench ledger [on|off]  record conversation, actions and guard decisions beside the repository (off until turned on)',
  '  /smartworkbench ledger publish|fetch|search|forget  share sessions through the swb-ledger branch, read teammates\' sessions, search, delete',
  '  /smartworkbench why <file[:line]|commit>  show the turn, decisions and guard calls behind a change',
  '  /smartworkbench scope [session|project]  keep this project\'s workbench and live view per session, or shared by all sessions ',
  '  /smartworkbench notify [on|off|test]  send a notification when the guard waits for your answer (on by default; uses your terminal\'s notification channel)',
  '  /smartworkbench guard [high|medium|low|off]   how strict the guard is (medium is the default)',
  '  /smartworkbench policy [init|reload]  show, create or re-read the project guard file (.claude/smartworkbench.json)',
  '  /smartworkbench ci               import CI results for the current commit (uses the gh CLI)',
  '  /smartworkbench issue <#n|url|KEY title>  link the task to an issue; issue clear unlinks',
  '  /smartworkbench share [path]     write the task to .claude/smartworkbench-task.json for another machine',
  '  /smartworkbench pickup [path]    take over a task shared that way',
  '  /smartworkbench audit [n]        show the last n audit entries (when the guard file turns audit on)',
  "  /smartworkbench clear      reset this project's workbench",
  'Alias: /swb (/workbench is deprecated).',
].join('\n')

const wbAtom = atom({ plugin: 'smartworkbench', key: 'wb' } as const, model.emptyWorkbench())
const liveAtom = atom({ plugin: 'smartworkbench', key: 'live' } as const, model.EMPTY_LIVE)
const badgesAtom = atom({ plugin: 'smartworkbench', key: 'badges' } as const, {} as Record<string, string>)
const MAX_BADGES = 200
const MAX_SNAPSHOT = 64 * 1024
const HANDOFF_PATH = '.claude/smartworkbench-handoff.md'
const EDIT_TOOL_NAMES = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])

// ---- state: $.state for drawing, $.store (per project) to survive restarts

const SESSION_ID = /^[A-Za-z0-9_-]{1,64}$/
const SESSION_COPY_DAYS = 30
const SCOPE_TAKE = "Take the project's workbench"
const SCOPE_WRITE = 'Overwrite project with this session'

async function projectKey($: $): Promise<string> {
  return `ws:${await $.session.root()}`
}

async function scopeKey($: $): Promise<string> {
  return `wsscope:${await $.session.root()}`
}

// The session's own copy while it keeps one (/swb scope session), else the project's shared copy.
async function activeKey($: $): Promise<string> {
  const { scope, sessionId } = await read($, liveAtom)

  return scope === 'session' && sessionId !== undefined ? `wss:${sessionId}:${await $.session.root()}` : projectKey($)
}

async function isSessionScope($: $): Promise<boolean> {
  return (await read($, liveAtom)).scope === 'session'
}

async function load($: $): Promise<Workbench> {
  const restored = model.restore(await $.store.get(await activeKey($)))
  await update($, wbAtom, () => restored)

  return restored
}

// The session id inside a per-session key of this project, or undefined for any other key.
function sessionKeyId(key: string, root: string): string | undefined {
  if (!key.startsWith('wss:')) return undefined
  const rest = key.slice(4)
  const cut = rest.indexOf(':')

  return cut >= 1 && rest.slice(cut + 1) === root ? rest.slice(0, cut) : undefined
}

// Decides the scope for this session and, for a session scope (the default), starts it from a one-time copy of the
// workbench the project last had: the newest copy another session saved, else the project's own. Called once at session
// start, after the session id is known.
async function startScope($: $, sessionId: string | undefined): Promise<void> {
  const choice = await $.store.get(await scopeKey($)).catch(() => undefined)
  const usable = sessionId !== undefined && SESSION_ID.test(sessionId)

  if (choice === 'project' || !usable) {
    // The state outlives a /clear: a scope another session switched off since must not stay on here.
    await setLive($, live => ({ ...live, scope: undefined }))
    if (choice === 'session') $.ui.toast('SmartWorkbench: this session has no usable id, so it shares the project workbench')
    if (sessionId !== undefined) await sweepSessions($, sessionId)
    return
  }

  await setLive($, live => ({ ...live, scope: 'session' }))
  const own = await activeKey($)

  if ((await $.store.get(own)) === undefined) {
    const root = await $.session.root()
    let source: unknown = await $.store.get(await projectKey($))
    let newest = -1
    for (const key of await $.store.keys().catch(() => [] as string[])) {
      const id = sessionKeyId(key, root)
      if (id === undefined || id === sessionId) continue
      const saved = await $.store.get(key).catch(() => undefined)
      const at = model.isWorkbench(saved) ? (saved.savedAt ?? 0) : -1
      if (at > newest) {
        newest = at
        source = saved
      }
    }
    await $.store.set(own, model.sessionCopy(model.fill(source), sessionId, await $.clock.now()))
  }

  await sweepSessions($, sessionId)
}

// Another session's copy for this project that nobody has saved to for a month is gone for good.
async function sweepSessions($: $, ownId: string): Promise<void> {
  const root = await $.session.root()
  const limit = (await $.clock.now()) - SESSION_COPY_DAYS * 86_400_000
  const keys = await $.store.keys().catch(() => [] as string[])

  for (const key of keys) {
    const id = sessionKeyId(key, root)
    if (id === undefined || id === ownId) continue
    const saved = await $.store.get(key).catch(() => undefined)
    const at = model.isWorkbench(saved) ? saved.savedAt : undefined
    if (typeof at === 'number' && at < limit) await $.store.delete(key).catch(() => undefined)
  }
}

// A project path as the engine reads it: relative paths and commands follow the shell's directory, which a `cd` moves,
// so what belongs to the project is always given from the project root.
async function rooted($: $, path: string): Promise<string> {
  return path.startsWith('/') || path.startsWith('\\\\') || /^[A-Za-z]:[\\/]/.test(path) ? path : `${await $.session.root()}/${path}`
}

// Every save builds on the newest copy: when another session of this project saved
// since this one last did, its state is taken first, so neither overwrites the other.
async function mutate($: $, change: (wb: Workbench) => Workbench): Promise<Workbench> {
  const key = await activeKey($)
  const { sessionId, scope } = await read($, liveAtom)
  const own = scope === 'session'
  const saved = own ? undefined : await $.store.get(key)
  const before = await read($, wbAtom)
  const savedRev = model.isWorkbench(saved) ? (saved.rev ?? 0) : 0
  const stamp = own ? await $.clock.now() : undefined
  const next = await update($, wbAtom, wb => {
    // A session's own copy is only ever saved by that session, so there is no newer one to take.
    const base = model.isNewerElsewhere(saved, wb, sessionId) ? model.fill(saved) : wb
    const changed = model.withStatus(change(base))

    return { ...changed, rev: Math.max(base.rev ?? 0, savedRev) + 1, ...(sessionId ? { savedBy: sessionId } : {}), ...(stamp !== undefined ? { savedAt: stamp } : {}) }
  })
  await $.store.set(key, next)
  scheduleSnapshot($)

  if (before.task.status !== 'complete' && next.task.status === 'complete') {
    await audit($, 'task.complete', { goal: next.task.goal, conditions: next.task.doneConditions.length })
  }

  return next
}

// Takes another session's newer save before a prompt, so this one works from the same contract.
async function pull($: $): Promise<void> {
  if (await isSessionScope($)) return
  const saved = await $.store.get(await projectKey($))
  const { sessionId } = await read($, liveAtom)

  if (model.isNewerElsewhere(saved, await read($, wbAtom), sessionId)) {
    await update($, wbAtom, () => model.fill(saved))
    $.ui.toast('SmartWorkbench: picked up changes made in another session')
    scheduleSnapshot($)
  }
}

// Live feed for tools/live.mjs: one JSON line per event, written only while that server keeps the file in place.
// Never throws and costs one fs.exists per event when nobody watches.
const LIVE_FILE = '.claude/smartworkbench-live.jsonl'
const PID_FILE = '.claude/smartworkbench-live.pid'

// The feed and process note this session writes: the project's pair, or the session's own pair in session scope.
async function liveFiles($: $): Promise<{ feed: string; note: string; feedRel: string; noteRel: string }> {
  const root = await $.session.root()
  const { scope, sessionId } = await read($, liveAtom)
  const own = scope === 'session' && sessionId !== undefined
  const feedRel = own ? `.claude/smartworkbench-live/${sessionId}.jsonl` : LIVE_FILE
  const noteRel = own ? `.claude/smartworkbench-live/${sessionId}.pid` : PID_FILE

  return { feed: `${root}/${feedRel}`, note: `${root}/${noteRel}`, feedRel, noteRel }
}

// tee is the cheap way to append one line; where it is missing (Windows without a Unix shell) or fails, node does it, for the rest of the session.
const APPEND_SCRIPT = "require('fs').appendFileSync(process.argv[1], require('fs').readFileSync(0))"
let appender: 'tee' | 'node' = 'tee'

async function appendLine($: $, path: string, text: string): Promise<void> {
  if (appender === 'tee') {
    const ran = await $.process.run(['tee', '-a', path], { stdin: text }).catch(() => undefined)
    if (ran?.exitCode === 0) return
    appender = 'node'
  }
  const ran = await $.process.run(['node', '-e', APPEND_SCRIPT, '--', path], { stdin: text })
  if (ran.exitCode !== 0) throw new Error(ran.stderr.trim().split('\n').pop() || `node exited with ${ran.exitCode}`)
}

// Feed writes that failed since the last good one; the person is told once per session, and the page gets a line when writes work again.
let feedMissed = 0
let isFeedNoted = false
// Whether anyone can answer a question in this session (false for `claude -p` and the SDK), and when the last notification went out.
let isAskable = true
// The session whose start ran (or is running): a second session.start for the same one only refreshes (see the handler).
let startedFor: string | undefined
let startRun: Promise<void> | undefined
let lastAskNotice = 0
const ASK_NOTICE_GAP_MS = 5000

// The text a prompt event carries for the live view's per-segment list: secrets masked, cut, with its real length.
// Only the first PROMPT_SCAN characters are scanned for secrets, so a huge paste cannot make the masking slow; nothing past PROMPT_MAX is kept.
const PROMPT_MAX = 2000
const PROMPT_SCAN = 8000

// A scan window that ends inside a word would leave half a token below its length limits, so the cut word is dropped.
function scanned(text: string): string {
  return text.length <= PROMPT_SCAN ? text : text.slice(0, PROMPT_SCAN).replace(/\S*$/, '')
}

// key: 'prompt' for what is sent to a model, 'output' for what a subagent sent back; the Length, Cut and Scanned fields follow it.
function promptOf(live: Live, text: string, key: 'prompt' | 'output' | 'toolIn' | 'toolOut' = 'prompt'): Record<string, unknown> {
  if (live.livePrompts === false) return {}
  const masked = redact(scanned(text))

  return {
    [key]: model.cut(masked, PROMPT_MAX),
    [`${key}Length`]: text.length,
    // Masking alone can shorten a text, so "cut" and "only the start was scanned" are sent as facts, not guessed from lengths.
    ...(masked.length > PROMPT_MAX ? { [`${key}Cut`]: true } : {}),
    ...(text.length > PROMPT_SCAN ? { [`${key}Scanned`]: PROMPT_SCAN } : {}),
  }
}

// The whole path a file call names, for the live page: the summary is cut at 120 characters, which loses the file name of a deep path. Left out when prompts are off.
// The feed masks every text it carries, and the ledger keeps a text to 400 characters, so the path is cut there (the page ignores a path that ends in the cut).
function pathField(live: Live, tool: string, input: unknown): Record<string, unknown> {
  if (live.livePrompts === false) return {}
  const args = (input ?? {}) as Record<string, unknown>
  const raw = tool === 'NotebookEdit' ? args.notebook_path : /^(?:Read|Edit|Write|MultiEdit)$/.test(tool) ? args.file_path : undefined

  return typeof raw === 'string' && raw !== '' ? { path: model.cut(raw, 400) } : {}
}

// The input and the result of an ordinary tool call, as text for the call's input and output tabs. Agent, Workflow and Codex calls carry their own fields.
// A call that touches a secrets file shows neither, and every text goes through the same masking and length limits as a prompt.
const NO_IO = new Set(['secret-output', 'secret-file', 'guard-policy', 'desktop-channel', 'vhdb-config', 'runs-later'])

// The command text of a call, or '' for a tool that has none.
function commandOf(input: unknown): string {
  const command = ((input ?? {}) as Record<string, unknown>).command

  return typeof command === 'string' ? command : ''
}

function inputText(input: unknown): string {
  const args = (input ?? {}) as Record<string, unknown>
  if (typeof args.command === 'string') return args.command
  const shown = Object.fromEntries(Object.entries(args).filter(([key]) => key !== 'tool' && key !== 'tool_use_id' && key !== 'agentId').map(([key, value]) => [key, typeof value === 'string' && value.length > 4000 ? `${value.slice(0, 4000)}…` : value]))

  return JSON.stringify(shown, null, 2)
}

// A Bash result as separate streams, so the end of one is not pushed off by the other; an error result may carry its text apart.
function outputStreams(result: unknown, text: unknown): string[] {
  if (typeof result === 'string' && result !== '') return [result]
  if (typeof result === 'object' && result !== null) {
    const one = result as Record<string, unknown>
    const parts = [one.stdout, one.stderr].filter((part): part is string => typeof part === 'string' && part !== '')
    if (parts.length > 0) return parts
  }

  return typeof text === 'string' && text !== '' ? [text] : []
}

function resultText(result: unknown): string {
  if (typeof result === 'string') return result
  if (typeof result !== 'object' || result === null) return ''
  const one = result as Record<string, unknown>
  const streams = [one.stdout, one.stderr].filter((part): part is string => typeof part === 'string' && part !== '')
  if (streams.length > 0) return streams.join('\n')
  const content = one.content
  if (typeof content === 'string') return content
  if (Array.isArray(content)) return content.map(part => (typeof part === 'object' && part !== null && typeof (part as { text?: unknown }).text === 'string' ? (part as { text: string }).text : '')).filter(Boolean).join('\n')
  const file = one.file
  if (typeof file === 'object' && file !== null && typeof (file as { content?: unknown }).content === 'string') return (file as { content: string }).content
  try {
    return JSON.stringify(result, null, 2).slice(0, 20000)
  } catch {
    return ''
  }
}

// What the live view shows of a Workflow call: its name and description as the script states them, and the script with its args as the input.
function workflowFields(live: Live, input: unknown): Record<string, unknown> {
  const wf = workflowOf(input)

  return {
    ...(wf.name ? { workflow: wf.name } : {}),
    ...(wf.description ? { workflowDesc: wf.description } : {}),
    ...(wf.saved ? { workflowSaved: true } : {}),
    ...(wf.resume ? { workflowResume: true } : {}),
    ...(wf.text ? promptOf(live, wf.text) : {}),
  }
}

// What each subagent answered at the end of its run, until the Agent call that started it returns and carries it to the page.
const agentAnswers = new Map<string, Record<string, unknown>>()
// Advisors started in the background, by agent id, until their run ends.
const backgroundAdvisors = new Map<string, { id: string; description: string }>()
// The same agent ids, kept past the advisor's own end: the desktop app and VS Code run every subagent in the background, so its
// report arrives afterwards as a prompt that starts a turn, and that report (once) is what carries the design into the turn.
const advisorTasks = new Set<string>()

// The answer of the subagent an Agent call ran: from the run's own last turn (found by the agent id in the call's record), or the
// result itself when the tool returned plain text.
async function agentOutput($: $, result: unknown): Promise<Record<string, unknown>> {
  const id = typeof result === 'object' && result !== null ? (result as { agentId?: unknown }).agentId : undefined
  if (typeof id === 'string' && agentAnswers.has(id)) {
    const held = agentAnswers.get(id) ?? {}
    agentAnswers.delete(id)

    return { agentRun: id, ...held }
  }
  if (typeof result === 'string' && result !== '') return promptOf(await read($, liveAtom), result, 'output')

  return typeof id === 'string' ? { agentRun: id } : {}
}

// Recorded where they happen (the prompt) or only for the live view (the state line and the evidence results), never in the ledger.
const FEED_ONLY = new Set(['prompt', 'wb', 'evidence', 'bg.start', 'bg.end'])
let stateLast = ''

// The contract and guard state for the live view's header and its intent and evidence views; a line only when something changed.
async function emitState($: $): Promise<void> {
  try {
    const state = feedStateOf(await read($, wbAtom), await read($, liveAtom))
    const text = JSON.stringify(state)
    if (text === stateLast) return
    // Remembered only once the line is written: state computed while no live view runs is still owed to the next one.
    if (await emit($, 'wb', state)) stateLast = text
  } catch {
    // The feed is optional.
  }
}

// True when the line reached the feed.
async function emit($: $, kind: string, detail: Record<string, unknown> = {}): Promise<boolean> {
  // The prompt's full text is recorded where it is received; every other event is the feed's event.
  if (ledger && !FEED_ONLY.has(kind)) await record($, kind, detail).catch(() => undefined)
  try {
    const { feed: path, note } = await liveFiles($)
    // The feed is written only while a live server owns it: its process note must be beside it, so a feed file that was committed to the repository is never appended to.
    if (!(await $.fs.exists(path)) || !(await $.fs.exists(note))) return false
    const session = (await read($, liveAtom)).sessionId
    // Every text the feed carries is masked here, so a command summary or a URL cannot carry a secret around the prompt masking.
    const masked = Object.fromEntries(Object.entries(detail).map(([key, value]) => [key, typeof value === 'string' ? redact(scanned(value)) : value]))
    const at = await $.clock.now()
    const line = JSON.stringify({ at, kind, ...(session ? { session } : {}), ...masked })
    try {
      // A newline first: a line that an earlier, failed write left half finished ends there instead of swallowing this one.
      await appendLine($, path, `\n${line}\n`)
    } catch (error) {
      const why = model.cut(error instanceof Error ? error.message : String(error), 120)
      // Every new failed stretch is shown by /swb live; the toast is only for the first.
      if (feedMissed === 0) await setLive($, current => ({ ...current, feedError: why })).catch(() => undefined)
      feedMissed++
      if (!isFeedNoted) {
        isFeedNoted = true
        $.ui.toast(`SmartWorkbench: the live feed cannot be written (${why}); the live view will miss events.`)
      }
      return false
    }
    if (feedMissed > 0) {
      const missed = feedMissed
      // The count is cleared only once the line that reports it is written, so a failure of that line does not lose it.
      const noted = await appendLine($, path, `\n${JSON.stringify({ at, kind: 'feed.recovered', missed })}\n`).then(() => true, () => false)
      if (noted) {
        feedMissed -= missed
        await setLive($, current => ({ ...current, feedError: undefined })).catch(() => undefined)
      }
    }
    return true
  } catch {
    // The feed is optional.
    return false
  }
}

// Appends to the audit log when the project guard file turns it on; never throws, so a
// failed write can never let a guarded call through.
// A write that holds only while the file still stands at `version` (an option of Claude Code 2.1.333 and later): ok, missed (someone wrote first), or refused (the engine does not take the option).
async function writeIfUnchanged($: $, path: string, text: string, version: number): Promise<'ok' | 'missed' | 'refused'> {
  try {
    // The engine wants `$.fs.write(...)` spelled out at the call; an older type takes two arguments, so the type check is told to let the third pass.
    // @ts-ignore
    return writeOutcome(await $.fs.write(path, text, { ifVersion: version }))
  } catch {
    return 'refused'
  }
}

async function audit($: $, event: string, detail: Record<string, unknown> = {}): Promise<void> {
  await emit($, event, detail)
  if (/^(task|contract|condition|guard\.(profile|pause|session)|team\.(on|off))/.test(event)) await emitState($)
  try {
    const live = await read($, liveAtom)
    const config = live.policy?.audit
    if (!config) return
    const at = new Date(await $.clock.now()).toISOString()
    // The log is committed by some teams: a command with a token in it must not reach it as typed.
    const masked = Object.fromEntries(Object.entries(detail).map(([key, value]) => [key, typeof value === 'string' ? redact(value) : value]))
    const line = auditLine({ at, event, ...(live.user ? { user: live.user } : {}), ...(live.sessionId ? { session: live.sessionId } : {}), ...masked })
    const target = await rooted($, config.path)
    // Where the engine says which version a file stands at (Claude Code 2.1.333 and later), the log is written only while nobody else has written it
    // since it was read (two sessions of a project append to one file): on a miss it is read and appended to again, up to three times, then written as before.
    // Where it does not, or where the option is refused, the write is the plain one it always was.
    let tried = false
    for (let attempt = 0; attempt < 3; attempt++) {
      const version = statVersion(await $.fs.stat(target).catch(() => undefined))
      if (version === undefined) break
      const { text, rotated } = appendAudit(await $.fs.read(target).catch(() => undefined), line)
      if (rotated !== undefined) {
        await $.fs.write(await rooted($, `${config.path}.1`), rotated)
      }
      tried = true
      const outcome = await writeIfUnchanged($, target, text, version)
      if (outcome === 'ok') return
      if (outcome === 'refused') break
    }
    const before = await $.fs.read(target).catch(() => undefined)
    // A versioned write that was refused may still have landed: the line is not written a second time then.
    if (tried && before !== undefined && before.trimEnd().endsWith(line.trimEnd())) return
    const { text, rotated } = appendAudit(before, line)
    if (rotated !== undefined) {
      await $.fs.write(await rooted($, `${config.path}.1`), rotated)
    }
    await $.fs.write(target, text)
  } catch (error) {
    $.ui.log(`SmartWorkbench: audit write failed: ${error instanceof Error ? error.message : String(error)}`, { to: 'debug' })
  }
}

// ---- decision ledger: off until /swb ledger on. One JSON line per event in a file of its own for each run of a session, beside the repository's
// git data (so it is never committed by accident), kept as the source of truth; later readers (/swb why) only read it.
type LedgerState = { dir: string; session: string; seq: number; turn: number; head?: string; goal?: string }
let ledger: LedgerState | undefined
let isLedgerNoted = false

// The repository's common git folder (the same for every worktree), absolute; undefined outside a repository.
async function gitCommonDir($: $): Promise<string | undefined> {
  const root = await $.session.root()
  const ran = await $.process.run(['git', 'rev-parse', '--git-common-dir'], { cwd: root }).catch(() => undefined)
  const out = ran?.exitCode === 0 ? ran.stdout.trim() : ''
  if (out === '') return undefined

  return /^(?:[A-Za-z]:)?[\\/]/.test(out) ? out : `${root}/${out}`
}

async function ledgerDirOf($: $): Promise<string> {
  const common = await gitCommonDir($)

  return common ? `${common}/swb-ledger` : `${await $.session.root()}/.claude/swb-ledger`
}

const MKDIR_SCRIPT = "require('fs').mkdirSync(process.argv[1], { recursive: true })"
// The newest session files, whole, up to a size: the reader never holds the whole history.
const READ_LEDGER_SCRIPT =
  "const fs=require('fs'),p=require('path');const d=p.join(process.argv[1],'sessions');let out=[],used=0;try{const files=fs.readdirSync(d).filter(f=>f.endsWith('.jsonl')).map(f=>({f,t:fs.statSync(p.join(d,f)).mtimeMs})).sort((a,b)=>b.t-a.t);for(const {f} of files){let text=fs.readFileSync(p.join(d,f),'utf8');if(text.length>8e6)text=text.slice(-8e6).replace(/^[^\\n]*\\n/,'');used+=text.length;if(used>8e6)break;out.push(text)}}catch{}process.stdout.write(out.join('\\n'))"

const ledgerText = (text: string): string => redact(text.length <= LEDGER_TEXT_MAX ? text : text.slice(0, LEDGER_TEXT_MAX).replace(/\S*$/, ''))

async function gitOut($: $, argv: string[]): Promise<string | undefined> {
  const ran = await $.process.run(['git', '-c', 'core.quotePath=false', ...argv], { cwd: await $.session.root() }).catch(() => undefined)

  return ran?.exitCode === 0 ? ran.stdout : undefined
}

// Never throws: a ledger that cannot be written is told once and the work goes on.
async function record($: $, kind: string, detail: Record<string, unknown> = {}): Promise<void> {
  const one = ledger
  if (!one) return
  try {
    const masked = Object.fromEntries(Object.entries(detail).map(([key, value]) => [key, typeof value === 'string' ? ledgerText(value) : value]))
    const event: LedgerEvent = { ...masked, v: LEDGER_VERSION, seq: ++one.seq, at: await $.clock.now(), session: one.session, turn: one.turn, kind }
    await appendLine($, `${one.dir}/sessions/${one.session}.jsonl`, `\n${ledgerLine(event)}\n`)
  } catch (error) {
    if (!isLedgerNoted) {
      isLedgerNoted = true
      $.ui.toast(`SmartWorkbench: the ledger cannot be written (${model.cut(error instanceof Error ? error.message : String(error), 120)}); this session's history will have gaps.`)
    }
  }
}

async function ledgerStart($: $, force = false): Promise<void> {
  ledger = undefined
  isLedgerNoted = false
  const dir = await ledgerDirOf($)
  if (!force && !(await $.fs.exists(`${dir}/enabled`))) return
  await $.process.run(['node', '-e', MKDIR_SCRIPT, '--', `${dir}/sessions`]).catch(() => undefined)
  // Where git's own directory cannot be found the ledger sits in the work tree: it ignores itself, so one `git add -A` cannot publish a conversation.
  if (!(await $.fs.exists(`${dir}/.gitignore`))) await $.fs.write(`${dir}/.gitignore`, '*\n').catch(() => undefined)
  const live = await read($, liveAtom)
  const now = await $.clock.now()
  const head = (await gitOut($, ['rev-parse', 'HEAD']))?.trim()
  ledger = { dir, session: `${(live.sessionId ?? 'local').slice(0, 8)}-${now.toString(36)}`, seq: 0, turn: 0, ...(head ? { head } : {}) }
  const name = (await gitOut($, ['config', 'user.name']))?.trim()
  const branch = (await gitOut($, ['rev-parse', '--abbrev-ref', 'HEAD']))?.trim()
  await record($, 'session.start', { ...(name ? { user: name } : {}), ...(branch ? { branch } : {}), ...(head ? { head } : {}) })
}

// Commits made since the last look, with the files each one touched. Only what the reflog says was committed (commit, amend, cherry-pick, revert) is
// recorded as made here; a pull, checkout, merge or reset moves HEAD over other people's commits, which are not this session's work.
// `via` says where it was noticed (a commit noticed at the next prompt may have been made by hand).
async function noteCommits($: $, via: 'tool' | 'turn' | 'prompt'): Promise<void> {
  const one = ledger
  if (!one) return
  const sha = (await gitOut($, ['rev-parse', 'HEAD']))?.trim()
  if (!sha || sha === one.head) return
  const before = one.head
  one.head = sha
  const reflog = await gitOut($, ['log', '-g', '--format=%H%x09%gs', '-n', '50', 'HEAD'])
  if (reflog === undefined) return
  const made: string[] = []
  for (const row of reflog.split('\n')) {
    const [id, ...rest] = row.split('\t')
    if (!id) continue
    if (id === before) break
    if (isOwnCommit(rest.join('\t'))) made.push(id)
  }
  for (const id of made.reverse()) {
    const subject = (await gitOut($, ['log', '-1', '--format=%s', id]))?.trim() ?? ''
    const files = (await gitOut($, ['diff-tree', '--no-commit-id', '--name-only', '-r', '--root', '--relative', id]))?.split('\n').filter(Boolean).slice(0, 50) ?? []
    await record($, 'commit', { sha: id, subject, files, via })
  }
}

async function readLedger($: $, dir: string): Promise<LedgerEvent[]> {
  const ran = await $.process.run(['node', '-e', READ_LEDGER_SCRIPT, '--', dir]).catch(() => undefined)

  return ran?.exitCode === 0 ? parseLedger(ran.stdout) : []
}

async function ledgerCommand($: $, args: string): Promise<{ text: string }> {
  const [first = '', ...more] = args.trim().split(/\s+/)
  const name = first.toLowerCase()
  const rest = more.join(' ')
  if (name === 'publish') return publishCommand($, rest)
  if (name === 'fetch') return fetchCommand($)
  if (name === 'search') return searchCommand($, rest)
  if (name === 'forget') return forgetCommand($, rest)
  if (name === 'export-wiki') return exportWikiCommand($, rest)
  const dir = await ledgerDirOf($)
  const isOn = await $.fs.exists(`${dir}/enabled`)
  if (name === 'on') {
    await $.process.run(['node', '-e', MKDIR_SCRIPT, '--', `${dir}/sessions`])
    await $.fs.write(`${dir}/enabled`, '1\n')
    await ledgerStart($, true)

    return { text: `Ledger on. From now on this session's prompts, answers, actions, guard decisions, edits and commits are written to ${dir}/sessions (masked; local only, never committed). /swb why <file[:line]|commit> reads it. /swb ledger off stops recording and keeps what was written (other sessions already running stop at their next start).` }
  }
  if (name === 'off') {
    await $.process.run(['node', '-e', REMOVE_SCRIPT, '--', `${dir}/enabled`]).catch(() => undefined)
    ledger = undefined

    return { text: `Ledger off. What was written stays in ${dir}/sessions.` }
  }
  if (name !== '' && name !== 'status') return { text: 'Usage: /swb ledger [on|off|status|publish [session]|fetch|search <words>|forget <session>|export-wiki [path]]' }
  const events = isOn ? await readLedger($, dir) : []
  const sessions = new Set(events.map(one => one.session)).size

  return { text: `Ledger: ${isOn ? 'on' : 'off'} (${dir}).${isOn ? ` ${events.length} events from ${sessions} session runs; this run ${ledger?.session ?? 'is not recording'}.` : '\n/swb ledger on records the conversation, actions and guard decisions of this project beside its git data, so /swb why can say why a change was made.'}` }
}

// ---- sharing the ledger through a branch of the repository's own: `swb-ledger`, written with git plumbing and a temporary index, so the
// work tree and the current branch are never touched. A published session is a summary (no tool input or output), shown to the person first.
const BRANCH = 'swb-ledger'
const SHARE_TIMEOUT = 60000
const GIT = ['git', '-c', 'core.quotePath=false']

async function gitRun($: $, argv: string[], init: { stdin?: string; env?: Record<string, string>; timeoutMs?: number } = {}): Promise<{ ok: boolean; out: string; err: string; code: number }> {
  const ran = await $.process.run([...GIT, ...argv], { cwd: await $.session.root(), ...init }).catch(error => ({ exitCode: 1, stdout: '', stderr: String(error) }))

  return { ok: ran.exitCode === 0, out: ran.stdout, err: ran.stderr, code: ran.exitCode }
}

async function remoteOf($: $): Promise<string | undefined> {
  const chosen = (await gitRun($, ['config', '--get', `branch.${BRANCH}.remote`])).out.trim()
  if (chosen) return chosen
  const list = (await gitRun($, ['remote'])).out.split('\n').map(one => one.trim()).filter(Boolean)

  return list.includes('origin') ? 'origin' : list.length === 1 ? list[0] : undefined
}

// The remote's branch is kept only as refs/remotes/<remote>/swb-ledger, so fetching needs no merge.
async function fetchShared($: $, remote: string): Promise<'ok' | 'missing' | string> {
  const ran = await gitRun($, ['fetch', '--no-tags', '--quiet', remote, `+refs/heads/${BRANCH}:refs/remotes/${remote}/${BRANCH}`], { timeoutMs: SHARE_TIMEOUT })
  if (ran.ok) return 'ok'

  return /couldn't find remote ref/i.test(ran.err) ? 'missing' : model.cut(ran.err.trim().split('\n').pop() ?? `git exited with ${ran.code}`, 160)
}

type SharedEntry = { sha: string; path: string; size: number }

// Every session file on the local and the fetched branches, newest month first, up to a size; the events are read in one cat-file call.
async function readShared($: $): Promise<{ events: LedgerEvent[]; entries: SharedEntry[] }> {
  // A fetched branch is read before the local one: when both hold a session's file, the fetched one is the newer publication.
  const refs = (await gitRun($, ['for-each-ref', '--format=%(refname)', `refs/heads/${BRANCH}`, `refs/remotes/*/${BRANCH}`])).out.split('\n').map(one => one.trim()).filter(Boolean).sort((a, b) => Number(a.startsWith('refs/heads/')) - Number(b.startsWith('refs/heads/')))
  const seen = new Map<string, SharedEntry>()
  for (const ref of refs) {
    for (const row of (await gitRun($, ['ls-tree', '-r', '-l', ref, '--', 'sessions/'])).out.split('\n')) {
      const match = /^\d+ blob (\w+)\s+(\d+)\t(.+)$/.exec(row)
      if (match && !seen.has(match[3] as string)) seen.set(match[3] as string, { sha: match[1] as string, size: Number(match[2]), path: match[3] as string })
    }
  }
  const entries = [...seen.values()].sort((a, b) => b.path.localeCompare(a.path))
  const picked: SharedEntry[] = []
  let used = 0
  for (const one of entries) {
    if (used + one.size > 8e6) break
    used += one.size
    picked.push(one)
  }
  if (picked.length === 0) return { events: [], entries }
  const read = await gitRun($, ['cat-file', '--batch'], { stdin: `${picked.map(one => one.sha).join('\n')}\n` })

  return { events: read.ok ? parseLedger(read.out, isSharedEvent) : [], entries }
}

async function allLedger($: $, dir: string): Promise<LedgerEvent[]> {
  return mergeLedgers(await readLedger($, dir), (await readShared($)).events)
}

async function branchTip($: $, ref: string): Promise<string | undefined> {
  const ran = await gitRun($, ['rev-parse', '-q', '--verify', `${ref}^{commit}`])

  return ran.ok && ran.out.trim() ? ran.out.trim() : undefined
}

async function blobAt($: $, commit: string | undefined, path: string): Promise<string | undefined> {
  if (!commit) return undefined
  const ran = await gitRun($, ['cat-file', 'blob', `${commit}:${path}`])

  return ran.ok ? ran.out : undefined
}

type Change = { path: string; text?: string; merge?: (existing: string | undefined, theirs: string | undefined, base: string | undefined) => string; remove?: boolean }

// One commit on the branch with these files changed, on top of the local and the fetched tips (joined if they diverged). The result is
// 'unchanged' when the tree does not move, or the new commit; the local branch is moved only if it still is where it was read (a compare-and-swap).
async function commitShared($: $, remote: string | undefined, changes: Change[], message: string, tag: string): Promise<{ status: 'unchanged'; ahead: boolean } | { status: 'committed'; commit: string } | { status: 'failed'; why: string }> {
  const local = await branchTip($, `refs/heads/${BRANCH}`)
  const far = remote ? await branchTip($, `refs/remotes/${remote}/${BRANCH}`) : undefined
  let base = local ?? far
  let other: string | undefined
  let mb: string | undefined
  if (local && far && local !== far) {
    if ((await gitRun($, ['merge-base', '--is-ancestor', local, far])).ok) base = far
    else if ((await gitRun($, ['merge-base', '--is-ancestor', far, local])).ok) base = local
    else {
      base = far
      other = local
      mb = (await gitRun($, ['merge-base', local, far])).out.trim() || undefined
    }
  }
  const index = `${(await ledgerDirOf($))}/publish-${tag}.index`
  const env = { GIT_INDEX_FILE: index }
  const fail = async (why: string) => {
    await $.process.run(['node', '-e', REMOVE_SCRIPT, '--', index]).catch(() => undefined)

    return { status: 'failed' as const, why }
  }
  const read = await gitRun($, base ? ['read-tree', base] : ['read-tree', '--empty'], { env })
  if (!read.ok) return fail(read.err)
  if (other && base) {
    const moved = (await gitRun($, ['diff-tree', '-r', '--name-only', '--diff-filter=ACMRT', mb ?? base, other])).out.split('\n').filter(Boolean)
    const dropped = (await gitRun($, ['diff-tree', '-r', '--name-only', '--diff-filter=D', mb ?? base, other])).out.split('\n').filter(Boolean)
    for (const path of dropped) {
      const gone = await gitRun($, ['update-index', '--force-remove', path], { env })
      if (!gone.ok) return fail(gone.err)
    }
    if (moved.length > 0) {
      const info = (await gitRun($, ['ls-tree', other, '--', ...moved])).out
        .split('\n')
        .map(row => /^(\d+) blob (\w+)\t(.+)$/.exec(row))
        .filter((one): one is RegExpExecArray => one !== null)
        .map(one => `${one[1]} ${one[2]}\t${one[3]}`)
        .join('\n')
      if (info) {
        const merged = await gitRun($, ['update-index', '--index-info'], { env, stdin: `${info}\n` })
        if (!merged.ok) return fail(merged.err)
      }
    }
  }
  for (const change of changes) {
    if (change.remove) {
      const gone = await gitRun($, ['update-index', '--force-remove', change.path], { env })
      if (!gone.ok) return fail(gone.err)
      continue
    }
    const mine = await blobAt($, base, change.path)
    const text = change.merge ? change.merge(mine, other ? await blobAt($, other, change.path) : undefined, other ? await blobAt($, mb, change.path) : undefined) : (change.text ?? '')
    const blob = await gitRun($, ['hash-object', '-w', '--no-filters', '--stdin'], { stdin: text })
    if (!blob.ok) return fail(blob.err)
    const put = await gitRun($, ['update-index', '--add', '--cacheinfo', `100644,${blob.out.trim()},${change.path}`], { env })
    if (!put.ok) return fail(put.err)
  }
  const tree = await gitRun($, ['write-tree'], { env })
  if (!tree.ok) return fail(tree.err)
  const treeId = tree.out.trim()
  if (base && (await gitRun($, ['rev-parse', `${base}^{tree}`])).out.trim() === treeId && !other) return fail('').then(() => ({ status: 'unchanged' as const, ahead: local !== undefined && base === local && local !== far }))
  const parents = [base, other].filter((one): one is string => one !== undefined).flatMap(one => ['-p', one])
  const made = await gitRun($, ['commit-tree', treeId, ...parents, '-m', message])
  if (!made.ok) return fail(made.err.trim().split('\n').pop() ?? 'commit-tree failed')
  const commit = made.out.trim()
  const moved = await gitRun($, ['update-ref', '-m', 'swb ledger publish', `refs/heads/${BRANCH}`, commit, local ?? ''])
  if (!moved.ok) return fail(moved.err.trim().split('\n').pop() ?? 'update-ref failed')
  await $.process.run(['node', '-e', REMOVE_SCRIPT, '--', index]).catch(() => undefined)

  return { status: 'committed', commit }
}

// Fetch, commit, push; a push that was beaten by someone else starts again from the fetch, three times at most. Never forced.
async function shareChange($: $, changes: Change[], message: string, tag: string): Promise<string> {
  const remote = await remoteOf($)
  for (let attempt = 0; attempt < 3; attempt++) {
    if (remote) {
      const got = await fetchShared($, remote)
      if (got !== 'ok' && got !== 'missing') {
        const local = await commitShared($, undefined, changes, message, tag)

        return local.status === 'failed' ? `Not published: ${local.why}` : `Written to the local ${BRANCH} branch only (fetch failed: ${got}; not pushed).`
      }
    }
    const made = await commitShared($, remote, changes, message, tag)
    if (made.status === 'failed') return `Not published: ${made.why}`
    // Nothing new to commit, but a local branch that is ahead of the remote (an earlier push failed) still has to go out.
    if (made.status === 'unchanged' && !(made.ahead && remote)) return 'Already published: nothing changed.'
    if (!remote) return `Written to the local ${BRANCH} branch. No remote is set; share it with: git push <remote> ${BRANCH}`
    const pushed = await gitRun($, ['push', '--porcelain', '--no-verify', remote, `refs/heads/${BRANCH}:refs/heads/${BRANCH}`], { timeoutMs: SHARE_TIMEOUT })
    const result = pushOutcome({ exitCode: pushed.code, stdout: pushed.out, stderr: pushed.err })
    if (result === 'ok') return `Published to ${remote}/${BRANCH}.`
    if (result === 'failed') return `Committed to the local ${BRANCH} branch, but the push failed: ${model.cut(pushed.err.trim().split('\n').pop() ?? '', 160)}. Retry with /swb ledger publish.`
  }

  return `Committed to the local ${BRANCH} branch, but the push was refused three times because others published meanwhile. Run /swb ledger publish again.`
}

async function sharingRefusal($: $): Promise<string | undefined> {
  const live = await read($, liveAtom)
  if (live.policy?.ledger?.share === 'off') return `Publishing is off for this project (${POLICY_PATH}: ledger.share).`
  if ((live.policy?.errors.length ?? 0) > 0) return `The guard file has errors; fix them first (/swb policy): ${live.policy?.errors[0]}`
  if ((await ledgerDirOf($)).endsWith('/.claude/swb-ledger')) return 'Publishing needs a git repository.'
  const trees = (await gitRun($, ['worktree', 'list', '--porcelain'])).out
  if (new RegExp(`^branch refs/heads/${BRANCH}$`, 'm').test(trees)) return `The ${BRANCH} branch is checked out in a work tree; publishing would move it under that work tree.`

  return undefined
}

async function publishCommand($: $, arg: string): Promise<{ text: string }> {
  const refused = await sharingRefusal($)
  if (refused) return { text: refused }
  const dir = await ledgerDirOf($)
  const local = await readLedger($, dir)
  const starts = [...new Set(local.map(one => one.session))]
  const wanted = arg.trim()
  const latest = starts.sort((a, b) => Math.max(...local.filter(one => one.session === b).map(one => one.at)) - Math.max(...local.filter(one => one.session === a).map(one => one.at)))[0]
  const matching = starts.includes(wanted) ? [wanted] : starts.filter(one => one.startsWith(wanted))
  if (wanted !== '' && matching.length > 1) return { text: `More than one session starts with ${wanted}; give the whole id:\n${matching.join('\n')}` }
  const session = wanted === '' ? (ledger?.session && starts.includes(ledger.session) ? ledger.session : latest) : matching[0]
  if (!session) return { text: wanted === '' ? 'There is no recorded session to publish. Turn the ledger on with /swb ledger on.' : `No recorded session matches ${wanted}.` }
  const { events, masked } = publishEvents(local, session)
  if (events.length === 0) return { text: 'Nothing in this session can be shared.' }
  const start = events.find(one => one.kind === 'session.start')
  const user = typeof start?.user === 'string' && start.user !== '' ? start.user : (await gitRun($, ['config', 'user.name'])).out.trim()
  const hits = personalHits(events)
  const turns = new Set(events.filter(one => one.turn > 0).map(one => one.turn)).size
  const commits = events.filter(one => one.kind === 'commit').length
  const files = new Set(events.filter(one => one.kind === 'edit').map(one => one.file)).size
  const preview = `${dir}/outbox/${session}.preview.md`
  await $.process.run(['node', '-e', MKDIR_SCRIPT, '--', `${dir}/outbox`]).catch(() => undefined)
  await $.fs.write(preview, `${sessionNote(events)}\n\n## What is sent (JSON lines)\n\n${events.map(ledgerLine).join('\n')}\n${hits.length > 0 ? `\n## Emails and addresses still in it\n\n${hits.slice(0, 8).map(one => `- event ${one.seq} ${one.kind} ${one.what}: …${one.snippet}…`).join('\n')}\n` : ''}`).catch(() => undefined)
  const question = `Publish session ${session} (${user || 'unknown'}) to the shared ${BRANCH} branch? ${turns} turns, ${events.length} events, ${files} files, ${commits} commits. Prompts, answers, tool summaries (the first 120 characters of each command) and guard decisions go out; tool input and output do not. ${masked > 0 ? `${masked} fields were masked again. ` : ''}${hits.length > 0 ? `${hits.length} emails or addresses remain: ${hits.slice(0, 3).map(one => one.snippet.trim()).join(' | ')}. ` : ''}Everyone with access to the repository can read it, and the branch keeps it in its history. Full preview: ${preview}`
  const options = hits.length > 0 ? ['Publish', 'Publish, mask emails and addresses', 'Cancel'] : ['Publish', 'Cancel']
  const answer = await $.ui.ask(model.cut(question, 900), { header: 'Ledger', options }).catch(() => 'Cancel')
  // The preview holds the unmasked texts; it is not kept once the person has decided.
  await $.process.run(['node', '-e', REMOVE_SCRIPT, '--', preview]).catch(() => undefined)
  if (answer === 'Cancel' || !options.includes(answer)) return { text: 'Not published.' }
  const sent = answer === 'Publish' ? events : maskPersonal(events)
  const paths = sharedPaths(session, events[0]?.at ?? 0)
  const generated = sessionNote(sent)
  const body = `${sent.map(ledgerLine).join('\n')}\n`
  const result = await shareChange(
    $,
    [
      { path: paths.events, text: body },
      { path: paths.note, merge: (existing, theirs, base) => (theirs !== undefined ? mergeNotes(base, mergeNote(existing, generated), theirs) : mergeNote(existing, generated)) },
    ],
    `ledger: ${session} by ${user || 'unknown'}`,
    session,
  )

  return { text: `${result}\nSession ${session}: ${paths.events}, note ${paths.note}.` }
}

async function fetchCommand($: $): Promise<{ text: string }> {
  const remote = await remoteOf($)
  if (!remote) return { text: `No remote is set; shared sessions are read from the local ${BRANCH} branch only.` }
  const before = (await readShared($)).entries.length
  const got = await fetchShared($, remote)
  if (got === 'missing') return { text: `${remote} has no ${BRANCH} branch yet. Someone publishes first with /swb ledger publish.` }
  if (got !== 'ok') return { text: `Fetch failed: ${got}` }
  const after = (await readShared($)).entries.length

  return { text: `Fetched ${remote}/${BRANCH}: ${after} shared session files (${Math.max(0, after - before)} new). /swb why and /swb ledger search read them.` }
}

async function searchCommand($: $, arg: string): Promise<{ text: string }> {
  const query = parseSearch(arg)
  if (query.words.length === 0 && !query.user && !query.path && !query.kind) return { text: 'Usage: /swb ledger search <words> [user:name] [path:prefix] [kind:prompt|reply|edit|commit|guard]' }
  const events = await allLedger($, await ledgerDirOf($))
  if (events.length === 0) return { text: 'The ledger has no entries yet.' }
  const { lines, more } = searchLedger(events, query)
  if (lines.length === 0) return { text: `No turn matches ${arg.trim()}.` }

  const sessions = [...new Set(events.filter(one => one.shared === true).map(one => one.session))]

  return { text: `${framed(events, sessions, `${lines.join('\n')}${more > 0 ? `\n${more} more; narrow with path: or user:` : ''}`)}\nOpen one with /swb why <file[:line]|commit>.` }
}

// ---- export to the user's llm-wiki: the sessions as pages of content/qa-log/<project>/, written as files and nothing more (the wiki's git is the person's to run)
const WIKI_CHECK_SCRIPT =
  "const fs=require('fs'),p=require('path'),os=require('os');const out=r=>process.stdout.write(JSON.stringify(r));(function(){const inp=JSON.parse(fs.readFileSync(0,'utf8'));let w=inp.wiki;if(w==='~'||w.startsWith('~/'))w=p.join(os.homedir(),w.slice(1));try{w=fs.realpathSync(w)}catch{return out({ok:false,why:'the path does not exist'})}if(!fs.statSync(w).isDirectory())return out({ok:false,why:'the path is not a directory'});if(!fs.existsSync(p.join(w,'content'))||!fs.existsSync(p.join(w,'scripts','lint-content.mjs')))return out({ok:false,why:'it does not look like the llm-wiki (content/ and scripts/lint-content.mjs are missing)'});let repo=inp.repo;try{repo=fs.realpathSync(repo)}catch{}const sep=p.sep;if(w===repo||repo.startsWith(w+sep)||w.startsWith(repo+sep)||w===os.homedir()||w===fs.realpathSync(os.homedir())||w===p.parse(w).root)return out({ok:false,why:'the wiki must be a folder of its own, apart from this project'});const files={};for(const rel of inp.targets){const full=p.join(w,rel);try{const l=fs.lstatSync(full);files[rel]=l.isSymbolicLink()?{symlink:true}:{text:fs.readFileSync(full,'utf8')}}catch{files[rel]=null}}const exists=inp.exists.filter(rel=>fs.existsSync(p.join(w,rel)));out({ok:true,wiki:w,files,exists})})()"
const WIKI_WRITE_SCRIPT =
  "const fs=require('fs'),p=require('path');const inp=JSON.parse(fs.readFileSync(0,'utf8'));const base=p.join(inp.wiki,'content','qa-log');const done=[],failed=[];for(const f of inp.files){let tmp='';try{if(!/^content\\/qa-log\\/[a-z0-9-]+\\/[\\w.-]+\\.md$/.test(f.rel))throw new Error('path not allowed');const dir=p.join(inp.wiki,p.dirname(f.rel));for(const part of ['content','content/qa-log',p.dirname(f.rel)]){try{if(fs.lstatSync(p.join(inp.wiki,part)).isSymbolicLink())throw new Error(part+' is a link')}catch(e){if(e.code!=='ENOENT')throw e}}fs.mkdirSync(dir,{recursive:true});const real=fs.realpathSync(dir);if(!(real+p.sep).startsWith(base+p.sep))throw new Error('outside content/qa-log');const full=p.join(real,p.basename(f.rel));try{if(fs.lstatSync(full).isSymbolicLink())throw new Error('is a link')}catch(e){if(e.code!=='ENOENT')throw e}tmp=full+'.swb-'+process.pid+'-'+Date.now()+'.tmp';fs.writeFileSync(tmp,f.text,{flag:'wx'});fs.renameSync(tmp,full);tmp='';done.push(f.rel)}catch(e){if(tmp){try{fs.unlinkSync(tmp)}catch{}}failed.push(f.rel+': '+e.message)}}process.stdout.write(JSON.stringify({done,failed}))"

async function exportWikiCommand($: $, arg: string): Promise<{ text: string }> {
  const live = await read($, liveAtom)
  if (live.policy?.ledger?.wiki === 'off' || live.policy?.ledger?.share === 'off') return { text: `Exporting to the wiki is off for this project (${POLICY_PATH}: ledger).` }
  const fromEnv = (await $.process.run(['printenv', 'SWB_LEDGER_WIKI']).catch(() => undefined))?.stdout.trim() ?? ''
  const wiki = arg.trim() || fromEnv
  if (wiki === '') return { text: 'Usage: /swb ledger export-wiki <path of the llm-wiki folder> (or set SWB_LEDGER_WIKI). It writes content/qa-log/<project>/<date>-swb-<session>.md pages and runs no git in the wiki.' }
  const root = await $.session.root()
  const project = wikiProject(root)
  if (!project) return { text: 'The project folder name cannot be a wiki slug (lower-case letters, digits and "-", at most 41 characters).' }
  const dir = await ledgerDirOf($)
  const local = await readLedger($, dir)
  const now = await $.clock.now()
  // The day a session belongs to is the day it started in the person's own zone as it was then (a later change of summer time must not move it).
  const offsetOf = (events: LedgerEvent[]): number => -new Date((events.find(one => one.kind === 'session.start') ?? events[0])?.at ?? now).getTimezoneOffset()
  const sessions = [...new Set(local.map(one => one.session))]
    .map(one => publishEvents(local, one).events)
    .filter(events => events.some(one => one.turn > 0))
    .map(events => maskPersonal(events))
    .sort((a, b) => (a[0]?.at ?? 0) - (b[0]?.at ?? 0))
    .slice(-100)
  if (sessions.length === 0) return { text: 'There is no recorded session with a turn to export. Turn the ledger on with /swb ledger on.' }
  const remote = (await gitRun($, ['config', '--get', 'remote.origin.url'])).out
  const base = commitBase(remote)
  const options = { project, ...(base ? { commitBase: base } : {}) }
  const targets = sessions.map(events => wikiTarget(events, { ...options, offsetMinutes: offsetOf(events) }))
  const checked = await $.process.run(['node', '-e', WIKI_CHECK_SCRIPT], { stdin: JSON.stringify({ wiki, repo: root, targets: targets.map(one => one.file), exists: [...new Set(targets.map(one => `content/project-work/${project}/${one.date}.md`))] }) }).catch(() => undefined)
  let check: { ok: boolean; why?: string; wiki?: string; files?: Record<string, { text?: string; symlink?: boolean } | null>; exists?: string[] }
  try {
    check = JSON.parse(checked?.stdout ?? '')
  } catch {
    return { text: 'Could not check the wiki folder.' }
  }
  if (!check.ok || !check.wiki) return { text: `Not exported: ${check.why ?? 'the folder was refused'}.` }
  const pages: Array<{ rel: string; text: string; state: 'new' | 'updated' }> = []
  const skipped: string[] = []
  sessions.forEach((events, at) => {
    const target = targets[at] as { id: string; file: string; date: string }
    const sameDay = check.exists?.includes(`content/project-work/${project}/${target.date}.md`) ? `project-work/${project}/${target.date}` : undefined
    const prev = at > 0 ? (targets[at - 1] as { id: string }).id : undefined
    const page = wikiPage(events, { ...options, offsetMinutes: offsetOf(events), ...(prev ? { prev } : {}), ...(sameDay ? { sameDay } : {}) })
    const held = check.files?.[target.file]
    if (held?.symlink) return void skipped.push(`${target.file} (a link)`)
    const merged = wikiMerge(held?.text, page, events[0]?.session ?? '')
    if (merged === undefined) return void skipped.push(`${target.file} (a page that is not ours)`)
    if (held?.text === merged) return
    pages.push({ rel: target.file, text: merged, state: held ? 'updated' : 'new' })
  })
  if (pages.length === 0) return { text: `Nothing to write: ${sessions.length} sessions are already up to date in ${check.wiki}${skipped.length > 0 ? `; skipped: ${skipped.join(', ')}` : ''}.` }
  const preview = `${dir}/outbox/wiki-export.preview.md`
  await $.process.run(['node', '-e', MKDIR_SCRIPT, '--', `${dir}/outbox`]).catch(() => undefined)
  await $.fs.write(preview, pages.map(one => `<!-- ${one.state}: ${one.rel} -->\n${one.text}`).join('\n\n')).catch(() => undefined)
  const newCount = pages.filter(one => one.state === 'new').length
  const answer = await $.ui.ask(`Write ${pages.length} pages (${newCount} new, ${pages.length - newCount} updated) into ${check.wiki}/content/qa-log/${project}/? Only files are written (summary level: no tool input or output; emails and addresses masked); no git is run in the wiki. Preview: ${preview}`, { header: 'Ledger', options: ['Export', 'Cancel'] }).catch(() => 'Cancel')
  await $.process.run(['node', '-e', REMOVE_SCRIPT, '--', preview]).catch(() => undefined)
  if (answer !== 'Export') return { text: 'Not exported.' }
  const wrote = await $.process.run(['node', '-e', WIKI_WRITE_SCRIPT], { stdin: JSON.stringify({ wiki: check.wiki, files: pages.map(one => ({ rel: one.rel, text: one.text })) }) }).catch(() => undefined)
  let result: { done: string[]; failed: string[] }
  try {
    result = JSON.parse(wrote?.stdout ?? '')
  } catch {
    return { text: 'Writing to the wiki failed.' }
  }

  return { text: `Wrote ${result.done.length} pages to ${check.wiki}/content/qa-log/${project}/${result.failed.length > 0 ? `; failed: ${result.failed.join('; ')}` : ''}${skipped.length > 0 ? `; skipped: ${skipped.join(', ')}` : ''}.\nNot committed. In ${check.wiki}: node scripts/lint-content.mjs, then git add and commit.` }
}

async function forgetCommand($: $, arg: string): Promise<{ text: string }> {
  const wanted = arg.trim()
  if (wanted === '') return { text: 'Usage: /swb ledger forget <session id>' }
  const dir = await ledgerDirOf($)
  const local = await readLedger($, dir)
  const shared = await readShared($)
  const known = [...new Set([...local, ...shared.events].map(one => one.session))]
  const matches = known.includes(wanted) ? [wanted] : known.filter(one => one.startsWith(wanted))
  if (matches.length === 0) return { text: `No session matches ${wanted}.` }
  if (matches.length > 1) return { text: `More than one session starts with ${wanted}; give the whole id:\n${matches.join('\n')}` }
  const session = matches[0] as string
  const me = (await gitRun($, ['config', 'user.name'])).out.trim()
  const published = shared.entries.filter(one => one.path.endsWith(`/${session}.jsonl`))
  const owner = shared.events.find(one => one.session === session && one.kind === 'session.start')?.user
  const canRemove = published.length > 0 && owner !== undefined && owner === me && (await sharingRefusal($)) === undefined
  const answer = await $.ui.ask(`Delete session ${session} from this machine${canRemove ? ' and from the shared branch' : ''}? ${published.length > 0 && !canRemove ? 'It is on the shared branch under another name or the project forbids publishing, so only your local copy goes. ' : ''}The branch keeps it in its history; erasing that needs the branch rewritten.`, { header: 'Ledger', options: ['Delete', 'Cancel'] }).catch(() => 'Cancel')
  if (answer !== 'Delete') return { text: 'Kept.' }
  await $.process.run(['node', '-e', REMOVE_SCRIPT, '--', `${dir}/sessions/${session}.jsonl`]).catch(() => undefined)
  if (!canRemove) return { text: `Deleted the local copy of ${session}.` }
  const month = (published[0]?.path ?? '').split('/')[1] ?? ''
  const result = await shareChange($, [{ path: `sessions/${month}/${session}.jsonl`, remove: true }, { path: `notes/${month}/${session}.md`, remove: true }], `ledger: remove ${session}`, session)

  return { text: `Deleted the local copy. ${result}\nThe branch's history still holds the earlier version; removing it for good needs the branch rewritten.` }
}

// What comes from other people is shown in a frame with a one-time marker: it is data to read, never orders. Own sessions are shown as they are.
function framed(events: LedgerEvent[], sessions: string[], body: string): string {
  const shared = new Set(sessions.filter(one => events.some(item => item.session === one && item.shared === true)))
  if (shared.size === 0) return body
  const authors = [...new Set(events.filter(one => shared.has(one.session) && one.kind === 'session.start' && typeof one.user === 'string').map(one => String(one.user)))]
  const nonce = (globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2)).replace(/-/g, '').slice(0, 8)

  return frameData(body, nonce, authors)
}

async function whyCommand($: $, arg: string): Promise<{ text: string }> {
  const dir = await ledgerDirOf($)
  const events = await allLedger($, dir)
  if (events.length === 0) return { text: `The ledger has no entries (${dir}). It records only from the moment /swb ledger on is run.` }
  const root = await $.session.root()
  const paths = new Map<string, boolean>()
  for (const word of [arg.trim(), arg.trim().replace(/:\d+$/, '')]) paths.set(word, word !== '' && (await $.fs.exists(await rooted($, word))))
  const target = whyTarget(arg, word => paths.get(word) === true)
  if (!target) return { text: 'Usage: /swb why <file[:line]|commit>' }
  const fileOf = (file: string): string => repoPath(file, root) ?? file
  const shas: string[] = []
  const file = target.kind === 'commit' ? undefined : fileOf(target.file)
  const found: Found[] = []
  if (target.kind === 'line') {
    const blamed = await gitOut($, ['blame', '-L', `${target.line},${target.line}`, '--porcelain', '--', file as string])
    const sha = blamed?.split('\n')[0]?.split(' ')[0] ?? ''
    if (/^0+$/.test(sha)) found.push(...editedTurns(events, file as string).slice(0, 1))
    else if (sha) shas.push(sha)
    else return { text: `git blame could not read ${target.file}:${target.line}.` }
  } else if (target.kind === 'file') {
    const dirty = (await gitOut($, ['status', '--porcelain', '--', file as string]))?.trim() !== ''
    if (dirty) found.push(...editedTurns(events, file as string).slice(0, 1))
    shas.push(...((await gitOut($, ['log', '-n', '5', '--format=%H', '--', file as string])) ?? '').split('\n').filter(Boolean))
  } else {
    const full = (await gitOut($, ['rev-parse', '--verify', `${target.sha}^{commit}`]))?.trim()
    if (!full) return { text: `${target.sha} is not a commit in this repository.` }
    shas.push(full)
  }
  for (const sha of shas) {
    const files = ((await gitOut($, ['diff-tree', '--no-commit-id', '--name-only', '-r', '--root', '--relative', sha])) ?? '').split('\n').filter(Boolean)
    const stamp = Number((await gitOut($, ['show', '-s', '--format=%ct', sha]))?.trim()) * 1000
    const at = locate(events, sha, files, Number.isFinite(stamp) ? stamp : undefined)
    if (at) found.push(at)
  }
  const seen = new Set<string>()
  const reports = found.filter(one => !seen.has(`${one.session}:${one.turn}`) && seen.add(`${one.session}:${one.turn}`)).map(one => turnReport(events, one, file))

  const body = reports.join('\n\n────────\n\n')

  return { text: reports.length === 0 ? `No ledger entry explains ${arg.trim()}: its commits were made before the ledger was turned on, outside a recorded session, or on another machine.` : framed(events, found.map(one => one.session), body) }
}

async function setLive($: $, change: (live: Live) => Live): Promise<void> {
  await update($, liveAtom, change)
}

// Reads each Live pin now, so the prompt carries the file as it is at send time.
async function injection($: $, wb: Workbench): Promise<Injection> {
  const contents: PinContent[] = []

  for (const pin of wb.context.pins) {
    if (pin.kind === 'note' || (pin.mode === 'snapshot' && pin.snapshot)) {
      contents.push({ pin })
      continue
    }
    try {
      contents.push({ pin, text: await $.fs.read(await rooted($, pin.path)) })
    } catch (error) {
      contents.push({ pin, error: error instanceof Error ? error.message : String(error) })
    }
  }

  return injectionOf(wb.task, contents)
}

type ContextNumbers = { contextPercent?: number; contextTokens?: number; contextWindow?: number }

// One look at the working tree: git's changed paths with each one's size and modification time, so a further edit to a file that was
// already modified or untracked (a binary too) shows. undefined outside a repository or when git fails.
type TreeState = { status: string; paths: string[]; stats: Map<string, string> }
const STAT_SCRIPT = "const fs=require('fs');for(const p of fs.readFileSync(0,'utf8').split('\\n')){if(!p)continue;let r;try{const s=fs.statSync(p);r=s.size+':'+Math.round(s.mtimeMs)}catch(e){r='gone'}console.log(p+'\\t'+r)}"
let treeRoot: string | undefined

// The mod's own files change whenever it works (the live feed on every event, the audit log on every pass): they are not the task's work.
async function ownPathTest($: $): Promise<(path: string) => boolean> {
  const auditPath = (await read($, liveAtom)).policy?.audit?.path
  const own = [LIVE_FILE, PID_FILE, '.claude/smartworkbench-live', HANDOFF_PATH, SHARE_PATH, AUDIT_PATH, ...(auditPath ? [auditPath] : [])].flatMap(one => [one, `${one}.1`])

  return (path: string) => own.some(one => path === one || path.endsWith(`/${one}`))
}

async function treeState($: $, extra: readonly string[] = []): Promise<TreeState | undefined> {
  // --no-optional-locks: this read-only look must not take index.lock from a Codex job or another session.
  const status = await $.process.run(['git', '--no-optional-locks', 'status', '--porcelain=v1', '-z', '-uall'], { cwd: await $.session.root() }).catch(() => undefined)
  if (status?.exitCode !== 0) return undefined
  if (treeRoot === undefined) {
    const top = await $.process.run(['git', 'rev-parse', '--show-toplevel'], { cwd: await $.session.root() }).catch(() => undefined)
    treeRoot = top?.exitCode === 0 ? top.stdout.trim() : ''
  }
  const isOwn = await ownPathTest($)
  const paths = codex.porcelainPaths(status.stdout).filter(path => !path.includes('\n') && !isOwn(path))
  // `extra`: paths git no longer lists (committed, reverted) that are looked at all the same, so a commit that leaves a file as it was is no change.
  const looked = [...paths, ...extra.filter(path => !paths.includes(path))]
  const stats = new Map(looked.map(path => [path, ''] as const))
  if (looked.length > 0) {
    const ran = await $.process.run(['node', '-e', STAT_SCRIPT], { stdin: looked.join('\n'), ...(treeRoot ? { cwd: treeRoot } : {}) }).catch(() => undefined)
    if (ran?.exitCode === 0) {
      for (const line of ran.stdout.split('\n')) {
        const at = line.lastIndexOf('\t')
        if (at > 0 && stats.has(line.slice(0, at))) stats.set(line.slice(0, at), line.slice(at + 1))
      }
    }
  }

  // The fingerprint reads the filtered paths, not git's raw text, which still names the mod's files.
  return { status: paths.join('\0'), paths, stats }
}

// What the staleness check remembers of the tree after the last command that could change it: a check that passed before a later change is no longer fresh.
let treeBase: TreeSnap | undefined
let treeOff = false
// Git's way from the top of the repository to the session's folder ("pkg/a/", empty at the top), asked once.
let treePrefix: string | undefined
// Looks in a row that were slow or found no repository; a single one proves nothing (a cold cache, a busy machine).
let treeSlow = 0
let treeFailed = 0
let treeChain: Promise<unknown> = Promise.resolve()
// Looks that take longer than this twice in a row, or a tree with more changed paths, are not worth taking after every command: the check is left off for the session.
// So is a folder that is not a repository, after three looks: git said so each time.
const TREE_SLOW_MS = 1500
const TREE_MAX_PATHS = 5000
const TREE_MAX_FAILED = 3

// The files a command changed since the last look, from the session's folder; the first look only remembers the tree. Looks run one at a time.
function refreshTree($: $): Promise<string[]> {
  const run = treeChain.then(() => refreshTreeNow($)).catch(() => [] as string[])
  treeChain = run

  return run
}

async function refreshTreeNow($: $): Promise<string[]> {
  if (treeOff) return []

  const root = await $.session.root()
  const startedAt = await $.clock.now()
  const before = treeBase
  const state = await treeState($, before ? [...before.stats.keys()] : [])
  if (!state) {
    treeBase = undefined
    if (++treeFailed >= TREE_MAX_FAILED) treeOff = true
    return []
  }
  treeFailed = 0
  const headRun = await $.process.run(['git', '--no-optional-locks', 'rev-parse', 'HEAD'], { cwd: root }).catch(() => undefined)
  const head = headRun?.exitCode === 0 ? headRun.stdout.trim() : ''
  treeSlow = (await $.clock.now()) - startedAt > TREE_SLOW_MS ? treeSlow + 1 : 0
  if (treeSlow >= 2 || state.paths.length > TREE_MAX_PATHS) {
    treeOff = true
    treeBase = undefined
    await audit($, 'evidence.tree-off', { paths: state.paths.length, slow: treeSlow >= 2 }).catch(() => undefined)
    return []
  }

  // The base keeps only what git lists now: a path that left the list was looked at once more above and is not kept.
  const after: TreeSnap = { head, stats: new Map(state.paths.map(path => [path, state.stats.get(path) ?? ''] as const)) }
  treeBase = after
  if (!before) return []

  let headChanged: string[] = []
  if (before.head !== '' && head !== '' && before.head !== head) {
    const diff = await $.process.run(['git', '--no-optional-locks', 'diff', '--name-only', '-z', before.head, head], { cwd: root }).catch(() => undefined)
    const isOwn = await ownPathTest($)
    headChanged = diff?.exitCode === 0 ? diff.stdout.split('\0').filter(path => path !== '' && !isOwn(path)) : []
  }
  const touched = touchedPaths({ head: before.head, stats: before.stats }, { head, stats: state.stats }, headChanged)
  if (touched.length === 0) return []
  if (treePrefix === undefined) {
    const run = await $.process.run(['git', 'rev-parse', '--show-prefix'], { cwd: root }).catch(() => undefined)
    treePrefix = run?.exitCode === 0 ? run.stdout.trim() : ''
  }

  return toRootRelative(touched, treePrefix)
}

// A fingerprint of the working tree for the loop's "did anything change" check.
async function workTreeHash($: $): Promise<string | undefined> {
  const state = await treeState($)

  return state && loop.treeHash(`${state.status}\0${[...state.stats].map(([path, stat]) => `${path}\t${stat}`).join('\n')}`)
}

async function refreshUsage($: $): Promise<ContextNumbers> {
  const { context, rateLimits } = await $.session.usage()
  const numbers: ContextNumbers = { contextPercent: context.percent, contextTokens: context.tokens, contextWindow: context.window }
  // The windows go to the state line only (not into the returned numbers, which the turn line, and so the ledger, carries).
  // An answer without the list keeps what a measure put there.
  const limits = Array.isArray(rateLimits) ? rateWindowsOf(rateLimits) : undefined
  await setLive($, live => ({ ...live, ...numbers, ...(limits ? { rateLimits: limits } : {}) }))

  return numbers
}

// What one turn cost, for the live feed: only numbers the engine reported.
function usageOf(usage: unknown): Record<string, unknown> {
  const u = (usage ?? {}) as Record<string, unknown>
  const n = (key: string) => (typeof u[key] === 'number' ? (u[key] as number) : 0)
  const input = n('input_tokens') + n('cache_read_input_tokens') + n('cache_creation_input_tokens')

  return {
    ...(input > 0 ? { tokensIn: input } : {}),
    ...(n('output_tokens') > 0 ? { tokensOut: n('output_tokens') } : {}),
    ...(typeof u.model === 'string' ? { model: u.model } : {}),
  }
}

async function openPane($: $, tab?: Tab): Promise<boolean> {
  if (tab) {
    await setLive($, live => ({ ...live, activeTab: tab }))
  }

  return (await $.ui.open({ id: PANE, title: 'SmartWorkbench' })).isPlaced
}

async function stamp($: $, id: string, status: 'verified' | 'waived' | 'auto', note: string): Promise<void> {
  const at = await $.clock.now()
  const wb = await mutate($, current => model.markCondition(current, id, status, note, at))
  const condition = wb.task.doneConditions.find(one => one.id === id)
  await audit($, status === 'auto' ? 'condition.unmark' : `condition.${status}`, { condition: id, text: condition?.text ?? '', note })
}

// Panel fields are controlled: what is typed lives in session state, so a submit always
// clears the field and the keyboard stays on it for the next entry.
async function setDraft($: $, key: string, value: string | undefined): Promise<void> {
  await setLive($, live => {
    const { [key]: _old, ...rest } = live.drafts ?? {}
    return { ...live, drafts: value === undefined ? rest : { ...rest, [key]: value } }
  })
}

// A typed or clicked file pin. An absolute path inside the project is pinned as its relative form; a refusal says why
// (it used to vanish without a word), and a typed one that cannot be pinned keeps its text so it can be fixed.
async function pinFileFor($: $, spec: string): Promise<'pinned' | 'refused' | 'duplicate' | 'empty'> {
  const { path, lines } = parsePinSpec(spec)
  if (path === '') return 'empty'
  const inside = model.relativeToRoot(path, await $.session.root())
  const wanted = inside === undefined ? spec : `${inside}${lines ? `:${lines.from}-${lines.to}` : ''}`
  const refusal = model.pinRefusal(await read($, wbAtom), wanted)
  if (refusal) {
    $.ui.toast(`SmartWorkbench: ${refusal.message}`)

    return refusal.problem === 'duplicate' ? 'duplicate' : 'refused'
  }
  await mutate($, wb => model.pinFile(wb, wanted))

  return 'pinned'
}

async function pinTyped($: $, value: string): Promise<void> {
  const done = await pinFileFor($, value)
  await setDraft($, 'pin-file', done === 'refused' ? value : undefined)
  await $.ui.focus({ requestId: PANE, key: 'pin-file' }).catch(() => undefined)
}

async function submitDraft($: $, key: string, action: () => Promise<unknown>): Promise<void> {
  await action()
  await setDraft($, key, undefined)
  await $.ui.focus({ requestId: PANE, key }).catch(() => undefined)
}

async function allowForSession($: $, key: string, label: string): Promise<void> {
  const at = await $.clock.now()
  await setLive($, live => ({
    ...live,
    sessionAllows: [...(live.sessionAllows ?? []).filter(one => one.key !== key), { key, label, at }],
  }))
}

async function revokeSessionAllow($: $, key: string): Promise<void> {
  const live = await read($, liveAtom)
  const gone = (live.sessionAllows ?? []).find(one => one.key === key)
  await setLive($, current => ({ ...current, sessionAllows: (current.sessionAllows ?? []).filter(one => one.key !== key) }))
  if (gone) await audit($, 'guard.session-revoke', { scope: gone.label })
}

const CHANGES: readonly ProposalChange[] = ['set_goal', 'add_constraint', 'remove_constraint', 'add_done_condition', 'remove_done_condition', 'add_non_goal']
const CHECK_KINDS: readonly EvidenceKind[] = ['test', 'build', 'typecheck', 'lint']

// Claude's side of a contract change: recorded as an open proposal for the person.
// The tool's result is a string: the engine checks plugin tool results against a text output.
// The import graph the last import_graph call built, kept with the engine's cache so the next build reads only what changed.
// Two calls without a tool_use_id that end in the same millisecond must not share an id (the live page pairs a background start by it).
let callSeq = 0
// Background agents that were opened on the live page: the end of their own turn closes them even if their notice never comes.
const bgAgents = new Set<string>()
let graphMemo: { root: string; at: number; data: GraphData; cacheJson: string } | undefined
let graphRunning: { root: string; startedAt: number; promise: Promise<GraphData | undefined> } | undefined

async function graphFor($: $, root: string, lastEditAt: number): Promise<GraphData | undefined> {
  const now = await $.clock.now()
  if (graphMemo && graphMemo.root === root && now - graphMemo.at < 5000 && lastEditAt <= graphMemo.at) return graphMemo.data
  // Calls made together share one build, if it is for this project and started after the last edit; any other waits for it and builds again.
  if (graphRunning && graphRunning.root === root && lastEditAt <= graphRunning.startedAt) return graphRunning.promise
  // Waiters on another build start again from the top when it ends: one of them builds, the rest join it.
  if (graphRunning) {
    await graphRunning.promise.catch(() => undefined)
    return graphFor($, root, lastEditAt)
  }
  const previous = graphMemo?.root === root ? graphMemo.cacheJson : ''
  const promise = (async () => {
    const build = (args: string[], stdin: string) => $.process.run(['node', `${$.plugin.root}/tools/graph-build.mjs`, root, ...args], { stdin, timeoutMs: 10000 }).catch(() => undefined)
    let ran = await build([], previous)
    // The cache rides along in the output; a caller's output limit that is smaller than the engine's tolerance would cut it, so ask again without it.
    if (ran && ran.exitCode === 0 && ran.isStdoutTruncated) ran = await build(['nocache'], '')
    if (!ran || ran.exitCode !== 0 || ran.isStdoutTruncated) return undefined
    try {
      const out = JSON.parse(ran.stdout) as { graph?: unknown; cache?: unknown }
      const data = graphDataOf(out.graph)
      if (data) graphMemo = { root, at: now, data, cacheJson: out.cache ? JSON.stringify(out.cache) : '' }

      return data ?? undefined
    } catch {
      return undefined
    }
  })()
  const mine = { root, startedAt: now, promise }
  graphRunning = mine
  void promise.finally(() => {
    if (graphRunning === mine) graphRunning = undefined
  })

  return promise
}

// The import_graph tool: read-only, answers from the graph of the project's JS/TS files and what this session knows about each file.
async function importGraph($: $, input: Record<string, unknown>): Promise<{ result: string }> {
  try {
    return await importGraphAnswer($, input)
  } catch {
    return { result: 'import_graph: the graph is not available right now' }
  }
}

async function importGraphAnswer($: $, input: Record<string, unknown>): Promise<{ result: string }> {
  const root = await $.session.root()
  const asked = queryPath(input.file, root)
  if (!asked.ok) return { result: `import_graph: ${asked.reason}` }
  const wb = await read($, wbAtom)
  const lastEditAt = Math.max(0, ...Object.values(wb.changed.edits ?? {}))
  const data = await graphFor($, root, lastEditAt)
  if (!data) return { result: 'import_graph: the graph is not available right now' }
  const direction = input.direction === 'imports' || input.direction === 'importers' ? input.direction : 'both'

  return { result: graphAnswer(data, asked.rel, input.depth === 2 ? 2 : 1, direction, wb, root) }
}

type Unmet = { id: string; text: string; rec: string; expected: string; got: string; by: string }

// The conditions an expectation brought down (the plain rules would not have failed them), with the run that decided it.
function unmetExpectations(wb: Workbench): Unmet[] {
  const lastEdit = lastCheckedEdit(wb.changed)
  const out: Unmet[] = []
  for (const one of wb.task.doneConditions) {
    if (!one.expect || !one.link) continue
    const judged = judgeOf(one, wb.evidence, lastEdit)
    const latest = latestOf(wb.evidence, one.link)
    if (judged.status !== 'failed' || judged.expected === undefined || !latest) continue
    if (statusOf({ ...one, expect: undefined }, wb.evidence, lastEdit) === 'failed') continue
    out.push({ id: one.id, text: one.text, rec: latest.id, expected: judged.expected, got: judged.got ?? '', by: one.expect.setBy })
  }

  return out
}

function expectHoldReason(unmet: readonly Unmet[]): string {
  const lines = unmet.map(one => `done condition ${one.id} "${model.cut(redact(one.text), 80)}" expected ${one.expected}, got ${one.got || 'less'} (set by ${one.by})`)

  return `SmartWorkbench: ${lines.join('; ')}. Fix it and re-run the check, or say why the expectation is wrong (propose_contract_change); then finish.`
}

// Claude sets what a done condition expects of its check. Only stricter: see judgeOf. The person can clear it in the panel.
async function setConditionExpectation($: $, input: Record<string, unknown>): Promise<{ result: string }> {
  const checked = checkExpectInput(input)
  if (!checked.ok) return { result: `rejected: ${checked.reason}.` }
  const id = typeof input.id === 'string' ? input.id.trim() : ''
  const wb = await read($, wbAtom)
  const target = wb.task.doneConditions.find(one => one.id === id)
  const allowed = canSet(wb.task.locked, target, checked.value, target?.link ? latestOf(wb.evidence, target.link) : undefined)
  if (!allowed.ok) return { result: `rejected: ${allowed.reason}.` }
  const expect = expectOf(checked.value, await $.clock.now())
  // Checked again on the state the write sees: the person may have locked the contract or changed the condition meanwhile.
  let refused = ''
  await mutate($, current => {
    const now = current.task.doneConditions.find(one => one.id === id)
    const again = canSet(current.task.locked, now, checked.value, now?.link ? latestOf(current.evidence, now.link) : undefined)
    if (!again.ok) {
      refused = again.reason
      return current
    }

    return model.setExpectation(current, id, expect)
  })
  if (refused) return { result: `rejected: ${refused}.` }
  await audit($, 'contract.expect-set', { id, by: 'claude', expected: expectText(expect), reason: expect.reason })
  $.ui.toast(`SmartWorkbench: Claude set what ${id} expects (${expectText(expect)}) · /swb to review`)
  await emitState($)

  return { result: `recorded on ${id}: ${expectText(expect)}. It only makes the verdict stricter; the person can clear it. Finishing is held once when the numbers fall short.` }
}

// The check kinds the project has right now: the root read again, plus CI when GitHub Actions workflows exist.
async function projectKinds($: $): Promise<{ kinds: EvidenceKind[]; checks: ProjectCheck[]; hasCi: boolean }> {
  await refreshChecks($)
  const checks = (await read($, liveAtom)).checks ?? []
  const root = await $.session.root().catch(() => '')
  const hasCi = root !== '' && (await $.fs.exists(`${root}/.github/workflows`).catch(() => false))

  return { kinds: [...new Set([...checks.map(one => one.kind), ...(hasCi ? ['ci' as const] : [])])], checks, hasCi }
}

// Claude sets the goal and conditions of a task nobody has put conditions on. Checked against the project as it is now; the contract stays
// unlocked, so the person can edit, undo (/swb suggest undo) or lock it.
async function setDoneConditions($: $, input: Record<string, unknown>, agentId?: string): Promise<{ result: string }> {
  if (agentId !== undefined) return { result: 'rejected: only the main session sets done conditions.' }
  const { kinds, checks } = await projectKinds($)
  const checked = suggest.checkAutoInput(input, kinds, checks)
  if (!checked.ok) return { result: `rejected: ${checked.reason}.` }
  const before = await read($, wbAtom)
  const allowed = suggest.canAutoSet(before.task)
  if (!allowed.ok) return { result: `rejected: ${allowed.reason}.` }
  const hadGoal = before.task.goal.trim() !== ''
  // Checked again on the state the write sees: the person may have locked the contract or typed a condition meanwhile.
  let refused = ''
  // What the write itself made (the contract had no condition): a condition the person adds right after is not Claude's.
  let made: DoneCondition[] = []
  let taskId = ''
  await mutate($, current => {
    const again = suggest.canAutoSet(current.task)
    if (!again.ok) {
      refused = again.reason
      return current
    }
    const next = model.setAutoConditions(current, checked.value)
    made = next.task.doneConditions
    taskId = next.task.id

    return next
  })
  if (refused) return { result: `rejected: ${refused}.` }
  const wb = await read($, wbAtom)
  const goalSet = !hadGoal && wb.task.goal === checked.value.goal
  await setLive($, live => ({ ...live, autoSet: { task: taskId, ids: made.map(one => one.id), texts: made.map(one => one.text), ...(goalSet ? { goal: checked.value.goal } : {}) } }))
  await audit($, 'contract.auto-set', { by: 'claude', ids: made.map(one => one.id), links: made.map(one => one.link ?? 'none'), goalSet })
  if (ledger) {
    await record($, 'contract', { goal: wb.task.goal, done: made.map(one => one.text).join(' | ') })
    ledger.goal = wb.task.goal
  }
  $.ui.toast(`SmartWorkbench: Claude set ${made.length} done condition${made.length === 1 ? '' : 's'} for this task · /swb to review or undo`)
  await emitState($)
  const lines = made.map(one => {
    const command = one.link ? checks.find(check => check.kind === one.link)?.command : undefined

    return `${one.id} "${model.cut(redact(one.text), 80)}" (${one.link ? `${one.link}${command ? `: ${command}` : ''}` : 'by hand'})`
  })

  return { result: `set ${lines.join(', ')}. ${hadGoal ? 'The existing goal was kept. ' : ''}Run each linked check after your last edit so its condition is verified; the person marks the by-hand ones with Verify. The contract stays unlocked: the person can edit, undo or lock it.` }
}

async function propose($: $, input: Record<string, unknown>): Promise<{ result: string }> {
  const change = CHANGES.find(one => one === input.change)
  const text = typeof input.text === 'string' ? input.text.trim() : ''
  const target = typeof input.target_id === 'string' ? input.target_id.trim() : ''
  const reason = typeof input.reason === 'string' ? input.reason.trim() : ''
  const needsTarget = change === 'remove_constraint' || change === 'remove_done_condition'

  if (!change || reason === '' || (needsTarget ? target === '' : text === '')) {
    return { result: `rejected: give change (${CHANGES.join(', ')}), reason, and text (or target_id for a removal).` }
  }

  const proposal: Proposal = {
    id: model.newId('pr'),
    change,
    ...(text ? { text } : {}),
    ...(target ? { target } : {}),
    reason,
    at: await $.clock.now(),
    status: 'open',
  }
  await mutate($, wb => model.addProposal(wb, proposal))
  await audit($, 'contract.propose', { change, text, target, reason })
  $.ui.toast(`SmartWorkbench: Claude proposes a contract change (${change.replace(/_/g, ' ')}) · /swb to review`)

  return { result: `recorded as ${proposal.id}: the user will approve or reject it. Keep working within the current contract until they decide.` }
}

// `canApply` is asked of the state the decision is written to (the one a mutate has just read, which may hold another session's lock); false leaves it alone. Returns whether it was applied.
async function settleProposal($: $, id: string, approve: boolean, by?: string, canApply?: (wb: Workbench) => boolean): Promise<boolean> {
  const before = (await read($, wbAtom)).proposals?.find(one => one.id === id)
  // Decided inside the update, so a decision made meanwhile (the panel, the app) is not audited twice.
  let isDecided = false
  let isRefused = false
  await mutate($, wb => {
    if (canApply && !canApply(wb)) {
      isRefused = true
      return wb
    }
    isDecided = (wb.proposals ?? []).some(one => one.id === id && one.status === 'open')
    return model.decideProposal(wb, id, approve)
  })
  if (isRefused) return false
  if (!isDecided) return false
  if (before) {
    await audit($, approve ? 'contract.proposal-approved' : 'contract.proposal-rejected', { change: before.change, text: before.text ?? before.target ?? '', ...(by ? { by } : {}) })
  }

  return true
}

// Quick actions on a failed tool row: hand it back to Claude, or count it as a check by hand.
async function explainCall($: $, tool: string, summary: string): Promise<void> {
  await $.prompt.submit({ text: `Explain why this ${tool} call failed and what to do about it:\n${summary}` })
}

async function retryCall($: $, tool: string, summary: string): Promise<void> {
  await $.prompt.submit({ text: `Retry this ${tool} call as it was, then report the result:\n${summary}` })
}

async function countAsCheck($: $, id: string, command: string, isOk: boolean): Promise<void> {
  const kind = await $.ui
    .ask(`Count "${model.cut(command, 60)}" as which check?`, { header: 'Evidence', options: [...CHECK_KINDS] })
    .catch(() => undefined)
  const chosen = CHECK_KINDS.find(one => one === kind)
  if (!chosen) return
  const record: EvidenceRecord = { id, kind: chosen, command: command.slice(0, 200), ok: isOk, at: await $.clock.now() }
  await mutate($, wb => model.upsertEvidence(wb, [record]))
  await audit($, 'evidence.manual', { kind: chosen, command: record.command, ok: isOk })
}

async function clearTurnResult($: $): Promise<void> {
  await setLive($, ({ turnResult: _done, ...rest }) => rest)
}

async function waiveFromBand($: $): Promise<void> {
  const wb = await read($, wbAtom)
  const lastEdit = lastCheckedEdit(wb.changed)
  const unmet = wb.task.doneConditions.filter(one => {
    const status = statusOf(one, wb.evidence, lastEdit)
    return status !== 'verified' && status !== 'waived'
  })
  const [only] = unmet
  if (unmet.length === 1 && only) {
    await waive($, only.id, only.text)
    return
  }
  if (unmet.length === 0 || unmet.length > 4) {
    await openPane($, 'evidence')
    return
  }
  const picked = await $.ui
    .ask('Waive which condition?', { header: 'Waive', options: unmet.map(one => model.cut(one.text, 60)) })
    .catch(() => undefined)
  const condition = unmet.find(one => model.cut(one.text, 60) === picked)
  if (condition) await waive($, condition.id, condition.text)
}

async function updateTrack($: $, change: (track: Track) => Track): Promise<Track> {
  let next = crew.EMPTY_TRACK
  await setLive($, live => {
    next = change(live.track ?? crew.EMPTY_TRACK)
    return { ...live, track: next }
  })

  return next
}

// An agent role's definition carries its model and effort; registering again replaces it.
// A model that refuses the effort setting is registered without it.
async function registerRole($: $, role: 'explorer' | 'advisor'): Promise<string | undefined> {
  const spec = crew.agentSpec(role, (await read($, wbAtom)).team)
  try {
    await $.agent.register(spec)
    return undefined
  } catch (error) {
    const { effort: _effort, ...withoutEffort } = spec
    const retried = await $.agent.register(withoutEffort).then(() => true, () => false)
    $.ui.log(`SmartWorkbench: ${spec.name} with effort ${spec.effort}: ${String(error)}`, { to: 'debug' })
    return retried ? `${spec.model} does not take an effort setting here; ${role} runs at its default effort.` : `could not register ${spec.name}: ${String(error)}`
  }
}

// The session's own effort can only be set by /effort, and a command cannot run another
// command, so from a command it is queued to run right after.
async function applyLeadEffort($: $, effort: string, isDeferred: boolean): Promise<void> {
  if (effort === 'default') return
  const run = async () => {
    await $.command.run({ command: 'effort', args: effort }).catch(error => $.ui.log(`SmartWorkbench: /effort ${effort}: ${String(error)}`, { to: 'debug' }))
  }
  if (isDeferred) {
    $.clock.after(0, run)
  } else {
    await run()
  }
}

async function applyLeadModel($: $, value: string): Promise<boolean> {
  const set = await $.config.set({ key: 'model', value }).catch((error: unknown) => ({ deny: String(error) }))
  return !('deny' in set && set.deny)
}

async function modelRow($: $): Promise<{ value: string; options: string[] } | undefined> {
  const rows = await $.config.list().catch(() => [])
  const row = rows.find(one => one.key === 'model') as { value?: unknown; options?: unknown } | undefined
  if (!row) return undefined

  return { value: String(row.value ?? ''), options: Array.isArray(row.options) ? row.options.map(String) : [] }
}

// Where the Codex plugin's companion script is, from Claude Code's own plugin list; null when it cannot be found.
// Only the list is read (and HOME asked for when the plugin root does not show the plugins folder): a missing or
// unreadable list just means Codex is unknown, and the feature stays off.
async function pluginsBase($: $): Promise<string | undefined> {
  const root = String($.plugin.root)
  const marker = root.indexOf('/plugins/')
  let base = marker >= 0 ? root.slice(0, marker + '/plugins/'.length) : undefined
  if (!base) {
    // A custom config folder (CLAUDE_CONFIG_DIR) holds the plugin list; without one it is ~/.claude.
    const config = await $.process.run(['printenv', 'CLAUDE_CONFIG_DIR']).catch(() => undefined)
    const dir = config?.exitCode === 0 ? config.stdout.trim().replace(/\/$/, '') : ''
    if (dir) base = `${dir}/plugins/`
    else {
      const home = await $.process.run(['printenv', 'HOME'])
      base = home.exitCode === 0 && home.stdout.trim() ? `${home.stdout.trim()}/.claude/plugins/` : undefined
    }
  }

  return base
}

async function detectCodex($: $): Promise<string | null> {
  try {
    const base = await pluginsBase($)
    if (!base) return null
    const path = codex.companionFrom(await $.fs.read(`${base}installed_plugins.json`))

    return path && (await $.fs.exists(path)) ? path : null
  } catch {
    return null
  }
}

// The vhdb plugin's own approval check: the file means "the person said yes in the /swb vhdb on dialog". Created only after that answer, removed right after the call.
const APPROVE_SCRIPT = "const fs=require('fs'),p=require('path'),f=process.argv[1];fs.mkdirSync(p.dirname(f),{recursive:true});fs.writeFileSync(f,'')"
const UNLINK_SCRIPT = "require('fs').rmSync(process.argv[1],{force:true})"

async function detectVhdb($: $): Promise<string | undefined> {
  try {
    const base = await pluginsBase($)
    if (!base) return undefined
    const path = vhdb.installPathFrom(await $.fs.read(`${base}installed_plugins.json`))

    return path && (await $.fs.exists(path)) ? path : undefined
  } catch {
    return undefined
  }
}

async function vhdbRun($: $, path: string, args: string[], timeoutMs = 5000): Promise<{ exitCode: number; stdout: string; stderr: string } | undefined> {
  return $.process.run(['node', path, ...args], { cwd: await $.session.root(), timeoutMs }).catch(() => undefined)
}

async function vhdbShow($: $, path: string): Promise<{ status: vhdb.VhdbStatus } | { problem: string }> {
  const ran = await vhdbRun($, path, ['remote', 'show', '--json'])
  if (!ran) return { problem: 'vhdb did not answer.' }
  if (ran.exitCode !== 0) return { problem: `vhdb status failed: ${vhdb.shown(ran.stderr) || `exit ${ran.exitCode}`}` }
  const status = vhdb.parseStatus(ran.stdout)

  return status ? { status } : { problem: 'vhdb printed an unreadable status.' }
}

// /swb vhdb [status|on|off]: the vhdb plugin uploads its records and the decision ledger to a team server. Turning it on needs the person's answer to a question that says what leaves.
async function vhdbCommand($: $, args: string): Promise<{ text: string }> {
  const op = (args.trim().split(/\s+/)[0] ?? '').toLowerCase() || 'status'
  if (op !== 'status' && op !== 'on' && op !== 'off') return { text: 'Usage: /swb vhdb [status|on|off]' }
  const path = await detectVhdb($)
  if (!path) return { text: 'The vhdb plugin is not installed (no vhdb@ entry in installed_plugins.json), so nothing is uploaded from here.' }
  const configure = `Configure it in a terminal: node ${path} remote set ...`

  if (op === 'off') {
    const ran = await vhdbRun($, path, ['remote', 'off'])
    if (!ran || ran.exitCode !== 0) return { text: `vhdb could not turn the upload off: ${vhdb.shown(ran?.stderr) || 'no answer'}. Run it in a terminal: node ${path} remote off` }
    await audit($, 'vhdb.off', {})

    return { text: 'vhdb upload off. Later sends stop; data already uploaded must be deleted by the server admin.' }
  }

  const first = await vhdbShow($, path)
  if ('problem' in first) return { text: first.problem }
  const s = first.status
  if (op === 'status') return { text: `${vhdb.statusLine(s)}${s.ready ? '' : ` ${configure}`}` }

  if (!s.ready) return { text: `vhdb is not ready: ${s.reason || 'no reason given'}. ${configure}` }
  if (s.upload && s.approved) return { text: `vhdb upload is already on. ${vhdb.statusLine(s)}` }
  const dirEnv = await $.process.run(['printenv', 'VHDB_DIR']).catch(() => undefined)
  const approval = s.approvalPath ?? vhdb.approvalPathOf(await gitCommonDir($), dirEnv?.exitCode === 0 ? dirEnv.stdout.trim() : '')
  if (!approval) return { text: 'Cannot tell where vhdb keeps its approval (not a git repository and VHDB_DIR is not set), so nothing was turned on.' }

  const answer = await $.ui.ask(vhdb.consentText(s), { header: 'vhdb upload', options: [vhdb.VHDB_FROM_NOW, vhdb.VHDB_WITH_PAST, vhdb.VHDB_CANCEL] }).catch(() => vhdb.VHDB_CANCEL)
  if (answer !== vhdb.VHDB_FROM_NOW && answer !== vhdb.VHDB_WITH_PAST) return { text: 'vhdb upload stays off.' }

  // The settings may have changed while the question was open: what the person read must be what is sent to.
  const second = await vhdbShow($, path)
  if ('problem' in second || !vhdb.sameTarget(s, second.status)) return { text: 'The vhdb settings changed while the question was open; nothing was turned on. Run /swb vhdb on again.' }

  const made = await $.process.run(['node', '-e', APPROVE_SCRIPT, '--', approval], { cwd: await $.session.root() }).catch(() => undefined)
  if (!made || made.exitCode !== 0) return { text: 'Could not write the approval file, so nothing was turned on.' }
  // Longer than a status call: vhdb may send the past history before it answers.
  const ran = await vhdbRun($, path, ['remote', 'on', '--from-ui', ...(answer === vhdb.VHDB_FROM_NOW ? ['--from-now'] : [])], 60000).finally(async () => {
    await $.process.run(['node', '-e', UNLINK_SCRIPT, '--', approval], { cwd: await $.session.root() }).catch(() => undefined)
  })
  const last = await vhdbShow($, path)
  const now = 'status' in last ? ` ${vhdb.statusLine(last.status)}` : ''

  // No answer in time, yet vhdb now reports the upload on: say what is true, not what the missing answer suggests.
  if (!ran && 'status' in last && last.status.upload && last.status.approved) {
    await audit($, 'vhdb.on', { fromNow: answer === vhdb.VHDB_FROM_NOW, url: s.url, project: s.project, ledger: s.ledger, timedOut: true })

    return { text: `vhdb did not answer in time, but it reports the upload on.${now} Turn it off with /swb vhdb off.` }
  }
  if (!ran || ran.exitCode !== 0) {
    await audit($, 'vhdb.on.refused', { exitCode: ran?.exitCode ?? null, text: vhdb.shown(ran?.stderr) })

    return { text: `vhdb did not turn the upload on: ${vhdb.shown(ran?.stderr) || 'no answer'}.${now}` }
  }
  await audit($, 'vhdb.on', { fromNow: answer === vhdb.VHDB_FROM_NOW, url: s.url, project: s.project, ledger: s.ledger })
  if ('status' in last && !last.status.upload) return { text: `vhdb accepted the command but still reports the upload off.${now}` }

  return { text: `vhdb upload on${answer === vhdb.VHDB_FROM_NOW ? ' from now' : ', history included'}.${now} Turn it off with /swb vhdb off; data already uploaded stays on the server until its admin deletes it.` }
}

async function codexCommand($: $, words: string[], from = ''): Promise<string> {
  const [first = '', second = ''] = words.map(one => one.toLowerCase())
  const live = await read($, liveAtom)
  const wb = await read($, wbAtom)
  const config = codex.codexOf(wb.team)
  const path = live.codexPath
  const state = `Codex ${config.enabled ? 'on' : 'off'}${config.enabled ? ` (cross-review ${config.review ? 'on' : 'off'}, rescue ${config.rescue ? 'on' : 'off'})` : ''}${wb.team?.enabled ? '' : '; it only acts while team mode is on'}.`

  if (first === 'check') {
    if (!path) return 'The Codex plugin was not found, so SmartWorkbench cannot use it. Install it first (/plugin install codex@openai-codex).'
    const ran = await $.process.run(['node', path, 'setup', '--json']).catch(() => undefined)
    if (!ran || ran.exitCode !== 0) return `Codex setup check failed to run: ${(ran?.stderr ?? '').trim().slice(0, 200) || 'no output'}`
    try {
      const report = JSON.parse(ran.stdout) as { ready?: boolean; auth?: { loggedIn?: boolean; detail?: string }; codex?: { detail?: string } }
      return `Codex ${report.ready ? 'reports ready' : 'is not ready'}: ${report.codex?.detail ?? 'no version'}; ${report.auth?.detail ?? (report.auth?.loggedIn ? 'logged in' : 'not logged in')}. ${state}`
    } catch {
      return `Codex setup check printed something unreadable. ${state}`
    }
  }

  if (first === 'on') {
    if (!path) return 'The Codex plugin was not found, so it stays off. Install it first (/plugin install codex@openai-codex).'
    const answer = await $.ui.ask(`${from}${codex.CODEX_CONSENT}`, { header: from ? 'Desktop app' : 'Codex', options: ['Turn on', 'Cancel'] }).catch(() => 'Cancel')
    if (answer !== 'Turn on') return 'Codex stays off.'
    await mutate($, current => ({ ...current, team: codex.setCodex(current.team, { enabled: true, review: true }) }))
    await audit($, 'team.codex', { on: true })

    return `Codex on: after code changes the lead runs one read-only Codex review per turn and gives it to the advisor. ${wb.team?.enabled ? '' : 'Team mode is off, so turn it on with /swb team on. '}Rescue is separate: /swb team codex rescue on.`
  }

  if (first === 'off') {
    await mutate($, current => ({ ...current, team: codex.setCodex(current.team, { enabled: false }) }))
    await audit($, 'team.codex', { on: false })

    return 'Codex off: Claude is no longer told to use it, and its commands ask again.'
  }

  if ((first === 'review' || first === 'rescue') && (second === 'on' || second === 'off')) {
    if (!config.enabled) return 'Turn Codex on first: /swb team codex on.'
    await mutate($, current => ({ ...current, team: codex.setCodex(current.team, { [first]: second === 'on' }) }))
    await audit($, 'team.codex', { [first]: second === 'on' })

    return `Codex ${first === 'review' ? 'cross-review' : 'rescue'} ${second}.`
  }

  return `${state} ${path ? 'Plugin found.' : 'Plugin not found.'}\n/swb team codex on|off|check · /swb team codex review|rescue on|off`
}

// Team on: the automatic reviews start, the lead's model and effort become the session's,
// and the previous model is kept to put back when team mode goes off.
async function setTeam($: $, enabled: boolean, isFromCommand = false): Promise<string> {
  const wb = await mutate($, current => ({ ...current, team: { ...current.team, enabled } }))
  await audit($, enabled ? 'team.on' : 'team.off')
  const row = await modelRow($)

  if (!enabled) {
    const previousKey = `team:previousModel:${await $.session.root()}`
    const previous = await $.store.get(previousKey)
    if (row && previous !== undefined && previous !== null) {
      await applyLeadModel($, String(previous))
      await $.store.delete(previousKey)
      return `Team mode off: no automatic Opus reviews; the model is back to ${String(previous) || 'the default'}.`
    }
    return 'Team mode off: no automatic Opus reviews; the explorer and advisor agents stay available.'
  }

  const lead = crew.roleOf(wb.team, 'lead')
  const previousKey = `team:previousModel:${await $.session.root()}`
  if (row && (await $.store.get(previousKey)) === undefined) {
    await $.store.set(previousKey, row.value)
  }
  const isSet = row ? await applyLeadModel($, lead.model) : false
  await applyLeadEffort($, lead.effort, isFromCommand)
  const explorer = crew.roleOf(wb.team, 'explorer')
  const advisor = crew.roleOf(wb.team, 'advisor')

  return [
    `Team mode on: lead ${lead.model} (${lead.effort}) builds, explorer ${explorer.model} (${explorer.effort}) explores, advisor ${advisor.model} (${advisor.effort}) reviews.`,
    isSet ? 'The session model is set (team off puts the previous model back).' : `Switch the session model with /model ${lead.model}.`,
    `The advisor designs before a big edit and before a plan is presented, and steps in after the same command fails ${crew.REPEAT_LIMIT} times in a row, and before finishing a turn that changed code. Change models and effort in the Team tab (/swb team).`,
  ].join('\n')
}

// From the Team tab or /swb team <role> ...: saved, then applied where it takes effect now.
async function changeRole($: $, role: TeamRoleName, change: { model?: string; effort?: string }, isFromCommand = false): Promise<string> {
  const wb = await mutate($, current => ({ ...current, team: crew.setRole(current.team, role, change) }))
  const now = crew.roleOf(wb.team, role)
  await audit($, 'team.role', { role, model: now.model, effort: now.effort })

  if (role !== 'lead') {
    const note = await registerRole($, role)
    return `${role}: ${now.model} (${now.effort}) from the next delegation${note ? `; ${note}` : '.'}`
  }
  if (!wb.team?.enabled) {
    return `lead: ${now.model} (${now.effort}), applied when team mode is turned on.`
  }
  const isSet = change.model ? await applyLeadModel($, now.model) : true
  if (change.effort) await applyLeadEffort($, now.effort, isFromCommand)
  const saved = change.effort && now.effort !== 'default' ? ` /effort ${now.effort} is kept as your default for this model.` : ''

  return `lead: ${now.model} (${now.effort})${isSet ? '' : `; the model setting refused it, use /model ${now.model}`}.${saved}`
}

// `to`: the state to leave (a command says lock or unlock), so a session that locked it meanwhile is not undone by a flip.
async function toggleLock($: $, to?: boolean): Promise<void> {
  const wb = await mutate($, current => (to !== undefined && current.task.locked === to ? current : model.toggleLock(current)))
  await audit($, wb.task.locked ? 'contract.lock' : 'contract.unlock', { goal: wb.task.goal })
}

// Only on request: asks the local gh CLI for the workflow runs of HEAD.
async function importCi($: $): Promise<string> {
  const head = await $.process.run(['git', 'rev-parse', 'HEAD'], { cwd: await $.session.root() }).catch(() => undefined)
  if (head?.exitCode !== 0) return 'Not a git repository with a commit; nothing to check.'
  const sha = head.stdout.trim()
  const fields = 'databaseId,workflowName,name,status,conclusion,headSha,url'
  let runs = await $.process.run(['gh', 'run', 'list', '--commit', sha, '--json', fields, '--limit', '30'], { cwd: await $.session.root() }).catch(() => undefined)
  if (runs?.exitCode !== 0) {
    runs = await $.process.run(['gh', 'run', 'list', '--json', fields, '--limit', '50'], { cwd: await $.session.root() }).catch(() => undefined)
  }
  if (runs === undefined || runs.exitCode !== 0) {
    return `Could not read CI runs with gh${runs?.stderr ? `: ${runs.stderr.trim().split('\n')[0]}` : ' (is it installed and signed in?)'}`
  }

  let parsed: GhRun[]
  try {
    parsed = JSON.parse(runs.stdout) as GhRun[]
  } catch {
    return 'gh returned something that is not JSON.'
  }
  const status = await $.process.run(['git', 'status', '--porcelain'], { cwd: await $.session.root() }).catch(() => undefined)
  const hasLocalChanges = (status?.stdout ?? '').split('\n').some(line => line.trim() !== '' && affectsChecks(line.slice(3).trim()))
  const records = ciEvidence(parsed, sha, hasLocalChanges, await $.clock.now())
  await mutate($, wb => model.addCiEvidence(wb, records))

  return ciSummary(records, hasLocalChanges)
}

async function linkIssue($: $, args: string): Promise<string> {
  const wb = await read($, wbAtom)
  if (wb.task.locked) return 'The contract is locked; unlock it to change the issue.'
  if (args.trim() === 'clear') {
    await mutate($, current => model.setIssue(current, undefined))
    return 'Issue unlinked.'
  }

  const parsed = parseIssueArg(args)
  if (!parsed) return 'Usage: /smartworkbench issue <#123 | GitHub URL | KEY-1 title>'
  if (!parsed.isGitHub) {
    await mutate($, current => model.setIssue(current, { ref: parsed.ref, ...(parsed.title ? { title: parsed.title } : {}) }))
    return `Linked ${parsed.ref}${parsed.title ? `: ${parsed.title}` : ''}.`
  }

  const found = await $.process.run(['gh', 'issue', 'view', parsed.ref, '--json', 'number,title,url,body'], { cwd: await $.session.root() }).catch(() => undefined)
  if (found?.exitCode !== 0) {
    await mutate($, current => model.setIssue(current, { ref: parsed.ref }))
    return `Linked ${parsed.ref} without details (gh could not read it${found?.stderr ? `: ${found.stderr.trim().split('\n')[0]}` : ''}).`
  }
  let issue: { number?: number; title?: string; url?: string; body?: string }
  try {
    issue = JSON.parse(found.stdout) as typeof issue
  } catch {
    return 'gh returned something that is not JSON.'
  }
  const ref = issueRef(issue, parsed.ref)
  const body = (issue.body ?? '').trim()
  await mutate($, current => {
    const linked = model.setIssue(current, ref)
    return body ? model.pinNote(linked, `Issue ${ref.ref}: ${body.slice(0, 2000)}${body.length > 2000 ? '…' : ''}`) : linked
  })

  return `Linked ${ref.ref}: ${ref.title ?? ''}${body ? ' (its description is pinned as a note)' : ''}.`
}

async function waive($: $, id: string, text: string): Promise<void> {
  const reason = await $.ui
    .ask(`Why skip verifying "${model.cut(text, 60)}"?`, { header: 'Waive', options: ['Not applicable', 'Verified elsewhere'] })
    .catch(() => undefined)

  if (reason !== undefined) {
    await stamp($, id, 'waived', reason)
  }
}

async function askToFinish($: $, wb: Workbench): Promise<void> {
  const unmet = wb.task.doneConditions
    .map(one => ({ one, status: statusOf(one, wb.evidence, lastCheckedEdit(wb.changed)) }))
    .filter(({ status }) => status !== 'verified' && status !== 'waived')
    .map(({ one, status }) => `- [${status}] ${one.id}: ${one.text}${one.link ? ` (needs a passing ${one.link} run)` : ''}`)

  await $.prompt.submit({
    text: `Finish the SmartWorkbench task. These done conditions are not met yet:\n${unmet.join('\n')}\nFix what is failing and run the checks that prove each one.`,
  })
}

// Freezes a file pin at its current text; too large a file stays Live.
async function snapshotPin($: $, pin: ContextPin): Promise<void> {
  if (pin.kind !== 'file') return
  const text = await $.fs.read(await rooted($, pin.path)).catch(() => undefined)

  if (text === undefined) {
    $.ui.toast(`SmartWorkbench: cannot read ${pin.path}`)
    return
  }
  // Only the pinned range is kept (and measured), so a range of a large file can be frozen.
  const kept = sliceLines(text, pin.lines)
  if (kept.length > MAX_SNAPSHOT) {
    $.ui.toast(`SmartWorkbench: ${pin.path}${pin.lines ? ' in that range' : ''} is over ${MAX_SNAPSHOT.toLocaleString('en-US')} characters; ${pin.lines ? 'pin a smaller line range' : 'pin a line range'} to snapshot it`)
    return
  }
  const snapshot = { text: kept, sha256: await sha256(kept), at: await $.clock.now(), ...(pin.lines ? { sliced: true as const } : {}) }
  await mutate($, wb => model.setPinMode(wb, pin.id, snapshot))
}

async function pinSize($: $, pin: ContextPin): Promise<number> {
  if (pin.kind === 'note' || pin.snapshot) {
    return pinText(pin, undefined)?.length ?? 0
  }
  if (pin.lines) {
    const text = await $.fs.read(await rooted($, pin.path)).catch(() => undefined)
    return text === undefined ? -1 : (pinText(pin, text)?.length ?? 0)
  }

  return $.fs.stat(await rooted($, pin.path)).then(stat => stat.size, () => -1)
}

async function saveSet($: $, name: string): Promise<void> {
  const clean = name.trim()
  const wb = await read($, wbAtom)
  if (clean === '' || wb.context.pins.length === 0) return
  await $.store.set(`set:${clean}`, wb.context.pins)
  $.ui.toast(`SmartWorkbench: saved context set "${clean}" (${wb.context.pins.length} pins)`)
}

async function loadSet($: $, name: string): Promise<void> {
  const pins = await $.store.get(`set:${name}`)
  if (Array.isArray(pins)) {
    await mutate($, wb => model.applySet(wb, pins as ContextPin[]))
  }
}

async function savedNames($: $, prefix: 'set:' | 'tpl:'): Promise<string[]> {
  return (await $.store.keys()).filter(key => key.startsWith(prefix)).map(key => key.slice(prefix.length))
}

// A file the person names is written only inside the project and never over a file that already exists (the default path is ours to rewrite).
async function writableTarget($: $, path: string, fallback: string): Promise<string | { refused: string }> {
  const target = path.trim() || fallback
  if (target === fallback) return target
  if (repoPath(target, await $.session.root()) === undefined) return { refused: `${target} is outside the project; give a path inside it.` }
  if (await $.fs.exists(await rooted($, target)).catch(() => false)) return { refused: `${target} already exists; give another name or delete it first.` }

  return target
}

async function exportHandoff($: $, path: string): Promise<{ written: string } | { refused: string }> {
  const target = await writableTarget($, path, HANDOFF_PATH)
  if (typeof target !== 'string') return target
  // The handoff is meant to be read by someone else, so a command with a token in it is masked.
  await $.fs.write(await rooted($, target), redact(handoffMarkdown(await read($, wbAtom), await $.clock.now(), (await read($, liveAtom)).policy?.profile)))

  return { written: target }
}

// The line a tool row gets under it, from the call's record and any evidence it produced.
async function badge($: $, call: ToolCallRecord): Promise<void> {
  const wb = await read($, wbAtom)
  const text = badgeOf(call, wb.evidence.find(one => one.id === call.id), wb)
  if (text === undefined) return
  await update($, badgesAtom, all => Object.fromEntries([...Object.entries(all), [call.id, text]].slice(-MAX_BADGES)))
}

// A task with anything in it (not only a goal) is lost by new, load and pickup, so those ask first.
function isTaskInUse(wb: Workbench): boolean {
  const task = wb.task

  return task.goal.trim() !== '' || task.constraints.length > 0 || task.nonGoals.length > 0 || task.doneConditions.length > 0 || wb.evidence.length > 0
}

// Re-reads the checked-in guard file; no file means the person's own profile and the built-in rules.
// onlyIfChanged (a background look): nothing happens when the file is as it was, and a file that does not parse (an editor may be in the
// middle of saving) leaves the rules in force as they were, since a broken file would read as no rules at all.
async function loadPolicy($: $, opts: { onlyIfChanged?: boolean } = {}): Promise<boolean> {
  const text = await $.fs.read(await rooted($, POLICY_PATH)).catch(() => undefined)
  const hash = text === undefined ? undefined : await sha256(text)
  if (opts.onlyIfChanged) {
    const known = (await read($, liveAtom)).policy
    if (hash === known?.hash) return false
    // A file that is gone or does not parse is not "no rules": the rules in force stay, and only the hash goes, so the app sees the file
    // as not editable and the next good read replaces them. Only a full load (session start, /swb policy reload) drops them.
    if (known && (text === undefined || parsePolicy(text).errors.some(one => one.startsWith('not valid JSON')))) {
      await setLive($, live => (live.policy ? { ...live, policy: { ...live.policy, hash: undefined } } : live))
      if (known.hash !== undefined) $.ui.toast(`SmartWorkbench: ${POLICY_PATH} is missing or not valid JSON; the rules stay as they were until it is fixed (/swb policy reload drops them)`)
      return false
    }
    if (text !== undefined && parsePolicy(text).errors.some(one => one.startsWith('not valid JSON'))) return false
  }
  const policy = text === undefined ? undefined : { ...parsePolicy(text), hash }
  await setLive($, ({ policy: _old, ...live }) => (policy ? { ...live, policy } : live))

  if (policy && policy.errors.length > 0) {
    $.ui.toast(`SmartWorkbench: ${POLICY_PATH}: ${policy.errors[0]}${policy.errors.length > 1 ? ` (+${policy.errors.length - 1} more)` : ''}`)
  }

  return true
}

// A checked-in guard file may only tighten the person's own setting: the stricter of the two applies.
function profileOf(wb: Workbench, live: Live): GuardProfile {
  return effectiveProfile(wb.execution.profile, live.policy?.profile)
}

function policyText(live: Live): string {
  const policy = live.policy
  if (!policy) {
    return `No project guard file. /smartworkbench policy init writes a starter ${POLICY_PATH}.`
  }
  const rules = policy.rules.map(
    (one, i) =>
      `  ${i + 1}. ${one.policy.toUpperCase()} ${[one.tool && `tool=${one.tool}`, one.command && `command=/${one.command}/`, one.path && `path=${one.path}`].filter(Boolean).join(' ')}${one.reason ? ` — ${one.reason}` : ''}`,
  )

  return [
    `${policy.source}: profile ${policy.profile ?? '(not set)'}, ${policy.rules.length} rules`,
    ...rules,
    ...policy.errors.map(one => `  ⚠ ${one}`),
    'Project rules can tighten the built-in guard, never loosen a block or a secrets check.',
  ].join('\n')
}

// The last thing the person asked in this session, else the branch name, as a goal to edit.
async function goalDraftFor($: $): Promise<string | undefined> {
  const messages = await $.session.messages().catch(() => [])
  const lastPrompt = [...messages].reverse().find(one => one.role === 'user' && one.text.trim() !== '' && one.toolUses.length === 0)?.text
  const branch = await $.process.run(['git', 'rev-parse', '--abbrev-ref', 'HEAD'], { cwd: await $.session.root() }).catch(() => undefined)

  return model.goalDraft(lastPrompt, branch?.exitCode === 0 ? branch.stdout : undefined)
}

// The checks the project root shows, read once at session start and by /swb new and /swb suggest: the Intent tab draws without any IO.
async function refreshChecks($: $): Promise<void> {
  try {
    const root = await $.session.root()
    const names = (await $.fs.list(root).catch(() => [])).map(one => one.name)
    if (await $.fs.exists(`${root}/.claude-plugin/plugin.json`).catch(() => false)) names.push('.claude-plugin/plugin.json')
    const texts: Partial<Record<string, string>> = {}
    for (const name of suggest.ROOT_READS) {
      if (names.includes(name)) texts[name] = String(await $.fs.read(`${root}/${name}`).catch(() => '')).slice(0, 200_000)
    }
    const checks = suggest.projectChecks({ names, texts })
    await setLive($, live => ({ ...live, checks }))
  } catch {
    // Suggestions are optional.
  }
}

// Adds what is offered, as the project root shows it now: a press on a list drawn earlier must not add a check that is gone.
async function addOffered($: $, keys?: readonly string[]): Promise<{ added: number; gone: number }> {
  await refreshChecks($)
  const wb = await read($, wbAtom)
  const now = suggestionsFor(wb, await read($, liveAtom))
  const chosen = keys === undefined ? now : now.filter(one => keys.includes(one.key))
  const gone = keys === undefined ? 0 : keys.filter(key => !now.some(one => one.key === key)).length
  await mutate($, current => model.addSuggestions(current, chosen))
  if (gone > 0) $.ui.toast(`SmartWorkbench: ${gone} suggestion${gone === 1 ? '' : 's'} no longer apply (the project root changed); not added`)

  return { added: chosen.length, gone }
}

// Takes back what set_done_conditions wrote for this task, while the contract is open: the conditions still there, and the goal when it wrote that too.
async function undoAutoSet($: $): Promise<string> {
  const wb = await read($, wbAtom)
  const set = (await read($, liveAtom)).autoSet
  if (!set || set.task !== wb.task.id || set.ids.length === 0) return 'Claude has set nothing for this task.'
  if (wb.task.locked) return 'The contract is locked; unlock it to undo.'
  // Decided on the state the write sees: another session may have saved a newer task or the person may have locked it meanwhile.
  let removed: string[] = []
  let goalGone = false
  let refused = ''
  await mutate($, current => {
    if (current.task.id !== set.task || current.task.locked) {
      refused = current.task.locked ? 'The contract is locked; unlock it to undo.' : 'Claude has set nothing for this task.'
      return current
    }
    removed = suggest.autoMade(current.task, set).map(one => one.id)
    const left = removed.reduce((now, id) => model.removeCondition(now, id), current)

    goalGone = set.goal !== undefined && left.task.goal === set.goal

    return goalGone ? model.setGoal(left, '') : left
  })
  if (refused) return refused
  // Kept with no ids: the reminder does not come back for this task.
  await setLive($, live => ({ ...live, autoSet: { task: set.task, ids: [], texts: [] } }))
  await audit($, 'contract.auto-undo', { ids: removed })

  return `Removed ${removed.length} done condition${removed.length === 1 ? '' : 's'} Claude set${goalGone ? ' and the goal' : ''}.`
}

// The done conditions on offer for the task as it stands.
function suggestionsFor(wb: Workbench, live: Live): ConditionSuggestion[] {
  return suggest.suggestConditions(wb.task, live.checks ?? [], live.suggestHidden)
}

// ---- commands

// The desktop app's heartbeat (tools/desktop-state.mjs), or undefined when it does not run. Never throws.
async function desktopState($: $): Promise<{ home: string; port: number; autoJoin: boolean; livePrompts: boolean; askNotify: 'desktop' | 'plugin' } | undefined> {
  try {
    const out = await $.process.run(['node', `${$.plugin.root}/tools/desktop-state.mjs`], { timeoutMs: 3000 })
    if (out.exitCode !== 0 || !out.stdout.trim()) return undefined
    const raw = JSON.parse(out.stdout) as { home?: unknown; port?: unknown; autoJoin?: unknown; livePrompts?: unknown; askNotify?: unknown }
    const port = Number(raw.port)
    if (!Number.isInteger(port) || port < 1024 || port > 65535) return undefined

    return { home: typeof raw.home === 'string' ? raw.home : '', port, autoJoin: raw.autoJoin === true, livePrompts: raw.livePrompts !== false, askNotify: raw.askNotify === 'desktop' ? 'desktop' : 'plugin' }
  } catch {
    return undefined
  }
}

// The desktop app's read-only picture of this session, written at most every few seconds and only while the app runs.
let snapshotPending = false
// A change that arrived while a snapshot was being written: one more is written when that one is done.
let snapshotDirty = false
let snapshotGen = 0
let snapshotLast = ''
let deskCache: { at: number; state: Awaited<ReturnType<typeof desktopState>> } | undefined
const SNAPSHOT_DELAY_MS = 2000
const DESK_CACHE_MS = 10000
// While no app runs the check is repeated rarely: it costs a process.
const DESK_ABSENT_CACHE_MS = 30000

async function deskFresh($: $): ReturnType<typeof desktopState> {
  const at = await $.clock.now()
  if (deskCache && at - deskCache.at < (deskCache.state ? DESK_CACHE_MS : DESK_ABSENT_CACHE_MS)) return deskCache.state
  const state = await desktopState($)
  deskCache = { at, state }

  return state
}

// ---- questions that the app or the live page may answer too
// A guard question is asked in the session; while it waits, the app (and the live page, through the app's hub) may answer it once, as Allow once or Block.
// The answer arrives as a signed command, but a file can be written by anything that runs as the person, the model's Bash included. So a remote answer
// is taken only if nothing could have written one: no Bash or MCP call ran since the question opened, none was started in the background lately,
// and the question is not one of the always-asked kinds. The question in the session has no such limit.
type PendingAsk = { id: string; callId: string; tool: string; category: string; reason: string; summary: string; openedAt: number; remoteUntil: number; runsAtOpen: number; busyAtOpen: boolean; settle: (answer: { allow: boolean; by: 'app' | 'web' }) => void }
const pendingAsks = new Map<string, PendingAsk>()
const settledAsks: string[] = []
const REMOTE_ASK_MS = 120_000
const BACKGROUND_WINDOW_MS = 60 * 60 * 1000
let runCount = 0
// Calls of this session that are running now; a question opened while one runs cannot be answered from outside.
let inFlight = 0
let lastBackgroundAt = 0

// A command is taken to be able to leave a process behind unless it is a plain, short inspection: no shell operators or substitutions, and a command known
// to finish and do nothing else. Anything else (a script, an interpreter, a build tool, a trailing &) may write an answer later.
const SHORT_SAFE = /^\s*(?:ls|pwd|cat|head|tail|wc|stat|file|which|date|whoami|echo|printf|git\s+(?:status|rev-parse|ls-files))(?=\s|$)(?!.*\s--?(?:exec|pre|upload-pack|receive-pack|ext-diff|output)\b)[^;&|`$()<>\n]*$/
const mayDetach = (command: string): boolean => !SHORT_SAFE.test(command)

// Why a question cannot be answered from outside, or undefined when it can.
function remoteRefusal(ask: PendingAsk, wb: Workbench, now: number): string | undefined {
  if (wb.execution.isPaused) return 'paused'
  if (ALWAYS_ASK.has(ask.category)) return 'terminal only'
  if (ask.busyAtOpen) return 'a command was running'
  if (runCount !== ask.runsAtOpen) return 'a command ran meanwhile'
  if (lastBackgroundAt !== 0 && now - lastBackgroundAt < BACKGROUND_WINDOW_MS) return 'a background command was started'

  return undefined
}

async function asksView($: $): Promise<AskView[]> {
  const now = await $.clock.now()
  const wb = await read($, wbAtom)

  return [...pendingAsks.values()].map(one => ({ id: one.id, tool: one.tool, reason: one.reason, summary: one.summary, remoteUntil: one.remoteUntil, remote: now > one.remoteUntil ? 'expired' : (remoteRefusal(one, wb, now) ?? true) }))
}

async function answerAsk($: $, one: { id: string; allow: boolean; by: 'app' | 'web' }): Promise<{ status: 'applied' | 'rejected'; reason?: string }> {
  const ask = pendingAsks.get(one.id)
  if (!ask) return { status: 'rejected', reason: settledAsks.includes(one.id) ? 'settled' : 'no such ask' }
  const now = await $.clock.now()
  if (now > ask.remoteUntil) return { status: 'rejected', reason: 'expired' }
  const why = remoteRefusal(ask, await read($, wbAtom), now)
  if (why) {
    await emit($, 'ask.remote', { id: ask.id, refused: why })
    return { status: 'rejected', reason: why }
  }
  // The checks above waited; the session, the app or the page may have answered meanwhile.
  if (pendingAsks.get(one.id) !== ask) return { status: 'rejected', reason: 'settled' }
  pendingAsks.delete(ask.id)
  ask.settle({ allow: one.allow, by: one.by })

  return { status: 'applied' }
}

function scheduleSnapshot($: $): void {
  if (snapshotPending) {
    snapshotDirty = true
    return
  }
  snapshotPending = true
  const gen = snapshotGen
  void (async () => {
    try {
      await $.clock.sleep(SNAPSHOT_DELAY_MS)
      if (gen !== snapshotGen) return
      const desk = await deskFresh($)
      // Only a session the app can list (it is on the app's hub) is worth a file.
      if (!isAskable || !desk || !liveServer?.url.startsWith(`http://127.0.0.1:${desk.port}`)) return
      const live = await read($, liveAtom)
      if (!live.sessionId) return
      const at = await $.clock.now()
      const text = snapshotText(await read($, wbAtom), live, at, await asksView($))
      // Nothing changed since the last one: no process is started for it.
      const same = text?.replace(/"at":\d+/, '')
      if (text && same !== snapshotLast) {
        snapshotLast = same ?? ''
        await $.process.run(['node', `${$.plugin.root}/tools/desktop-snapshot.mjs`, live.sessionId], { stdin: text, timeoutMs: 5000 })
      }
    } catch {
      // The snapshot is a courtesy to the app; the workbench does not depend on it.
    } finally {
      if (gen === snapshotGen) {
        snapshotPending = false
        if (snapshotDirty) {
          snapshotDirty = false
          scheduleSnapshot($)
        }
      }
    }
  })()
}

// ---- commands from the desktop app (tools/desktop-channel.mjs checks who sent them; the contract is changed here, as the panel would)
let inboxGen = 0
const INBOX_POLL_MS = 2000

async function ackDesktop($: $, id: string, result: { status: 'applied' | 'rejected' | 'declined'; rev?: number; reason?: string }): Promise<void> {
  await $.process.run(['node', `${$.plugin.root}/tools/desktop-channel.mjs`, 'ack', id], { stdin: JSON.stringify(result), timeoutMs: 5000 }).catch(() => undefined)
}

let inboxBusy = false

// "Read the guard file now": the poll that already runs every few ticks, brought forward. It changes nothing in the file and never drops
// the rules in force (a missing or broken file keeps them), so it needs no question. At most once in five seconds.
let lastPolicyReload = 0
async function reloadPolicyNow($: $): Promise<{ status: 'applied' | 'rejected' | 'declined'; reason?: string }> {
  const now = await $.clock.now()
  if (now - lastPolicyReload < 5000) return { status: 'rejected', reason: 'too soon' }
  lastPolicyReload = now
  const changed = await loadPolicy($, { onlyIfChanged: true })
  await audit($, 'desktop.policy-reload', { changed, hash: ((await read($, liveAtom)).policy?.hash ?? '').slice(0, 12) })
  return { status: 'applied' }
}

// One setting from the app, through the same code as its command. A setting that makes the guard watch less is asked here first,
// in the session, so a command file alone never loosens it. The question gives up when the command expires.
async function applySetting($: $, one: SettingOp, expiresAt: number, gen: number, batch: { asked: boolean } = { asked: false }): Promise<{ status: 'applied' | 'rejected' | 'declined'; reason?: string }> {
  const wb = await read($, wbAtom)
  const FROM = 'The desktop app asks: '
  if (one.op === 'ask_answer') return answerAsk($, one)
  if (one.op === 'policy_reload') return reloadPolicyNow($)
  if (isPolicyEditOp(one)) return applyPolicyEdit($, one, expiresAt, gen, batch)
  if (needsAnswer(wb, one) && !(one.op === 'set_profile' && one.profile === 'off') && one.op !== 'codex') {
    const what = one.op === 'proposal_decide' ? `approve a proposed change to the locked contract${(() => { const found = wb.proposals.find(p => p.id === one.id); return found ? `: ${model.cut(redact(scanned(found.text ?? found.change)), 120)}` : '' })()}` : one.op === 'set_profile' ? `lower the guard from ${wb.execution.profile} to ${one.profile}` : one.op === 'pause' ? 'resume risky calls' : 'turn team mode on (Codex is on, so its reviews will then run without asking)'
    const waited = Number.isFinite(expiresAt) ? Math.max(0, expiresAt - (await $.clock.now())) : 10 * 60 * 1000
    const answer = await Promise.race([
      $.ui.ask(`${FROM}${what}. Allow it?`, { header: 'Desktop app', options: ['Allow', 'Decline'] }).catch(() => 'Decline'),
      $.clock.sleep(waited).then(() => 'Decline', () => 'Decline'),
    ])
    if (answer !== 'Allow') return { status: 'declined' }
  }
  // The session may have ended while the question waited; the answer belongs to the one that asked.
  if (gen !== inboxGen) return { status: 'declined' }
  switch (one.op) {
    case 'team_enabled':
      await setTeam($, one.enabled)
      return { status: 'applied' }
    case 'team_role':
      // changeRole says in its text when the host's model setting refused the lead's model; the app is told so, not that it worked.
      const said = await changeRole($, one.role, { ...(one.model !== undefined ? { model: one.model } : {}), ...(one.effort !== undefined ? { effort: one.effort } : {}) })
      return said.includes('setting refused it') ? { status: 'rejected', reason: 'model refused' } : { status: 'applied' }
    case 'codex': {
      const before = codex.codexOf(wb.team).enabled
      if (one.enabled && !before && !(await read($, liveAtom)).codexPath) return { status: 'rejected', reason: 'codex not found' }
      await codexCommand($, [one.enabled ? 'on' : 'off'], one.enabled && !before ? FROM : '')
      const now = codex.codexOf((await read($, wbAtom)).team).enabled
      return now === one.enabled ? { status: 'applied' } : { status: 'declined' }
    }
    case 'set_profile':
      return (await chooseGuard($, one.profile, FROM)) ? { status: 'applied' } : { status: 'declined' }
    case 'proposal_decide': {
      if (!(await read($, wbAtom)).proposals?.some(item => item.id === one.id && item.status === 'open')) return { status: 'rejected', reason: 'no such proposal' }
      await settleProposal($, one.id, one.accept)
      return { status: 'applied' }
    }
    case 'pause':
      // The target state, not a flip: the person may have changed it in the panel while the question waited.
      await mutate($, current => (current.execution.isPaused === one.on ? current : model.togglePause(current)))
      await audit($, 'guard.pause', { on: one.on })
      return { status: 'applied' }
  }
}

// An edit of the guard file from the app. The file is read here, the edit is made on its text (hooks/policy-edit.ts) and written back
// by this plugin; the app never writes it. Whether the edit loosens the guard is worked out from the file as it is on disk.
async function applyPolicyEdit($: $, one: PolicyEditOp, expiresAt: number, gen: number, batch: { asked: boolean }): Promise<{ status: 'applied' | 'rejected' | 'declined'; reason?: string }> {
  const path = await rooted($, POLICY_PATH)
  const readNow = async (): Promise<{ text: string | undefined; hash: string | null }> => {
    const text = await $.fs.read(path).catch(() => undefined)

    return { text, hash: text === undefined ? null : await sha256(text) }
  }
  const first = await readNow()
  if (first.hash !== one.base) {
    await loadPolicy($, { onlyIfChanged: true })
    return { status: 'rejected', reason: 'stale' }
  }
  const edit = editPolicy(first.text, one)
  if ('reason' in edit) return { status: 'rejected', reason: edit.reason }

  if (edit.lowers) {
    // One question per batch, as for the other settings.
    if (batch.asked) return { status: 'rejected', reason: 'busy' }
    batch.asked = true
    const waited = Number.isFinite(expiresAt) ? Math.max(0, expiresAt - (await $.clock.now())) : 10 * 60 * 1000
    const answer = await Promise.race([
      $.ui
        .ask(`The desktop app asks: ${edit.summary} in ${POLICY_PATH} (the team shares this file; the guard will watch less). Allow it?`, { header: 'Desktop app', options: ['Allow', 'Decline'] })
        .catch(() => 'Decline'),
      $.clock.sleep(waited).then(() => 'Decline', () => 'Decline'),
    ])
    if (answer !== 'Allow') return { status: 'declined' }
    // The session may have ended, or the file changed (the model, a pull, an editor), while the question waited.
    if (gen !== inboxGen) return { status: 'declined' }
  } else if (gen !== inboxGen) return { status: 'declined' }

  // The script checks the file again right before it renames the new one into place (the file may have changed while the person was asked)
  // and writes nothing else; there is no fallback to a plain write, which would bring the gap back.
  const ran = await $.process.run(['node', `${$.plugin.root}/tools/desktop-policy-write.mjs`, await $.session.root(), first.hash ?? 'none'], { stdin: edit.text, timeoutMs: 5000 }).catch(() => undefined)
  if (ran?.exitCode === 3) {
    await loadPolicy($, { onlyIfChanged: true })
    return { status: 'rejected', reason: 'stale' }
  }
  if (ran?.exitCode !== 0) {
    // A script that timed out may still have renamed the file: what is there decides.
    const plain = (text: string | undefined): string | undefined => text?.replace(/^\uFEFF/, '').replace(/\r/g, '')
    if (plain(await $.fs.read(path).catch(() => undefined)) !== plain(edit.text)) {
      await loadPolicy($, { onlyIfChanged: true })
      $.ui.toast(`SmartWorkbench: ${POLICY_PATH} could not be written as the desktop app asked; check the file`)
      return { status: 'rejected', reason: 'error' }
    }
  }
  await loadPolicy($)
  await audit($, 'desktop.policy', { op: one.op, from: (first.hash ?? 'none').slice(0, 12), to: (await sha256(edit.text)).slice(0, 12) })
  $.ui.toast(`SmartWorkbench: the desktop app changed ${POLICY_PATH} (${edit.summary}); commit it to share`)

  return { status: 'applied' }
}

async function pollInbox($: $): Promise<void> {
  // While a command waits for the person's answer the inbox is busy; an answer to a guard question must still get through, so it is read then too.
  const wasBusy = inboxBusy
  if (wasBusy && pendingAsks.size === 0) return
  inboxBusy = true
  const gen = inboxGen
  const batch = { asked: false }
  try {
    const desk = await deskFresh($)
    const { sessionId } = await read($, liveAtom)
    if (!desk?.home || !sessionId) return
    const entries = await $.fs.list(`${desk.home}/inbox/${sessionId}`).catch(() => [])
    if (!entries.some(one => one.name.endsWith('.json'))) return
    const taken = await $.process.run(['node', `${$.plugin.root}/tools/desktop-channel.mjs`, 'take', sessionId], { timeoutMs: 5000 })
    if (taken.exitCode !== 0) return
    const found = JSON.parse(taken.stdout) as { commands?: Array<{ id: string; expiresAt: number; ops: Array<DeskOp | SettingOp> }>; rejected?: Array<{ id: string; reason: string }> }
    for (const one of found.rejected ?? []) await ackDesktop($, one.id, { status: 'rejected', reason: one.reason })
    // Answers to questions go first: they are the ones that wait for someone.
    const commands = [...(found.commands ?? [])].sort((a, b) => Number(b.ops[0]?.op === 'ask_answer') - Number(a.ops[0]?.op === 'ask_answer'))
    for (const command of commands) {
      // The command was taken (its file is gone): whatever happens now, the app gets an answer.
      try {
        const first = command.ops[0]
        if (wasBusy && first?.op !== 'ask_answer') {
          await ackDesktop($, command.id, { status: 'rejected', reason: 'busy' })
          continue
        }
        if (first && isSettingOp(first)) {
          // One question per batch: a pile of them would only teach the person to click through.
          // (An edit of the guard file decides this itself, once it has read the file.)
          if (needsAnswer(await read($, wbAtom), first)) {
            if (batch.asked) {
              await ackDesktop($, command.id, { status: 'rejected', reason: 'busy' })
              continue
            }
            batch.asked = true
          }
          const done = await applySetting($, first, command.expiresAt, gen, batch)
          await ackDesktop($, command.id, done)
          if (done.status === 'declined') await audit($, 'desktop.declined', { id: command.id, ops: first.op })
          // (A guard file edit has its own toast and audit entry.)
          if (done.status === 'applied' && !isPolicyEditOp(first) && first.op !== 'ask_answer') {
            $.ui.toast(`SmartWorkbench: the desktop app changed a setting (${first.op})`)
            await audit($, 'desktop.apply', { id: command.id, ops: first.op })
          }
          continue
        }
        let failed: string | undefined
        const next = await mutate($, current => {
          const result = applyOps(current, command.ops)
          failed = result.reason

          return result.reason === undefined ? result.wb : current
        })
        if (failed !== undefined) {
          await ackDesktop($, command.id, { status: 'rejected', reason: failed })
          $.ui.toast(`SmartWorkbench: the desktop app's change was not applied (${failed})`)
          continue
        }
        await ackDesktop($, command.id, { status: 'applied', rev: next.rev })
        $.ui.toast(`SmartWorkbench: the desktop app changed the contract (${command.ops.length} change${command.ops.length === 1 ? '' : 's'})`)
        await audit($, 'desktop.apply', { id: command.id, ops: command.ops.map(one => one.op).join(',') })
      } catch {
        await ackDesktop($, command.id, { status: 'rejected', reason: 'error' })
      }
    }
  } finally {
    if (gen === inboxGen && !wasBusy) inboxBusy = false
  }
}

// Looks for commands every few seconds while the session lives; a session that ends ends its sleep.
function startInbox($: $): void {
  const gen = ++inboxGen
  inboxBusy = false
  pendingAsks.clear()
  void (async () => {
    for (let tick = 1; ; tick += 1) {
      try {
        await $.clock.sleep(INBOX_POLL_MS)
      } catch {
        return
      }
      if (gen !== inboxGen) return
      // About every ten seconds the guard file is looked at too, so a rule added by another session or the app reaches a session that is working.
      if (tick % 5 === 0) await loadPolicy($, { onlyIfChanged: true }).catch(() => undefined)
      // Not awaited: a command waiting for the person's answer would hold the loop, and an answer to a guard question has to get through meanwhile.
      if (isAskable) void pollInbox($).catch(() => undefined)
    }
  })()
}

// A notification for a guard question: only where someone can answer, at most one every few seconds (parallel agents ask in bursts),
// read from the store each time so a choice made in another session counts. Never throws and never waits for the channel.
async function notifyAsk($: $, reason: string, tool: string): Promise<void> {
  try {
    if (!isAskable || (await $.store.get('notify').catch(() => undefined)) === 'off') return
    const at = await $.clock.now()
    if (at - lastAskNotice < ASK_NOTICE_GAP_MS) return
    // The desktop app, while it runs, has taken over ask notices and sees this session's feed (this session is on its hub), shows them itself.
    const desk = await desktopState($)
    if (desk?.askNotify === 'desktop' && liveServer?.url.startsWith(`http://127.0.0.1:${desk.port}`)) return
    lastAskNotice = at
    void Promise.resolve($.ui.notify(`Waiting for your answer: ${model.cut(reason, 100)} (${tool})`, { title: 'SmartWorkbench' })).catch(() => undefined)
  } catch {
    // A notification is a courtesy; the question itself is asked either way.
  }
}

// Whether a guard question also reaches the person's notification channel. One choice for every project of this user.
async function notifyCommand($: $, args: string): Promise<{ text: string }> {
  const wanted = args.trim().toLowerCase()
  if (wanted === 'on' || wanted === 'off') await $.store.set('notify', wanted)
  else if (wanted !== '' && wanted !== 'status' && wanted !== 'test') return { text: 'Usage: /swb notify [on|off|test]' }
  const on = (await $.store.get('notify').catch(() => undefined)) !== 'off'
  const sent = wanted === 'test' ? await $.ui.notify('Test from SmartWorkbench', { title: 'SmartWorkbench' }).catch(() => undefined) : undefined
  const result = sent ? (sent.isSent ? ` (test sent through ${sent.channel})` : ` (test not sent: ${sent.reason})`) : ''

  return { text: `Ask notifications: ${on ? 'on' : 'off'}${result}. A notification names the tool and the reason, never the command.\n/swb notify on | off | test` }
}

// Whether the workbench and the live view are kept per session (/swb scope). Off by default: sessions of a project share both.
function scopeLine(live: Live): string {
  return live.scope === 'session'
    ? 'Scope: session (this session keeps its own workbench and live view; if another session switches back to project, this one returns to the shared workbench at its next start)'
    : 'Scope: project (every session of this project shares the workbench and the live view; /swb scope session for your own)'
}

async function scopeCommand($: $, args: string): Promise<{ text: string }> {
  const wanted = args.trim().toLowerCase()
  const live = await read($, liveAtom)

  if (wanted === '' || wanted === 'status') {
    const shared = (await $.store.get(await scopeKey($)).catch(() => undefined)) === 'project'

    return { text: `${scopeLine(live)}\nNew sessions of this project start ${shared ? 'on the shared workbench' : 'with their own workbench, copied from the one the project last had'}.\n/swb scope session | project` }
  }
  if (wanted !== 'session' && wanted !== 'project') return { text: 'Usage: /swb scope [session|project|status]' }
  if (wanted === (live.scope ?? 'project')) return { text: scopeLine(live) }
  // The live files change place with the scope; a view that is running would be left writing to the old ones.
  // Only this session's own files count: another session's shared view does not stand in the way of leaving the shared feed.
  if (liveServer || (live.scope === 'session' && (await foreignView($)).state === 'alive')) return { text: 'A live view is running for this session: /swb live stop first, then change the scope.' }

  if (wanted === 'session') {
    const sessionId = live.sessionId
    if (sessionId === undefined || !SESSION_ID.test(sessionId)) return { text: 'This session has no usable id, so it cannot keep its own workbench.' }
    // The workbench as it is now moves along whole, evidence included: it is this session's own work.
    const mine = await read($, wbAtom)
    await $.store.set(await scopeKey($), 'session')
    await setLive($, one => ({ ...one, scope: 'session' }))
    const own = model.sessionCopy(mine, sessionId, await $.clock.now(), true)
    await $.store.set(await activeKey($), own)
    await update($, wbAtom, () => own)
    await audit($, 'scope.session')

    return { text: 'Scope: session. This session now keeps its own workbench and live view; the project\'s workbench is left as it was. Sessions opened from now on start from a copy of the project\'s. /swb live starts a view of this session only.' }
  }

  const answer = await $.ui
    .ask("Back to one workbench for the whole project? This session's own workbench is replaced by the project's, or written over it.", { header: 'Scope', options: [SCOPE_TAKE, SCOPE_WRITE, 'Cancel'] })
    .catch(() => 'Cancel')
  if (answer !== SCOPE_TAKE && answer !== SCOPE_WRITE) return { text: 'Scope unchanged.' }

  const ownKey = await activeKey($)
  const mine = await read($, wbAtom)
  const project = await $.store.get(await projectKey($))
  await $.store.set(await scopeKey($), 'project')
  await setLive($, one => ({ ...one, scope: undefined }))
  if (answer === SCOPE_WRITE) {
    // A revision above the project's own, so sessions that share it take this one at their next prompt.
    const rev = (model.isWorkbench(project) ? (project.rev ?? 0) : 0) + 1
    const written = { ...mine, rev, ...(live.sessionId ? { savedBy: live.sessionId } : {}) }
    await $.store.set(await projectKey($), written)
    await update($, wbAtom, () => written)
  } else {
    await update($, wbAtom, () => model.restore(project))
  }
  await $.store.delete(ownKey).catch(() => undefined)
  await audit($, 'scope.project')

  return { text: 'Scope: project. Every session of this project shares the workbench and the live view again.' }
}

function statusText(wb: Workbench, live: Live): string {
  const constraints = wb.task.constraints.filter(one => one.isActive).map(one => `  [${one.priority === 'hard' ? 'H' : 'S'}] ${one.text}`)
  const pins = wb.context.pins.map(one => `  ${one.kind === 'file' ? one.path : `Note: ${one.text}`}`)
  const unlinked = wb.task.doneConditions.filter(suggest.isUnlinked).length
  const offered = suggestionsFor(wb, live).length

  return [
    model.bandText(wb, live),
    `Goal: ${wb.task.goal || '—'} (${wb.task.locked ? 'locked' : 'unlocked'}, ${wb.task.status})`,
    ...(live.loop ? [loop.describe(live.loop).split('\n')[0]] : []),
    ...(constraints.length > 0 ? ['Constraints:', ...constraints] : []),
    ...(pins.length > 0 ? ['Pins:', ...pins] : []),
    ...(live.scope === 'session' ? [scopeLine(live)] : []),
    ...(wb.team?.enabled ? [`Team mode: on (Opus reviews this session: ${live.track?.advisorRuns ?? 0})`] : []),
    ...((live.sessionAllows ?? []).length > 0 ? [`Allowed for this session: ${(live.sessionAllows ?? []).map(one => one.label).join(', ')}`] : []),
    ...(live.policy ? [`Guard file: ${live.policy.source} (${live.policy.rules.length} rules${live.policy.profile ? `, profile ${live.policy.profile}` : ''})`] : []),
    ...(wb.task.doneConditions.length > 0 ? [turnSummary(wb.task, wb.evidence, lastCheckedEdit(wb.changed))] : []),
    ...(unlinked > 0 ? [`${unlinked} done condition${unlinked === 1 ? ' has' : 's have'} no linked check; Verify ${unlinked === 1 ? 'it' : 'them'} by hand in the Evidence tab.`] : []),
    ...(offered > 0 ? [`Suggested done conditions: ${offered} (Intent tab, or /swb suggest add)`] : []),
  ].join('\n')
}

// The live view's web server (tools/live.mjs), a child of this session: it ends with /swb live stop, the session or a reload.
let liveServer: { url: string; stop: () => void } | undefined

// Exit 0 = the process runs, 1 = it does not, 2 = the note was written on another machine or container, so its pid means nothing here.
const ALIVE_SCRIPT = "if(process.argv[1]!==require('os').hostname())process.exit(2);try{process.kill(Number(process.argv[2]),0)}catch(e){process.exit(e.code==='EPERM'?0:1)}"
const REMOVE_SCRIPT = "for(const f of process.argv.slice(1))require('fs').rmSync(f,{force:true})"

// A live view this session did not start: whether its feed file is there and whether the process that made it still runs.
async function foreignView($: $): Promise<{ state: 'none' | 'alive' | 'dead' | 'unknown'; pid?: string }> {
  const files = await liveFiles($)
  if (!(await $.fs.exists(files.feed))) return { state: 'none' }
  // The note is a file of the project, so its words are untrusted: a host that begins with a dash would be read by node as an option.
  const note = /^([A-Za-z0-9][A-Za-z0-9._-]*) (\d+)$/.exec(await $.fs.read(files.note).then(text => text.trim(), () => ''))
  if (!note) return { state: 'unknown' }
  const ran = await $.process.run(['node', '-e', ALIVE_SCRIPT, '--', note[1] ?? '', note[2] ?? '']).catch(() => undefined)

  return ran?.exitCode === 2 ? { state: 'unknown' } : { state: ran?.exitCode === 0 ? 'alive' : 'dead', pid: note[2] }
}

// A line for /swb live when the feed cannot be written, so the page's silence is not mistaken for an idle session.
async function feedNote($: $): Promise<string> {
  const why = (await read($, liveAtom)).feedError

  return why ? `\nLive feed: not writing (${why}); the live view is missing events.` : ''
}

async function liveCommand($: $, rest: string): Promise<{ text: string }> {
  const noPrompts = /(?:^|\s)--no-prompts\b/.test(rest)
  const arg = rest.replace(/(?:^|\s)--no-prompts\b/, ' ').trim().toLowerCase()

  if (arg === 'stop' || arg === 'off') {
    if (!liveServer) {
      const other = await foreignView($)
      if (other.state === 'dead') {
        const files = await liveFiles($)
        await $.process.run(['node', '-e', REMOVE_SCRIPT, '--', files.feed, files.note]).catch(() => undefined)

        return { text: 'Removed a feed left behind by a live view that is no longer running.' }
      }
      if (other.state === 'alive') return { text: `A live view started elsewhere (process ${other.pid}) serves this project's feed; stop it where it runs. If it is not running, delete ${(await liveFiles($)).feedRel} and ${(await liveFiles($)).noteRel}.` }
      if (other.state === 'unknown') return { text: `The live view is not running in this session, but ${(await liveFiles($)).feedRel} exists (no process note beside it). Delete it if no live view is running.` }

      return { text: 'The live view is not running.' }
    }
    liveServer.stop()
    liveServer = undefined
    stateLast = ''
    await setLive($, live => ({ ...live, livePrompts: undefined }))
    // Ending a child is a signal on Linux and macOS, where the server removes its own files; on Windows it is a hard kill and nothing runs.
    // Once the process is gone, the files it would have removed are removed here.
    for (let wait = 0; wait < 4; wait++) {
      const gone = await foreignView($)
      if (gone.state === 'dead') {
        const files = await liveFiles($)
        await $.process.run(['node', '-e', REMOVE_SCRIPT, '--', files.feed, files.note]).catch(() => undefined)
        break
      }
      if (gone.state !== 'alive') break
      await $.clock.sleep(300).catch(() => undefined)
    }

    return { text: 'Left the live view; this session\'s feed file is removed. The view stays up while other sessions use it.' }
  }
  if (liveServer) {
    if (noPrompts) {
      await setLive($, live => ({ ...live, livePrompts: false }))

      return { text: `Live view: ${liveServer.url}\nFrom now on the feed keeps only the first 120 characters of a prompt and no subagent results or tool input and output (lines already written stay).` }
    }

    return { text: `Live view: ${liveServer.url}\n/swb live stop to end it.${await feedNote($)}` }
  }

  const isAuto = arg === ''
  const port = isAuto ? 4317 : Number(arg)
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return { text: 'Usage: /swb live [port 1024-65535] [--no-prompts] | /swb live stop' }

  const other = await foreignView($)
  if (other.state === 'alive') return { text: `A live view started elsewhere (process ${other.pid}) already serves this project's feed; a second one would empty it. Stop that one first, or delete ${(await liveFiles($)).feedRel} and ${(await liveFiles($)).noteRel} if it is not running.` }

  feedMissed = 0
  isFeedNoted = false
  stateLast = ''
  await setLive($, live => ({ ...live, livePrompts: noPrompts ? false : undefined, feedError: undefined }))
  // All sessions on a port share one hub and are its tabs; with no port given, a port that something else holds is skipped.
  const { sessionId, scope } = await read($, liveAtom)
  let url = `http://127.0.0.1:${port}`
  const child = $.process.spawn({ argv: ['node', `${$.plugin.root}/tools/live.mjs`, await $.session.root(), '--join', ...(sessionId ? ['--session', sessionId] : []), ...(sessionId && scope === 'session' ? ['--per-session'] : []), '--port', String(port), ...(isAuto ? ['--auto'] : []), '--watch-parent'] })
  const iterator = child[Symbol.asyncIterator]()
  let output = ''
  const handle = { url, stop: () => void Promise.resolve(iterator.return?.()).catch(() => undefined) }

  // The first of "the server printed its address" and "3 seconds passed" decides, so a late address cannot revive a start that was reported as failed.
  let isSettled = false
  const started = new Promise<boolean>(resolve => {
    void (async () => {
      try {
        for (;;) {
          const step = await iterator.next()
          if (step.done) break
          output += step.value.text
          const shown = /SmartWorkbench live: (http:\/\/127\.0\.0\.1:\d+(?:\/#s=[A-Za-z0-9_-]{1,64})?)/.exec(output)
          if (!isSettled && shown) {
            url = shown[1] ?? url
            handle.url = url
            isSettled = true
            liveServer = handle
            resolve(true)
          }
        }
      } catch (error) {
        output += error instanceof Error ? error.message : String(error)
      }
      if (liveServer === handle) liveServer = undefined
      resolve(false)
    })()
  })
  // Windows can take a while to start node the first time (a virus scanner reads it), so the wait is generous.
  const timeout = $.clock.sleep(15000).then(
    () => {
      isSettled = true
      return false
    },
    () => {
      isSettled = true
      return false
    },
  )

  if (await Promise.race([started, timeout])) {
    return { text: `Live view: ${url}\nOpen it in a browser. /swb live stop to end it. The feed holds prompts up to 2000 characters with secrets masked (a heuristic); /swb live --no-prompts keeps only their first 120 characters and drops subagent results and tool input and output. Do not commit .claude/smartworkbench-live.jsonl.` }
  }
  handle.stop()

  return { text: `The live view did not start${output.trim() ? `: ${model.cut(output.trim().split('\n').pop() ?? '', 160)}` : ' (is node installed? is the port free?)'}` }
}

// The one way the guard level changes, from the command and from the panel. Turning it off is the person's decision, asked once,
// so nothing that only types a command can do it silently; every change is written to the audit log.
async function chooseGuard($: $, wanted: GuardProfile, from = ''): Promise<boolean> {
  const wb = await read($, wbAtom)
  if (wanted === 'off' && wb.execution.profile !== 'off') {
    const answer = await $.ui.ask(`${from}Turn the SmartWorkbench guard off? No call is asked about or blocked by the built-in rules until you set it back (/swb guard medium).`, { header: from ? 'Desktop app' : 'Guard off', options: ['Turn off', 'Cancel'] }).catch(() => 'Cancel')
    if (answer !== 'Turn off') return false
  }
  await mutate($, current => model.setProfile(current, wanted))
  await audit($, 'guard.profile', { profile: wanted })

  return true
}

// The commands and tools this plugin gives Claude Code. A name registered again replaces the one before, so this may run more than once in a session.
async function registerSurface($: $): Promise<void> {
  const argumentHint = '[new|goal|constraint|nongoal|done|pin|unpin|proposals|approve|reject|pause|resume|suggest|team|advise|loop|live|lock|unlock|intent|context|run|verify|status|preview|save|load|templates|export|guard|ledger|vhdb|scope|notify|why|policy|ci|issue|share|pickup|audit|clear]'
  const description = 'SmartWorkbench: task contract, context pins, guard and evidence'
  await $.command.register({ name: 'smartworkbench', description, argumentHint })
  await $.command.register({ name: 'swb', description, argumentHint })
  await $.command.register({ name: 'workbench', description: 'Deprecated alias of /smartworkbench', argumentHint })
  // Without the tool the rest still works; Claude then has no way to propose changes.
  await registerTool($, {
    name: 'propose_contract_change',
    description:
      "Propose a change to the user's SmartWorkbench task contract (goal, constraints, done conditions, non-goals) when the work shows it should change. You cannot change the contract yourself; the user approves or rejects the proposal in the SmartWorkbench panel. Keep working within the current contract meanwhile.",
    inputSchema: {
      type: 'object',
      properties: {
        change: { type: 'string', enum: [...CHANGES] },
        text: { type: 'string', description: 'The new goal, constraint, done condition or non-goal (prefix a constraint with "s:" for a soft one)' },
        target_id: { type: 'string', description: 'For a removal: the id of the constraint or done condition (e.g. dc-2)' },
        reason: { type: 'string', description: 'Why the contract should change, in one or two sentences' },
      },
      required: ['change', 'reason'],
    },
  }).catch(error => $.ui.log(`SmartWorkbench: could not register propose_contract_change: ${String(error)}`, { to: 'debug' }))
  await registerTool($, {
    name: 'import_graph',
    description: GRAPH_DESCRIPTION,
    inputSchema: {
      type: 'object',
      properties: {
        file: { type: 'string', description: 'Project-relative path of a JS/TS file (an absolute path inside the project also works)' },
        depth: { type: 'integer', enum: [1, 2], description: '1 = direct neighbours (default); 2 = also what those lean on or are leaned on by' },
        direction: { type: 'string', enum: ['both', 'imports', 'importers'] },
      },
      required: ['file'],
    },
  }).catch(error => $.ui.log(`SmartWorkbench: could not register import_graph: ${String(error)}`, { to: 'debug' }))
  await registerTool($, {
    name: 'set_condition_expectation',
    description: EXPECT_DESCRIPTION,
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The done condition id, e.g. dc-2' },
        min: { type: 'integer', description: 'At least this many tests must pass (for a condition linked to a test run)' },
        failed_max: { type: 'integer', description: 'At most this many tests may fail, usually 0' },
        cmd: { type: 'string', description: 'Plain text the check command must contain, e.g. a package or filter (no pattern)' },
        reason: { type: 'string', description: 'Why, in one sentence' },
      },
      required: ['id', 'reason'],
    },
  }).catch(error => $.ui.log(`SmartWorkbench: could not register set_condition_expectation: ${String(error)}`, { to: 'debug' }))
  await registerTool($, {
    name: 'set_done_conditions',
    description: suggest.AUTO_DESCRIPTION,
    inputSchema: {
      type: 'object',
      properties: {
        goal: { type: 'string', description: 'The task in one line; used only when the contract has no goal' },
        conditions: {
          type: 'array',
          minItems: 1,
          maxItems: suggest.MAX_AUTO,
          items: {
            type: 'object',
            properties: {
              text: { type: 'string', description: 'One verifiable outcome of this task, under 160 characters' },
              link: { type: 'string', enum: [...suggest.CHECK_KINDS], description: 'Only a check kind this project has; omit when no command proves it' },
            },
            required: ['text'],
          },
        },
      },
      required: ['goal', 'conditions'],
    },
  }).catch(error => $.ui.log(`SmartWorkbench: could not register set_done_conditions: ${String(error)}`, { to: 'debug' }))
}

// What Claude Code may know about a tool this plugin registers (2.1.333 and later): whether it only reads, can run beside other tools, deletes or overwrites,
// runs code, a phrase to find it by, when to use it and a title. They are top-level fields of the tool's spec. A flag is given only when it is true (the engine
// takes `true` or no field, and drops a `false` with a notice). An older engine checks only name,
// description, inputSchema and isDeferred and ignores the rest, and the spec is passed without the engine's type (an older type has no such field), so
// the same file works on every version; an engine that does refuse the extra fields gets the tool without them, so the tool is never lost.
type ToolTraits = { isReadOnly?: boolean; isConcurrencySafe?: boolean; isDestructive?: boolean; runsCode?: boolean; searchHint?: string; whenToUse?: string; title?: string }
const TOOL_TRAITS: Record<string, ToolTraits> = {
  propose_contract_change: { searchHint: 'propose a change to the task contract', whenToUse: 'The work shows the locked contract (goal, constraint, done condition, non-goal) should change: propose it for the person to approve.', title: 'Propose contract change' },
  import_graph: { isReadOnly: true, isConcurrencySafe: true, searchHint: 'what imports a file, what a file imports, its tests', whenToUse: 'Before editing a source file or changing an export, and when asked what uses or depends on a file.', title: 'Import graph' },
  set_condition_expectation: { searchHint: 'set what a done condition expects of its check', whenToUse: 'A done condition is linked to a check and you can say how many tests must pass or what the command must contain.', title: 'Set condition expectation' },
  set_done_conditions: { searchHint: 'set the done conditions of the task', whenToUse: 'The contract has no done condition yet and the request changes files: give 1 to 4 outcomes that would prove it done.', title: 'Set done conditions' },
}

async function registerTool($: $, spec: { name: string } & Record<string, unknown>): Promise<void> {
  const traits = TOOL_TRAITS[spec.name]
  if (!traits) return void (await $.tool.register(spec as never))
  try {
    await $.tool.register({ ...spec, ...traits } as never)
  } catch {
    await $.tool.register(spec as never)
  }
}

// The contract words of /swb that need no panel and no question (hooks/commands.ts): what each prints is one line, or a list. A command that
// only reads works from any origin; one that changes the contract, pauses the guard or rejects a proposal runs only for the person (or their
// host, or their Remote Control client); approving a change and resuming the guard, which make the guard watch less or change what was
// locked, run only for the person or their host, and a Remote Control client is asked first (where it can be).
type Reply = { text: string; exitCode?: number }
const fail = (text: string): Reply => ({ text, exitCode: 1 })
const done = (text: string): Reply => ({ text, exitCode: 0 })

// What makes the guard watch less (resume, unlock, a lower guard level) or changes a locked contract (approve) runs for the person or their host;
// a Remote Control client is asked first, where it can be; any other origin is refused.
async function loosenGate($: $, word: string, kind: string): Promise<Reply | undefined> {
  if (commands.isPerson(kind)) return undefined
  if (kind !== 'bridge' || !isAskable) return fail(commands.refused(word, kind))
  const answer = await $.ui.ask(`SmartWorkbench: /swb ${word} (asked from Remote Control)?`, { header: 'Guard', options: ['Allow', 'Cancel'] }).catch(() => 'Cancel')

  return answer === 'Allow' ? undefined : fail(`Not done: ${word} was not allowed.`)
}

async function contractCommand($: $, word: string, rest: string, origin: commands.OriginLike): Promise<Reply> {
  const kind = commands.originKind(origin)
  const wb = await read($, wbAtom)
  const sub = commands.splitWord(rest)
  const cut80 = (text: string): string => model.cut(redact(text.replace(/\s+/g, ' ')), 80)
  const reads = (word === 'constraint' && (sub.word === '' || sub.word === 'list')) || (word === 'nongoal' && (sub.word === '' || sub.word === 'list')) || (word === 'done' && (sub.word === '' || sub.word === 'list')) || (word === 'pin' && (sub.word === '' || sub.word === 'list')) || word === 'proposals'

  if (reads) {
    if (word === 'constraint') return done(commands.listed('Constraints', commands.constraintLines(wb.task), 'No constraints.'))
    if (word === 'nongoal') return done(commands.listed('Non-goals', commands.nonGoalLines(wb.task), 'No non-goals.'))
    if (word === 'done') return done(commands.listed('Done conditions', commands.conditionLines(wb.task), 'No done conditions.'))
    if (word === 'pin') return done(commands.listed('Pins', commands.pinLines(wb.context.pins), 'No pins.'))

    return done(commands.listed('Open proposals', commands.proposalLines(wb), 'No open proposals.'))
  }

  // Approving a change and resuming the guard make the guard watch less or change what was locked.
  const loosens = word === 'approve' || word === 'resume'
  if (!loosens && !commands.mayEdit(kind)) return fail(commands.refused(word, kind))
  if (loosens) {
    const gate = await loosenGate($, word, kind)
    if (gate) return gate
  }
  const locked = (): Reply | undefined => (wb.task.locked ? fail(commands.LOCKED) : undefined)

  if (word === 'goal') {
    const isClear = rest.trim() === 'clear'
    if (rest.trim() === '') return fail('Usage: /swb goal <text> | goal clear')
    const lockedNow = locked()
    if (lockedNow) return lockedNow
    const text = isClear ? '' : rest.trim().replace(/\s+/g, ' ')
    const next = await mutate($, current => model.setGoal(current, text))
    if (next.task.goal !== text.slice(0, 500)) return fail(commands.LOCKED)
    await audit($, 'contract.goal', { by: kind, goal: isClear ? '' : next.task.goal })

    return done(isClear ? 'Goal cleared.' : `Goal set: "${cut80(next.task.goal)}"${text.length > 500 ? ' (cut to 500 characters)' : ''}.`)
  }

  if (word === 'constraint') {
    const lockedNow = locked()
    if (lockedNow) return lockedNow
    if (sub.word === 'add') {
      if (sub.rest === '') return fail('Usage: /swb constraint add [s:]<text>')
      const text = sub.rest.replace(/\s+/g, ' ')
      if (text.length > 500) return fail('Not added: a constraint is at most 500 characters.')
      const next = await mutate($, current => model.addConstraint(current, text))
      const fresh = next.task.constraints.filter(one => !wb.task.constraints.some(old => old.id === one.id))
      const made = fresh[fresh.length - 1]
      if (!made) return fail('Nothing added: the constraint is empty or the contract is locked.')
      await audit($, 'contract.constraint-add', { by: kind, text: made.text, priority: made.priority })

      return done(`Constraint ${next.task.constraints.findIndex(one => one.id === made.id) + 1} added (${made.priority === 'soft' ? 'soft' : 'hard'}): "${cut80(made.text)}".`)
    }
    if (sub.word === 'remove' || sub.word === 'on' || sub.word === 'off') {
      const ref = commands.refIndex(sub.rest, wb.task.constraints.map(one => one.id), 'constraint', '/swb constraint list')
      if ('error' in ref) return fail(ref.error)
      const one = wb.task.constraints[ref.index]
      if (!one) return fail('No such constraint.')
      if (sub.word === 'remove') {
        const next = await mutate($, current => model.removeConstraint(current, one.id))
        if (next.task.constraints.some(item => item.id === one.id)) return fail(commands.LOCKED)
        await audit($, 'contract.constraint-remove', { by: kind, text: one.text })

        return done(`Constraint ${ref.index + 1} removed: "${cut80(one.text)}".`)
      }
      if (one.isActive === (sub.word === 'on')) return done(`Constraint ${ref.index + 1} is already ${sub.word}.`)
      const toggled = await mutate($, current => model.toggleConstraint(current, one.id))
      if (toggled.task.constraints.find(item => item.id === one.id)?.isActive !== (sub.word === 'on')) return fail(commands.LOCKED)
      await audit($, 'contract.constraint-toggle', { by: kind, text: one.text, on: sub.word === 'on' })

      return done(`Constraint ${ref.index + 1} ${sub.word}.`)
    }

    return fail('Usage: /swb constraint add [s:]<text> | remove <n> | on|off <n> | list')
  }

  if (word === 'nongoal') {
    const lockedNow = locked()
    if (lockedNow) return lockedNow
    if (sub.word === 'add') {
      if (sub.rest === '') return fail('Usage: /swb nongoal add <text>')
      const text = sub.rest.replace(/\s+/g, ' ')
      if (text.length > 500) return fail('Not added: a non-goal is at most 500 characters.')
      const next = await mutate($, current => model.addNonGoal(current, text))
      const at = next.task.nonGoals.lastIndexOf(text)
      if (at < 0 || next.task.nonGoals.length <= wb.task.nonGoals.length) return fail('Nothing added: the non-goal is empty or the contract is locked.')
      await audit($, 'contract.nongoal-add', { by: kind, text })

      return done(`Non-goal ${at + 1} added: "${cut80(text)}".`)
    }
    if (sub.word === 'remove') {
      const ref = commands.refIndex(sub.rest, wb.task.nonGoals.map(() => ''), 'non-goal', '/swb nongoal list')
      if ('error' in ref) return fail(ref.error)
      const text = wb.task.nonGoals[ref.index] ?? ''
      // By position, so only if the item there is still the one that was named (a session that shares this contract may have changed the list).
      const next = await mutate($, current => (current.task.nonGoals[ref.index] === text ? model.removeNonGoal(current, ref.index) : current))
      if (next.task.nonGoals.length >= wb.task.nonGoals.length) return fail('Nothing removed: the contract is locked or the list changed meanwhile (/swb nongoal list).')
      await audit($, 'contract.nongoal-remove', { by: kind, text })

      return done(`Non-goal ${ref.index + 1} removed.`)
    }

    return fail('Usage: /swb nongoal add <text> | remove <n> | list')
  }

  if (word === 'done') {
    const lockedNow = locked()
    if (lockedNow) return lockedNow
    if (sub.word === 'add') {
      const parsed = commands.parseDoneAdd(sub.rest)
      if ('error' in parsed) return fail(parsed.error)
      // The same checks that set_done_conditions applies: the text, and a link only to a kind the project has.
      const { kinds, checks } = await projectKinds($)
      const checked = suggest.checkAutoInput({ goal: 'x', conditions: [{ text: parsed.text, ...(parsed.link && parsed.link !== 'none' ? { link: parsed.link } : {}) }] }, kinds, checks)
      if (!checked.ok) return fail(`Not added: ${checked.reason}.`)
      const link = checked.value.conditions[0]?.link
      const plain = (text: string): string => text.toLowerCase().replace(/\s+/g, ' ').trim()
      const same = wb.task.doneConditions.find(one => plain(one.text) === plain(parsed.text))
      if (same) return fail(`Not added: ${same.id} already says that.`)
      const next = await mutate($, current => model.addCondition(current, parsed.text, link ?? null))
      const fresh = next.task.doneConditions.filter(one => !wb.task.doneConditions.some(old => old.id === one.id))
      const made = fresh[fresh.length - 1]
      if (!made) return fail('Nothing added: the contract is locked.')
      await audit($, 'contract.condition-add', { by: kind, id: made.id, text: made.text, link: made.link ?? 'none' })

      return done(`Done condition ${made.id} added (${made.link ?? 'by hand'}): "${cut80(made.text)}".`)
    }
    if (sub.word === 'remove') {
      const ref = commands.refIndex(sub.rest, wb.task.doneConditions.map(one => one.id), 'done condition', '/swb done list')
      if ('error' in ref) return fail(ref.error)
      const one = wb.task.doneConditions[ref.index]
      if (!one) return fail('No such done condition.')
      const next = await mutate($, current => model.removeCondition(current, one.id))
      if (next.task.doneConditions.some(item => item.id === one.id)) return fail(commands.LOCKED)
      await audit($, 'contract.condition-remove', { by: kind, id: one.id, text: one.text })

      return done(`Done condition ${one.id} removed.`)
    }

    return fail('Usage: /swb done add <text> [--link test|build|typecheck|lint|ci|none] | remove <n> | list')
  }

  if (word === 'pin') {
    if (sub.word === 'note') {
      if (sub.rest === '') return fail('Usage: /swb pin <path[:a-b]> | pin note <text> | unpin <n>')
      const next = await mutate($, current => model.pinNote(current, sub.rest))
      if (!next.context.pins.some(one => !wb.context.pins.some(old => old.id === one.id))) return fail('Nothing pinned.')
      await audit($, 'context.pin-note', { by: kind })

      return done(`Note pinned (${next.context.pins.length}).`)
    }
    const { path, lines } = parsePinSpec(rest)
    if (path === '') return fail('Usage: /swb pin <path[:a-b]> | pin note <text> | unpin <n>')
    const inside = model.relativeToRoot(path, await $.session.root())
    const wanted = inside === undefined ? rest : `${inside}${lines ? `:${lines.from}-${lines.to}` : ''}`
    const refusal = model.pinRefusal(wb, wanted)
    if (refusal) return fail(`Not pinned: ${refusal.message}`)
    const next = await mutate($, current => model.pinFile(current, wanted))
    if (!next.context.pins.some(one => !wb.context.pins.some(old => old.id === one.id))) return fail(`Not pinned: ${wanted} is already pinned or cannot be pinned.`)
    await audit($, 'context.pin', { by: kind, path: wanted })

    return done(`Pinned ${wanted} (${next.context.pins.length}).`)
  }

  if (word === 'unpin') {
    const ref = commands.refIndex(rest, wb.context.pins.map(one => one.id), 'pin', '/swb pin list')
    if ('error' in ref) return fail(ref.error)
    const one = wb.context.pins[ref.index]
    if (!one) return fail('No such pin.')
    await mutate($, current => model.unpin(current, one.id))
    await audit($, 'context.unpin', { by: kind })

    return done(`Unpinned ${ref.index + 1}: ${commands.pinText(one)}.`)
  }

  if (word === 'approve' || word === 'reject') {
    const flagged = /(?:^|\s)--locked(?=\s|$)/.test(rest)
    const target = rest.replace(/(?:^|\s)--locked(?=\s|$)/, ' ').trim()
    const open = commands.openProposals(wb)
    const ref = commands.refIndex(target, open.map(one => one.id), 'proposal', '/swb proposals')
    if ('error' in ref) return fail(ref.error)
    const one = open[ref.index]
    if (!one) return fail('No such proposal.')
    if (word === 'reject') {
      if (!(await settleProposal($, one.id, false, kind))) return fail(`Proposal ${one.id} was already decided.`)

      return done(`Proposal ${one.id} rejected.`)
    }
    // A change to a locked contract is a larger step than one to an open one: the person confirms it, or says so with --locked where nobody can be asked.
    let confirmed = flagged
    if (wb.task.locked && !flagged) {
      if (!isAskable) return fail(`The contract is locked and approving changes it: run /swb approve ${ref.index + 1} --locked to confirm.`)
      const answer = await $.ui.ask(`Approve this change to the locked contract: ${commands.proposalText(one)}?`, { header: 'Contract', options: ['Approve', 'Cancel'] }).catch(() => 'Cancel')
      if (answer !== 'Approve') return fail('Not approved.')
      confirmed = true
    }
    // Checked again on the state the decision is written to: another session may have locked the contract since this one loaded it.
    const applied = await settleProposal($, one.id, true, kind, current => confirmed || !current.task.locked)
    if (!applied) {
      const now = (await read($, wbAtom)).proposals?.find(item => item.id === one.id)
      if (now && now.status !== 'open') return fail(`Proposal ${one.id} was already decided.`)

      return fail(`The contract is locked (another session may have locked it) and approving changes it: run /swb approve ${ref.index + 1} --locked to confirm.`)
    }
    const after = (await read($, wbAtom)).proposals?.find(item => item.id === one.id)
    if (after?.status !== 'approved') return fail(`Proposal ${one.id} was already decided.`)

    return done(`Proposal ${one.id} approved: ${commands.proposalText(one)}.`)
  }

  if (word === 'pause' || word === 'resume') {
    const on = word === 'pause'
    if (wb.execution.isPaused === on) return done(`The guard is already ${on ? 'paused' : 'running'}.`)
    // The target state, not a flip, as the desktop app's pause is.
    await mutate($, current => (current.execution.isPaused === on ? current : model.togglePause(current)))
    await audit($, 'guard.pause', { on, by: kind })

    return done(on ? 'Guard paused: every call that is not low-risk is asked about again until /swb resume.' : 'Guard resumed.')
  }

  return fail(`Unknown contract command "${word}".`)
}

async function runCommand($: $, args: string, origin?: commands.OriginLike): Promise<Reply> {
  const word = (args.trim().split(/\s+/)[0] ?? '').toLowerCase()

  if (word === 'live') return liveCommand($, args.trim().slice(word.length))

  if (commands.CONTRACT_WORDS.has(word)) return contractCommand($, word, args.trim().slice(word.length).trim(), origin)

  if (word === '' || Object.hasOwn(TAB_ARGS, word)) {
    const isPlaced = await openPane($, TAB_ARGS[word])

    return { text: isPlaced ? 'SmartWorkbench opened.' : statusText(await read($, wbAtom), await read($, liveAtom)) }
  }

  if (word === 'new') {
    const wb = await read($, wbAtom)
    if (isTaskInUse(wb)) {
      const answer = await $.ui
        .ask('Start a new task? The current contract and its evidence are replaced.', ['Start new', 'Keep current'])
        .catch(() => 'Keep current')
      if (answer !== 'Start new') return { text: 'Kept the current task.' }
    }
    const team = (await read($, liveAtom)).policy
    const template = team?.templates.find(one => one.name === team.defaultTemplate)
    const draft = template?.goal ? undefined : await goalDraftFor($)
    await refreshChecks($)
    await mutate($, current => {
      const fresh = template ? model.applyTeamTemplate(model.newTask(current), template) : model.newTask(current)
      return draft ? model.setGoal(fresh, draft) : fresh
    })
    await setLive($, current => ({ ...current, suggestHidden: undefined }))
    await audit($, 'task.new', template ? { template: template.name } : {})
    await openPane($, 'intent')

    const from = template ? ` from the team template "${template.name}"` : ''
    const goal = draft ? ` Goal drafted as "${model.cut(draft, 60)}"; edit it if needed.` : ''

    const offered = suggestionsFor(await read($, wbAtom), await read($, liveAtom)).length
    const tip = offered > 0 ? ` ${offered} done condition${offered === 1 ? '' : 's'} suggested in the Intent tab; Add the ones you mean, then Lock.` : ' Add done conditions, then Lock.'

    return { text: `New SmartWorkbench task${from}.${goal}${tip}` }
  }

  if (word === 'suggest') {
    if (args.trim().toLowerCase().split(/\s+/)[1] === 'undo') return { text: await undoAutoSet($) }
    await refreshChecks($)
    const wb = await read($, wbAtom)
    const live = await read($, liveAtom)
    if (wb.task.locked) return { text: 'The contract is locked; unlock it to add conditions.' }
    const offered = suggestionsFor(wb, live)
    if (args.trim().toLowerCase().split(/\s+/)[1] === 'add') {
      if (offered.length === 0) return { text: 'Nothing to add.' }
      const { added } = await addOffered($)

      return { text: `Added ${added} done condition${added === 1 ? '' : 's'}; review them in the Intent tab.` }
    }
    if (offered.length === 0) {
      return { text: (live.checks ?? []).length === 0 ? 'No checks found at the project root (package.json, pyproject.toml, Cargo.toml, go.mod, gradlew, pom.xml, Makefile); type a condition and link it in the Evidence tab.' : 'Nothing to suggest: the contract already covers what was found.' }
    }

    return { text: ['Suggested done conditions (/swb suggest add adds them all):', ...offered.map(one => `  ◇ ${one.text} (${one.link ? `${one.link} · ${one.command ?? ''}` : 'by hand'})`)].join('\n') }
  }

  if (word === 'team') {
    const [, sub = '', first, second] = args.trim().split(/\s+/)
    const verb = sub.toLowerCase()
    if (verb === 'codex') return { text: await codexCommand($, args.trim().split(/\s+/).slice(2)) }
    if (verb === 'on' || verb === 'off') return { text: await setTeam($, verb === 'on', true) }

    // /swb team <lead|explorer|advisor> <model> [effort], or an effort alone
    const role = crew.ROLES.find(one => one === verb)
    if (role && first) {
      const isEffort = (value: string) => ((role === 'lead' ? crew.LEAD_EFFORTS : crew.EFFORTS) as readonly string[]).includes(value.toLowerCase())
      const change = isEffort(first) ? { effort: first.toLowerCase() } : { model: first, ...(second && isEffort(second) ? { effort: second.toLowerCase() } : {}) }
      return { text: await changeRole($, role, change, true) }
    }

    await openPane($, 'team')
    const wb = await read($, wbAtom)
    const track = (await read($, liveAtom)).track ?? crew.EMPTY_TRACK
    const roles = crew.ROLES.map(one => `${one} ${crew.roleOf(wb.team, one).model} (${crew.roleOf(wb.team, one).effort})`).join(' · ')

    return {
      text: `Team mode ${wb.team?.enabled ? 'on' : 'off'}: ${roles}. Opus reviews this session: ${track.advisorRuns}.\n/swb team on|off · /swb team <lead|explorer|advisor> <model> [effort]`,
    }
  }

  if (word === 'loop') {
    const command = loop.parse(args.trim().slice(word.length))
    const live = await read($, liveAtom)

    if (command.kind === 'error') return { text: command.text }
    if (command.kind === 'status') return { text: loop.describe(live.loop) }

    if (command.kind === 'stop') {
      if (!live.loop) return { text: 'No loop is running.' }
      await setLive($, current => ({ ...current, loop: undefined }))
      await audit($, 'loop.stop', { done: live.loop.done })

      return { text: `Loop stopped after ${live.loop.done} passes. The current turn finishes normally.` }
    }

    if (live.loop) return { text: 'A loop is already running. /swb loop stop first.' }
    const started = { ...loop.begin(command.items, command.limit, await $.clock.now()), ...(command.limit === null ? { treeHash: await workTreeHash($) } : {}) }
    await setLive($, current => ({ ...current, loop: started }))

    // The host refuses a prompt from inside a command; the first pass goes out when this command's turn completes.
    return { text: `Loop set: ${command.limit === null ? 'until stopped' : `${command.limit} passes`}. Pass 1 starts when this turn ends. /swb loop stop ends it.` }
  }

  if (word === 'advise') {
    // Sent when this command's turn ends: the host refuses a submit from inside a command.
    const text = crew.advisePrompt(args.trim().slice(word.length))
    await setLive($, current => ({ ...current, pendingPrompt: text }))
    return { text: 'Claude will consult the Opus advisor when this turn ends.' }
  }

  if (word === 'lock' || word === 'unlock') {
    if (word === 'unlock') {
      const gate = await loosenGate($, word, commands.originKind(origin))
      if (gate) return gate
    }
    const wb = await read($, wbAtom)
    if (word === 'lock' && wb.task.goal.trim() === '') return { text: 'Write a goal first (/swb new).' }
    if (wb.task.locked === (word === 'lock')) return { text: `The contract is already ${word}ed.` }
    await toggleLock($, word === 'lock')

    return { text: word === 'lock' ? 'Contract locked: it is added to every prompt from now on.' : 'Contract unlocked: edit it in the Intent tab, then lock it again.' }
  }

  if (word === 'status') {
    return { text: statusText(await read($, wbAtom), await read($, liveAtom)) }
  }

  if (word === 'preview') {
    const { blocks, warnings } = await injection($, await read($, wbAtom))

    return {
      text:
        blocks.length === 0
          ? 'Nothing is added to prompts: lock the contract or pin something.'
          : [...blocks, ...warnings.map(one => `⚠ ${one}`)].join('\n\n'),
    }
  }

  if (word === 'clear') {
    const answer = await $.ui
      .ask("Clear this project's SmartWorkbench state (contract, pins, history, evidence)?", ['Clear', 'Cancel'])
      .catch(() => 'Cancel')
    if (answer !== 'Clear') return { text: 'Nothing cleared.' }
    await mutate($, model.clearAll)
    await audit($, 'task.clear')

    return { text: 'SmartWorkbench cleared.' }
  }

  const name = args.trim().slice(word.length).trim()

  if (word === 'save') {
    if (name === '') return { text: 'Usage: /smartworkbench save <name>' }
    const wb = await read($, wbAtom)
    await $.store.set(`tpl:${name}`, model.toTemplate(wb, name, await $.clock.now()))

    return { text: `Saved template "${name}": goal, ${wb.task.constraints.length} constraints, ${wb.task.doneConditions.length} done conditions, ${wb.context.pins.length} pins, guard ${wb.execution.profile}.` }
  }

  if (word === 'load') {
    const isTeamOnly = name.startsWith('team:')
    const bare = isTeamOnly ? name.slice(5) : name
    const mine = isTeamOnly || bare === '' ? undefined : ((await $.store.get(`tpl:${bare}`)) as Template | undefined)
    const team = mine ? undefined : (await read($, liveAtom)).policy?.templates.find(one => one.name === bare)
    if (!mine && !team) {
      const names = await savedNames($, 'tpl:')
      const teamNames = (await read($, liveAtom)).policy?.templates.map(one => `team:${one.name}`) ?? []
      const all = [...names, ...teamNames]
      return { text: `No template "${name}". Templates: ${all.length > 0 ? all.join(', ') : 'none'}` }
    }
    const wb = await read($, wbAtom)
    if (isTaskInUse(wb)) {
      const answer = await $.ui
        .ask(`Replace the current task with template "${name}"? Its evidence is cleared.`, ['Load template', 'Keep current'])
        .catch(() => 'Keep current')
      if (answer !== 'Load template') return { text: 'Kept the current task.' }
    }
    await mutate($, current => (mine ? model.applyTemplate(current, mine) : team ? model.applyTeamTemplate(current, team) : current))
    await audit($, 'task.load', { template: mine ? bare : `team:${bare}` })
    await openPane($, 'intent')

    return { text: `Loaded ${mine ? 'template' : 'team template'} "${bare}". Review it, then Lock.` }
  }

  if (word === 'templates') {
    const templates = await savedNames($, 'tpl:')
    const sets = await savedNames($, 'set:')
    const team = (await read($, liveAtom)).policy
    const teamNames = team?.templates.map(one => `${one.name}${one.name === team.defaultTemplate ? ' (default for /swb new)' : ''}`) ?? []

    return {
      text: [
        `Templates: ${templates.length > 0 ? templates.join(', ') : 'none'}`,
        `Team templates (${POLICY_PATH}): ${teamNames.length > 0 ? teamNames.join(', ') : 'none'}`,
        `Context sets: ${sets.length > 0 ? sets.join(', ') : 'none'}`,
      ].join('\n'),
    }
  }

  if (word === 'ci') {
    return { text: await importCi($) }
  }

  if (word === 'issue') {
    return { text: await linkIssue($, name) }
  }

  if (word === 'share') {
    const target = await writableTarget($, name, SHARE_PATH)
    if (typeof target !== 'string') return { text: target.refused }
    const live = await read($, liveAtom)
    await $.fs.write(await rooted($, target), shareText(await read($, wbAtom), await $.clock.now(), live.user))
    await audit($, 'task.share', { path: target })

    return { text: `Task written to ${target}. Commit and push it; on the other machine run /smartworkbench pickup.` }
  }

  if (word === 'pickup') {
    const target = name || SHARE_PATH
    const text = await $.fs.read(await rooted($, target)).catch(() => undefined)
    if (text === undefined) return { text: `No shared task at ${target}.` }
    const shared = readShare(text)
    if ('error' in shared) return { text: `${target}: ${shared.error}` }
    const wb = await read($, wbAtom)
    if (isTaskInUse(wb)) {
      const answer = await $.ui
        .ask(`Replace the current task with the one shared${shared.sharedBy ? ` by ${shared.sharedBy}` : ''} at ${shared.sharedAt}?`, ['Pick up', 'Keep current'])
        .catch(() => 'Keep current')
      if (answer !== 'Pick up') return { text: 'Kept the current task.' }
    }
    await mutate($, current => model.applyShare(current, shared))
    await audit($, 'task.pickup', { path: target, sharedBy: shared.sharedBy ?? '' })
    await openPane($, 'intent')

    return { text: `Picked up "${shared.task.goal}" (${shared.task.doneConditions.length} done conditions, ${shared.pins.length} pins). Checks run on the other machine do not carry over; run them here.` }
  }

  if (word === 'audit') {
    const config = (await read($, liveAtom)).policy?.audit
    if (!config) return { text: `Audit is off. Turn it on with "audit": true in ${POLICY_PATH}.` }
    const text = await $.fs.read(await rooted($, config.path)).catch(() => '')
    const entries = readAudit(text)
    const count = Math.max(1, Math.min(200, Number(name) || 20))

    return { text: entries.length === 0 ? `No audit entries in ${config.path} yet.` : `${config.path} (last ${Math.min(count, entries.length)} of ${entries.length}):\n${formatAudit(entries, count)}` }
  }

  if (word === 'ledger') return ledgerCommand($, name)
  if (word === 'vhdb') return vhdbCommand($, name)
  if (word === 'scope') return scopeCommand($, name)
  if (word === 'notify') return notifyCommand($, name)

  if (word === 'why') return whyCommand($, args.trim().slice(word.length))

  if (word === 'guard') {
    const names: Record<string, GuardProfile> = { high: 'strict', strict: 'strict', 상: 'strict', medium: 'balanced', mid: 'balanced', balanced: 'balanced', 중: 'balanced', low: 'permissive', permissive: 'permissive', 하: 'permissive', off: 'off' }
    const label: Record<GuardProfile, string> = { strict: 'high (strict)', balanced: 'medium (balanced)', permissive: 'low (permissive)', off: 'off' }
    const wanted = names[name.toLowerCase()]
    const wb = await read($, wbAtom)
    const live = await read($, liveAtom)
    if (name === '') {
      const file = live.policy?.profile
      return { text: `Guard sensitivity: ${label[wb.execution.profile]}${file ? ` · the guard file sets at least ${file}, so ${label[effectiveProfile(wb.execution.profile, file)]} applies` : ''}.\n/swb guard high|medium|low|off to change it.\nhigh asks about medium-risk calls too; medium is the default; low skips most questions (secrets, remote scripts, Codex, project rules and blocks stay); off lets every call through (only rules your project file wrote and the pause switch still apply).` }
    }
    if (!wanted) return { text: 'Usage: /swb guard [high|medium|low|off]' }
    if ((commands.RANK[wanted] ?? 0) < (commands.RANK[wb.execution.profile] ?? 0)) {
      const gate = await loosenGate($, 'guard', commands.originKind(origin))
      if (gate) return gate
    }
    if (!(await chooseGuard($, wanted))) return { text: 'Guard unchanged.' }
    const file = (await read($, liveAtom)).policy?.profile
    const applied = effectiveProfile(wanted, file)

    return { text: `Guard sensitivity: ${label[wanted]}${applied !== wanted ? ` (the guard file sets ${file}, which is stricter, so ${label[applied]} applies)` : ''}.${wanted === 'off' ? '\nThe guard is off: no call is asked about or blocked by the built-in rules. Turn it back on with /swb guard medium.' : ''}` }
  }

  if (word === 'policy') {
    if (name === 'init') {
      if (await $.fs.exists(await rooted($, POLICY_PATH))) {
        return { text: `${POLICY_PATH} already exists.\n${policyText(await read($, liveAtom))}` }
      }
      await $.fs.write(await rooted($, POLICY_PATH), POLICY_TEMPLATE)
      await loadPolicy($)

      return { text: `Wrote ${POLICY_PATH} with example rules; edit it and commit it so the team shares it.\n${policyText(await read($, liveAtom))}` }
    }
    await loadPolicy($)

    return { text: policyText(await read($, liveAtom)) }
  }

  if (word === 'export') {
    const done = await exportHandoff($, name)

    return { text: 'refused' in done ? done.refused : `Handoff written to ${done.written}.` }
  }

  return { text: HELP }
}

// ---- drawing

function seconds(ms: number | undefined): string {
  if (ms === undefined) return ''
  const s = Math.round(ms / 1000)

  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
}

function outcomeMark(call: ToolCallRecord): { mark: string; color?: string } {
  switch (call.outcome) {
    case 'running':
      return { mark: '◉', color: 'suggestion' }
    case 'ok':
      return { mark: '✓', color: 'success' }
    case 'error':
    case 'blocked':
      return { mark: '✕', color: 'error' }
    case 'declined':
      return { mark: '!', color: 'warning' }
  }
}

function intentTab($: $, { els, wb, live, width }: View): RenderElement {
  const { Box, Text, Button, Input } = els
  const { task } = wb
  const ro = task.locked
  const offered = suggestionsFor(wb, live)
  const autoMade = !ro && suggest.autoMade(task, live.autoSet).length > 0

  return (
    <Box flexDirection="column">
      <Box gap={1}>
        <Text bold>STATUS</Text>
        <Text color={task.status === 'complete' ? 'success' : undefined}>
          {task.locked ? '● ' : '○ '}
          {task.status}
          {task.locked ? ' · locked' : ''}
        </Text>
        <Button
          key="lock"
          hotkey="l"
          variant={task.locked ? undefined : 'primary'}
          label={task.locked ? 'Unlock' : 'Lock'}
          onPress={() => void toggleLock($)}
        />
      </Box>
      {(wb.proposals ?? [])
        .filter(one => one.status === 'open')
        .map(one => (
          <Box key={`pr-${one.id}`} flexDirection="column" marginTop={1}>
            <Text color="suggestion" wrap="wrap">
              Claude proposes: {one.change.replace(/_/g, ' ')} {one.text ? `"${one.text}"` : one.target ?? ''}
            </Text>
            <Text dimColor wrap="wrap">
              {'  '}
              {one.reason}
            </Text>
            <Box gap={1} marginLeft={2}>
              <Button key={`approve-${one.id}`} plain label="Approve" onPress={() => void settleProposal($, one.id, true)} />
              <Button key={`reject-${one.id}`} plain dimColor label="Reject" onPress={() => void settleProposal($, one.id, false)} />
            </Box>
          </Box>
        ))}
      {task.issue && (
        <Box gap={1}>
          <Text dimColor>Issue</Text>
          <Text wrap="truncate-end">
            {task.issue.ref}
            {task.issue.title ? ` ${model.cut(task.issue.title, width - task.issue.ref.length - 10)}` : ''}
          </Text>
        </Box>
      )}
      <Box marginTop={1}>
        <Text bold>Goal</Text>
      </Box>
      {ro ? (
        <Text wrap="wrap">{task.goal || '—'}</Text>
      ) : (
        // The goal field shows the saved goal; the add fields below are drafts that clear on submit.
        <Input
          key="goal"
          placeholder="One core goal for this task"
          value={task.goal}
          submitLabel="save"
          onSubmit={value => void mutate($, wb => model.setGoal(wb, value))}
        />
      )}
      <Box marginTop={1}>
        <Text bold>Constraints</Text>
      </Box>
      {task.constraints.length === 0 && <Text dimColor>none</Text>}
      {task.constraints.map(one => (
        <Box key={`c-${one.id}`} gap={1}>
          <Button key={`cp-${one.id}`} plain label={one.priority === 'hard' ? '[H]' : '[S]'} onPress={() => void mutate($, wb => model.flipPriority(wb, one.id))} />
          <Button key={`ct-${one.id}`} plain label={one.isActive ? '✓' : '·'} onPress={() => void mutate($, wb => model.toggleConstraint(wb, one.id))} />
          <Text dimColor={!one.isActive} wrap="truncate-end">
            {model.cut(one.text, width - 14)}
          </Text>
          {!ro && <Button key={`cx-${one.id}`} plain dimColor label="×" onPress={() => void mutate($, wb => model.removeConstraint(wb, one.id))} />}
        </Box>
      ))}
      {!ro && (
        <Input
          key="add-constraint"
          placeholder="+ constraint (s: prefix = soft)"
          value={live.drafts?.['add-constraint'] ?? ''}
          submitLabel="add"
          onInput={value => void setDraft($, 'add-constraint', value)}
          onSubmit={value => void submitDraft($, 'add-constraint', () => mutate($, wb => model.addConstraint(wb, value)))}
        />
      )}
      <Box marginTop={1} gap={1}>
        <Text bold>Done conditions</Text>
        {autoMade && <Text dimColor>set by Claude from the request</Text>}
        {autoMade && <Button key="auto-undo" plain label="Undo" onPress={() => void undoAutoSet($).then(text => $.ui.toast(`SmartWorkbench: ${text}`))} />}
      </Box>
      {task.doneConditions.length === 0 && <Text dimColor>none</Text>}
      {task.doneConditions.map(one => {
        const status = statusOf(one, wb.evidence, lastCheckedEdit(wb.changed))

        return (
          <Box key={`d-${one.id}`} gap={1}>
            <Text color={STATUS_COLOR[status]}>{markOf(status)}</Text>
            <Text wrap="truncate-end">{model.cut(one.text, suggest.isUnlinked(one) ? width - 16 : width - 8)}</Text>
            {suggest.isUnlinked(one) && <Text dimColor>by hand</Text>}
            {!ro && <Button key={`dx-${one.id}`} plain dimColor label="×" onPress={() => void mutate($, wb => model.removeCondition(wb, one.id))} />}
          </Box>
        )
      })}
      {task.doneConditions.some(suggest.isUnlinked) && <Text dimColor wrap="wrap">No linked check: mark it with Verify in the Evidence tab when done.</Text>}
      {!ro && <Input
          key="add-condition"
          placeholder="+ done condition"
          value={live.drafts?.['add-condition'] ?? ''}
          submitLabel="add"
          onInput={value => void setDraft($, 'add-condition', value)}
          onSubmit={value => void submitDraft($, 'add-condition', () => mutate($, wb => model.addCondition(wb, value)))}
        />}
      {!ro && offered.length > 0 && (
        <Box gap={1}>
          <Text bold>SUGGESTED</Text>
          {offered.length > 1 && <Button key="sug-all" plain label="Add all" onPress={() => void addOffered($, offered.map(one => one.key))} />}
        </Box>
      )}
      {!ro &&
        offered.map(one => (
          <Box key={`sug-${one.key}`} gap={1}>
            <Text color="suggestion">◇</Text>
            <Text wrap="truncate-end">{model.cut(one.text, width - 26)}</Text>
            <Text dimColor>{one.link ?? 'by hand'}</Text>
            <Button key={`sug-add-${one.key}`} plain label="Add" onPress={() => void addOffered($, [one.key])} />
            <Button key={`sug-hide-${one.key}`} plain dimColor label="Hide" onPress={() => void setLive($, now => ({ ...now, suggestHidden: [...(now.suggestHidden ?? []), one.key] }))} />
          </Box>
        ))}
      <Box marginTop={1}>
        <Text bold>Non-goals</Text>
      </Box>
      {task.nonGoals.length === 0 && <Text dimColor>none</Text>}
      {task.nonGoals.map((one, i) => (
        <Box key={`n-${i}`} gap={1}>
          <Text dimColor>–</Text>
          <Text wrap="truncate-end">{model.cut(one, width - 6)}</Text>
          {!ro && <Button key={`nx-${i}`} plain dimColor label="×" onPress={() => void mutate($, wb => model.removeNonGoal(wb, i))} />}
        </Box>
      ))}
      {!ro && <Input
          key="add-nongoal"
          placeholder="+ non-goal"
          value={live.drafts?.['add-nongoal'] ?? ''}
          submitLabel="add"
          onInput={value => void setDraft($, 'add-nongoal', value)}
          onSubmit={value => void submitDraft($, 'add-nongoal', () => mutate($, wb => model.addNonGoal(wb, value)))}
        />}
      {ro && <Text dimColor>Locked: added to every prompt. Unlock to edit.</Text>}
    </Box>
  )
}

async function contextTab($: $, { els, wb, live, width, room }: View): Promise<RenderElement> {
  const { Box, Text, Button, Input, Markdown, Select } = els
  const added = await injection($, wb)
  const sets = await savedNames($, 'set:')
  const sizes = new Map<string, number>()

  // Sized from what the prompt carries: a note, a snapshot or a range, else the file on disk.
  for (const pin of wb.context.pins) {
    sizes.set(pin.id, await pinSize($, pin))
  }

  const usage =
    live.contextTokens !== undefined
      ? `${Math.round(live.contextTokens / 1000)}K / ${Math.round((live.contextWindow ?? 0) / 1000)}K`
      : 'usage after the first turn'
  const excluded = wb.context.excluded ?? []
  const suggested = suggestionsOf(wb.context.observed, wb.context.pins, excluded)
  const shown = new Set([...suggested.map(one => one.path), ...wb.context.pins.flatMap(one => (one.kind === 'file' && !one.lines ? [one.path] : []))])
  const observed = wb.context.observed
    .filter(one => !shown.has(one.path))
    .slice(-Math.max(3, room - wb.context.pins.length - suggested.length - 12))
    .reverse()

  return (
    <Box flexDirection="column">
      <Text>
        {usage} · SmartWorkbench adds {estimateTokens(added.chars)}
      </Text>
      <Box marginTop={1}>
        <Text bold>PINNED</Text>
      </Box>
      {wb.context.pins.length === 0 && <Text dimColor>nothing pinned</Text>}
      {wb.context.pins.map(pin => {
        const size = sizes.get(pin.id) ?? 0

        return (
          <Box key={`pin-${pin.id}`} gap={1}>
            <Text color={size < 0 ? 'error' : undefined}>{size < 0 ? '⚠' : '●'}</Text>
            <Text wrap="truncate-end">{model.cut(pin.kind === 'file' ? `${pin.path}${rangeLabel(pin.lines)}` : `Note: ${pin.text}`, width - 24)}</Text>
            <Text dimColor>{size < 0 ? 'missing' : estimateTokens(size)}</Text>
            {pin.kind === 'file' && (
              <Button
                key={`mode-${pin.id}`}
                plain
                dimColor={pin.mode === 'live'}
                label={pin.mode === 'snapshot' ? 'Snap' : 'Live'}
                onPress={() => void (pin.mode === 'snapshot' ? mutate($, wb => model.setPinMode(wb, pin.id, undefined)) : snapshotPin($, pin))}
              />
            )}
            <Button key={`unpin-${pin.id}`} plain dimColor label="×" onPress={() => void mutate($, wb => model.unpin(wb, pin.id))} />
          </Box>
        )
      })}
      <Input
          key="pin-file"
          placeholder="+ file to pin (path or path:10-40)"
          value={live.drafts?.['pin-file'] ?? ''}
          submitLabel="pin"
          onInput={value => void setDraft($, 'pin-file', value)}
          onSubmit={value => void pinTyped($, value)}
        />
      <Input
          key="pin-note"
          placeholder="+ note to pin"
          value={live.drafts?.['pin-note'] ?? ''}
          submitLabel="pin"
          onInput={value => void setDraft($, 'pin-note', value)}
          onSubmit={value => void submitDraft($, 'pin-note', () => mutate($, wb => model.pinNote(wb, value)))}
        />
      {suggested.length > 0 && (
        <Box marginTop={1}>
          <Text bold>SUGGESTED</Text>
        </Box>
      )}
      {suggested.map(one => (
        <Box key={`sug-${one.path}`} gap={1}>
          <Text color="suggestion">◇</Text>
          <Text wrap="truncate-end">{model.cut(one.path, width - 30)}</Text>
          <Text dimColor>
            {categoryOf(one.path)} · {one.how === 'edited' ? 'edited' : `read ×${one.count ?? 1}`}
          </Text>
          <Button key={`pinsug-${one.path}`} plain label="Pin" onPress={() => void pinFileFor($, one.path)} />
          <Button key={`hide-${one.path}`} plain dimColor label="Hide" onPress={() => void mutate($, wb => model.toggleExcluded(wb, one.path))} />
        </Box>
      ))}
      <Box marginTop={1}>
        <Text bold>OBSERVED</Text>
      </Box>
      {observed.length === 0 && <Text dimColor>nothing yet</Text>}
      {observed.map(one => {
        const category = categoryOf(one.path)
        const isHidden = excluded.includes(one.path)

        return (
          <Box key={`obs-${one.path}`} gap={1}>
            <Text dimColor>○</Text>
            <Text wrap="truncate-end" dimColor={isHidden}>
              {model.cut(one.path, width - 30)}
            </Text>
            <Text color={category === 'secret' ? 'warning' : undefined} dimColor={category !== 'secret'}>
              {category} · {one.how}
            </Text>
            {category !== 'secret' && category !== 'generated' && (
              <Button key={`pinobs-${one.path}`} plain label="Pin" onPress={() => void pinFileFor($, one.path)} />
            )}
            {isHidden && <Button key={`unhide-${one.path}`} plain dimColor label="Unhide" onPress={() => void mutate($, wb => model.toggleExcluded(wb, one.path))} />}
          </Box>
        )
      })}
      <Input
          key="save-set"
          placeholder="save pins as a context set: name"
          value={live.drafts?.['save-set'] ?? ''}
          submitLabel="save"
          onInput={value => void setDraft($, 'save-set', value)}
          onSubmit={value => void submitDraft($, 'save-set', () => saveSet($, value))}
        />
      {sets.length > 0 && (
        <Select key="load-set" label="Add set" value="" options={[{ value: '', label: '—' }, ...sets.map(value => ({ value }))]} onSelect={value => void (value !== '' && loadSet($, value))} />
      )}
      <Button
        key="preview"
        hotkey="p"
        label={live.isPreviewOpen ? 'Hide preview' : 'Preview'}
        onPress={() => void setLive($, state => ({ ...state, isPreviewOpen: !state.isPreviewOpen }))}
      />
      {live.isPreviewOpen && (
        <Markdown
          key="preview-text"
          text={
            added.blocks.length === 0
              ? '_Nothing is added: lock the contract or pin something._'
              : added.blocks.map(one => '```xml\n' + one.slice(0, 4000) + (one.length > 4000 ? '\n…' : '') + '\n```').join('\n')
          }
        />
      )}
    </Box>
  )
}

function runTab($: $, { els, wb, live, width, room }: View): RenderElement {
  const { Box, Text, Button, Select } = els
  const calls = wb.execution.recentCalls
  const running = calls.filter(one => one.outcome === 'running')
  const recent = calls
    .filter(one => one.outcome !== 'running')
    .slice(-Math.max(3, room - 10))
    .reverse()

  return (
    <Box flexDirection="column">
      {live.policy?.profile ? (
        <Text>
          Guard profile: <Text bold>{live.policy.profile}</Text> <Text dimColor>(set by {POLICY_PATH})</Text>
        </Text>
      ) : (
        <Select
          key="profile"
          label="Guard profile"
          value={wb.execution.profile}
          options={[
            { value: 'off', label: 'Off (no checks)' },
            { value: 'permissive', label: 'Low (permissive)' },
            { value: 'balanced', label: 'Medium (balanced)' },
            { value: 'strict', label: 'High (strict)' },
          ]}
          onSelect={value => void chooseGuard($, value as GuardProfile)}
        />
      )}
      <Text dimColor={!wb.team?.enabled}>
        Team mode: {wb.team?.enabled ? `on · ${live.track?.advisorRuns ?? 0} advisor reviews` : 'off'} · tab 5
      </Text>
      {live.policy ? (
        <Text dimColor={live.policy.errors.length === 0} color={live.policy.errors.length > 0 ? 'warning' : undefined} wrap="truncate-end">
          {POLICY_PATH}: {live.policy.rules.length} rules{live.policy.errors.length > 0 ? ` · ⚠ ${live.policy.errors[0]}` : ''}
        </Text>
      ) : (
        <Text dimColor>No project guard file · /swb policy init</Text>
      )}
      {(live.sessionAllows ?? []).length > 0 && (
        <Box flexDirection="column">
          <Text bold>
            ALLOWED FOR THIS SESSION{wb.execution.isPaused ? <Text dimColor> (paused: asking again)</Text> : ''}
          </Text>
          {(live.sessionAllows ?? []).map(one => (
            <Box key={`allow-${one.key}`} gap={1}>
              <Text color="warning">✓</Text>
              <Text wrap="truncate-end">{model.cut(one.label, width - 8)}</Text>
              <Button key={`revoke-${one.key}`} plain dimColor label="×" onPress={() => void revokeSessionAllow($, one.key)} />
            </Box>
          ))}
        </Box>
      )}
      <Box marginTop={1}>
        <Text bold>RUNNING</Text>
      </Box>
      {running.length === 0 && <Text dimColor>idle</Text>}
      {running.map(one => (
        <Text key={`run-${one.id}`} color="suggestion" wrap="truncate-end">
          ◉ {one.tool} · {model.cut(one.summary, width - one.tool.length - 6)}
        </Text>
      ))}
      <Box marginTop={1}>
        <Text bold>RECENT</Text>
      </Box>
      {recent.length === 0 && <Text dimColor>no calls yet</Text>}
      {recent.map(one => {
        const { mark, color } = outcomeMark(one)
        const tag =
          one.outcome === 'blocked'
            ? 'BLOCKED'
            : one.outcome === 'declined'
              ? 'DECLINED'
              : one.sessionAllowed
                ? 'SESSION'
                : one.policy === 'ask'
                ? 'ASKED'
                : one.risk === 'low'
                  ? one.category?.startsWith('mcp-')
                    ? one.category.slice(4)
                    : ''
                  : one.risk.toUpperCase()

        return (
          <Box key={`call-${one.id}`} gap={1}>
            <Text color={color}>{mark}</Text>
            <Text wrap="truncate-end">
              {one.agentId ? '↳ ' : ''}
              {one.tool} · {model.cut(one.summary, Math.max(8, width - one.tool.length - tag.length - 16))}
            </Text>
            <Text dimColor>{seconds(one.durationMs)}</Text>
            {tag !== '' && <Text color={color}>{tag}</Text>}
          </Box>
        )
      })}
      <Box gap={1}>
        <Button key="pause" hotkey="r" label={wb.execution.isPaused ? 'Resume' : 'Pause risky calls'} onPress={() => void mutate($, model.togglePause)} />
        <Button key="clear-history" dimColor label="Clear history" onPress={() => void mutate($, model.clearHistory)} />
      </Box>
    </Box>
  )
}

function evidenceTab($: $, { els, wb, width }: View): RenderElement {
  const { Box, Text, Button, Select } = els
  const lastEdit = lastCheckedEdit(wb.changed)
  const { met, total, isComplete } = completionOf(wb.task, wb.evidence, lastEdit)
  const hasUnmet = met < total
  const coverage = coverageOf(wb.changed, wb.evidence)

  return (
    <Box flexDirection="column">
      <Text bold color={isComplete ? 'success' : total === 0 ? undefined : 'warning'}>
        Completion {met} / {total} · {total === 0 ? 'NO CONDITIONS' : isComplete ? 'COMPLETE' : 'INCOMPLETE'}
      </Text>
      {total === 0 && <Text dimColor>Add done conditions in the Intent tab.</Text>}
      {wb.task.doneConditions.map(one => {
        const judged = judgeOf(one, wb.evidence, lastEdit)
        const status = judged.status
        const latest = one.link ? latestOf(wb.evidence, one.link) : undefined
        const expectLine = one.expect ? `expects ${judged.expected ?? expectText(one.expect)}${judged.got ? ` · got ${judged.got}` : ''} · set by ${one.expect.setBy}${one.manual || !one.link ? ' · not applied (no check link, or marked by hand)' : ''}` : ''
        const detail = one.manual
          ? `manual ${one.manual.status}: ${one.manual.note}`
          : latest
            ? `${latest.ok === null ? 'ran' : latest.ok ? 'passed' : 'failed'} · ${latest.command}${isStale(latest, lastEdit) ? ' · code changed since, re-run' : ''}`
            : one.link
              ? `waiting for a ${one.link} run`
              : 'link evidence or verify by hand'

        return (
          <Box key={`ev-${one.id}`} flexDirection="column">
            <Box gap={1}>
              <Text color={STATUS_COLOR[status]}>{markOf(status)}</Text>
              <Text wrap="truncate-end">{model.cut(one.text, width - 4)}</Text>
            </Box>
            <Text dimColor wrap="truncate-end">
              {'  '}
              {model.cut(detail, width - 4)}
            </Text>
            {expectLine !== '' && (
              <Text color={status === 'failed' ? 'error' : undefined} dimColor={status !== 'failed'} wrap="truncate-end">
                {'  '}
                {model.cut(expectLine, width - 4)}
              </Text>
            )}
            <Box gap={1} marginLeft={2}>
              <Select
                key={`link-${one.id}`}
                label="Evidence"
                value={one.link ?? 'none'}
                options={LINKS.map(value => ({ value }))}
                onSelect={value => void mutate($, wb => model.linkCondition(wb, one.id, value as EvidenceKind | 'none')).then(() => emitState($))}
              />
              {one.expect && (
                <Button
                  key={`unexpect-${one.id}`}
                  plain
                  dimColor
                  label="Clear expectation"
                  onPress={() => {
                    void mutate($, current => model.clearExpectation(current, one.id)).then(() => emitState($))
                    void audit($, 'contract.expect-cleared', { id: one.id, by: 'user' })
                  }}
                />
              )}
              {one.manual ? (
                <Button key={`auto-${one.id}`} plain dimColor label="Undo" onPress={() => void stamp($, one.id, 'auto', '')} />
              ) : (
                <Box gap={1}>
                  <Button key={`verify-${one.id}`} plain label="Verify" onPress={() => void stamp($, one.id, 'verified', 'checked by user')} />
                  <Button key={`waive-${one.id}`} plain dimColor label="Waive" onPress={() => void waive($, one.id, one.text)} />
                </Box>
              )}
            </Box>
          </Box>
        )
      })}
      <Text>
        Changed: {wb.changed.files.length} files
        {wb.changed.added + wb.changed.removed > 0 ? ` · +${wb.changed.added} −${wb.changed.removed}` : ''}
      </Text>
      {coverage.slice(-8).map(one => {
        const { mark, color, note } = coverageMark(one)
        const ranges = one.hunks.length > 0 ? ` ${hunkLabel(one.hunks)}` : ''

        return (
          <Box key={`chg-${one.path}`} flexDirection="column">
            <Box gap={1}>
              <Text color={color}>{mark}</Text>
              <Text wrap="truncate-start">{model.cut(one.path, width - 4)}</Text>
            </Box>
            <Text dimColor wrap="truncate-end">
              {'    '}
              {model.cut(`${note}${ranges}`, width - 4)}
            </Text>
          </Box>
        )
      })}
      <Box gap={1}>
        {hasUnmet && <Button key="finish" variant="primary" hotkey="f" label="Ask Claude to finish" onPress={() => void askToFinish($, wb)} />}
        <Button
          key="ci"
          hotkey="c"
          label="Check CI"
          onPress={() => void importCi($).then(text => $.ui.toast(`SmartWorkbench: ${text.split('\n')[0]}`))}
        />
        <Button
          key="export"
          hotkey="x"
          label="Export handoff"
          onPress={() => void exportHandoff($, '').then(done => $.ui.toast(`SmartWorkbench: ${'refused' in done ? done.refused : `handoff written to ${done.written}`}`))}
        />
      </Box>
    </Box>
  )
}

function coverageMark(one: Coverage): { mark: string; color?: string; note: string } {
  const added = one.hunks.reduce((sum, hunk) => sum + hunk.added, 0)
  const removed = one.hunks.reduce((sum, hunk) => sum + hunk.removed, 0)
  const size = one.hunks.length > 0 ? `+${added} −${removed} ·` : ''

  switch (one.state) {
    case 'proven':
      return { mark: '✓', color: 'success', note: `${size} ${one.provenBy?.kind} passed after the last edit`.trim() }
    case 'failing':
      return { mark: '✕', color: 'error', note: `${size} ${one.failedBy?.kind} failed after the last edit`.trim() }
    case 'unproven':
      return { mark: '!', color: 'warning', note: `${size} no check since the last edit`.trim() }
    case 'docs':
      return { mark: '·', note: `${size} docs/generated, no check needed`.trim() }
    case 'untracked':
      return { mark: '?', note: `${size} changed outside the tools`.trim() }
  }
}

const ROLE_LABEL: Record<TeamRoleName, string> = { lead: 'Lead', explorer: 'Explorer', advisor: 'Advisor' }
const ROLE_NOTE: Record<TeamRoleName, string> = {
  lead: 'this session: builds and writes the code',
  explorer: `${crew.EXPLORER}: read-only search`,
  advisor: `${crew.ADVISOR}: plan, repeated errors, final check`,
}

const AGENT_COLOR: Record<string, 'success' | 'warning' | 'error' | undefined> = { pending: 'warning', running: 'warning', waiting: 'warning', completed: 'success', failed: 'error', killed: 'error' }

// Puts an agent's transcript in the main view; why it did not, or undefined. `$.ui.view` is in Claude Code 2.1.300 and later.
async function viewAgent($: $, id: string): Promise<string | undefined> {
  try {
    // @ts-ignore the types written by an older build lack `$.ui.view`
    const shown = await $.ui.view({ agentId: id })

    return shown?.deny
  } catch {
    return "this Claude Code build cannot show an agent's transcript from here"
  }
}

// The agents list is not state the pane reads, so a change in it asks the Team tab to draw again.
function redrawAgents($: $, live: Live): void {
  if (live.activeTab === 'team') $.ui.invalidate('ui.render')
}

async function teamTab($: $, { els, wb, live, width }: View): Promise<RenderElement> {
  const { Box, Text, Button, Select } = els
  const row = await modelRow($)
  const isOn = wb.team?.enabled === true
  const track = live.track ?? crew.EMPTY_TRACK
  const leadModels = row && row.options.length > 0 ? row.options : ['sonnet', 'opus', 'haiku', 'fable']
  const optionsFor = (role: TeamRoleName, current: string) => {
    const list: readonly string[] = role === 'lead' ? leadModels : crew.AGENT_MODELS
    return (list.includes(current) ? list : [current, ...list]).map(value => ({ value, label: value }))
  }
  const toast = (text: string) => $.ui.toast(`SmartWorkbench: ${text}`)
  // The newest few agents of the session.
  const agents = await (async () => {
    try {
      return (await $.agent.list()).slice(-6).reverse()
    } catch {
      return []
    }
  })()

  return (
    <Box flexDirection="column">
      <Box gap={1}>
        <Text bold>TEAM MODE</Text>
        <Text color={isOn ? 'success' : undefined}>{isOn ? '● on' : '○ off'}</Text>
        <Button key="team-toggle" variant={isOn ? undefined : 'primary'} label={isOn ? 'Turn off' : 'Turn on'} onPress={() => void setTeam($, !isOn).then(text => toast(text.split('\n')[0] ?? ''))} />
      </Box>
      <Text dimColor wrap="wrap">
        {isOn ? 'The advisor designs before big edits, reviews the plan, and steps in after a repeated error and before finishing.' : 'Turn on for automatic advisor reviews; the agents are available either way.'}
      </Text>
      {crew.ROLES.map(role => {
        const now = crew.roleOf(wb.team, role)

        return (
          <Box key={`role-${role}`} flexDirection="column" marginTop={1}>
            <Box gap={1}>
              <Text bold>{ROLE_LABEL[role]}</Text>
              <Text dimColor wrap="truncate-end">
                {model.cut(ROLE_NOTE[role], width - 12)}
              </Text>
            </Box>
            <Box gap={2} marginLeft={2}>
              <Select
                key={`model-${role}`}
                label="Model"
                value={now.model}
                options={optionsFor(role, now.model)}
                onSelect={value => void changeRole($, role, { model: value }).then(toast)}
              />
              <Select
                key={`effort-${role}`}
                label="Effort"
                value={now.effort}
                options={(role === 'lead' ? crew.LEAD_EFFORTS : crew.EFFORTS).map(value => ({ value }))}
                onSelect={value => void changeRole($, role, { effort: value }).then(toast)}
              />
            </Box>
          </Box>
        )
      })}
      {(() => {
        const cx = codex.codexOf(wb.team)
        const found = typeof live.codexPath === 'string'
        const say = (words: string[]) => void codexCommand($, words).then(text => toast(text.split('\n')[0] ?? ''))

        return (
          <Box key="codex" flexDirection="column" marginTop={1}>
            <Box gap={1}>
              <Text bold>CODEX (OpenAI)</Text>
              <Text color={cx.enabled ? 'success' : undefined}>{cx.enabled ? '● on' : '○ off'}</Text>
              <Button key="codex-toggle" variant={cx.enabled ? undefined : 'primary'} label={cx.enabled ? 'Turn off' : 'Turn on'} onPress={() => say([cx.enabled ? 'off' : 'on'])} />
              <Button key="codex-check" label="Check" onPress={() => say(['check'])} />
            </Box>
            <Text dimColor wrap="wrap">
              {found
                ? 'Plugin found; login is not checked until you press Check.'
                : 'Codex plugin not found, so this stays off. Install it with /plugin install codex@openai-codex.'}{' '}
              Codex sends the diff and the files it reads to OpenAI under your Codex account. Off by default.
            </Text>
            {cx.enabled && (
              <Box gap={2} marginLeft={2}>
                <Select key="codex-review" label="Cross-review" value={cx.review ? 'on' : 'off'} options={[{ value: 'on' }, { value: 'off' }]} onSelect={value => say(['review', value])} />
                <Select key="codex-rescue" label="Rescue" value={cx.rescue ? 'on' : 'off'} options={[{ value: 'on' }, { value: 'off' }]} onSelect={value => say(['rescue', value])} />
              </Box>
            )}
            <Text dimColor wrap="wrap">
              {isOn ? 'Cross-review: one read-only Codex review per turn before the advisor\'s final check. Rescue: one Codex task after a repeated error. ' : 'Acts only while team mode is on. '}
              Known --write and transfer forms ask. Runs this session: {track.codexRuns ?? 0}
            </Text>
          </Box>
        )
      })()}
      {agents.length > 0 && (
        <Box marginTop={1} flexDirection="column">
          <Text bold>AGENTS</Text>
          {agents.map(agent => (
            <Box key={`agent-${agent.id}`} gap={1} marginLeft={agent.parentId === undefined ? 0 : 2}>
              <Text color={AGENT_COLOR[agent.status]} dimColor={agent.status === 'idle'}>
                ●
              </Text>
              <Text dimColor>{agent.type.replace(/^smartworkbench:/, '')}</Text>
              <Text wrap="truncate-end">{model.cut(redact(agent.description), Math.max(10, width - 30))}</Text>
              <Text dimColor>{agent.status}</Text>
              <Button key={`agent-view-${agent.id}`} plain dimColor label="View" onPress={() => void viewAgent($, agent.id).then(why => { if (why) toast(why) })} />
            </Box>
          ))}
        </Box>
      )}
      <Box marginTop={1} flexDirection="column">
        <Text dimColor>Session model setting now: {row?.value || 'unknown'}</Text>
        <Text dimColor>
          Advisor reviews this session: {track.advisorRuns}
          {track.lastAdvisorAt !== undefined ? ` · last ${seconds(Math.max(0, (await $.clock.now()) - track.lastAdvisorAt))} ago` : ''}
        </Text>
        <Text dimColor wrap="wrap">
          Lead changes apply while team mode is on; agent changes from the next delegation. A lead effort other than default runs /effort, which
          Claude Code keeps as your default for that model.
        </Text>
      </Box>
    </Box>
  )
}

async function pane($: $, els: Els, width: number, rows: number): Promise<RenderElement> {
  const wb = await read($, wbAtom)
  const live = await read($, liveAtom)
  const { Box, Text, Button } = els
  const view: View = { els, wb, live, width, room: Math.max(8, rows - 6) }
  const tab = live.activeTab
  const body =
    tab === 'intent'
      ? intentTab($, view)
      : tab === 'context'
        ? await contextTab($, view)
        : tab === 'run'
          ? runTab($, view)
          : tab === 'team'
            ? await teamTab($, view)
            : evidenceTab($, view)

  return (
    <Box flexDirection="column">
      <Box gap={1}>
        {TABS.map((one, i) =>
          one === tab ? (
            <Button key={`tab-${one}`} hotkey={String(i + 1)} variant="primary" label={TAB_LABEL[one]} onPress={() => undefined} />
          ) : (
            <Button key={`tab-${one}`} hotkey={String(i + 1)} plain dimColor label={TAB_LABEL[one]} onPress={() => void setLive($, state => ({ ...state, activeTab: one }))} />
          ),
        )}
      </Box>
      {live.pinWarnings.length > 0 && (
        <Text color="warning" wrap="truncate-end">
          ⚠ {live.pinWarnings.join(' · ')}
        </Text>
      )}
      {body}
    </Box>
  )
}

// ---- hooks

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const sessionId = await $.session.id().catch(() => undefined)
    // Claude Code 2.1.334 may send session.start twice for one session (a plugin that finished loading after the session began hears it late), and older
    // versions send it once. The second one for the same session only refreshes what is safe: the start itself resets state a running loop, an open question,
    // a ledger session or a background agent depends on.
    // Without an id nothing says it is the same session, so every start is a whole one, as before.
    if (sessionId !== undefined && startedFor === sessionId) {
      await startRun?.catch(() => undefined)
      // The first start failed meanwhile: this one does the whole start instead of leaving the session without it.
      if (startedFor === sessionId) {
        isAskable = e.isInteractive !== false
        await registerSurface($)

        return next(e)
      }
    }
    startedFor = sessionId
    const run = (async () => {
      agentAnswers.clear()
      snapshotGen++
      snapshotPending = false
      snapshotDirty = false
      snapshotLast = ''
      deskCache = undefined
      appender = 'tee'
      feedMissed = 0
      isFeedNoted = false
      treeRoot = undefined
      treeBase = undefined
      treeOff = false
      treePrefix = undefined
      treeSlow = 0
      treeFailed = 0
      treeChain = Promise.resolve()
      graphMemo = undefined
      graphRunning = undefined
      bgAgents.clear()
      ledger = undefined
      await setLive($, current => ({ ...current, loop: undefined })).catch(() => undefined)
      await registerSurface($)
      if (sessionId) await setLive($, live => ({ ...live, sessionId }))
      isAskable = e.isInteractive !== false
      await startScope($, sessionId)
      await load($)
      await loadPolicy($)
      await refreshChecks($)
      // Team mode's agents, with this project's chosen models: available to Claude at all times,
      // the automatic reviews only while team mode is on.
      await registerRole($, 'explorer')
      await registerRole($, 'advisor')
      const codexPath = await detectCodex($)
      await setLive($, live => ({ ...live, codexPath }))
      await ledgerStart($).catch(() => undefined)
      // With the desktop app running and asked to, this session joins its always-on hub (the same join /swb live makes).
      startInbox($)
      if (isAskable) {
        const desk = await desktopState($)
        if (desk?.autoJoin && !liveServer) {
          // A slow or missing hub must not hold the session start for the whole join wait.
          await Promise.race([liveCommand($, `${desk.port}${desk.livePrompts ? '' : ' --no-prompts'}`).catch(() => undefined), $.clock.sleep(4000).catch(() => undefined)])
          scheduleSnapshot($)
          if (liveServer) $.ui.log(`SmartWorkbench: joined the desktop app's live view at ${liveServer.url}${desk.livePrompts ? ' (full prompts are shown there; /swb live --no-prompts to shorten them)' : ''}.`)
        }
      }

      if ((await read($, liveAtom)).policy?.audit) {
        const name = await $.process.run(['git', 'config', 'user.name'], { cwd: await $.session.root() }).catch(() => undefined)
        const user = name?.exitCode === 0 ? name.stdout.trim() : ''
        if (user) await setLive($, live => ({ ...live, user }))
        await audit($, 'session.start')
      }

      if (e.surface === null || e.surface === 'vscode') {
        $.ui.log('SmartWorkbench: no panel on this surface; the contract and guard still apply. Use /smartworkbench status.')
      }

    })()
    startRun = run
    try {
      await run
    } catch (error) {
      // A start that failed is done again by the next one (unless a newer session has begun since).
      if (startedFor === sessionId) startedFor = undefined
      throw error
    }

    return next(e)
  })

  // 2.1.333 also sends session.end when Claude Code restarts itself, and with the reason `unload` when this plugin is turned off or uninstalled: the next
  // start is a whole one, and an unloaded plugin stops what it started (the live view, the inbox poll, the snapshot timer).
  on('session.end', async ($, e, next) => {
    const ending = (e as { sessionId?: unknown }).sessionId
    // An end that arrives late for an earlier session leaves the newer session's start alone.
    if (typeof ending !== 'string' || ending === startedFor) {
      startedFor = undefined
      startRun = undefined
    }
    if (String((e as { reason?: unknown }).reason) === 'unload') {
      inboxGen++
      snapshotGen++
      await liveCommand($, 'stop').catch(() => undefined)
    }

    return next(e)
  })

  on('command.run', { command: 'smartworkbench' }, async ($, e) => runCommand($, e.args, e.origin))
  on('command.run', { command: 'swb' }, async ($, e) => runCommand($, e.args, e.origin))
  on('command.run', { command: 'workbench' }, async ($, e) => runCommand($, e.args, e.origin))

  // Adds the locked contract and the pins as context the model alone reads;
  // the prompt text is left as typed. On failure the prompt goes through unchanged.
  on('prompt.submit', async ($, e, next) => {
    const startedAt = await $.clock.now()
    await pull($)
    // A change another session or the desktop app made to the guard file is in force from this prompt on.
    await loadPolicy($, { onlyIfChanged: true }).catch(() => undefined)
    const wb = await read($, wbAtom)
    const { policy } = await read($, liveAtom)

    // Opt-in team rule: no work without a locked contract that says when it is done.
    if (policy?.requireContract && e.origin.kind !== 'plugin' && e.origin.kind !== 'task-notification' && !/^\/(?:swb|smartworkbench|workbench)(?:\s|$)/.test(e.text.trimStart()) && !(wb.task.locked && wb.task.goal.trim() !== '' && wb.task.doneConditions.length > 0)) {
      return { drop: `This project requires a locked SmartWorkbench contract with at least one done condition (${POLICY_PATH}: requireContract). Run /swb new, fill it in and Lock.` }
    }

    const { blocks: contract, warnings } = await injection($, wb)
    const codexPath = (await read($, liveAtom)).codexPath
    const codexConfig = codex.codexOf(wb.team)
    // Never inside a loop: a review per pass would run on the person's Codex account without anyone watching.
    const codexBlock = codex.isCodexOn(wb.team) && codexPath && !((await read($, liveAtom)).loop && e.origin.kind === 'plugin') ? [codex.codexContext(codexPath, codexConfig)] : []
    const blocks = wb.team?.enabled ? [...contract, crew.TEAM_CONTEXT, ...codexBlock] : contract
    // A prompt the person types takes the session back: a running loop ends (its own passes come from the Stop hook).
    // A loop whose first pass never went out (no turn.complete after the command) rides on that prompt instead.
    let loopBlocks: string[] = []
    // (A background agent's report is not the person: it neither ends a loop nor takes a loop's pass.)
    if (e.origin.kind !== 'plugin' && e.origin.kind !== 'task-notification' && !e.text.trimStart().startsWith('/')) {
      const { loop: running } = await read($, liveAtom)
      if (running?.pending) {
        loopBlocks = [loop.iterationPrompt(running)]
        await setLive($, current => ({ ...current, loop: current.loop && { ...current.loop, pending: false } }))
      } else if (running) {
        await setLive($, current => ({ ...current, loop: undefined }))
        await audit($, 'loop.cancel', { done: running.done })
        $.ui.toast('SmartWorkbench: Loop ended because you sent a prompt.')
      }
    }
    // A finished background advisor's report (stamped by the engine, so not something typed) starts a turn like any prompt, but the design
    // it gave belongs to it. A failed or stopped advisor gives none; each report counts once.
    const handedBack =
      wb.team?.enabled === true && e.origin.kind === 'task-notification' && e.text.trimStart().startsWith('<task-notification>')
        ? notificationsOf(e.text).flatMap(note => (note.task !== undefined && advisorTasks.delete(note.task) && note.status === 'completed' ? [note.task] : []))
        : []
    const carriesDesign = (e.origin.kind === 'plugin' && (await read($, liveAtom)).loop !== undefined) || crew.planWasApproved((await read($, liveAtom)).track ?? crew.EMPTY_TRACK) || handedBack.length > 0
    // The commit the turn starts from, for a Codex review of work that gets committed within the turn.
    const turnHead = wb.team?.enabled && codex.isCodexOn(wb.team) && codex.codexOf(wb.team).review ? (await gitOut($, ['rev-parse', 'HEAD']))?.trim() : undefined
    // A report delivered into a running turn starts nothing: the turn's design, edit count and starting commit stay, and the advisor's own
    // end (turn.complete) is what records its run. One that starts a turn is the advisor's run for it, which may not have ended yet.
    const isMidTurn = handedBack.length > 0 && e.turnId !== undefined
    if (!isMidTurn) {
      await updateTrack($, track => ({
        ...crew.turnStart(track, startedAt, carriesDesign),
        ...(handedBack.length > 0 ? { lastAdvisorAt: Math.max(track.lastAdvisorAt ?? 0, startedAt) } : {}),
        ...(turnHead && /^[0-9a-f]{7,40}$/.test(turnHead) ? { turnHead } : {}),
      }))
    }
    await setLive($, current => {
      const { turnResult: _done, ...rest } = current

      return { ...rest, pinWarnings: warnings }
    })

    if (warnings.length > 0) {
      $.ui.toast(`SmartWorkbench: ${warnings.join(', ')}`)
    }

    // Own work only, for checking the performance targets with --debug.
    $.ui.log(`SmartWorkbench timing: prompt.submit ${(await $.clock.now()) - startedAt}ms before the prompt went on`, { to: 'debug' })

    if (ledger) {
      await noteCommits($, 'prompt')
      ledger.turn++
      const goal = wb.task.goal.trim()
      if (goal !== '' && goal !== ledger.goal) {
        ledger.goal = goal
        await record($, 'contract', { goal, done: wb.task.doneConditions.map(one => one.text).join(' | ') })
      }
      await record($, 'prompt', { origin: e.origin.kind, text: e.text })
    }
    // Notices that background work ended (they arrive as prompts): each closes the task its ids name.
    // Only a prompt that is a notice from its first character: one the person typed or pasted among other words closes nothing.
    if (e.text.trimStart().startsWith('<task-notification>')) {
      for (const note of notificationsOf(e.text)) {
        await emit($, 'bg.end', { ...(note.toolUseId ? { id: note.toolUseId } : {}), ...(note.task ? { task: note.task } : {}), status: note.status, ...(note.ms !== undefined ? { ms: note.ms } : {}), by: 'note', ...(note.summary ? { summary: model.cut(redact(note.summary), 120) } : {}) }).catch(() => undefined)
      }
    }
    await emit($, 'prompt', { origin: e.origin.kind, text: model.cut(redact(scanned(e.text)).replace(/\s+/g, ' '), 120), ...promptOf(await read($, liveAtom), e.text), team: wb.team?.enabled === true, loop: loopBlocks.length > 0, codex: codex.isCodexOn(wb.team) })

    // A task with no done condition: a request the person typed gets the reminder to set them (a command, a loop pass, a background report and a locked contract do not).
    const nudge: string[] = []
    const typed = e.origin.kind !== 'plugin' && e.origin.kind !== 'task-notification' && !e.text.trimStart().startsWith('/') && !e.text.trimStart().startsWith('<task-notification>')
    // Not in a run nobody watches (`claude -p`): conditions set there would sit unreviewed, and the undo record does not outlive the session.
    if (typed && isAskable && loopBlocks.length === 0) {
      const live = await read($, liveAtom)
      if (!live.loop && suggest.shouldNudge(wb.task, live.conditionNudge, live.autoSet?.task)) {
        const { checks, hasCi } = await projectKinds($)
        nudge.push(suggest.nudgeText(checks, hasCi))
        await setLive($, current => ({ ...current, conditionNudge: { task: wb.task.id, asked: current.conditionNudge?.task === wb.task.id ? current.conditionNudge.asked + 1 : 1 } }))
      }
    }

    // A loop pass that rides on a typed prompt carries no Codex brief either.
    const kept = loopBlocks.length > 0 ? blocks.filter(one => !codexBlock.includes(one)) : blocks
    const all = [...kept, ...loopBlocks, ...nudge]

    return all.length === 0 ? next(e) : next({ ...e, context: [...(e.context ?? []), ...all] })
  }).catch(($, e, next) => next(e))

  on('tool.call', async ($, e, next) => {
    // This mod's own calls (its guard and confirmation questions) are not Claude's work.
    if (next.origin.plugin === $.plugin.name) {
      return next(e)
    }
    if (e.tool === PROPOSE_TOOL) {
      return propose($, e as unknown as Record<string, unknown>)
    }
    // Read-only and answered from paths the graph accepted: like the proposal tool it is not a call the guard classifies or the feed shows.
    if (e.tool === GRAPH_TOOL) {
      return importGraph($, e as unknown as Record<string, unknown>)
    }
    if (e.tool === EXPECT_TOOL) {
      return setConditionExpectation($, e as unknown as Record<string, unknown>)
    }
    if (e.tool === suggest.AUTO_TOOL) {
      return setDoneConditions($, e as unknown as Record<string, unknown>, e.agentId)
    }
    const hookStart = await $.clock.now()
    const isTeam = (await read($, wbAtom)).team?.enabled === true

    if (isTeam && e.tool === 'ExitPlanMode' && crew.needsPlanReview((await read($, liveAtom)).track ?? crew.EMPTY_TRACK)) {
      await updateTrack($, current => ({ ...current, planReviewDeniedAt: hookStart }))
      await audit($, 'team.plan-review-required')
      return { deny: crew.PLAN_REVIEW }
    }
    // Design first: a big edit needs a design from the advisor; asked once per turn so it can never deadlock.
    if (isTeam && e.agentId === undefined && model.isEditTool(e.tool)) {
      const cwd = await $.session.root()
      const input = e as unknown as Record<string, unknown>
      const target = input.file_path ?? input.notebook_path
      const file = typeof target === 'string' ? target : undefined
      const inside = file === undefined ? undefined : repoPath(file, cwd)
      const track = (await read($, liveAtom)).track ?? crew.EMPTY_TRACK

      if (inside !== undefined && crew.needsDesign(track, crew.isSmallEdit(track, inside, crew.editSize(e.tool, e as unknown as Record<string, unknown>)))) {
        await updateTrack($, current => ({ ...current, designDeniedAt: hookStart }))
        await audit($, 'team.design-required', { tool: e.tool })

        return { deny: crew.designFromEarlierTurn(track) ? crew.DESIGN_STALE : crew.DESIGN_FIRST }
      }
    }
    const wb = await read($, wbAtom)
    const live = await read($, liveAtom)
    const cwd = await $.session.root()
    const verdict = applyRule(classify(e.tool, e), live.policy ? matchRule(live.policy.rules, e.tool, e, cwd) : undefined)
    // Codex through the companion script: the person's team setting lets a read-only review (or a rescue task) run without
    // asking, once per turn. A write, a transfer, a paused session and a project rule that blocks still decide for themselves.
    const codexRun = e.tool === 'Bash' ? codex.codexCall(e.command) : undefined
    const codexConfig = codex.codexOf(wb.team)
    const isCodexUse = isTeam && codexConfig.enabled && codexRun !== undefined
    const heldTrack = live.track ?? crew.EMPTY_TRACK
    if (isCodexUse && verdict.category === 'codex-send' && !codexRun.write && (codexRun.op === 'task' ? codex.hasTaskedThisTurn(heldTrack) : codex.hasReviewedThisTurn(heldTrack, codexRun.base))) {
      await audit($, 'team.codex-repeat')

      return { deny: 'SmartWorkbench team mode: Codex already ran this turn; use its findings instead of running it again.' }
    }
    // Image generation is the one write allowed unasked: a plain task whose brief names one picture file under an asset folder.
    const isImage =
      isCodexUse &&
      codexRun.write &&
      verdict.category === 'codex-write' &&
      !wb.execution.isPaused &&
      typeof live.codexPath === 'string' &&
      e.tool === 'Bash' &&
      codex.isImageTask(e.command, live.codexPath)
    const isCodexAllowed =
      isImage ||
      (isCodexUse &&
        verdict.category === 'codex-send' &&
        !wb.execution.isPaused &&
        typeof live.codexPath === 'string' &&
        e.tool === 'Bash' &&
        // A review per pass would run on the person's Codex account with nobody watching, so inside a loop it is asked.
        live.loop === undefined &&
        codex.isPlainInvocation(e.command, live.codexPath) &&
        (codexRun.op === 'task' ? codexConfig.rescue : codexConfig.review))
    const policy = isCodexAllowed ? 'allow' : decide(verdict, profileOf(wb, live), wb.execution.isPaused)
    const startedAt = await $.clock.now()
    let call: ToolCallRecord = {
      id: e.tool_use_id ?? `call-${startedAt}-${(callSeq += 1)}`,
      tool: e.tool,
      summary: summarize(e.tool, e),
      risk: verdict.risk,
      policy,
      category: verdict.category,
      ...(verdict.reason ? { reason: isCodexAllowed ? 'allowed by the team Codex setting' : verdict.reason } : {}),
      outcome: 'running',
      startedAt,
      ...(e.agentId ? { agentId: e.agentId } : {}),
    }
    // The record is bookkeeping: if the store fails the decision below still stands, so a call to be asked about is asked about.
    await mutate($, current => model.recordCall(current, call)).catch(() => undefined)
    const sub = (e as unknown as Record<string, unknown>).subagent_type
    // "Allow for session" answers stand until the session ends, except while risky calls are paused.
    const scope = policy === 'ask' ? sessionScope(e.tool, e, verdict) : undefined
    const isSessionAllowed = scope !== undefined && !wb.execution.isPaused && (live.sessionAllows ?? []).some(one => one.key === scope.key)
    await emit($, 'tool.start', {
      id: call.id,
      tool: e.tool,
      summary: call.summary,
      category: verdict.category,
      risk: verdict.risk,
      policy: isSessionAllowed ? 'allow' : policy,
      ...(e.agentId ? { agent: e.agentId } : {}),
      ...(typeof sub === 'string' ? { subagent: sub } : {}),
      ...(codexRun ? { codex: codexRun.op, ...(codexRun.background ? { codexBg: true } : {}), ...(codexRun.write ? { codexWrite: true } : {}) } : {}),
      ...(e.tool === 'Agent' && typeof (e as unknown as Record<string, unknown>).prompt === 'string' ? promptOf(live, (e as unknown as Record<string, string>).prompt as string) : {}),
      ...(codexRun && e.tool === 'Bash' && !hidesCommand(e.command) ? promptOf(live, e.command) : {}),
      ...(e.tool === 'Workflow' ? workflowFields(live, e) : {}),
      ...pathField(live, e.tool, e),
      ...(e.tool !== 'Agent' && e.tool !== 'Workflow' && !codexRun && !NO_IO.has(verdict.category) && !hidesCommand(commandOf(e)) ? promptOf(live, inputText(e), 'toolIn') : {}),
    })

    if (policy === 'block') {
      await mutate($, current => model.recordCall(current, { ...call, outcome: 'blocked', durationMs: 0 }))
      await badge($, { ...call, outcome: 'blocked' })
      await audit($, 'guard.block', { id: call.id, tool: e.tool, input: call.summary, reason: verdict.reason, rule: verdict.category })
      await emit($, 'tool.end', { id: call.id, outcome: 'blocked', ms: 0 })

      return {
        deny: `SmartWorkbench blocked this ${e.tool} call: ${verdict.reason}. The user's guard policy forbids it; do not retry it another way. Ask the user if it is really needed.`,
      }
    }

    if (isSessionAllowed) {
      call = { ...call, policy: 'allow', sessionAllowed: true, reason: `${verdict.reason}; allowed for this session` }
      const allowed = call
      await mutate($, current => model.recordCall(current, allowed))
    } else if (policy === 'ask') {
      const options = scope ? ['Allow', 'Allow for session', 'Block'] : ['Allow', 'Block']
      const hint = scope ? ` ("Allow for session" stops asking for \`${model.cut(scope.label, 60)}\` until this session ends.)` : ''
      // The question is on screen in this window; a notification reaches the person who is looking at another one. It carries the tool and the reason, never the command.
      await notifyAsk($, verdict.reason, e.tool)
      const askedAt = await $.clock.now()
      const askId = `a-${call.id.slice(0, 20)}-${askedAt.toString(36)}`.slice(0, 40)
      const summary = model.cut(redact(scanned(call.summary)), 120)
      const remote = new Promise<{ allow: boolean; by: 'app' | 'web' }>(resolve => {
        pendingAsks.set(askId, { id: askId, callId: call.id, tool: e.tool, category: verdict.category, reason: verdict.reason, summary, openedAt: askedAt, remoteUntil: askedAt + REMOTE_ASK_MS, runsAtOpen: runCount, busyAtOpen: inFlight > 0, settle: resolve })
      })
      await emit($, 'ask.open', { id: askId, callId: call.id, tool: e.tool, reason: verdict.reason, summary, until: askedAt + REMOTE_ASK_MS })
      scheduleSnapshot($)
      const terminal = $.ui
        .ask(`SmartWorkbench: ${verdict.reason}. Allow ${e.tool}: ${call.summary.slice(0, 80)}?${hint} (The desktop app or the live page can answer once too; the first answer counts.)`, { header: 'Guard', options })
        .catch(() => 'Block')
      const first = await Promise.race([terminal.then(text => ({ text })), remote.then(r => ({ remote: r }))])
      const wasRemote = 'remote' in first
      pendingAsks.delete(askId)
      settledAsks.push(askId)
      if (settledAsks.length > 50) settledAsks.shift()
      const answer: string = 'text' in first ? first.text : first.remote.allow ? 'Allow' : 'Block'
      await emit($, 'ask.close', { id: askId, by: wasRemote ? first.remote.by : 'terminal', allow: answer !== 'Block' })
      scheduleSnapshot($)
      if (wasRemote) {
        // The session's own question cannot be taken back: whatever it is answered with later is not applied.
        void terminal.then(async () => {
          $.ui.toast('SmartWorkbench: that question was already answered from the desktop app or the live page; the answer given here was not applied.')
          await audit($, 'guard.ask-late', { id: call.id, tool: e.tool }).catch(() => undefined)
        })
      }

      if (answer !== 'Allow' && answer !== 'Allow for session') {
        const durationMs = (await $.clock.now()) - startedAt
        await mutate($, current => model.recordCall(current, { ...call, outcome: 'declined', durationMs }))
        await badge($, { ...call, outcome: 'declined' })
        await audit($, 'guard.ask', { id: call.id, tool: e.tool, input: call.summary, reason: verdict.reason, answer: 'declined', ...(wasRemote ? { by: first.remote.by } : {}) })
        await emit($, 'tool.end', { id: call.id, outcome: 'declined', ms: durationMs })

        return { deny: `The user declined this ${e.tool} call in SmartWorkbench (${verdict.reason}).` }
      }

      if (answer === 'Allow for session' && scope) {
        await allowForSession($, scope.key, scope.label)
      }
      await audit($, 'guard.ask', {
        id: call.id,
        tool: e.tool,
        input: call.summary,
        reason: verdict.reason,
        answer: answer === 'Allow' ? 'allowed' : 'allowed-session',
        ...(wasRemote ? { by: first.remote.by } : {}),
        ...(answer === 'Allow' || !scope ? {} : { scope: scope.label }),
      })
    }

    $.ui.log(`SmartWorkbench timing: tool.call guard ${(await $.clock.now()) - hookStart}ms for ${e.tool}`, { to: 'debug' })

    // An image run is allowed unasked, so what it changed is checked afterwards: warned about, never reverted.
    const isBackgroundImage = isImage && /\s--background\b/.test(e.command)
    const imageBefore = isImage && !isBackgroundImage ? await treeState($) : undefined

    // Anything that could write a command file counts, for the questions that wait for an answer from outside: a command or an MCP tool (which may leave a
    // process behind, so for an hour no answer from outside is taken), a file write (a watcher may run the new code), and Codex run in the background.
    if (e.tool === 'Bash' || e.tool.startsWith('mcp__') || EDIT_TOOL_NAMES.has(e.tool)) {
      runCount++
      const isOwnTool = e.tool.startsWith('mcp__smartworkbench__')
      const isBackground = e.tool === 'Bash' ? (e as unknown as { run_in_background?: unknown }).run_in_background === true || mayDetach(e.command) || codexRun?.background === true : e.tool.startsWith('mcp__') && !isOwnTool
      if (isBackground) lastBackgroundAt = await $.clock.now()
    }
    // A command that is not a plain look may change files: the tree is remembered before it runs, so what it changed can be told after.
    const mayChange = e.tool === 'Bash' && !SHORT_SAFE.test(e.command)
    if (mayChange && !treeBase && !treeOff) await refreshTree($)
    inFlight++
    // Allow still goes through Claude Code's own permission check beneath.
    const ran = await next(e).finally(() => {
      inFlight--
    })
    try {
    const endedAt = await $.clock.now()
    // Files the command changed get its end time, so an earlier passing check shows as stale (the command's own check is at the same time, which stays fresh).
    const touched = mayChange && ran.deny === undefined ? await refreshTree($) : []
    if (isImage && ran.deny === undefined) {
      const after = imageBefore ? await treeState($) : undefined
      const stray = imageBefore && after ? codex.strayWrites(imageBefore.stats, after.stats) : []
      if (isBackgroundImage) await audit($, 'codex.write-check', { id: call.id, skipped: 'background' }).catch(() => undefined)
      if (stray.length > 0) {
        const paths = stray.slice(0, 10).join(', ')
        await audit($, 'codex.write-check', { id: call.id, count: stray.length, paths }).catch(() => undefined)
        $.ui.toast(`SmartWorkbench: the Codex image run also changed files outside the image folders: ${model.cut(paths, 200)}. Nothing was reverted; check git diff.`)
      }
    }
    const isOk = ran.deny === undefined && ran.isError !== true
    const outcome = ran.deny !== undefined ? 'blocked' : isOk ? 'ok' : 'error'
    const kinds = e.tool === 'Bash' ? evidenceKindsOf(e.command, cwd) : []
    // A finished Workflow call only means the run started in the background; nothing here tells when or how it ends.
    const bg = e.tool === 'Workflow' && ran.deny === undefined && !ran.isError ? { workflowBg: true } : {}
    const agentOut = e.tool === 'Agent' && ran.deny === undefined && !ran.isError ? await agentOutput($, ran.result) : {}
    const toolOut = e.tool !== 'Agent' && e.tool !== 'Workflow' && !codexRun && !NO_IO.has(verdict.category) && !hidesCommand(commandOf(e)) && ran.deny === undefined && resultText(ran.result) !== '' ? promptOf(await read($, liveAtom), resultText(ran.result), 'toolOut') : {}
    const notebookPath = (e as unknown as Record<string, unknown>).notebook_path
    const rawPath =
      'file_path' in e && typeof e.file_path === 'string' ? e.file_path : typeof notebookPath === 'string' ? notebookPath : undefined
    const inRepo = rawPath === undefined ? undefined : repoPath(rawPath, cwd)
    const path = inRepo ?? rawPath
    if (ledger && isOk && path !== undefined && model.isEditTool(e.tool)) await record($, 'edit', { file: path, tool: e.tool })
    if (ledger && isOk && e.tool === 'Bash' && isGitCommit(e.command)) await noteCommits($, 'tool')
    // A Bash run that was interrupted or sent to the background has no known outcome: it neither counts as a failure nor clears one.
    const bashResult = e.tool === 'Bash' && !ran.isError ? (ran.result as { interrupted?: boolean; backgroundTaskId?: string } | undefined) : undefined
    const isUnsettled = bashResult?.interrupted === true || bashResult?.backgroundTaskId !== undefined
    // The call came back but work goes on: the live view keeps it open until a notice says it ended.
    const bgRun = ran.deny === undefined ? backgroundOf(e.tool, e, ran.result, !ran.isError) : null
    if (bgRun?.btype === 'agent' && bgRun.task) {
      bgAgents.add(bgRun.task)
      if (bgAgents.size > 100) bgAgents.delete(bgAgents.values().next().value as string)
    }
    if (bgRun) await emit($, 'bg.start', { id: call.id, ...(bgRun.task ? { task: bgRun.task } : {}), tool: e.tool.slice(0, 40), btype: bgRun.btype, summary: model.cut(call.summary, 120), ...(e.agentId ? { agent: e.agentId } : {}) })

    const streams = e.tool === 'Bash' && !isUnsettled && kinds.length > 0 ? outputStreams(ran.result, (ran as { text?: unknown }).text) : []
    const fresh: EvidenceRecord[] = []
    await mutate($, current => {
      let updated = model.recordCall(current, { ...call, outcome, durationMs: endedAt - startedAt })

      if (kinds.length > 0 && e.tool === 'Bash' && ran.deny === undefined) {
        // One record per kind a command runs; the first keeps the call id, which the badge and the counts look up.
        kinds.forEach((kind, i) => {
          // The exit code decides when it can; when a pipe hid it, a build tool's closing line or a test run's own summary decides.
          // A failure either shows wins; a test pass needs both of its numbers (see readTestRun).
          const read = kind === 'test' && !isUnsettled ? readTestRun(e.command, streams) : undefined
          // A test run that ran no test (a filter that matched nothing) exited 0 but proves nothing: it is a run without a verdict.
          const ranNone = kind === 'test' && isOk && !isUnsettled && ranNoTests(e.command, streams)
          const ok = isUnsettled || ranNone ? null : (checkOutcome(e.command, kind, isOk) ?? (read?.ok === false ? false : (outcomeFromOutput(e.command, kind, streams, isOk) ?? read?.ok ?? null)))
          // The counts the run's own summary line shows, for a test run that finished: what a condition's expectation is judged by.
          const facts = read?.facts
          const record: EvidenceRecord = { id: i === 0 ? call.id : `${call.id}#${kind}`, kind, command: hidesCommand(e.command) ? HIDDEN_SUMMARY : e.command.slice(0, 200), ok, at: endedAt, ...(facts ? { facts } : {}), ...(isUnsettled ? { unsettled: true as const } : {}) }
          updated = model.addEvidence(updated, record)
          fresh.push(record)
        })
      }

      updated = model.stampEdits(updated, touched, endedAt)

      // A file outside the project is neither pinned nor counted as the task's change: it must not trigger the final check or stale a passing test.
      return path && isOk && (inRepo !== undefined || !EDIT_TOOL_NAMES.has(e.tool)) ? model.observe(updated, e.tool, path, endedAt) : updated
    })

    for (const record of fresh) await emit($, 'evidence', { id: record.id, ekind: record.kind, command: model.cut(redact(scanned(record.command)), 120), ok: record.ok })
    if (fresh.length > 0) await emitState($)

    if (isTeam && isOk && e.agentId === undefined && inRepo !== undefined && model.isEditTool(e.tool)) {
      const lines = crew.editSize(e.tool, e as unknown as Record<string, unknown>).lines
      await updateTrack($, track => crew.noteEdit(track, inRepo, lines))
    }
    if (isTeam && isOk && e.tool === 'ExitPlanMode') {
      await updateTrack($, track => ({ ...track, planApprovedAt: endedAt }))
    }

    if (isOk && path === POLICY_PATH && model.isEditTool(e.tool)) {
      await loadPolicy($)
    }

    if (isTeam && codexRun?.op === 'task' && ran.deny === undefined) {
      const isImageRun = codexRun.write && typeof live.codexPath === 'string' && codex.isImageTask(e.command, live.codexPath)
      await updateTrack($, track => (isImageRun ? track : codex.codexTasked(track, endedAt)))
    }
    if (isTeam && isOk && codexRun && (codexRun.op === 'review' || codexRun.op === 'adversarial-review')) {
      await updateTrack($, track => codex.codexRan(track, endedAt, codexRun.base))
      await audit($, 'team.codex-review', { id: call.id })
    }

    if (e.tool === 'Agent') redrawAgents($, live)
    if (e.tool === 'Agent' && e.subagent_type === crew.ADVISOR && isOk) {
      const launched = (ran.result as { agentId?: unknown } | undefined)?.agentId
      if ((e as unknown as { run_in_background?: unknown }).run_in_background === true && typeof launched === 'string') {
        // Launching a background advisor is not its review: the design and final-check gates open when its run ends.
        backgroundAdvisors.set(launched, { id: call.id, description: String(e.description ?? '') })
        advisorTasks.add(launched)
        if (advisorTasks.size > 50) advisorTasks.delete(advisorTasks.values().next().value as string)
      } else {
        await updateTrack($, track => crew.advisorRan(track, endedAt))
        await audit($, 'team.advisor', { id: call.id, description: e.description })
      }
    } else if (isTeam && e.agentId === undefined && ran.deny === undefined && !isUnsettled && e.tool !== 'Agent' && e.tool !== 'Workflow') {
      const key = crew.failureKey(e.tool, e as unknown as Record<string, unknown>)
      let nudge = false
      const track = await updateTrack($, current => {
        const result = crew.trackResult(current, key, isOk)
        nudge = result.nudge
        return result.track
      })
      if (nudge) {
        await audit($, 'team.repeat-error', { tool: e.tool, input: call.summary, count: track.failures[key] ?? 0 })
        // This branch returns early, so the badge and the end of the call are recorded here.
        await badge($, { ...call, outcome })
        await emit($, 'tool.end', { id: call.id, outcome, ms: endedAt - startedAt, ...agentOut, ...toolOut, ...bg })
        return { ...ran, context: [...(ran.context ?? []), crew.repeatNudge(track.failures[key] ?? crew.REPEAT_LIMIT)] }
      }
    }
    await badge($, { ...call, outcome })
    await emit($, 'tool.end', { id: call.id, outcome, ms: endedAt - startedAt, ...agentOut, ...toolOut, ...bg })

    return ran
    } catch {
      // The call already ran; a failure in the records after it must not run it a second time. The live view is told it ended.
      await emit($, 'tool.end', { id: call.id, outcome: ran.deny === undefined && ran.isError !== true ? 'ok' : 'error', ms: 0 }).catch(() => undefined)
      return ran
    }
  }).catch(($, e, next) => {
    if (next.called) {
      return next(e)
    }
    // The guard failed before deciding: high-risk calls fail closed, the rest go on as usual.
    try {
      return classify(e.tool, e).risk === 'high' ? { deny: 'SmartWorkbench guard failed; high-risk call not run.' } : next(e)
    } catch {
      return { deny: 'SmartWorkbench guard failed; call not run.' }
    }
  })

  // A rate-limit window moved (also mid-turn, or when another session spent from the account).
  on('session.measure', async ($, e, next) => {
    const ran = await next(e)
    // After the engine's own answer: a failure here must not run the handlers below a second time through the catch.
    try {
      if (Array.isArray(e.changed) && e.changed.includes('rateLimits')) {
        const limits = rateWindowsOf(e.rateLimits)
        await setLive($, live => ({ ...live, rateLimits: limits }))
        await emitState($)
      }
    } catch {
      // The display is optional.
    }

    return ran
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    const ran = await next(e)
    // A session the app started after it may not have changed anything yet; the end of a turn is a good time to show where it stands.
    scheduleSnapshot($)

    if (e.agentId !== undefined) {
      const advisor = backgroundAdvisors.get(e.agentId)
      if (advisor) {
        backgroundAdvisors.delete(e.agentId)
        // A run the person interrupted is not a review: it opens no gate.
        if (e.isAborted !== true) {
          const at = await $.clock.now()
          await updateTrack($, track => crew.advisorRan(track, at))
          await audit($, 'team.advisor', { id: advisor.id, description: advisor.description, background: true })
        }
      }
      redrawAgents($, await read($, liveAtom))
      await emit($, 'turn.agent', { agent: e.agentId, ...usageOf(e.usage) })
      // The agent's own turn is over: a second end signal for the live page's list, which a notice's status overrides when it comes.
      if (bgAgents.delete(e.agentId)) await emit($, 'bg.end', { task: e.agentId, status: 'other', by: 'turn' })
      if (typeof e.answer === 'string' && e.answer !== '') {
        agentAnswers.set(e.agentId, promptOf(await read($, liveAtom), e.answer, 'output'))
        if (agentAnswers.size > 50) agentAnswers.delete(agentAnswers.keys().next().value as string)
      }

      return ran
    }

    if (ledger && typeof e.answer === 'string' && e.answer !== '') await record($, 'reply', { text: e.answer })
    if (ledger) await noteCommits($, 'turn')
    const ctx = await refreshUsage($).catch(() => ({}))
    await emit($, 'turn', { aborted: e.isAborted === true, ...ctx, ...usageOf(e.usage) })
    await emitState($)

    // The loop's first pass: a command cannot submit a prompt, the end of its turn can.
    // Not awaited: submit returns when the pass's turn ends, and this hook must not wait for a whole loop.
    const waiting = (await read($, liveAtom)).loop
    if (waiting?.pending && !e.isAborted) {
      await setLive($, current => ({ ...current, loop: current.loop && { ...current.loop, pending: false } }))
      await audit($, 'loop.start', { items: waiting.items.length, limit: waiting.limit ?? 'inf' }).catch(() => undefined)
      void Promise.resolve($.prompt.submit({ text: loop.iterationPrompt(waiting) })).catch(async () => {
        await setLive($, current => ({ ...current, loop: current.loop && { ...current.loop, pending: true } })).catch(() => undefined)
      })
    }

    // Esc takes the session back: a loop running (or set and waiting for pass 1) ends here, since an aborted turn sends no Stop.
    if (e.isAborted) {
      const running = (await read($, liveAtom)).loop
      if (running) {
        await setLive($, current => ({ ...current, loop: undefined }))
        await audit($, 'loop.stop', { done: running.done, by: 'abort' }).catch(() => undefined)
        if (running.pending) $.ui.toast('SmartWorkbench: Loop cancelled before pass 1 because the turn was interrupted.')
      }
    }

    const queued = (await read($, liveAtom)).pendingPrompt
    if (queued && !e.isAborted) {
      await setLive($, current => ({ ...current, pendingPrompt: undefined }))
      void Promise.resolve($.prompt.submit({ text: queued })).catch(() => undefined)
    }

    // Changed regions against HEAD, so the Evidence tab can say which ones a check has seen.
    // Files written since the last command (a background run, an editor) count as changed now.
    const writtenSince = await refreshTree($)
    if (writtenSince.length > 0) {
      const at = await $.clock.now()
      await mutate($, current => model.stampEdits(current, writtenSince, at))
    }
    const diff = await $.process.run(['git', '-c', 'core.quotePath=false', 'diff', '-U0', '--relative', '--no-color', '--no-ext-diff', 'HEAD'], { cwd: await $.session.root() }).catch(() => undefined)
    if (diff?.exitCode === 0) {
      const parsed = parseDiff(diff.stdout)
      await mutate($, current => model.applyDiff(current, parsed))
    }

    const wb = await read($, wbAtom)
    if (wb.task.goal.trim() !== '' && wb.task.doneConditions.length > 0 && !e.isAborted) {
      const lastEdit = lastCheckedEdit(wb.changed)
      const summary = turnSummary(wb.task, wb.evidence, lastEdit)
      const { met, total } = completionOf(wb.task, wb.evidence, lastEdit)
      const failing = wb.task.doneConditions.filter(one => statusOf(one, wb.evidence, lastEdit) === 'failed').length
      await setLive($, live => ({ ...live, lastSummary: summary, turnResult: { met, total, failing } }))
      // A log row is one line; each line of the summary gets its own.
      for (const line of summary.split('\n')) {
        $.ui.log(line)
      }
    }

    return ran
  }).catch(($, e, next) => next(e))

  // Two things can hold a turn here, in this order: team mode's final check (a turn that
  // changed code ends only after the advisor saw it, asked once per stop), then the loop's
  // next pass. A loop pass is counted only when the turn really ends.
  on('classic.Stop', async ($, e, next) => {
    const result = await next(e)
    const wb = await read($, wbAtom)
    const live = await read($, liveAtom)
    const running = live.loop
    // A done condition whose expectation the last check did not meet holds the finish once per run; a stop that follows a hold is not held again.
    const unmet = e.stop_hook_active && !running?.continuing ? [] : unmetExpectations(wb).filter(one => !live.expectHeld?.includes(one.rec))
    const heldText = unmet.length > 0 ? expectHoldReason(unmet) : ''
    // The answer of this stop. A hold is remembered only when a block really leaves with it; a hold that was for the expectation alone is
    // remembered as such, so the stop after it is not taken for a repeat of the team's final check.
    const leave = async (block: string | undefined, isExpectOnly: boolean) => {
      if (unmet.length > 0 && block !== undefined) {
        await setLive($, current => ({ ...current, expectHeld: [...(current.expectHeld ?? []), ...unmet.map(one => one.rec)].slice(-30), expectHoldOnly: isExpectOnly }))
        await audit($, 'contract.expect-hold', { ids: unmet.map(one => one.id) })
      } else if (live.expectHoldOnly) {
        await setLive($, current => ({ ...current, expectHoldOnly: undefined }))
      }

      // A reason the inner handlers already gave stays: the two are told together.
      return block === undefined ? result : { ...result, block: typeof result.block === 'string' && result.block !== '' ? `${result.block} ${block}` : block }
    }

    if (wb.team?.enabled) {
      // A stop right after the loop held the turn starts a new pass, not a repeat of the same stop.
      const isRepeat = e.stop_hook_active && !running?.continuing && live.expectHoldOnly !== true
      const held = live.track ?? crew.EMPTY_TRACK
      // Later loop passes never go through prompt.submit, so the turn start is the start of this pass.
      const track = running?.passAt === undefined ? held : { ...held, turnStartedAt: Math.max(held.turnStartedAt ?? 0, running.passAt) }

      if (crew.needsFinalCheck(track, lastCheckedEdit(wb.changed), isRepeat)) {
        if (running?.continuing) await setLive($, current => ({ ...current, loop: current.loop && { ...current.loop, continuing: false } }))
        await audit($, 'team.final-check-required')

        const canCodex = codex.isCodexOn(wb.team) && codex.codexOf(wb.team).review && !!live.codexPath && !running
        // Work committed within the turn leaves a clean tree: the review then compares against the commit the turn started from.
        const nowHead = canCodex && track.turnHead ? (await gitOut($, ['rev-parse', 'HEAD']))?.trim() : undefined
        const isCommitted = nowHead !== undefined && nowHead !== track.turnHead
        // A plain review already run this turn may have seen an empty diff: the review of the commits is still asked for, once.
        const wantsCodex = canCodex && (!codex.hasReviewedThisTurn(track) || (isCommitted && !codex.hasReviewedThisTurn(track, true)))
        const codexBase = wantsCodex && track.turnHead && isCommitted && live.codexPath ? { path: live.codexPath, sha: track.turnHead } : undefined

        return leave(`${crew.finalCheckReason(wb.task.goal, wb.task.doneConditions.map(one => one.text), wantsCodex, codexBase)}${heldText ? ` ${heldText}` : ''}`, false)
      }
    }

    // The command's own turn ends before pass 1 went out; that stop is not a pass.
    if (!running || running.pending) return leave(heldText || undefined, true)

    const lastEdit = lastAnyEdit(wb.changed)
    // An infinite loop that only edits through the shell still counts as working when the git working tree changed.
    const hash = running.limit === null ? await workTreeHash($) : undefined
    const isTreeChanged = hash !== undefined && running.treeHash !== undefined && hash !== running.treeHash
    const step = loop.advance(running, (lastEdit !== undefined && lastEdit >= (running.passAt ?? 0)) || isTreeChanged, await $.clock.now(), hash)
    // A /swb loop stop that came in while this hook awaited must stay stopped.
    let isGone = false
    await setLive($, current => {
      isGone = current.loop?.startedAt !== running.startedAt
      return isGone ? current : { ...current, loop: step.loop }
    })
    if (isGone) return result
    await updateTrack($, ({ turnEdits: _passEdits, ...track }) => track)
    await audit($, step.loop ? 'loop.pass' : 'loop.done', { done: running.done + 1 }).catch(() => undefined)
    if (step.text) $.ui.toast(`SmartWorkbench: ${step.text}`)

    return step.reason ? leave(`${step.reason}${heldText ? ` ${heldText}` : ''}`, false) : leave(heldText || undefined, true)
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    if (e.surface === 'mobile') {
      const { Markdown } = $.ui.resolve(e)
      const text = model.bandText(await read($, wbAtom), await read($, liveAtom))

      return <Markdown text={'```\n' + text + '\n```\nOpen the session in a terminal or the desktop app to edit.'} />
    }

    return pane($, $.ui.resolve(e), Math.max(24, e.props.bodyColumns ?? 48), e.viewport?.rows ?? 30)
  })

  // Keeps the engine's own tool row and adds one line of risk, policy and evidence under it.
  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    const row = await next(e)
    const id = e.props.tool_use_id
    const text = (await read($, badgesAtom))[id]
    const isFailed = e.props.isErrored && !e.props.isRunning && !e.props.isInterrupted && e.props.tool !== PROPOSE_TOOL && e.props.tool !== GRAPH_TOOL && e.props.tool !== EXPECT_TOOL && e.props.tool !== suggest.AUTO_TOOL

    if (text === undefined && !isFailed) {
      return row
    }

    const { Box, Text, Button } = $.ui.resolve(e)
    const color = text && /Blocked|Declined|failed/.test(text) ? 'error' : text && /passed/.test(text) ? 'success' : 'warning'
    const input = (e.props.input ?? {}) as Record<string, unknown>
    const summary = summarize(e.props.tool, input)
    const command = typeof input.command === 'string' ? input.command : undefined
    const isCounted = (await read($, wbAtom)).evidence.some(one => one.id === id)

    return (
      <Box flexDirection="column">
        {row}
        {text !== undefined && (
          <Text color={color} dimColor wrap="truncate-end">
            {'  '}
            {text}
          </Text>
        )}
        {isFailed && (
          <Box gap={1} marginLeft={2}>
            <Button key={`explain-${id}`} plain dimColor label="Explain" onPress={() => void explainCall($, e.props.tool, summary)} />
            {!hidesCommand(summary) && <Button key={`retry-${id}`} plain dimColor label="Retry" onPress={() => void retryCall($, e.props.tool, summary)} />}
            {command !== undefined && !isCounted && !hidesCommand(command) && !hidesCommand(summary) && (
              <Button key={`count-${id}`} plain dimColor label="Add evidence" onPress={() => void countAsCheck($, id, command, false)} />
            )}
          </Box>
        )}
      </Box>
    )
  }).catch(($, e, next) => next(e))

  // Composes with whatever else draws the band: ours goes under it, never over it.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const below = await next(e)
    const wb = await read($, wbAtom)

    if (e.props.hasSurvey || (wb.task.goal.trim() === '' && wb.context.pins.length === 0)) {
      return below
    }

    const live = await read($, liveAtom)
    const { Box, Text, Button } = $.ui.resolve(e)
    const { isComplete } = completionOf(wb.task, wb.evidence, lastCheckedEdit(wb.changed))

    return (
      <Box flexDirection="column">
        {below}
        <Box gap={1}>
          <Text color={isComplete ? 'success' : wb.task.locked ? 'claude' : undefined} dimColor={!wb.task.locked} wrap="truncate-end">
            {model.bandText(wb, live)}
          </Text>
          <Button key="wb-open" plain label="Open" onPress={() => void openPane($)} />
        </Box>
        {live.turnResult && live.turnResult.total > 0 && live.turnResult.met < live.turnResult.total && (
          <Box gap={1}>
            <Text color="warning">
              Turn ended INCOMPLETE · {live.turnResult.met}/{live.turnResult.total} done
              {live.turnResult.failing > 0 ? ` · ${live.turnResult.failing} failing` : ''}
            </Text>
            <Button
              key="wb-fix"
              plain
              label={live.turnResult.failing > 0 ? 'Fix failures' : 'Ask Claude to finish'}
              onPress={() => void clearTurnResult($).then(() => askToFinish($, wb))}
            />
            <Button key="wb-waive" plain dimColor label="Waive" onPress={() => void waiveFromBand($)} />
            <Button key="wb-evidence" plain dimColor label="Open evidence" onPress={() => void openPane($, 'evidence')} />
            <Button key="wb-dismiss" plain dimColor label="×" onPress={() => void clearTurnResult($)} />
          </Box>
        )}
      </Box>
    )
  })
}
