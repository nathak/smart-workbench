import { expect, test } from 'claude-code/testing'

// @ts-ignore: a plain module of the graph engine; it imports only the shared lexer
import { C_LANG } from '../tools/graph-c.mjs'

const specs = (text: string): string[] => (C_LANG.parse(text, 'a.c') as [string, string][]).map(one => one[0])
const env = (paths: string[]) => {
  const files = new Set(paths)

  return { files, dirFiles: new Map(), decl: undefined, uses: undefined, ctx: C_LANG.context('', new Map(), files) }
}

test('reads quoted and angle includes', () => {
  expect(specs('#include "a.h"\n#include <stdio.h>\n#include <sys/types.h>\n')).toEqual(['"a.h', '<stdio.h', '<sys/types.h'])
})

test('reads include with spaces, include_next and a trailing comment', () => {
  expect(specs('#  include   "a.h" // x\n  # include_next <b.h> /* y */\n')).toEqual(['"a.h', '<b.h'])
})

test('skips comments, strings and raw strings', () => {
  const text = [
    '// #include "line.h"',
    '/* #include "block.h"',
    '#include "block2.h" */',
    'const char *s = "#include \\"str.h\\"";',
    'auto r = R"x(#include "hidden.h")x";',
    'auto m = R"(',
    '#include "multi.h"',
    ')";',
    '#include "real.h"',
  ].join('\n')
  expect(specs(text)).toEqual(['"real.h'])
})

test('a continued line comment hides the next line', () => {
  expect(specs('// note \\\n#include "hidden.h"\n#include "seen.h"\n')).toEqual(['"seen.h'])
})

test('the # must be the first token of its line', () => {
  expect(specs('a #include "x.h"\n#define M(x) #x\n#define N #include "y.h"\n/* c */ #include "z.h"\n')).toEqual(['"z.h'])
})

test('a macro include is skipped', () => {
  expect(specs('#define H "a.h"\n#include H\n#include "b.h"\n')).toEqual(['"b.h'])
})

test('angle form with subfolders and dots', () => {
  expect(specs('#include <a/b/../c.h>\n#include < spaced.h >\n#include <unterminated.h\n#include "ok.h"\n')).toEqual(['<a/b/../c.h', '<spaced.h', '"ok.h'])
})

test('#if 0 skips includes, with nesting and #else', () => {
  const text = [
    '#include "a.h"',
    '#if 0',
    '#include "dead1.h"',
    '#ifdef X',
    '#include "dead2.h"',
    '#else',
    '#include "dead3.h"',
    '#endif',
    '#else',
    '#include "live.h"',
    '#endif',
    '#if (0)',
    '#include "dead4.h"',
    '#endif',
    '#include "b.h"',
  ].join('\n')
  expect(specs(text)).toEqual(['"a.h', '"live.h', '"b.h'])
})

test('#if 0 ended by #elif, and other conditionals read both branches', () => {
  const text = '#if 0\n#include "dead.h"\n#elif Y\n#include "e.h"\n#endif\n#ifdef X\n#include "x.h"\n#else\n#include "y.h"\n#endif\n#if 0 || Z\n#include "z.h"\n#endif\n'
  expect(specs(text)).toEqual(['"e.h', '"x.h', '"y.h', '"z.h'])
})

test('an #else of an inner conditional in a dead region does not revive it', () => {
  expect(specs('#if 0\n#if A\n#else\n#include "dead.h"\n#endif\n#include "dead2.h"\n#endif\n#include "ok.h"\n')).toEqual(['"ok.h'])
})

test('garbage and stray #endif never throw', () => {
  expect(specs('#endif\n#endif\n#include\n#include "\n#else\n')).toEqual([])
  expect(C_LANG.parse(undefined as unknown as string, 'a.c')).toEqual([])
})

test('resolve: quoted looks beside the includer first, then the include dirs', () => {
  const e = env(['src/a.c', 'src/x.h', 'include/x.h', 'include/sub/y.h'])
  expect(C_LANG.resolve('src/a.c', '"x.h', 'i', e)).toEqual(['src/x.h'])
  expect(C_LANG.resolve('src/a.c', '"sub/y.h', 'i', e)).toEqual(['include/sub/y.h'])
  expect(C_LANG.resolve('src/a.c', '"nope.h', 'i', e)).toEqual([])
})

