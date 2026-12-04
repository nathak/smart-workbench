// Java and Kotlin for the import graph: one family ('jvm'), because a Kotlin file may import a Java class and the other way round.
// Pure and deterministic: nothing here reads the disk; the only import is the shared lexer.
//
// What is read: package, import (plain, static, wildcard, Kotlin `as`), the top-level names a file declares, and the capitalised names
// it uses (a 'u' spec). What is not supported (nothing is returned or guessed): module-info.java, package-info.java, Kotlin scripts
// (.kts), imports of members of a Kotlin object by wildcard beyond the class itself, names written with backticks.
//
// samePackage(from, env) is a SECOND helper for the integrator: Java and Kotlin need no import for a class of the same package, so the
// engine calls it once per file and draws an edge to each file of the own package that declares a name the file uses.
import { dirOf, lex } from './graph-scan.mjs'

const JAVA_SPEC = { line: ['//'], block: { open: '/*', close: '*/' }, strings: [{ open: '"""', escape: '\\', multiline: true }, { open: '"', escape: '\\' }, { open: "'", escape: '\\' }] }
const KOTLIN_SPEC = {
  line: ['//'],
  block: { open: '/*', close: '*/', nest: true },
  strings: [
    { open: '"""', multiline: true, interp: { open: '${', close: '}' } },
    { open: '"', escape: '\\', interp: { open: '${', close: '}' } },
    { open: "'", escape: '\\' },
  ],
}

const MAX_USES = 300
const MAX_USES_CHARS = 4000
const WIDE = 30
const UPPER = /^\p{Lu}/u

const baseName = path => path.slice(path.lastIndexOf('/') + 1)

// ---- the shared scan

const isWord = tok => tok !== undefined && tok.t === 'w'
const isP = (tok, v) => tok !== undefined && tok.t === 'p' && tok.v === v

// A dotted name (a.b.C or a.b.*) starting at a word token; `end` is the index after it. Comments between the parts are already gone.
function readDotted(toks, i) {
  let name = toks[i].v
  let j = i + 1
  while (isP(toks[j], '.') && (isWord(toks[j + 1]) || isP(toks[j + 1], '*'))) {
    name += '.' + toks[j + 1].v
    j += 2
    if (toks[j - 1].v === '*') break
  }

  return { name, end: j }
}

// Collects the capitalised names used, in order of first use. A name after a dot is a member of something else, so it is not counted.
// Kotlin (`lower`) also keeps lowercase identifiers: a wildcard import or the own package can supply top-level functions and properties.
const KT_KEYWORDS = new Set(['as', 'break', 'class', 'continue', 'do', 'else', 'false', 'for', 'fun', 'if', 'in', 'interface', 'is', 'null', 'object', 'package', 'return', 'super', 'this', 'throw', 'true', 'try', 'typealias', 'typeof', 'val', 'var', 'when', 'while', 'by', 'catch', 'constructor', 'finally', 'get', 'import', 'init', 'set', 'where', 'it', 'override', 'private', 'public', 'internal', 'protected', 'open', 'abstract', 'final', 'sealed', 'data', 'enum', 'annotation', 'inline', 'suspend', 'companion', 'lateinit', 'const', 'operator', 'infix', 'vararg', 'out', 'reified', 'tailrec', 'external', 'expect', 'actual', 'value', 'crossinline', 'noinline'])
const LOWER = /^[\p{Ll}_]/u

function makeUses(lower = false) {
  const seen = new Set()
  let chars = 0

  return {
    add(tok, prev) {
      const v = tok.v
      if (v.length > 60 || isP(prev, '.') || seen.has(v)) return
      if (UPPER.test(v)) {
        if (v.length < 2) return
      } else if (!lower || !LOWER.test(v) || KT_KEYWORDS.has(v)) return
      if (seen.size >= MAX_USES || chars + v.length + 1 > MAX_USES_CHARS) return
      seen.add(v)
      chars += v.length + 1
    },
    spec: () => (seen.size ? [[[...seen].join(' '), 'u']] : []),
  }
}

function lexAll(text, spec) {
  try {
    return [...lex(text, spec)]
  } catch {
    return []
  }
}

// ---- Java

const JAVA_TYPES = new Set(['class', 'interface', 'enum', 'record'])

