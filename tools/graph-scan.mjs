// What the language modules of the import graph share: path helpers and one small lexer. No dependencies, nothing is read or executed
// (a test imports this file, and a hooks test may import only files that import nothing but each other).
//
//   lex(text, spec)  yields tokens { t, v, at }: t is 'w' (a word: letters, digits, _ and $), 'p' (one punctuation character), 's' (a string,
//                    v is its text, cut to 400 characters) or 'nl' (a line break outside comments and strings). Comments and the inside of
//                    strings are skipped, so a word in them is never a token. `at` is the offset in `text` where the token starts.
//
// spec = {
//   line:   ['//', '#']                        line comment markers
//   lineContinues: true                        a line comment ends at a line break that is not escaped by a backslash (C and C++)
//   block:  { open: '/*', close: '*/', nest }  a block comment, nesting when `nest` (Rust, Kotlin)
//   strings: [{
//     open:   '"' | /sticky regex/y            what starts a string (a regex is tried first, at the current offset; group 1.. may feed `close`)
//     close:  '"' | (match) => string          what ends it (default: the same text as `open`)
//     escape: '\\' | 'double' | null           a backslash skips the next character; 'double' (verbatim strings) reads a doubled close as one
//     multiline: true                          may hold line breaks (otherwise it ends, unterminated, at the line break)
//     interp: { open: '${', close: '}', literal?: '{{' }   an interpolation is skipped by brace depth, strings inside it included
//   }]
// }
// `maxTokens` stops a runaway input; the tokens read so far stand.

export const dirOf = path => {
  const at = path.lastIndexOf('/')

  return at < 0 ? '' : path.slice(0, at)
}

// `a/b/../c` becomes `a/c`; null when it climbs out of the root.
export function normalize(path) {
  const parts = []
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') {
      if (parts.length === 0) return null
      parts.pop()
    } else parts.push(part)
  }

  return parts.join('/')
}

const WORD = /[\p{L}\p{N}_$]/u
const SPACE = new Set([' ', '\t', '\r', '\f', '\v', '﻿', ' '])
const VALUE_CAP = 400
const MAX_NEST = 24

function stringSpecs(spec) {
  const list = spec.strings ?? []
  // A regex opening is tried first; plain openings longest first, so """ wins over ".
  return [...list.filter(one => one.open instanceof RegExp), ...list.filter(one => typeof one.open === 'string').sort((a, b) => b.open.length - a.open.length)]
}

// A string that starts at `i`, or null: { value, end } with `end` the offset after it.
function matchString(text, i, specs, all, depth = 0) {
  for (const one of specs) {
    let opened
    let close
    if (one.open instanceof RegExp) {
      one.open.lastIndex = i
      const m = one.open.exec(text)
      if (!m || m.index !== i || m[0] === '') continue
      opened = m[0].length
      close = typeof one.close === 'function' ? one.close(m) : (one.close ?? m[0])
    } else {
      if (!text.startsWith(one.open, i)) continue
      opened = one.open.length
      close = typeof one.close === 'function' ? one.close([one.open]) : (one.close ?? one.open)
    }

    return readBody(text, i + opened, one, close, all, depth)
  }

  return null
}

function readBody(text, from, one, close, all, depth) {
  const n = text.length
  let value = ''
  let j = from
  while (j < n) {
    if (text.startsWith(close, j)) {
      if (one.escape === 'double' && text.startsWith(close, j + close.length)) {
        if (value.length < VALUE_CAP) value += close
        j += close.length * 2
        continue
      }

      return { value, end: j + close.length }
    }
    const ch = text[j]
    if (one.escape === '\\' && ch === '\\') {
      if (value.length < VALUE_CAP) value += text[j + 1] ?? ''
      j += 2
      continue
    }
    if (ch === '\n' && !one.multiline) return { value, end: j }
    if (one.interp) {
      if (one.interp.literal && text.startsWith(one.interp.literal, j)) {
        if (value.length < VALUE_CAP) value += one.interp.literal
        j += one.interp.literal.length
        continue
      }
      if (text.startsWith(one.interp.open, j)) {
        j = skipInterp(text, j + one.interp.open.length, one.interp, all, depth + 1)
        continue
      }
    }
    if (value.length < VALUE_CAP) value += ch
    j++
  }

  return { value, end: n }
}

// From just after an interpolation's opening to just after its closing, counting braces and skipping strings in it.
function skipInterp(text, from, interp, all, level) {
  const n = text.length
  // Nesting this deep is not code: the rest of the text is left to the string (an input made to exhaust the stack ends here, quickly).
  if (level > MAX_NEST) return n
  let depth = 1
  let j = from
  while (j < n && depth > 0) {
    const nested = matchString(text, j, all, all, level)
    if (nested) {
      j = nested.end
      continue
    }
    const ch = text[j]
    if (ch === '{') depth++
    else if (ch === '}') depth--
    j++
  }

  return j
}

export function* lex(text, spec, maxTokens = 400000) {
  const n = text.length
  const lines = spec.line ?? []
  const block = spec.block
  const strings = stringSpecs(spec)
  let i = 0
  let count = 0
  while (i < n) {
    if (++count > maxTokens) return
    const ch = text[i]
    if (ch === '\n') {
      yield { t: 'nl', v: '\n', at: i }
      i++
      continue
    }
    if (SPACE.has(ch)) {
      i++
      continue
    }
    if (lines.length > 0 && lines.some(marker => text.startsWith(marker, i))) {
      while (i < n && text[i] !== '\n') {
        if (spec.lineContinues && text[i] === '\\' && (text[i + 1] === '\n' || (text[i + 1] === '\r' && text[i + 2] === '\n'))) i += text[i + 1] === '\r' ? 3 : 2
        else i++
      }
      continue
    }
    if (block && text.startsWith(block.open, i)) {
      let depth = 1
      i += block.open.length
      while (i < n && depth > 0) {
        if (block.nest && text.startsWith(block.open, i)) {
          depth++
          i += block.open.length
        } else if (text.startsWith(block.close, i)) {
          depth--
          i += block.close.length
        } else i++
      }
      continue
    }
    const at = i
    const string = strings.length > 0 ? matchString(text, i, strings, strings) : null
    if (string) {
      yield { t: 's', v: string.value, at }
      i = Math.max(string.end, i + 1)
      continue
    }
    if (WORD.test(ch)) {
      let j = i + 1
      while (j < n && WORD.test(text[j])) j++
      yield { t: 'w', v: text.slice(i, j), at }
      i = j
      continue
    }
    yield { t: 'p', v: ch, at }
    i++
  }
}
