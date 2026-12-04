// The Go module of the import graph: an import names a package, a package is a folder, so an edge goes to the .go files of that folder.
// Imports only the shared lexer; nothing is read from disk.
import { dirOf, lex, normalize } from './graph-scan.mjs'

const SPEC = {
  line: ['//'],
  block: { open: '/*', close: '*/' },
  // A raw string spans lines and has no escapes; a rune literal is lexed so that '"' does not open a string.
  strings: [
    { open: '"', escape: '\\' },
    { open: '`', multiline: true },
    { open: "'", escape: '\\' },
  ],
}

const DECL = new Set(['func', 'type', 'var', 'const'])
const WIDE = 50

// Imports come before every declaration, so reading stops at the first one: a string later in the file is never an import.
function parse(text) {
  const out = []
  if (typeof text !== 'string') return out
  const tokens = lex(text, SPEC)
  // 0: between statements, 1: after `import` (alias or path or `(`), 2: inside a group, 3: after an alias, a path is next
  let state = 0
  for (const tok of tokens) {
    if (tok.t === 'nl') {
      if (state === 3) state = 1
      continue
    }
    if (state === 0) {
      if (tok.t === 'w' && DECL.has(tok.v)) break
      if (tok.t === 'w' && tok.v === 'import') state = 1
      continue
    }
    if (state === 2) {
      if (tok.t === 'p' && tok.v === ')') state = 0
      else if (tok.t === 's') pushSpec(out, tok.v)
      continue
    }
    // state 1 or 3
    if (tok.t === 's') {
      pushSpec(out, tok.v)
      state = 0
    } else if (tok.t === 'p' && tok.v === '(' && state === 1) state = 2
    else if (tok.t === 'w' || (tok.t === 'p' && tok.v === '.')) state = 3
    else state = 0
  }

  return out
}

// "C" is cgo, not a package.
function pushSpec(out, value) {
  if (value && value !== 'C') out.push([value, 'i'])
}

function context(_root, configs) {
  const modules = []
  for (const { path, text } of configs?.get('go.mod') ?? []) {
    if (typeof text !== 'string') continue
    for (const line of text.split('\n')) {
      const m = /^\s*module\s+(\S+)/.exec(line)
      if (!m) continue
      const name = m[1].replace(/^["`]|["`]$/g, '')
      if (name) modules.push({ dir: dirOf(path), module: name })
      break
    }
  }
  modules.sort((a, b) => b.module.length - a.module.length)

  return { modules }
}

const isTest = path => path.endsWith('_test.go')

// The longest module path that is a prefix of the import path, as the package folder; null when none.
function folderOf(spec, env) {
  for (const { dir, module } of env.ctx?.modules ?? []) {
    if (spec !== module && !spec.startsWith(`${module}/`)) continue
    const rest = spec.slice(module.length + 1)

    return normalize(dir ? `${dir}/${rest}` : rest)
  }

  return null
}

const sources = (folder, env) => (env.dirFiles.get(folder) ?? []).filter(path => !isTest(path))

export const GO_LANG = {
  id: 'go',
  family: 'go',
  ext: /\.go$/,
  label: () => 'go',
  configNames: ['go.mod', 'go.work'],
  test: { re: /_test\.go$/, stem: path => path.slice(path.lastIndexOf('/') + 1).replace(/_test\.go$|\.go$/, '') },
  approx: 'a package is a folder; the edges go to every file in it (build tags are not read)',
  parse,
  context,
  resolve(_from, spec, kind, env) {
    if (kind !== 'i') return []
    const folder = folderOf(spec, env)
    if (folder === null) return []
    const files = sources(folder, env)

    return files.length > WIDE ? [] : files.filter(path => env.files.has(path))
  },
  miss(spec, kind, env) {
    if (kind !== 'i') return 'ignore'
    const folder = folderOf(spec, env)
    if (folder === null) return 'ext'

    return sources(folder, env).length > WIDE ? 'wide' : 'unresolved'
  },
}
