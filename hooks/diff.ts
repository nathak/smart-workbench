import type { Changed, EvidenceRecord, Hunk } from '../types'
import { affectsChecks } from './files'

export type ParsedDiff = { hunks: Record<string, Hunk[]>; added: number; removed: number }

// git quotes a path with unusual characters in C style ("a\\303\\244.ts"): back to the real name.
export function unquotePath(text: string): string {
  if (text.length < 2 || !text.startsWith('"') || !text.endsWith('"')) return text
  const body = text.slice(1, -1)
  const bytes: number[] = []
  const encoder = new TextEncoder()
  for (let i = 0; i < body.length; i++) {
    const c = body.charAt(i)
    if (c !== '\\') {
      bytes.push(...encoder.encode(c))
      continue
    }
    const octal = /^[0-7]{1,3}/.exec(body.slice(i + 1))
    if (octal) {
      bytes.push(parseInt(octal[0], 8))
      i += octal[0].length
    } else {
      const next = body.charAt(++i)
      bytes.push(...encoder.encode(next === 'n' ? '\n' : next === 't' ? '\t' : next))
    }
  }

  return new TextDecoder().decode(Uint8Array.from(bytes))
}

// Reads `git diff -U0` output: per file, each changed region in the new file's lines.
export function parseDiff(text: string): ParsedDiff {
  const hunks: Record<string, Hunk[]> = {}
  let file: string | undefined
  let current: Hunk | undefined
  // The ---/+++ lines name the files only before the first hunk; after it they are a deleted "-- x" or an added "++ x".
  let inHeader = false
  let added = 0
  let removed = 0

  for (const line of text.split('\n')) {
    if (line.startsWith('diff --git ')) {
      file = undefined
      current = undefined
      inHeader = true
    } else if (inHeader && line.startsWith('+++ ')) {
      const target = unquotePath(line.slice(4).trim().replace(/\t.*$/, ''))
      file = target === '/dev/null' ? undefined : target.replace(/^b\//, '')
      if (file) hunks[file] = hunks[file] ?? []
    } else if (inHeader && line.startsWith('--- ')) {
      // The old side; a deleted file keeps its old name.
      const source = unquotePath(line.slice(4).trim().replace(/\t.*$/, '')).replace(/^a\//, '')
      if (source !== '/dev/null') file = source
    } else if (line.startsWith('@@')) {
      inHeader = false
      const match = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line)
      if (!match || !file) continue
      const start = Number(match[2])
      const count = match[3] === undefined ? 1 : Number(match[3])
      current = { from: Math.max(1, start), to: Math.max(1, count === 0 ? start : start + count - 1), added: 0, removed: 0 }
      ;(hunks[file] = hunks[file] ?? []).push(current)
    } else if (current && line.startsWith('+')) {
      current.added += 1
      added += 1
    } else if (current && line.startsWith('-')) {
      current.removed += 1
      removed += 1
    }
  }

  return { hunks, added, removed }
}

export function hunkLabel(hunks: readonly Hunk[], max = 3): string {
  const ranges = hunks.map(one => (one.added === 0 ? `L${one.from} (del)` : one.from === one.to ? `L${one.from}` : `L${one.from}-${one.to}`))

  return ranges.length > max ? `${ranges.slice(0, max).join(', ')} +${ranges.length - max}` : ranges.join(', ')
}

// The most recent edit of any file, docs and generated files included: what a loop pass counts as work.
export function lastEdit(changed: Changed): number | undefined {
  const times = Object.values(changed.edits ?? {})

  return times.length === 0 ? undefined : Math.max(...times)
}

// The most recent edit that a check should have seen: docs and generated files do not count.
export function lastCheckedEdit(changed: Changed): number | undefined {
  const times = Object.entries(changed.edits ?? {})
    .filter(([path]) => affectsChecks(path))
    .map(([, at]) => at)

  return times.length === 0 ? undefined : Math.max(...times)
}

// What a passing check may prove of a changed file: a test, a type check, a build or CI. A passing lint says nothing of what the code does.
const PROVES = new Set<string>(['test', 'typecheck', 'build', 'ci'])

export type Coverage = {
  path: string
  hunks: Hunk[]
  editedAt?: number
  // The latest passing check that ran after this file's last edit, if any.
  provenBy?: EvidenceRecord
  // A check failed after the last edit and nothing has passed since.
  failedBy?: EvidenceRecord
  state: 'proven' | 'failing' | 'unproven' | 'untracked' | 'docs'
}

// Which changed regions have a check behind them: a check counts for a file when it ran after that file's last edit.
export function coverageOf(changed: Changed, evidence: readonly EvidenceRecord[]): Coverage[] {
  const paths = [...new Set([...changed.files, ...Object.keys(changed.hunks ?? {})])]

  return paths.map(path => {
    const hunks = changed.hunks?.[path] ?? []
    const editedAt = changed.edits?.[path]

    if (!affectsChecks(path)) {
      return { path, hunks, ...(editedAt !== undefined ? { editedAt } : {}), state: 'docs' as const }
    }
    if (editedAt === undefined) {
      return { path, hunks, state: 'untracked' as const }
    }

    // A run that was interrupted or sent to the background (unsettled) says nothing; a run that finished without a verdict (ok null) does not prove anything either, but it ends the failure before it.
    const after = evidence.filter(one => one.at >= editedAt && (one.ok !== null || one.unsettled !== true))
    // The latest result of each kind of check: a passing lint run does not hide a failing test run.
    const latestByKind = new Map<string, EvidenceRecord>()
    for (const one of after) latestByKind.set(one.kind, one)
    const latest = [...latestByKind.values()]
    const failing = latest.filter(one => one.ok === false).sort((a, b) => a.at - b.at)
    // A failure that a later run of its kind left undecided is no longer shown as failing, and still keeps the file from counting as proven.
    // (Only when the last verdict of that kind was the failure: one a passing run already resolved is history.)
    const isCleared = latest.some(one => one.ok === null && [...after].reverse().find(two => two.kind === one.kind && two.ok !== null)?.ok === false)
    const provenBy = [...after].reverse().find(one => one.ok === true && PROVES.has(one.kind))
    const failedBy = failing[failing.length - 1]
    const state = failing.length > 0 ? 'failing' : isCleared || !provenBy ? 'unproven' : 'proven'

    return {
      path,
      hunks,
      editedAt,
      ...(provenBy && state !== 'unproven' ? { provenBy } : {}),
      ...(failedBy ? { failedBy } : {}),
      state,
    }
  })
}

// One look at the work tree, as the staleness check keeps it: git's HEAD and each changed path's size and modification time ('gone' when it no longer exists).
export type TreeSnap = { head: string; stats: ReadonlyMap<string, string> }

/**
 * The paths a command changed, from the look before and after it.
 * A path counts when its size or time differs (a path that left git's list is looked at all the same, so a commit that leaves
 * the file as it was changes nothing), and when HEAD moved (a checkout, a pull) and the file was clean before: `headChanged`
 * is what git says differs between the two commits.
 */
export function touchedPaths(before: TreeSnap, after: TreeSnap, headChanged: readonly string[] = []): string[] {
  const paths = new Set([...before.stats.keys(), ...after.stats.keys()])
  const touched = new Set([...paths].filter(path => before.stats.get(path) !== after.stats.get(path)))
  for (const path of headChanged) {
    if (!before.stats.has(path)) touched.add(path)
  }

  return [...touched]
}

/** Git names a path from the top of the repository; a change is kept from the session's folder (`prefix`, with its closing slash, or empty at the top). A path outside the folder is left out. */
export function toRootRelative(paths: readonly string[], prefix: string): string[] {
  return paths.filter(path => path.startsWith(prefix)).map(path => path.slice(prefix.length))
}
