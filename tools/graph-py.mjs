// The Python module of the import graph: `import a.b`, `from .x import y`, literal importlib calls. Pure: it imports only the shared lexer.
//
// Specs: `import a.b` -> 'a.b' (kind i); `from M import N` -> 'M|N' (one per name; M keeps its leading dots, N may be '*'). The resolver then
// decides whether N is a submodule (M/N.py) or a name inside the module M.
import { dirOf, lex, normalize } from './graph-scan.mjs'

// A string may carry prefix letters (r, b, u, f); the closing quote is the opening one without them.
const unprefixed = m => m[0].replace(/^[rRbBuUfF]+/, '')
const PY = {
  line: ['#'],
  strings: [
    { open: /[rRbBuUfF]{0,2}(?:'''|""")/y, close: unprefixed, escape: '\\', multiline: true },
    { open: /[rRbBuUfF]{0,2}['"]/y, close: unprefixed, escape: '\\' },
  ],
}

const DOTTED = /^[\p{L}\p{N}_]+(?:\.[\p{L}\p{N}_]+)*$/u
const DYNAMIC = new Set(['import_module', '__import__'])

// A line break right after a backslash continues the statement. The lexer does not report the backslash, so look at the text before the break.
function continued(text, at) {
  let k = at - 1
  if (text[k] === '\r') k--

  return text[k] === '\\'
}

const isP = (tok, ch) => tok !== undefined && tok.t === 'p' && tok.v === ch
const isW = (tok, v) => tok !== undefined && tok.t === 'w' && tok.v === v

function parse(text, path) {
  const out = []
  const toks = [...lex(text, PY)]
  const initFile = /(^|\/)__init__\.pyi?$/.test(path ?? '')
  let depth = 0
  let start = true

  // Index after a dotted name starting at j (or j when there is none), and the name.
  const dotted = j => {
    if (toks[j]?.t !== 'w') return { name: '', next: j }
    let name = toks[j].v
    let k = j + 1
    while (isP(toks[k], '.') && toks[k + 1]?.t === 'w') {
      name += `.${toks[k + 1].v}`
      k += 2
    }

    return { name, next: k }
  }

  // Skips line breaks inside parentheses, and breaks after a backslash anywhere.
  const skipNl = (j, paren) => {
    for (;;) {
      if (isP(toks[j], '\\') && toks[j + 1]?.t === 'nl') j++
      else if (toks[j]?.t === 'nl' && (paren || continued(text, toks[j].at))) j++
      else return j
    }
  }

  const readImport = j => {
    for (;;) {
      const d = dotted(skipNl(j, false))
      if (!d.name) return d.next
      out.push([d.name, 'i'])
      j = d.next
      if (isW(toks[j], 'as') && toks[j + 1]?.t === 'w') j += 2
      if (!isP(toks[j], ',')) return j
      j++
    }
  }

  const readFrom = j => {
    let dots = ''
    while (isP(toks[j], '.')) {
      dots += '.'
      j++
    }
    const mod = isW(toks[j], 'import') ? { name: '', next: j } : dotted(j)
    j = mod.next
    if (!isW(toks[j], 'import')) return j
    if (dots === '' && (mod.name === '' || mod.name === '__future__')) return j + 1
    const module = dots + mod.name
    const kind = initFile && dots ? 'r' : 'i'
    j++
    const paren = isP(toks[j], '(')
    if (paren) j++
    for (;;) {
      j = skipNl(j, paren)
      const tok = toks[j]
      if (isP(tok, '*')) {
        out.push([`${module}|*`, kind])
        j++
      } else if (tok?.t === 'w') {
        out.push([`${module}|${tok.v}`, kind])
        j++
        if (isW(toks[j], 'as') && toks[j + 1]?.t === 'w') j += 2
      } else break
      j = skipNl(j, paren)
      if (!isP(toks[j], ',')) break
      j++
    }
    j = skipNl(j, paren)
    if (paren && isP(toks[j], ')')) j++

    return j
  }

  let i = 0
  while (i < toks.length) {
    const tok = toks[i]
    if (tok.t === 'nl') {
      if (depth === 0 && !continued(text, tok.at)) start = true
      i++
      continue
    }
    const wasStart = start
    start = false
    if (tok.t === 'p') {
      if (tok.v === '(' || tok.v === '[' || tok.v === '{') depth++
      else if (tok.v === ')' || tok.v === ']' || tok.v === '}') depth = Math.max(0, depth - 1)
      else if ((tok.v === ';' || tok.v === ':') && depth === 0) start = true
      i++
      continue
    }
    if (tok.t === 'w') {
      if (wasStart && depth === 0 && tok.v === 'import') {
        i = readImport(i + 1)
        continue
      }
      if (wasStart && depth === 0 && tok.v === 'from') {
        i = readFrom(i + 1)
        continue
      }
      if (DYNAMIC.has(tok.v) && isP(toks[i + 1], '(') && toks[i + 2]?.t === 's' && (isP(toks[i + 3], ')') || isP(toks[i + 3], ','))) {
        const str = toks[i + 2]
        const prefix = /^[rRbBuUfF]*/.exec(text.slice(str.at, str.at + 2))[0]
        // An f-string or bytes literal is no module name; a leading dot is relative to a package we do not know.
        if (!/[fFbB]/.test(prefix) && DOTTED.test(str.v)) out.push([str.v, 'd'])
      }
    }
    i++
  }

  return out
}

const join = (dir, rest) => (dir === '' ? rest : rest === '' ? dir : `${dir}/${rest}`)

// The first existing file for a module path X (a folder-like path): X.py, X.pyi, X/__init__.py, X/__init__.pyi.
function moduleFile(x, files) {
  if (x === '') return null
  for (const c of [`${x}.py`, `${x}.pyi`, `${x}/__init__.py`, `${x}/__init__.pyi`]) if (files.has(c)) return c

  return null
}

function find(x, name, files) {
  if (name && name !== '*') {
    const sub = moduleFile(join(x, name), files)
    if (sub) return sub
  }

  return moduleFile(x, files)
}

function resolve(from, spec, _kind, env) {
  const bar = spec.indexOf('|')
  const module = bar < 0 ? spec : spec.slice(0, bar)
  const name = bar < 0 ? '' : spec.slice(bar + 1)
  let dots = 0
  while (module[dots] === '.') dots++
  const rest = module.slice(dots).split('.').filter(Boolean).join('/')
  if (dots > 0) {
    const base = normalize(`${dirOf(from)}/${'../'.repeat(dots - 1)}`)
    if (base === null) return []
    const hit = find(join(base, rest), name, env.files)

    return hit ? [hit] : []
  }
  if (rest === '') return []
  const roots = [...(env.ctx?.roots ?? [''])]
  // A script (a folder that is no package) finds its neighbours first.
  const own = dirOf(from)
  if (own !== '' && !env.files.has(`${own}/__init__.py`) && !env.files.has(`${own}/__init__.pyi`)) roots.unshift(own)
  for (const root of new Set(roots)) {
    const hit = find(join(root, rest), name, env.files)
    if (hit) return [hit]
  }

  return []
}

function context(_root, _configs, files) {
  const inits = new Set()
  for (const f of files) if (/(^|\/)__init__\.pyi?$/.test(f)) inits.add(dirOf(f))
  const roots = ['']
  let src = false
  for (const f of files) {
    if (f.startsWith('src/')) {
      src = true
      break
    }
  }
  if (src) roots.push('src')
  const more = new Set()
  for (const dir of inits) {
    const parent = dirOf(dir)
    // A top-level package: its parent holds no __init__.py (and a package at the project root has none to add).
    if (dir !== '' && !inits.has(parent) && !roots.includes(parent)) more.add(parent)
  }

  return { roots: [...roots, ...[...more].sort().slice(0, 50)] }
}

// Every folder that holds a project file, once per file set, so `miss` can tell a namespace package from a library.
const FOLDERS = new WeakMap()
function foldersOf(files) {
  let set = FOLDERS.get(files)
  if (!set) {
    set = new Set()
    for (const f of files) {
      let dir = dirOf(f)
      while (dir !== '' && !set.has(dir)) {
        set.add(dir)
        dir = dirOf(dir)
      }
    }
    FOLDERS.set(files, set)
  }

  return set
}

function miss(spec, _kind, env) {
  const bar = spec.indexOf('|')
  const module = bar < 0 ? spec : spec.slice(0, bar)
  if (module.startsWith('.')) return 'unresolved'
  const first = module.split('.')[0]
  if (first === '') return 'ignore'
  const folders = foldersOf(env.files)
  for (const root of env.ctx?.roots ?? ['']) {
    const x = join(root, first)
    if (env.files.has(`${x}.py`) || env.files.has(`${x}.pyi`) || folders.has(x)) return 'unresolved'
  }

  return 'ext'
}

const base = path => path.slice(path.lastIndexOf('/') + 1)

export const PY_LANG = {
  id: 'py',
  family: 'py',
  ext: /\.pyi?$/,
  label: path => (path.endsWith('.pyi') ? 'pyi' : 'py'),
  configNames: [],
  test: {
    re: /(^|\/)(test_[^/]*|[^/]*_test)\.py$|(^|\/)conftest\.py$/,
    stem: path => base(path).replace(/\.pyi?$/, '').replace(/^test_/, '').replace(/_test$/, ''),
  },
  parse,
  context,
  resolve,
  miss,
}
