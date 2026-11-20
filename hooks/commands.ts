// The words of /swb that read and change the task contract without a panel or a question: goal, constraint, nongoal, done, pin, unpin,
// proposals, approve, reject, pause, resume. This file holds what has no state: who may do what, how a number or an id names an item,
// how the text after a word is read, and the one-line lists. hooks/register.tsx runs them against the workbench.
import type { ContextPin, EvidenceKind, Proposal, Task, Workbench } from '../types'
import { cut } from './model'
import { redact } from './risk'

export const CONTRACT_WORDS: ReadonlySet<string> = new Set(['goal', 'constraint', 'nongoal', 'done', 'pin', 'unpin', 'proposals', 'approve', 'reject', 'pause', 'resume'])

const LINK_KINDS: readonly string[] = ['test', 'build', 'typecheck', 'lint', 'ci']

export type OriginLike = { kind: string } | undefined

// A host that gives no origin is not taken for the person: the command only reads.
export const originKind = (origin: OriginLike): string => origin?.kind ?? 'unknown'
// The person at the prompt, or the host that runs their session (claude -p, the Agent SDK): may do everything.
export const isPerson = (kind: string): boolean => kind === 'composer' || kind === 'sdk'
// Also the person's Remote Control client: may edit the contract, pause and reject, but is asked before approving a change or resuming the guard.
export const mayEdit = (kind: string): boolean => isPerson(kind) || kind === 'bridge'

export const RANK: Record<string, number> = { off: -1, permissive: 0, balanced: 1, strict: 2 }

export const LOCKED = 'The contract is locked; unlock it (/swb unlock) to edit it, or approve a proposal.'

export const refused = (word: string, kind: string): string => `/swb ${word} changes the contract or the guard and runs only when typed by you (origin: ${kind}).`

// One word and the rest of the line.
export function splitWord(text: string): { word: string; rest: string } {
  const trimmed = text.trim()
  const word = trimmed.split(/\s+/)[0] ?? ''

  return { word: word.toLowerCase(), rest: trimmed.slice(word.length).trim() }
}

/** An item by its number in the list that was shown (from 1) or by its id; the id is checked first. */
export function refIndex(arg: string, ids: readonly string[], noun: string, listCommand: string): { index: number } | { error: string } {
  const word = arg.trim().split(/\s+/)[0] ?? ''
  if (word === '') return { error: `Say which ${noun}: its number or its id (${listCommand}).` }
  const byId = word === '' ? -1 : ids.indexOf(word)
  if (byId >= 0) return { index: byId }
  if (/^\d+$/.test(word)) {
    const n = Number(word)
    if (n >= 1 && n <= ids.length) return { index: n - 1 }

    return { error: `No ${noun} ${n} (there ${ids.length === 1 ? 'is' : 'are'} ${ids.length}; ${listCommand}).` }
  }

  return { error: `No ${noun} "${cut(redact(word), 40)}" (${listCommand}).` }
}

/** `<text> [--link test|build|typecheck|lint|ci|none]`: the flag only at the end. */
export function parseDoneAdd(rest: string): { text: string; link?: EvidenceKind | 'none' } | { error: string } {
  const flag = /(?:^|\s)--link(?:=|\s+)(\S+)\s*$/.exec(rest)
  const text = (flag ? rest.slice(0, flag.index) : rest).trim()
  if (text === '') return { error: 'Usage: /swb done add <text> [--link test|build|typecheck|lint|ci|none]' }
  if (!flag) return { text }
  const link = flag[1] ?? ''
  if (link !== 'none' && !LINK_KINDS.includes(link)) return { error: `--link must be one of ${[...LINK_KINDS, 'none'].join(', ')}.` }

  return { text, link: link as EvidenceKind | 'none' }
}

const say = (text: string, width = 100): string => cut(redact(text.replace(/\s+/g, ' ')), width)

export function constraintLines(task: Task): string[] {
  return task.constraints.map((one, i) => `${i + 1}. ${one.id} [${one.priority}${one.isActive ? '' : ', off'}] ${say(one.text, 120)}`)
}

export function nonGoalLines(task: Task): string[] {
  return task.nonGoals.map((one, i) => `${i + 1}. ${say(one, 120)}`)
}

export function conditionLines(task: Task): string[] {
  return task.doneConditions.map((one, i) => `${i + 1}. ${one.id} ${say(one.text, 120)} (${one.link ?? 'by hand'})`)
}

export function pinText(one: ContextPin): string {
  return one.kind === 'file' ? `${one.path}${one.lines ? `:${one.lines.from}-${one.lines.to}` : ''}` : `note: ${say(one.text, 80)}`
}

export function pinLines(pins: readonly ContextPin[]): string[] {
  return pins.map((one, i) => `${i + 1}. ${one.id} ${pinText(one)}${one.kind === 'file' ? ` (${one.mode})` : ''}`)
}

export const openProposals = (wb: Workbench): Proposal[] => (wb.proposals ?? []).filter(one => one.status === 'open')

export function proposalText(one: Proposal): string {
  return `${one.change.replace(/_/g, ' ')}: "${say(one.text ?? one.target ?? '', 100)}"`
}

export function proposalLines(wb: Workbench): string[] {
  return openProposals(wb).map((one, i) => `${i + 1}. ${one.id} ${proposalText(one)} - ${say(one.reason, 100)}`)
}

/** A list as the text a command prints: a title, then one item per line. */
export function listed(title: string, lines: readonly string[], empty: string): string {
  return lines.length === 0 ? empty : [`${title}:`, ...lines].join('\n')
}
