// The Rust module of the import graph: `mod x;` names a file by the module layout (x.rs or x/mod.rs next to the declaring module), a `use` path walks
// modules from the crate root, from `self` or from `super`. The edge goes to the file of the deepest module the path reaches, never to an item.
// Imports only the shared lexer; nothing is read from disk.
import { dirOf, lex, normalize } from './graph-scan.mjs'

const SPEC = {
  line: ['//'],
  block: { open: '/*', close: '*/', nest: true },
  strings: [
    // A raw string ends at a quote followed by the same number of hashes, has no escapes and may span lines.
    { open: /b?r(#*)"/y, close: m => `"${m[1]}`, multiline: true },
    { open: /b?"/y, close: '"', escape: '\\', multiline: true },
    // A char literal such as '"' must be lexed as one, or its quote would open a string that swallows the code after it. The lookahead keeps
    // a lifetime ('a, 'static) out: a lifetime is never one character followed by a quote.
    { open: /'(?=(?:[\ud800-\udbff][\udc00-\udfff]|[^'\\\n])'|\\[^\n]{1,12}?')/y, close: "'", escape: '\\' },
  ],
}

const MAX_SPECS = 2000
const MAX_DEPTH = 32
const ROOT_NAMES = new Set(['lib.rs', 'main.rs', 'mod.rs'])
// The standard crates are never a node of the graph, even when a project has a module with the same name.
const STD = new Set(['std', 'core', 'alloc'])

const isP = (T, k, ch) => T[k]?.t === 'p' && T[k].v === ch
const isW = (T, k, v) => T[k]?.t === 'w' && T[k].v === v

// The `]` that closes the `[` at `open` (strings are one token, so a bracket inside one does not count); T.length when it never closes.
function closeOf(T, open, o, c) {
  let depth = 0
  for (let k = open; k < T.length; k++) {
    if (T[k].t !== 'p') continue
    if (T[k].v === o) depth++
    else if (T[k].v === c && --depth === 0) return k
  }

  return T.length
}

// A use tree from token `start` (just after `use`): calls emit(path) for every leaf and returns the index where it stopped.
function readUse(T, start, emit) {
  let k = start
  let count = 0
  const walk = (prefix, depth) => {
    const segs = []
    if (isP(T, k, ':') && isP(T, k + 1, ':')) k += 2
    for (;;) {
      const tok = T[k]
      if (!tok) break
      if (tok.t === 'w' && tok.v !== 'as') {
        segs.push(tok.v)
        k++
        if (isP(T, k, ':') && isP(T, k + 1, ':')) {
          k += 2
          continue
        }
        // An alias renames the leaf only; the module it names is the same.
        if (isW(T, k, 'as')) k += 2
        break
      }
      if (tok.t === 'p' && tok.v === '*') {
        k++
        if (prefix.length + segs.length > 0 && count++ < MAX_SPECS) emit([...prefix, ...segs])

        return
      }
      if (tok.t === 'p' && tok.v === '{') {
        k++
        if (depth >= MAX_DEPTH) return void (k = T.length)
        for (;;) {
          const before = k
          walk([...prefix, ...segs], depth + 1)
          if (isP(T, k, ',')) k++
          else if (isP(T, k, '}')) {
            k++
            break
          } else if (k === before || k >= T.length) break
        }

        return
      }
      break
    }
    if (segs.length === 0) return
    const path = [...prefix, ...segs]
    // `{self}` names the prefix itself.
    if (segs[segs.length - 1] === 'self' && path.length > 1) path.pop()
    if (count++ < MAX_SPECS) emit(path)
  }
  walk([], 0)

  return k
}

