import { expect, test } from 'claude-code/testing'

// @ts-ignore: a plain module of the graph engine; it imports only graph-scan.mjs
import { DART_LANG } from '../tools/graph-dart.mjs'

const specs = (text: string): string[] => DART_LANG.parse(text, 'lib/a.dart').map((one: string[]) => `${one[1]}:${one[0]}`)

const env = (files: string[], ctx: unknown) => ({ files: new Set(files), dirFiles: new Map(), decl: { pkg: new Map(), name: new Map() }, uses: new Map(), ctx })
const ctxOf = (pubs: Array<[string, string]>) => DART_LANG.context('/', new Map([['pubspec.yaml', pubs.map(([path, text]) => ({ path, text }))]]), new Set())

test('import forms: plain, as, show, hide, deferred', () => {
  const text = `library app;
import 'dart:io';
import "package:app/a.dart" as a;
import 'b.dart' show x, y hide z;
import 'c.dart' deferred as c;
`
  expect(specs(text)).toEqual(['i:dart:io', 'i:package:app/a.dart', 'i:b.dart', 'd:c.dart'])
})

test('conditional imports and exports give every uri', () => {
  const text = `import 'stub.dart'
  if (dart.library.io) 'io.dart'
  if (dart.library.html == 'true') 'html.dart';
export 'e.dart' show E if (dart.library.io) 'e_io.dart';
`
  expect(specs(text)).toEqual(['i:stub.dart', 'i:io.dart', 'i:html.dart', 'r:e.dart', 'r:e_io.dart'])
})

test('part and part of; a library name is skipped', () => {
  expect(specs("part 'a.g.dart';\npart of 'main.dart';\npart of lib.name;\nimport 'x.dart';")).toEqual(['m:a.g.dart', 'm:main.dart', 'i:x.dart'])
})

test('comments and strings produce nothing', () => {
  expect(specs("// import 'a.dart';\n/* import 'b.dart'; /* nested import 'n.dart'; */ import 'c.dart'; */\nimport 'd.dart';")).toEqual(['i:d.dart'])
  expect(specs("import r'raw\\$x.dart';")).toEqual(['i:raw\\$x.dart'])
  // a raw triple string is one string: what looks like a directive inside it is text
  expect(specs("part r'''a\nimport 'in.dart';\n''' ;")).toEqual(["m:a\nimport 'in.dart';\n"])
})

test('annotations before a directive are skipped; reading stops at the first declaration', () => {
  expect(specs("@Deprecated('x')\nlibrary a;\nimport 'a.dart';\nclass A {}\nconst s = \"import 'late.dart';\";\nimport 'later.dart';")).toEqual(['i:a.dart'])
  expect(specs("void main() {}\nimport 'a.dart';")).toEqual([])
})

test('garbage never throws', () => {
  expect(specs("import")).toEqual([])
  expect(specs("import 'a")).toEqual(['i:a'])
  expect(specs("export 'a.dart' if (")).toEqual(['r:a.dart'])
  expect(DART_LANG.parse(undefined as any, 'a.dart')).toEqual([])
})

test('a 256 KB file parses fast', () => {
  const text = "import 'a.dart';\n" + "// import 'x.dart'; ".repeat(13000) + '\nclass A { String s = "${"x"}"; }\n' + 'x '.repeat(5000)
  const t = Date.now()
  expect(specs(text)).toEqual(['i:a.dart'])
  expect(Date.now() - t).toBeLessThan(500)
})

test('context: root and nested pubspec', () => {
  const ctx = ctxOf([
    ['pubspec.yaml', 'name: app\nversion: 1\n'],
    ['packages/foo/pubspec.yaml', "name: 'foo' # the package\n"],
    ['packages/bad/pubspec.yaml', '  name: indented\n'],
  ])
  expect([...ctx.packages]).toEqual([['app', ''], ['foo', 'packages/foo']])
  const e = env(['lib/a.dart', 'lib/src/b.dart', 'packages/foo/lib/f.dart', 'x.dart'], ctx)
  expect(DART_LANG.resolve('lib/a.dart', 'package:app/src/b.dart', 'i', e)).toEqual(['lib/src/b.dart'])
  expect(DART_LANG.resolve('lib/a.dart', 'package:foo/f.dart', 'i', e)).toEqual(['packages/foo/lib/f.dart'])
  expect(DART_LANG.resolve('lib/a.dart', 'package:foo/none.dart', 'i', e)).toEqual([])
  expect(DART_LANG.resolve('lib/a.dart', 'package:app/../../x.dart', 'i', e)).toEqual([])
  expect(DART_LANG.miss('package:foo/none.dart', 'i', e)).toBe('unresolved')
  expect(DART_LANG.miss('package:flutter/material.dart', 'i', e)).toBe('ext')
  expect(DART_LANG.miss('dart:io', 'i', e)).toBe('ext')
  expect(DART_LANG.resolve('lib/a.dart', 'dart:io', 'i', e)).toEqual([])
  expect(DART_LANG.resolve('lib/a.dart', 'file:///x.dart', 'i', e)).toEqual([])
  expect(DART_LANG.resolve('lib/a.dart', 'http://x/y.dart', 'i', e)).toEqual([])
})

test('relative uris resolve against the importing folder and never leave the root', () => {
  const e = env(['lib/a.dart', 'lib/src/b.dart', 'x.dart'], ctxOf([]))
  expect(DART_LANG.resolve('lib/src/c.dart', '../a.dart', 'i', e)).toEqual(['lib/a.dart'])
  expect(DART_LANG.resolve('lib/a.dart', 'src/b.dart', 'm', e)).toEqual(['lib/src/b.dart'])
  expect(DART_LANG.resolve('lib/a.dart', '../../x.dart', 'i', e)).toEqual([])
  expect(DART_LANG.resolve('a.dart', '../x.dart', 'i', e)).toEqual([])
  expect(DART_LANG.resolve('lib/a.dart', '/abs.dart', 'i', e)).toEqual([])
  expect(DART_LANG.miss('../gone.dart', 'i', e)).toBe('unresolved')
  expect(DART_LANG.resolve('lib/a.dart', 'package:app/a.dart', 'i', env(['lib/a.dart'], undefined))).toEqual([])
})

test('module shape and test pairing', () => {
  expect(DART_LANG.ext.test('a.dart')).toBe(true)
  expect(DART_LANG.label('lib/a.dart')).toBe('dart')
  expect(DART_LANG.configNames).toEqual(['pubspec.yaml'])
  const { re, stem } = DART_LANG.test
  expect(re.test('lib/a_test.dart')).toBe(true)
  expect(re.test('test/a.dart')).toBe(true)
  expect(re.test('pkg/test/src/a.dart')).toBe(true)
  expect(re.test('lib/latest/a.dart')).toBe(false)
  expect(stem('test/src/foo_test.dart')).toBe('foo')
  expect(stem('lib/src/foo.dart')).toBe('foo')
})