function parseJava(text, path) {
  const file = baseName(path)
  if (file === 'module-info.java' || file === 'package-info.java') return []
  const toks = lexAll(String(text), JAVA_SPEC)
  const pkgs = []
  const names = new Set([file.replace(/\.java$/, '')])
  const imports = []
  const uses = makeUses()
  let depth = 0
  let header = true
  for (let i = 0; i < toks.length; i++) {
    const tok = toks[i]
    if (tok.t === 'p') {
      if (tok.v === '{') depth++
      else if (tok.v === '}' && depth > 0) depth--
      continue
    }
    if (tok.t !== 'w') continue
    const prev = toks[i - 1]
    if (depth === 0 && header && !isP(prev, '.')) {
      if (tok.v === 'package' && isWord(toks[i + 1])) {
        const one = readDotted(toks, i + 1)
        pkgs.push(one.name)
        i = one.end - 1
        continue
      }
      if (tok.v === 'import') {
        let j = i + 1
        if (toks[j]?.t === 'w' && toks[j].v === 'static') j++
        if (isWord(toks[j])) {
          const one = readDotted(toks, j)
          imports.push(one.name)
          i = one.end - 1
          continue
        }
      }
    }
    if (depth === 0 && JAVA_TYPES.has(tok.v) && !isP(prev, '.') && isWord(toks[i + 1])) {
      // `record` is a plain identifier elsewhere: it declares a type only when a parameter list or generics follow the name.
      if (tok.v !== 'record' || isP(toks[i + 2], '(') || isP(toks[i + 2], '<')) {
        names.add(toks[i + 1].v)
        header = false
        // The name itself is a declaration, not a use.
        i++
        continue
      }
    }
    uses.add(tok, prev)
  }
  const out = []
  for (const pkg of pkgs) out.push([pkg, 'p'])
  for (const name of names) out.push([name, 'n'])
  for (const spec of imports) out.push([spec, 'i'])

  return [...out, ...uses.spec()]
}

// ---- Kotlin

const KT_DECLS = new Set(['class', 'interface', 'object', 'typealias', 'fun', 'val', 'var'])

// The name a `fun` or `val`/`var` declares: the last identifier before `(` (fun) or before `:`, `=`, `by` (property), skipping a
// receiver `Type.` and generics `<...>`. null for anything odd (backticks, destructuring, an anonymous fun).
function kotlinMember(toks, from, isFun) {
  let angle = 0
  let last = null
  for (let j = from; j < toks.length && j < from + 60; j++) {
    const tok = toks[j]
    if (tok.t === 'nl') return isFun ? null : last
    if (tok.t === 'w') {
      if (angle === 0) {
        if (!isFun && tok.v === 'by') return last
        last = tok.v
      }
      continue
    }
    if (tok.t !== 'p') continue
    if (tok.v === '`') return null
    if (tok.v === '<') angle++
    else if (tok.v === '>') {
      // the arrow of a function type is not a closing bracket
      if (!isP(toks[j - 1], '-') && angle > 0) angle--
    } else if (angle === 0) {
      if (tok.v === '(') return isFun ? last : null
      if (!isFun && (tok.v === ':' || tok.v === '=' || tok.v === ';')) return last
      if (tok.v === '{' || tok.v === ';' || tok.v === '=') return isFun ? null : last
    }
  }

  return null
}

function parseKotlin(text) {
  const toks = lexAll(String(text), KOTLIN_SPEC)
  const pkgs = []
  const names = new Set()
  const imports = []
  const uses = makeUses(true)
  let depth = 0
  let header = true
  for (let i = 0; i < toks.length; i++) {
    const tok = toks[i]
    if (tok.t === 'p') {
      if (tok.v === '{' || tok.v === '(') depth++
      else if ((tok.v === '}' || tok.v === ')') && depth > 0) depth--
      continue
    }
    if (tok.t !== 'w') continue
    const prev = toks[i - 1]
    const starts = prev === undefined || prev.t === 'nl' || isP(prev, ';')
    if (depth === 0 && header && starts) {
      if (tok.v === 'package' && isWord(toks[i + 1])) {
        const one = readDotted(toks, i + 1)
        pkgs.push(one.name)
        i = one.end - 1
        continue
      }
      if (tok.v === 'import' && isWord(toks[i + 1])) {
        const one = readDotted(toks, i + 1)
        imports.push(one.name)
        // an alias (`as D`) is only a local name: dropped, and not counted as a use
        const alias = toks[one.end]
        i = one.end - 1 + (alias?.t === 'w' && alias.v === 'as' && isWord(toks[one.end + 1]) ? 2 : 0)
        continue
      }
    }
    // `Foo::class` and `x.object` are not declarations
    const quoted = isP(prev, '.') || (isP(prev, ':') && isP(toks[i - 2], ':'))
    if (depth === 0 && KT_DECLS.has(tok.v) && !quoted) {
      header = false
      let name = null
      if (tok.v === 'fun' || tok.v === 'val' || tok.v === 'var') {
        if (!(tok.v === 'fun' && toks[i + 1]?.v === 'interface')) name = kotlinMember(toks, i + 1, tok.v === 'fun')
      } else if (isWord(toks[i + 1])) name = toks[i + 1].v
      if (name) names.add(name)
    }
    uses.add(tok, prev)
  }
  const out = []
  for (const pkg of pkgs) out.push([pkg, 'p'])
  for (const name of names) out.push([name, 'n'])
  for (const spec of imports) out.push([spec, 'i'])

  return [...out, ...uses.spec()]
}

// ---- resolve

const parts = spec => spec.split('.').filter(Boolean)