test('resolve: angle only through the include dirs, never beside the includer', () => {
  const e = env(['app/a.c', 'app/x.h', 'include/y.h', 'lib/include/z.h'])
  expect(C_LANG.resolve('app/a.c', '<x.h', 'i', e)).toEqual([])
  expect(C_LANG.resolve('app/a.c', '<y.h', 'i', e)).toEqual(['include/y.h'])
  expect(C_LANG.resolve('app/a.c', '<z.h', 'i', e)).toEqual(['lib/include/z.h'])
  expect(C_LANG.resolve('app/a.c', '<stdio.h', 'i', e)).toEqual([])
})

test('resolve: .. segments are normalized and never leave the files', () => {
  const e = env(['src/a/b.c', 'src/c.h', 'root.h'])
  expect(C_LANG.resolve('src/a/b.c', '"../c.h', 'i', e)).toEqual(['src/c.h'])
  expect(C_LANG.resolve('src/a/b.c', '"../../../x.h', 'i', e)).toEqual([])
  expect(C_LANG.resolve('src/a/b.c', '"/root.h', 'i', e)).toEqual([])
  expect(C_LANG.resolve('src/a/b.c', '<root.h', 'i', e)).toEqual(['root.h'])
})

test('context: root, include, inc, src, then X/include and X/inc that hold a header', () => {
  const files = new Set(['lib/include/a.h', 'lib/include/deep/b.hpp', 'zed/inc/c.h', 'only/include/d.c', 'include/e.h', 'a/b.c'])
  expect(C_LANG.context('', new Map(), files)).toEqual({ includeDirs: ['', 'include', 'inc', 'src', 'lib/include', 'zed/inc'] })
})

test('miss: quoted is unresolved, angle is external', () => {
  expect(C_LANG.miss('"a.h', 'i', env([]))).toBe('unresolved')
  expect(C_LANG.miss('<stdio.h', 'i', env([]))).toBe('ext')
})

test('label per extension, case-insensitive ext', () => {
  const label = (path: string) => C_LANG.label(path)
  expect([label('a.c'), label('a.cc'), label('a.cpp'), label('a.cxx'), label('a.c++')]).toEqual(['c', 'cpp', 'cpp', 'cpp', 'cpp'])
  expect(['a.h', 'a.hh', 'a.hpp', 'a.hxx', 'a.h++', 'a.inl', 'a.ipp', 'a.tpp'].map(label)).toEqual(Array(8).fill('h'))
  expect(C_LANG.ext.test('A.CPP')).toBe(true)
  expect(C_LANG.ext.test('a.hpp')).toBe(true)
  expect(C_LANG.ext.test('a.cs')).toBe(false)
  expect(C_LANG.ext.test('a.txt')).toBe(false)
})

test('test files and stems pair a test with its source', () => {
  const { re, stem } = C_LANG.test
  expect(['foo_test.cc', 'foo_unittest.cpp', 'src/test_foo.c', 'tests/x.c', 'a/test/y.cpp'].every(path => re.test(path))).toBe(true)
  expect(['foo.cc', 'src/contest.c', 'latest/x.c'].some(path => re.test(path))).toBe(false)
  expect([stem('src/foo_test.cc'), stem('test_foo.c'), stem('foo_unittest.cpp'), stem('src/foo.h'), stem('foo.cxx')]).toEqual(['foo', 'foo', 'foo', 'foo', 'foo'])
})

test('a 256 KB file parses fast', () => {
  const unit = '#include "a.h"\n// #include "b.h"\nint x = 1; /* c */ const char *s = "#include <d.h>";\n#if 0\n#include "e.h"\n#endif\n'
  const text = unit.repeat(Math.ceil((256 * 1024) / unit.length))
  const start = Date.now()
  const out = C_LANG.parse(text, 'big.c')
  expect(Date.now() - start).toBeLessThan(500)
  expect(out.length).toBeLessThanOrEqual(2000)
  expect(out.length).toBeGreaterThan(100)
})
