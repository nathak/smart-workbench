// The C# module of the import graph. A `using` names a namespace, not a file, so an edge goes to the files that declare the namespace
// (narrowed to those that declare a name this file uses), or to the files that declare the exact type for `using static`.
// Nothing here reads the disk; the engine hands in the declaration index (env.decl) and the names each file uses (env.uses).
import { lex } from './graph-scan.mjs'

const INTERP = { open: '{', close: '}', literal: '{{' }
const SPEC = {
  line: ['//'],
  block: { open: '/*', close: '*/' },
  strings: [
    { open: /\$@"|@\$"/y, close: '"', escape: 'double', multiline: true, interp: INTERP },
    // A raw string closes on the same run of quotes it opened with. `$$"""` (two dollars) is not supported: it reads as one `$` and may leak words.
    { open: /\$"{3,}/y, close: m => m[0].slice(1), multiline: true, interp: INTERP },
    { open: /"{3,}/y, close: m => m[0], multiline: true },
    { open: '@"', close: '"', escape: 'double', multiline: true },
    { open: '$"', close: '"', escape: '\\', interp: INTERP },
    { open: '"', escape: '\\' },
    { open: "'", escape: '\\' },
  ],
}

const LIMIT = { specs: 2000, spec: 400, usesNames: 300, usesChars: 4000, wide: 40 }
const TYPE_WORDS = new Set(['class', 'struct', 'interface', 'enum', 'record', 'delegate'])
const NAME_SCAN = 40
const UPPER = /^\p{Lu}/u

// Reads `A.B.C` from tokens[at]; returns { name, next } (next is the index after the name) or null.
function dotted(tokens, at) {
  const parts = []
  let i = at
  while (tokens[i]?.t === 'w') {
    parts.push(tokens[i].v)
    if (tokens[i + 1]?.t === 'p' && tokens[i + 1].v === '.') i += 2
    else {
      i++
      break
    }
  }

  return parts.length > 0 ? { name: parts.join('.'), next: i } : null
}

// The declared name of a type whose keyword is at tokens[at], and the index to go on from (just before the `{` or `;` that ends the header).
function typeHeader(tokens, at, onWord) {
  const word = tokens[at].v
  let i = at + 1
  let name = null
  if (word === 'delegate') {
    // `delegate List<int> Name<T>(...)`: the last word outside angle brackets before the parameter list is the name.
    let angle = 0
    for (let n = 0; i < tokens.length && n < NAME_SCAN; i++, n++) {
      const tok = tokens[i]
      if (tok.t === 'p' && tok.v === '<') angle++
      else if (tok.t === 'p' && tok.v === '>') angle = Math.max(0, angle - 1)
      else if (angle === 0 && tok.t === 'p' && (tok.v === '(' || tok.v === ';' || tok.v === '{')) break
      else if (angle === 0 && tok.t === 'w') name = tok.v
    }
  } else {
    if (word === 'record' && tokens[i]?.t === 'w' && (tokens[i].v === 'struct' || tokens[i].v === 'class')) i++
    if (tokens[i]?.t === 'w') name = tokens[i].v
  }
  // The rest of the header (base list, `where T : class`) is skipped so a keyword in it is not a declaration.
  let paren = 0
  while (i < tokens.length) {
    const tok = tokens[i]
    if (tok.t === 'w' && i > at + 1) onWord(tok, tokens[i - 1])
    if (tok.t === 'p') {
      if (tok.v === '(') paren++
      else if (tok.v === ')') paren = Math.max(0, paren - 1)
      else if (paren === 0 && (tok.v === '{' || tok.v === ';')) break
    }
    i++
  }

  return { name, next: i }
}

function parse(text) {
  const specs = []
  if (typeof text !== 'string' || text === '') return specs
  const tokens = []
  try {
    for (const tok of lex(text, SPEC)) if (tok.t !== 'nl') tokens.push(tok)
  } catch {
    return specs
  }
  const stack = [] // one entry per open brace: a namespace's full name, or null for any other block
  let fileScoped = ''
  const scope = () => {
    const top = stack.length > 0 ? stack[stack.length - 1] : undefined

    return top === undefined ? fileScoped : top
  }
  // Names a file uses: only words that are not part of a using or namespace header, and not after a dot.
  const used = new Set()
  let usedChars = 0
  const use = (tok, prev) => {
    const v = tok.v
    if (v.length < 2 || v.length > 60 || !UPPER.test(v) || used.has(v) || used.size >= LIMIT.usesNames || usedChars + v.length + 1 > LIMIT.usesChars) return
    if (prev?.t === 'p' && prev.v === '.') return
    used.add(v)
    usedChars += v.length + 1
  }
  const add = (spec, kind) => {
    if (spec.length <= LIMIT.spec && specs.length < LIMIT.specs - 1) specs.push([spec, kind])
  }

  let i = 0
  while (i < tokens.length) {
    const tok = tokens[i]
    const prev = tokens[i - 1]
    if (tok.t === 'p') {
      if (tok.v === '{') stack.push(null)
      else if (tok.v === '}') stack.pop()
      i++
      continue
    }
    if (tok.t !== 'w') {
      i++
      continue
    }
    const here = scope()
    const atLevel = here !== null
    if (atLevel && tok.v === 'namespace' && !(prev?.t === 'p' && prev.v === '.')) {
      const found = dotted(tokens, i + 1)
      const end = found ? tokens[found.next] : null
      if (found && end?.t === 'p' && (end.v === '{' || end.v === ';')) {
        const full = here === '' ? found.name : `${here}.${found.name}`
        add(full, 'p')
        if (end.v === '{') stack.push(full)
        else fileScoped = full
        i = found.next + 1
        continue
      }
    } else if (atLevel && tok.v === 'using' && prev?.v !== 'global') {
      let at = i + 1
      if (tokens[at]?.t === 'w' && tokens[at].v === 'static') at++
      let found = dotted(tokens, at)
      if (found && tokens[found.next]?.t === 'p' && tokens[found.next].v === '=' && !found.name.includes('.')) found = dotted(tokens, found.next + 1)
      const end = found ? tokens[found.next] : null
      if (found && end?.t === 'p' && end.v === ';') {
        add(found.name, 'i')
        i = found.next + 1
        continue
      }
    } else if (atLevel && TYPE_WORDS.has(tok.v) && !(prev?.t === 'p' && (prev.v === '.' || prev.v === ':' || prev.v === ','))) {
      const header = typeHeader(tokens, i, use)
      if (header.name && /^[\p{L}_]/u.test(header.name)) {
        add(header.name, 'n')
      }
      i = header.next
      continue
    }
    use(tok, prev)
    i++
  }
  if (used.size > 0) specs.push([[...used].join(' '), 'u'])

  return specs
}

// The files of `pkg` that declare a name `from` uses. With no record of what `from` uses there is no evidence of a dependency: no edge.
function narrowed(ns, from, env) {
  const files = env.decl?.pkg?.get(ns) ?? []
  const uses = env.uses?.get(from)
  if (!uses || uses.size === 0) return []
  const hit = new Set()
  for (const name of uses) for (const file of env.decl.name?.get(`${ns}\0${name}`) ?? []) hit.add(file)

  return files.filter(file => hit.has(file))
}

const members = (list, from, env) => [...new Set(list)].filter(file => file !== from && env.files.has(file))

// The files `from` sees without a using: those of the namespaces it declares (two classes in one namespace need no using) and then of the
// namespaces that enclose them (a file in A.B.X sees A.B and A), narrowed by the names `from` uses. The engine calls it once per file as the
// language's `implicit` hook; it scans env.decl.pkg once per call. `from` itself is left out; over 40 files in all gives [].
export function ownNamespaces(from, env) {
  const out = new Set()
  for (const [ns, files] of env.decl?.pkg ?? []) {
    if (!files.includes(from)) continue
    for (const file of narrowed(ns, from, env)) out.add(file)
    for (let at = ns.lastIndexOf('.'); at > 0; at = ns.lastIndexOf('.', at - 1)) for (const file of narrowed(ns.slice(0, at), from, env)) out.add(file)
  }
  const list = members([...out], from, env)

  return list.length > LIMIT.wide ? [] : list
}

function resolve(from, spec, kind, env) {
  if (kind !== 'i' || typeof spec !== 'string' || !env?.decl) return []
  // The exact type first (`using static A.B.Outer.Inner` finds Outer in A.B): split at each dot from the right.
  for (let at = spec.lastIndexOf('.'); at > 0; at = spec.lastIndexOf('.', at - 1)) {
    const next = spec.indexOf('.', at + 1)
    const name = spec.slice(at + 1, next < 0 ? undefined : next)
    const hit = members(env.decl.name?.get(`${spec.slice(0, at)}\0${name}`) ?? [], from, env)
    if (hit.length > 0) return hit.length > LIMIT.wide ? [] : hit
  }
  const list = members(narrowed(spec, from, env), from, env)

  return list.length > LIMIT.wide ? [] : list
}

function miss(spec, kind, env) {
  if (kind !== 'i' || typeof spec !== 'string') return 'ext'
  const pkg = env?.decl?.pkg
  if (!pkg) return 'ext'
  if ((pkg.get(spec)?.length ?? 0) > LIMIT.wide) return 'wide'
  // The namespace or a prefix of it is declared in the project: the using is ours, only no file could be chosen.
  for (let at = spec.length; at > 0; at = spec.lastIndexOf('.', at - 1)) if (pkg.has(spec.slice(0, at))) return 'unresolved'

  return 'ext'
}

const base = path => path.slice(path.lastIndexOf('/') + 1).replace(/\.cs$/, '')

export const CS_LANG = {
  id: 'cs',
  family: 'cs',
  ext: /\.cs$/,
  label: () => 'cs',
  configNames: [],
  test: {
    re: /Tests?\.cs$|(^|\/)[^/]*\.Tests?\//,
    stem: path => {
      const name = base(path)

      return name.replace(/Tests?$/, '') || name
    },
  },
  approx: 'a using names a namespace, not a file: the edges go to the files that declare it and use a name it declares',
  parse,
  context: () => undefined,
  resolve,
  miss,
}
