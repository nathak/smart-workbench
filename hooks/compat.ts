// What a newer Claude Code offers and an older one does not, found by looking at what is there, never by the version number: a plain function of the
// value the engine gave, so a test can hand it a stand-in with the feature and one without. Every use falls back to what the plugin did before.

/** The version a file stands at, when the engine reports one (`$.fs.stat` of Claude Code 2.1.333 and later); undefined on an engine that does not. */
export function statVersion(stat: unknown): number | undefined {
  const version = (stat as { version?: unknown } | null | undefined)?.version

  return typeof version === 'number' && Number.isFinite(version) ? version : undefined
}

/** What a versioned write answered: `ok` (written, or the engine says nothing, as one that ignores the option), or `missed` (another write came first). */
export function writeOutcome(answer: unknown): 'ok' | 'missed' {
  return (answer as { isSet?: unknown } | null | undefined)?.isSet === false ? 'missed' : 'ok'
}
