import type { ContextPin, FileCategory, Observed } from '../types'

// .env.example and its kin hold no secrets by convention. Keys and credential files of the usual tools are listed by name.
// One list for the guard (hooks/risk.ts) and for what may be pinned.
export const SECRET_PATH = /(^|\/)(\.env(?:\.(?!(?:example|sample|template|dist)$)[^/]*)?|\.envrc|\.npmrc|\.netrc|\.pgpass|\.pypirc|\.git-credentials|credentials(\.json)?|id_(?:rsa|dsa|ecdsa|ed25519)[^/]*|[^/]*\.(?:pem|key|pfx|p12)|[^/]*\.tfstate(?:\.backup)?|\.kube\/config|\.ssh\/(?!known_hosts$|config$)[^/]+|\.config\/gh\/hosts\.yml|\.docker\/config\.json)$/i

const RULES: readonly { category: FileCategory; pattern: RegExp }[] = [
  { category: 'secret', pattern: SECRET_PATH },
  {
    category: 'generated',
    pattern: /(^|\/)(dist|build|out|coverage|node_modules|\.next|target|vendor)\/|(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|poetry\.lock|go\.sum)$|\.min\.(js|css)$|\.map$/,
  },
  {
    category: 'test',
    pattern: /(^|\/)(tests?|__tests__|spec|e2e)\/|\.(test|spec)\.[cm]?[jt]sx?$|_test\.(go|py)$|(^|\/)test_[^/]*\.py$|Test\.(java|kt|cs)$/,
  },
  { category: 'docs', pattern: /(^|\/)docs?\/|\.(md|mdx|rst|adoc)$|(?<!(?:^|\/)(?:requirements[\w.-]*|CMakeLists|constraints[\w.-]*))\.txt$|(^|\/)(LICENSE|CHANGELOG)[^/]*$/i },
  {
    category: 'config',
    pattern: /(^|\/)(package\.json|tsconfig[^/]*\.json|Dockerfile|Makefile|\.gitignore|\.editorconfig|CLAUDE\.md)$|(^|\/)\.(github|claude|vscode|husky)\/|\.config\.[cm]?[jt]s$|\.(ya?ml|toml|ini|cfg|conf|properties)$|(^|\/)\.[^/]*rc(\.json|\.js)?$/,
  },
]

export function categoryOf(raw: string): FileCategory {
  // A Windows path reads like a posix one, so the same names match.
  const path = raw.includes('\\') ? raw.replace(/\\/g, '/') : raw

  return RULES.find(rule => rule.pattern.test(path))?.category ?? 'source'
}

// Edits to these do not make a passing check stale.
export function affectsChecks(path: string): boolean {
  const category = categoryOf(path)

  return category !== 'docs' && category !== 'generated'
}

const WORTH_PINNING = new Set<FileCategory>(['source', 'test', 'config'])

// Files the work keeps coming back to: edited, or read at least twice; never secrets,
// generated files, what is already pinned, or what the person hid.
export function suggestionsOf(observed: readonly Observed[], pins: readonly ContextPin[], excluded: readonly string[]): Observed[] {
  const pinned = new Set(pins.flatMap(one => (one.kind === 'file' && !one.lines ? [one.path] : [])))
  const hidden = new Set(excluded)

  return observed
    .filter(one => !pinned.has(one.path) && !hidden.has(one.path) && WORTH_PINNING.has(categoryOf(one.path)))
    .filter(one => one.how === 'edited' || (one.count ?? 1) >= 2)
    .sort((a, b) => (b.how === 'edited' ? 1 : 0) - (a.how === 'edited' ? 1 : 0) || (b.count ?? 1) - (a.count ?? 1))
    .slice(0, 5)
}