function parse(text) {
  const out = []
  if (typeof text !== 'string' || text === '') return out
  let T
  try {
    T = [...lex(text, SPEC)]
  } catch {
    return out
  }
  T = T.filter(one => one.t !== 'nl')
  // One entry per open brace: the inline module path in force inside it, so `mod y;` in `mod x { }` is x/y.
  const stack = []
  const prefix = () => (stack.length ? stack[stack.length - 1] : '')
  let pendingPath = null
  const mapped = []
  let mappedLen = 0
  let pubEnd = -1
  const add = (spec, kind) => {
    // the last slot is kept for the #[path] mapping, so it is never the spec that is lost; scanning goes on so a late mapping is still found
    if (out.length < MAX_SPECS - 1) out.push([spec.slice(0, 400), kind])
  }
  for (let i = 0; i < T.length; i++) {
    const tok = T[i]
    if (tok.t === 'p') {
      if (tok.v === '#') {
        let j = i + 1
        const inner = isP(T, j, '!')
        if (inner) j++
        if (!isP(T, j, '[')) continue
        const end = closeOf(T, j, '[', ']')
        // #[path = "p"] right before a `mod`; an inner attribute (#![...]) is about the enclosing module, not a following one.
        if (!inner && isW(T, j + 1, 'path') && isP(T, j + 2, '=') && T[j + 3]?.t === 's' && end === j + 4) pendingPath = T[j + 3].v
        i = end
      } else if (tok.v === '{') {
        stack.push(prefix())
        pendingPath = null
      } else if (tok.v === '}') {
        stack.pop()
        pendingPath = null
      } else if (tok.v === ';') pendingPath = null
      continue
    }
    if (tok.t !== 'w') continue
    switch (tok.v) {
      case 'pub': {
        let j = i
        if (isP(T, i + 1, '(')) j = closeOf(T, i + 1, '(', ')')
        pubEnd = j + 1
        i = j
        break
      }
      case 'mod': {
        const name = T[i + 1]
        if (name?.t !== 'w') break
        if (isP(T, i + 2, ';')) {
          if (pendingPath !== null && mapped.length < 100 && !/\s/.test(pendingPath) && pendingPath.length <= 120 && mappedLen + name.v.length + pendingPath.length + 2 <= 4000) {
            mapped.push(`${name.v}>${pendingPath}`)
            mappedLen += name.v.length + pendingPath.length + 2
          }
          add(pendingPath !== null ? `path:${pendingPath}` : prefix() ? `${prefix()}/${name.v}` : name.v, 'm')
          pendingPath = null
        } else if (isP(T, i + 2, '{')) {
          // A name that would make the path absurdly long stops extending it; such a file is not real code.
          const here = prefix()
          stack.push(here.length > 300 ? here : here ? `${here}/${name.v}` : name.v)
          pendingPath = null
          i += 2
        }
        break
      }
      case 'use': {
        const next = T[i + 1]
        if (!next || !(next.t === 'w' || (next.t === 'p' && (next.v === ':' || next.v === '{')))) break
        const kind = pubEnd === i ? 'r' : 'i'
        i = readUse(T, i + 1, path => add(path.join('::'), kind)) - 1
        break
      }
      case 'extern':
        if (isW(T, i + 1, 'crate') && T[i + 2]?.t === 'w' && T[i + 2].v !== 'self') add(T[i + 2].v, 'i')
        break
      case 'include':
        // Only a literal path: a macro that builds the path is not supported.
        if (isP(T, i + 1, '!') && isP(T, i + 2, '(') && T[i + 3]?.t === 's' && isP(T, i + 4, ')')) add(`path:${T[i + 3].v}`, 'm')
        break
    }
  }
  // The engine hands this back to resolve, which cannot see other files' specs: a `use` path through a #[path] module needs it.
  if (mapped.length) out.push([mapped.join(' '), 'u'])

  return out
}

const base = path => path.slice(path.lastIndexOf('/') + 1)
const join = (dir, name) => (!dir ? name : !name ? dir : `${dir}/${name}`)

function context(_root, configs, files) {
  const crates = []
  const list = configs?.get?.('Cargo.toml') ?? []
  const all = files instanceof Set ? files : new Set()
  for (const one of list) {
    if (!one || typeof one.path !== 'string' || typeof one.text !== 'string') continue
    let section = ''
    let name
    let workspace = false
    for (const line of one.text.split('\n')) {
      const head = /^\s*\[\s*([^\]]*?)\s*\]/.exec(line)
      if (head) {
        section = head[1]
        if (section === 'workspace') workspace = true
        continue
      }
      if (section === 'package' && name === undefined) {
        const m = /^\s*name\s*=\s*"([^"]*)"/.exec(line)
        if (m) name = m[1].replace(/-/g, '_')
      }
    }
    if (!name) continue
    const dir = dirOf(one.path)
    const roots = []
    const lib = join(dir, 'src/lib.rs')
    const main = join(dir, 'src/main.rs')
    if (all.has(lib)) roots.push(lib)
    if (all.has(main)) roots.push(main)
    const bin = `${join(dir, 'src/bin')}/`
    const tests = `${join(dir, 'tests')}/`
    const examples = `${join(dir, 'examples')}/`
    for (const file of all) {
      if (!file.endsWith('.rs')) continue
      const rest = file.startsWith(bin) ? file.slice(bin.length) : file.startsWith(tests) ? file.slice(tests.length) : file.startsWith(examples) ? file.slice(examples.length) : null
      if (rest === null) continue
      // src/bin/x.rs and src/bin/x/main.rs are binaries; a tests/ or examples/ file is a crate of its own, but only the top level ones.
      if (/^[^/]+\.rs$/.test(rest) || (file.startsWith(bin) && /^[^/]+\/main\.rs$/.test(rest))) roots.push(file)
    }
    crates.push({ name, dir, roots, lib: all.has(lib) ? lib : undefined, workspace })
  }

  return { crates }
}

const rootCache = new WeakMap()
function rootSet(ctx) {
  if (!ctx || typeof ctx !== 'object') return new Set()
  let set = rootCache.get(ctx)
  if (!set) {
    set = new Set((ctx.crates ?? []).flatMap(one => one.roots ?? []))
    rootCache.set(ctx, set)
  }

  return set
}

// The folder that holds the submodules of file F: a root or mod.rs owns its own folder, any other file x.rs owns x/.
function moduleDir(file, ctx) {
  if (ROOT_NAMES.has(base(file)) || rootSet(ctx).has(file)) return dirOf(file)

  return join(dirOf(file), base(file).replace(/\.rs$/, ''))
}

