// The C and C++ module of the import graph: one family, because the two include each other's headers. An edge is an #include that names a file
// of the project. Imports only the shared lexer; nothing is read from disk.
import { dirOf, lex, normalize } from './graph-scan.mjs'

const SPEC = {
  line: ['//'],
  lineContinues: true,
  block: { open: '/*', close: '*/' },
  // A raw string spans lines and has no escapes; a character literal is lexed so that '"' does not open a string.
  strings: [
    { open: /R"([^(\s]{0,16})\(/y, close: m => `)${m[1]}"`, multiline: true },
    { open: '"', escape: '\\' },
    { open: "'", escape: '\\' },
  ],
}

const MAX_SPECS = 2000
const MAX_SPEC = 400
const HEADER = /\.(?:h|hh|hpp|hxx|h\+\+|inl|ipp|tpp)$/i
const FIXED_DIRS = ['', 'include', 'inc', 'src']

// What one source line (its tokens, already without comments) means, applied in order: a conditional opens, changes or closes a region,
// an include outside a dead region is a spec. `stack` holds, per open conditional, whether it is dead now and whether it began as `#if 0`.
function directive(line, text, state, out) {
  const [, word, first, second, third] = line
  if (!word || word.t !== 'w') return
  const name = word.v
  const dead = state.dead > 0
  if (name === 'if' || name === 'ifdef' || name === 'ifndef') {
    const zero = name === 'if' && ((first?.v === '0' && !second) || (first?.v === '(' && second?.v === '0' && third?.v === ')' && !line[5]))
    const frame = { dead: dead || zero, zero: zero && !dead }
    state.stack.push(frame)
    if (frame.dead) state.dead++
  } else if (name === 'else' || name === 'elif' || name === 'elifdef' || name === 'elifndef') {
    const frame = state.stack[state.stack.length - 1]
    // Only the `#if 0` itself ends here; a dead outer region stays dead, and every other branch stays read (both count).
    if (frame?.zero && frame.dead) {
      frame.dead = false
      state.dead--
    }
  } else if (name === 'endif') {
    const frame = state.stack.pop()
    if (frame?.dead) state.dead--
  } else if ((name === 'include' || name === 'include_next') && !dead) {
    if (!first || out.length >= MAX_SPECS) return
    let spec = null
    if (first.t === 's') spec = `"${first.v}`
    else if (first.t === 'p' && first.v === '<') {
      // The raw text, not tokens: a path such as <sys/types.h> or <c++/v1/x> is not a token sequence worth rebuilding.
      const from = first.at + 1
      const end = text.indexOf('>', from)
      const brk = text.indexOf('\n', from)
      if (end > from && (brk < 0 || end < brk)) spec = `<${text.slice(from, end).trim()}`
    }
    // `#include MACRO` names no file we can see: skipped.
    if (spec && spec.length > 1 && spec.length <= MAX_SPEC) out.push([spec, 'i'])
  }
}

function parse(text) {
  const out = []
  if (typeof text !== 'string') return out
  const state = { stack: [], dead: 0 }
  let line = []
  const flush = () => {
    // The first token of the line decides: a '#' later in a line (a macro body) is not a directive.
    if (line.length > 1 && line[0].t === 'p' && line[0].v === '#') directive(line, text, state, out)
    line = []
  }
  for (const tok of lex(text, SPEC)) {
    if (tok.t === 'nl') flush()
    else if (line.length < 8) line.push(tok) // enough for `# if ( 0 )` plus a trailing token that makes it not a plain `#if 0`
  }
  flush()

  return out
}

// The include folders a build usually has: the root, include, inc, src, and any X/include or X/inc that holds a header. Nothing is read.
function context(_root, _configs, files) {
  const found = new Set()
  for (const path of files ?? []) {
    if (!HEADER.test(path)) continue
    const parts = path.split('/')
    for (let k = 0; k < parts.length - 1; k++) {
      if (parts[k] === 'include' || parts[k] === 'inc') found.add(parts.slice(0, k + 1).join('/'))
    }
  }
  const extra = [...found].filter(dir => !FIXED_DIRS.includes(dir)).sort()

  return { includeDirs: [...FIXED_DIRS, ...extra] }
}

function resolve(from, spec, _kind, env) {
  if (typeof spec !== 'string' || spec.length < 2) return []
  const quoted = spec[0] === '"'
  const name = spec.slice(1)
  if (name.startsWith('/')) return []
  const dirs = env?.ctx?.includeDirs ?? FIXED_DIRS
  // The quoted form looks beside the includer first; the angle form never does.
  const candidates = quoted ? [dirOf(from), ...dirs] : dirs
  for (const dir of candidates) {
    const path = normalize(dir ? `${dir}/${name}` : name)
    if (path && env.files.has(path)) return [path]
  }

  return []
}

const stem = path => {
  const base = path.slice(path.lastIndexOf('/') + 1).replace(/\.[^.]+$/, '')

  return base.replace(/_(?:unit)?test$/, '').replace(/^test_/, '')
}

export const C_LANG = {
  id: 'c',
  family: 'c',
  ext: /\.(?:c|cc|cpp|cxx|c\+\+|h|hh|hpp|hxx|h\+\+|inl|ipp|tpp)$/i,
  label(path) {
    const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase()
    if (ext === 'c') return 'c'
    if (ext === 'cc' || ext === 'cpp' || ext === 'cxx' || ext === 'c++') return 'cpp'

    return 'h'
  },
  configNames: [],
  test: { re: /_(unit)?test\.(c|cc|cpp|cxx)$|(^|\/)test_[^/]*\.(c|cc|cpp|cxx)$|(^|\/)tests?\//, stem },
  approx: 'the include paths are guessed from the folder layout (no build system is read) and conditional compilation is ignored',
  parse,
  context,
  resolve,
  miss: spec => (typeof spec === 'string' && spec[0] === '"' ? 'unresolved' : 'ext'),
}