// The files declaring `a.b.C[.member]`: the longest package prefix first, so `a.b.C.Inner` and the member of a static import both end at
// the file of the top-level `C`. [] when no prefix names a declared top-level name.
function classFiles(name, env) {
  const all = parts(name)
  for (let k = all.length - 1; k >= 1; k--) {
    const hit = env.decl?.name?.get(`${all.slice(0, k).join('.')}\0${all[k]}`)
    if (hit && hit.length > 0) return hit.filter(one => env.files.has(one))
  }

  return []
}

// The files of a package that a wildcard import can mean, narrowed by what the importing file uses.
function packageFiles(from, pkg, env) {
  const all = env.decl?.pkg?.get(pkg)
  if (!all) return { files: [], known: false }
  const used = env.uses?.get(from)
  let files = all
  if (used) {
    const picked = new Set()
    for (const name of used) for (const one of env.decl.name.get(`${pkg}\0${name}`) ?? []) picked.add(one)
    files = all.filter(one => picked.has(one))
  }

  return { files: [...new Set(files)].filter(one => one !== from && env.files.has(one)), known: true, narrowed: Boolean(used) }
}

function resolveJvm(from, spec, kind, env) {
  if (kind !== 'i') return []
  if (spec.endsWith('.*')) {
    const base = spec.slice(0, -2)
    const direct = classFiles(base, env)
    if (direct.length > 0) return direct.filter(one => one !== from)
    const { files } = packageFiles(from, base, env)

    return files.length > WIDE ? [] : files
  }

  return [...new Set(classFiles(spec, env))].filter(one => one !== from)
}

function missJvm(spec, kind, env) {
  if (kind !== 'i') return 'ignore'
  const wild = spec.endsWith('.*')
  const base = wild ? spec.slice(0, -2) : spec
  if (wild && classFiles(base, env).length === 0) {
    const one = packageFiles('', base, env)
    // `from` is not known here, so the width is measured on the package as a whole; the narrowed width was already checked by resolve
    if (one.known) return one.files.length > WIDE ? 'wide' : 'unresolved'
  }
  const all = parts(base)
  for (let k = all.length; k >= 1; k--) if (env.decl?.pkg?.has(all.slice(0, k).join('.'))) return 'unresolved'

  return 'ext'
}

// Files of the importing file's own package that declare a name it uses (no import is needed for those).
const OWN_PKGS = new WeakMap()

export function samePackage(from, env) {
  const pkgMap = env.decl?.pkg
  const used = env.uses?.get(from)
  if (!pkgMap || !used) return []
  let byFile = OWN_PKGS.get(pkgMap)
  if (!byFile) {
    byFile = new Map()
    for (const [pkg, files] of pkgMap) for (const file of files) byFile.set(file, [...(byFile.get(file) ?? []), pkg])
    OWN_PKGS.set(pkgMap, byFile)
  }
  const out = new Set()
  for (const pkg of byFile.get(from) ?? []) {
    for (const name of used) for (const one of env.decl.name.get(`${pkg}\0${name}`) ?? []) if (one !== from && env.files.has(one)) out.add(one)
  }

  return [...out]
}

// ---- the test pairing

// `mod/src/test/java/com/x/FooTest.java` and `mod/src/main/java/com/x/Foo.java` share a key; the module in front of `src` stays in it.
const SRC_ROOT = /(?:^|\/)src\/(?:main|test)\/(?:java|kotlin)\//
function dirKey(path) {
  const m = SRC_ROOT.exec(path)
  if (!m) return dirOf(path)
  const before = path.slice(0, m.index)

  return dirOf(before + '/' + path.slice(m.index + m[0].length)).replace(/^\//, '')
}

const stemOf = ext => path => {
  const name = baseName(path).replace(ext, '')
  const stem = name.replace(/(?<=[a-z0-9])(?:Tests?|IT)$/, '')

  return stem || name
}

export const JAVA_LANG = {
  id: 'java',
  family: 'jvm',
  ext: /\.java$/,
  label: () => 'java',
  configNames: [],
  test: { re: /(Tests?|IT)\.java$|(^|\/)src\/test\//, stem: stemOf(/\.java$/), dirKey },
  approx: 'A class of the same package needs no import, so those edges come from the names a file uses and may include a name that only looks the same.',
  parse: parseJava,
  context: () => undefined,
  resolve: resolveJvm,
  miss: missJvm,
}

export const KOTLIN_LANG = {
  id: 'kt',
  family: 'jvm',
  ext: /\.kt$/,
  label: () => 'kt',
  configNames: [],
  test: { re: /(Tests?)\.kt$|(^|\/)src\/test\//, stem: stemOf(/\.kt$/), dirKey },
  approx: 'A declaration of the same package needs no import, so those edges come from the names a file uses and may include a name that only looks the same.',
  parse: parseKotlin,
  context: () => undefined,
  resolve: resolveJvm,
  miss: missJvm,
}