// A `#[path]` module is named by the declaring file's own mapping (`name>path`, kept as a 'u' spec by parse), tried before the conventional layout.
function child(module, name, env) {
  const { files, ctx } = env
  const marks = env.uses instanceof Map ? env.uses.get(module) : undefined
  if (marks) {
    const head = `${name}>`
    for (const one of marks) {
      if (!one.startsWith(head)) continue
      const target = normalize(join(dirOf(module), one.slice(head.length)))
      if (target && files.has(target)) return target
    }
  }
  const dir = moduleDir(module, ctx)
  const flat = join(dir, `${name}.rs`)
  if (files.has(flat)) return flat
  const nested = join(dir, `${name}/mod.rs`)

  return files.has(nested) ? nested : null
}

// The file of the module that declares `file`: null for a crate root. The module's folder is the parent of this module's own folder.
function parentOf(file, files, ctx) {
  if (rootSet(ctx).has(file) || base(file) === 'lib.rs' || base(file) === 'main.rs') return null
  const dir = dirOf(moduleDir(file, ctx))
  const candidates = [join(dir, 'mod.rs'), join(dir, 'lib.rs'), join(dir, 'main.rs')]
  if (dir) candidates.push(join(dirOf(dir), `${base(dir)}.rs`))

  return candidates.find(one => one !== file && files.has(one)) ?? null
}

function crateRoot(from, files, ctx) {
  const crates = Array.isArray(ctx?.crates) ? ctx.crates : []
  let best
  for (const one of crates) {
    if (one.dir !== '' && !from.startsWith(`${one.dir}/`)) continue
    if (!best || one.dir.length > best.dir.length) best = one
  }
  if (best) {
    if (best.roots.includes(from)) return from
    // A binary kept in src/bin/x/ owns the files below it.
    const own = best.roots.find(one => base(one) === 'main.rs' && one !== join(best.dir, 'src/main.rs') && from.startsWith(`${dirOf(one)}/`))
    if (own) return own

    return best.lib ?? best.roots.find(one => one === join(best.dir, 'src/main.rs'))
  }
  // No Cargo.toml was read: the nearest folder above that holds a lib.rs or main.rs.
  let dir = dirOf(from)
  for (;;) {
    for (const name of ['lib.rs', 'main.rs']) if (files.has(join(dir, name))) return join(dir, name)
    if (dir === '') return undefined
    dir = dirOf(dir)
  }
}

function resolve(from, spec, kind, env) {
  const files = env?.files
  if (typeof spec !== 'string' || !(files instanceof Set)) return []
  const ctx = env.ctx
  if (kind === 'm') {
    if (spec.startsWith('path:')) {
      const target = normalize(join(dirOf(from), spec.slice(5)))

      return target && files.has(target) ? [target] : []
    }
    const at = spec.lastIndexOf('/')
    const name = spec.slice(at + 1)
    const dir = join(moduleDir(from, ctx), at < 0 ? '' : spec.slice(0, at))
    for (const one of [join(dir, `${name}.rs`), join(dir, `${name}/mod.rs`)]) if (files.has(one)) return [one]

    return []
  }
  const segs = spec.split('::').filter(Boolean)
  if (segs.length === 0 || STD.has(segs[0])) return []
  const first = segs[0]
  let cur
  let at = 0
  if (first === 'crate') {
    cur = crateRoot(from, files, ctx)
    at = 1
  } else if (first === 'self' || first === 'super') {
    cur = from
    while (at < segs.length && (segs[at] === 'self' || segs[at] === 'super')) {
      if (segs[at] === 'super') cur = parentOf(cur, files, ctx)
      if (!cur) return []
      at++
    }
  } else {
    const named = (Array.isArray(ctx?.crates) ? ctx.crates : []).find(one => one.name === first)
    if (named) {
      cur = named.lib
      at = 1
    } else if (child(from, first, env)) cur = from
    // Anything else is a dependency from outside the project.
  }
  if (!cur || !files.has(cur)) return []
  for (; at < segs.length; at++) {
    const next = child(cur, segs[at], env)
    if (!next) break
    cur = next
  }

  return [cur]
}

function miss(spec, kind, env) {
  if (typeof spec !== 'string') return 'ignore'
  if (kind === 'm') return spec.startsWith('path:') && !spec.endsWith('.rs') ? 'ignore' : 'unresolved'
  const first = spec.split('::').find(Boolean)
  if (first === 'crate' || first === 'self' || first === 'super') return 'unresolved'
  if ((Array.isArray(env?.ctx?.crates) ? env.ctx.crates : []).some(one => one.name === first)) return 'unresolved'

  return 'ext'
}

export const RUST_LANG = {
  id: 'rust',
  family: 'rust',
  ext: /\.rs$/,
  label: () => 'rs',
  configNames: ['Cargo.toml'],
  test: {
    re: /(^|\/)tests\/[^/]*\.rs$|_test\.rs$/,
    stem: path => base(path).replace(/_test\.rs$|\.rs$/, ''),
  },
  approx: 'mod and use are read; macros, cfg and renamed dependencies are not',
  parse,
  context,
  resolve,
  miss,
}
