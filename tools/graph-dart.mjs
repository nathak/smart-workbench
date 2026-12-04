// The Dart module of the import graph: directives (import, export, part, part of) with a uri, in the header of a file. Imports only the
// shared lexer; nothing is read from disk.
import { dirOf, lex, normalize } from './graph-scan.mjs'

const SPEC = {
  line: ['//'],
  // Dart block comments nest, unlike C.
  block: { open: '/*', close: '*/', nest: true },
  strings: [
    // Raw strings have no escapes and no interpolation; the prefix r is part of the opening so that r'$x' is not read as a word and a string.
    { open: /r(?:'''|""")/y, close: m => m[0].slice(1), multiline: true },
    { open: /r['"]/y, close: m => m[0].slice(1) },
    { open: "'''", escape: '\\', multiline: true, interp: { open: '${', close: '}' } },
    { open: '"""', escape: '\\', multiline: true, interp: { open: '${', close: '}' } },
    { open: "'", escape: '\\', interp: { open: '${', close: '}' } },
    { open: '"', escape: '\\', interp: { open: '${', close: '}' } },
  ],
}

const MAX_SPECS = 2000

// Directives are allowed only in the header, so reading stops at the first declaration; a string later in the file is never a uri.
function parse(text) {
  const out = []
  if (typeof text !== 'string') return out
  const push = (uri, kind) => {
    if (uri && out.length < MAX_SPECS) out.push([uri, kind])
  }
  // word: the directive being read ('' between statements); main: its first uri was read; deferred: `deferred` was seen
  let word = ''
  let main = false
  let deferred = false
  let mainAt = -1
  // `if (dart.library.io == 'true') 'uri'`: depth counts the parentheses of the condition, a string after it closes is a uri
  let depth = 0
  let sawIf = false
  let condUri = false
  // part of: 0 not yet, 1 saw `part`, 2 saw `part of`
  let part = 0
  // an annotation before a directive: `@x`, `@x.y(args)`
  let annot = 0
  for (const tok of lex(text, SPEC)) {
    if (tok.t === 'nl') continue
    if (word === '') {
      if (annot === 1) {
        // the name of the annotation
        if (tok.t === 'w' || (tok.t === 'p' && tok.v === '.')) continue
        annot = 0
        if (tok.t === 'p' && tok.v === '(') {
          annot = 2
          depth = 1
          continue
        }
      } else if (annot === 2) {
        if (tok.t === 'p' && tok.v === '(') depth++
        else if (tok.t === 'p' && tok.v === ')' && --depth === 0) annot = 0
        continue
      }
      if (tok.t === 'p' && tok.v === ';') continue
      if (tok.t === 'p' && tok.v === '@') {
        annot = 1
        continue
      }
      if (tok.t === 'w' && (tok.v === 'import' || tok.v === 'export' || tok.v === 'part' || tok.v === 'library')) {
        word = tok.v
        main = false
        deferred = false
        depth = 0
        sawIf = false
        condUri = false
        part = word === 'part' ? 1 : 0
        continue
      }
      break
    }
    if (tok.t === 'p' && tok.v === ';') {
      word = ''
      continue
    }
    if (word === 'library') continue
    if (word === 'part') {
      if (part === 1 && tok.t === 'w' && tok.v === 'of') part = 2
      else if (tok.t === 's' && !main) {
        push(tok.v, 'm')
        main = true
      }
      continue
    }
    // import or export
    if (tok.t === 's') {
      if (!main) {
        mainAt = out.length
        push(tok.v, word === 'export' ? 'r' : 'i')
        main = true
      } else if (condUri && depth === 0) {
        push(tok.v, word === 'export' ? 'r' : deferred ? 'd' : 'i')
        condUri = false
      }
    } else if (tok.t === 'w') {
      // `deferred as` follows the main uri, so its entry is changed after the fact; conditional uris of it are deferred too
      if (tok.v === 'deferred' && main && depth === 0 && word === 'import') {
        deferred = true
        if (out[mainAt]) out[mainAt][1] = 'd'
      }
      else if (tok.v === 'if' && depth === 0) sawIf = true
    } else if (tok.t === 'p') {
      if (tok.v === '(') depth++
      else if (tok.v === ')' && depth > 0 && --depth === 0 && sawIf) {
        sawIf = false
        condUri = true
      }
    }
  }

  // `deferred as` comes before the conditionals, but a deferred import is read as one kind throughout, so fix up the earlier ones lazily:
  // nothing to do here, because `deferred` is seen before any `if`.
  return out
}

function context(_root, configs) {
  const names = new Map()
  const packages = []
  for (const { path, text } of configs?.get('pubspec.yaml') ?? []) {
    if (typeof text !== 'string') continue
    for (const line of text.split('\n')) {
      const m = /^name[ \t]*:[ \t]*(.*)$/.exec(line.replace(/\r$/, ''))
      if (!m) continue
      let value = m[1].trim()
      const quote = value[0] === '"' || value[0] === "'" ? value[0] : ''
      if (quote) value = value.slice(1, Math.max(1, value.indexOf(quote, 1)))
      else value = value.replace(/[ \t]#.*$/, '').trim()
      if (/^[\w.-]+$/.test(value) && !names.has(value)) {
        names.set(value, dirOf(path))
        packages.push({ name: value, dir: dirOf(path) })
      }
      break
    }
  }

  return { packages: names, list: packages }
}

const SCHEME = /^([A-Za-z][A-Za-z0-9+.-]*):/

// 'package:NAME/rest' split into [name, rest]; rest is '' when there is no slash.
function splitPackage(spec) {
  const body = spec.slice('package:'.length)
  const slash = body.indexOf('/')

  return slash < 0 ? [body, ''] : [body.slice(0, slash), body.slice(slash + 1)]
}

export const DART_LANG = {
  id: 'dart',
  family: 'dart',
  ext: /\.dart$/,
  label: () => 'dart',
  configNames: ['pubspec.yaml'],
  // A test in test/ pairs with lib/ by its file name; the folders are not compared, so a nested layout pairs by name only.
  test: { re: /_test\.dart$|(^|\/)test\//, stem: path => path.slice(path.lastIndexOf('/') + 1).replace(/_test\.dart$|\.dart$/, '') },
  parse,
  context,
  resolve(from, spec, _kind, env) {
    if (typeof spec !== 'string' || spec === '') return []
    const scheme = SCHEME.exec(spec)
    let path = null
    if (scheme) {
      if (scheme[1] !== 'package') return []
      const [name, rest] = splitPackage(spec)
      const dir = env.ctx?.packages?.get(name)
      if (dir === undefined || rest === '') return []
      path = normalize(dir ? `${dir}/lib/${rest}` : `lib/${rest}`)
    } else if (spec.startsWith('/')) return []
    else path = normalize(`${dirOf(from)}/${spec}`)

    return path && env.files.has(path) ? [path] : []
  },
  miss(spec, _kind, env) {
    if (typeof spec !== 'string') return 'ignore'
    const scheme = SCHEME.exec(spec)
    if (!scheme) return 'unresolved'
    if (scheme[1] !== 'package') return 'ext'

    return env.ctx?.packages?.has(splitPackage(spec)[0]) ? 'unresolved' : 'ext'
  },
}
