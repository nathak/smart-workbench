import { expect, test } from 'claude-code/testing'

// @ts-ignore: a plain module of the graph engine; it imports nothing, so a test may import it
import { dirOf, lex, normalize } from '../tools/graph-scan.mjs'

type Token = { t: string; v: string; at: number }
const tokens = (text: string, spec: object): Token[] => [...lex(text, spec)] as Token[]
const brief = (text: string, spec: object): string[] => tokens(text, spec).map(one => (one.t === 'nl' ? '\\n' : one.t === 's' ? `"${one.v}"` : one.v))

const unprefixed = (m: string[]) => m[0].replace(/^[rRbBuUfF]+/, '')
const PY = {
  line: ['#'],
  strings: [
    { open: /[rRbBuUfF]{0,2}(?:'''|""")/y, close: unprefixed, escape: '\\', multiline: true },
    { open: /[rRbBuUfF]{0,2}['"]/y, close: unprefixed, escape: '\\' },
  ],
}
const JAVA = { line: ['//'], block: { open: '/*', close: '*/' }, strings: [{ open: '"""', escape: '\\', multiline: true }, { open: '"', escape: '\\' }, { open: "'", escape: '\\' }] }
const KOTLIN = { line: ['//'], block: { open: '/*', close: '*/', nest: true }, strings: [{ open: '"""', multiline: true, interp: { open: '${', close: '}' } }, { open: '"', escape: '\\', interp: { open: '${', close: '}' } }] }
const RUST = { line: ['//'], block: { open: '/*', close: '*/', nest: true }, strings: [{ open: /b?r(#*)"/y, close: (m: string[]) => `"${m[1]}`, multiline: true }, { open: /b?"/y, close: '"', escape: '\\', multiline: true }] }
const C = { line: ['//'], lineContinues: true, block: { open: '/*', close: '*/' }, strings: [{ open: /R"([^(\s]{0,16})\(/y, close: (m: string[]) => `)${m[1]}"`, multiline: true }, { open: '"', escape: '\\' }, { open: "'", escape: '\\' }] }
const CS = {
  line: ['//'],
  block: { open: '/*', close: '*/' },
  strings: [
    { open: /\$@"|@\$"/y, close: '"', escape: 'double', multiline: true, interp: { open: '{', close: '}', literal: '{{' } },
    { open: '@"', close: '"', escape: 'double', multiline: true },
    { open: '$"', close: '"', escape: '\\', interp: { open: '{', close: '}', literal: '{{' } },
    { open: '"', escape: '\\' },
  ],
}

test('path helpers', () => {
  expect(dirOf('a/b/c.ts')).toBe('a/b')
  expect(dirOf('c.ts')).toBe('')
  expect(normalize('a/b/../c')).toBe('a/c')
  expect(normalize('../x')).toBe(null)
  expect(normalize('./a//b')).toBe('a/b')
})

test('words, punctuation and line breaks; comments and strings are not read as words', () => {
  expect(brief('import a.b  # import hidden\nfrom x import y', PY)).toEqual(['import', 'a', '.', 'b', '\\n', 'from', 'x', 'import', 'y'])
  expect(brief('a // import hidden\nb /* import hidden\n too */ c', JAVA)).toEqual(['a', '\\n', 'b', 'c'])
  expect(brief('say("import hidden") ok', JAVA)).toEqual(['say', '(', '"import hidden"', ')', 'ok'])
})

test('Python: prefixes, triple quotes with quotes inside, an unterminated string ends at the line', () => {
  expect(brief('x = f"a {b}" ; y = rb\'c\'', PY)).toEqual(['x', '=', '"a {b}"', ';', 'y', '=', '"c"'])
  expect(brief('"""doc "quoted" import z\nmore"""\nimport q', PY)).toEqual(['"doc "quoted" import z\nmore"', '\\n', 'import', 'q'])
  expect(brief('s = "open\nimport r', PY)).toEqual(['s', '=', '"open"', '\\n', 'import', 'r'])
  // a word that merely ends in a prefix letter is a word
  expect(brief('elif"x"', PY)).toEqual(['elif', '"x"'])
})

test('Java: text blocks and escapes', () => {
  expect(brief('String s = """\n  import hidden; \\""" still\n"""; int n;', JAVA)).toEqual(['String', 's', '=', '"\n  import hidden; """ still\n"', ';', 'int', 'n', ';'])
  expect(brief("char c = '\\''; import a;", JAVA)).toEqual(['char', 'c', '=', "\"'\"", ';', 'import', 'a', ';'])
})

test('Kotlin: nested comments and templates with strings and braces inside', () => {
  expect(brief('/* a /* b */ import hidden */ import real', KOTLIN)).toEqual(['import', 'real'])
  expect(brief('val s = "x ${f("}") + { 1 }} y"; import ok', KOTLIN)).toEqual(['val', 's', '=', '"x  y"', ';', 'import', 'ok'])
  expect(brief('val r = """a ${"b"} import hidden"""\nimport ok', KOTLIN)).toEqual(['val', 'r', '=', '"a  import hidden"', '\\n', 'import', 'ok'])
})

test('Rust: raw strings with hashes, nested comments, a lifetime is not a string', () => {
  expect(brief('let s = r##"a "# use hidden; "##; use real;', RUST)).toEqual(['let', 's', '=', '"a "# use hidden; "', ';', 'use', 'real', ';'])
  expect(brief('/* x /* y */ use hidden; */ use real;', RUST)).toEqual(['use', 'real', ';'])
  expect(brief("fn f<'a>(x: &'a str) { use real; }", RUST)).toEqual(['fn', 'f', '<', "'", 'a', '>', '(', 'x', ':', '&', "'", 'a', 'str', ')', '{', 'use', 'real', ';', '}'])
})

test('C: a raw string, a continued line comment, include lines keep their line breaks', () => {
  expect(brief('#include "a.h" // c \\\n #include hidden\n#include <b.h>', C)).toEqual(['#', 'include', '"a.h"', '\\n', '#', 'include', '<', 'b', '.', 'h', '>'])
  expect(brief('auto s = R"x(#include hidden)x"; ok', C)).toEqual(['auto', 's', '=', '"#include hidden"', ';', 'ok'])
})

test('C#: verbatim, interpolated, doubled quotes and doubled braces', () => {
  expect(brief('var a = @"x ""using hidden;"" y"; using real;', CS)).toEqual(['var', 'a', '=', '"x "using hidden;" y"', ';', 'using', 'real', ';'])
  expect(brief('var b = $"v {{ {f("}")} using hidden"; using real;', CS)).toEqual(['var', 'b', '=', '"v {{  using hidden"', ';', 'using', 'real', ';'])
})

test('a runaway input stops at the token limit', () => {
  // the limit counts steps of the scan, so a few tokens are read and the rest is left
  const read = [...lex('a '.repeat(50), {}, 10)].length
  expect(read).toBeGreaterThan(0)
  expect(read).toBeLessThan(10)
})

test('offsets point at the start of each token', () => {
  const list = tokens('ab "c" d', JAVA)
  expect(list.map(one => one.at)).toEqual([0, 3, 7])
})

test('a string nested without end inside interpolations is cut at a depth, quickly, without a crash', () => {
  const text = '"${'.repeat(20000) + 'import hidden'
  const started = Date.now()
  const list = [...lex(text, KOTLIN)]
  expect(Date.now() - started).toBeLessThan(2000)
  expect(list.some(one => one.t === 'w' && one.v === 'import')).toBe(false)
})
