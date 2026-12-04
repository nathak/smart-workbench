import { expect, test } from 'claude-code/testing'

// @ts-ignore: a plain module of the graph engine; it imports only graph-scan.mjs
import { JAVA_LANG, KOTLIN_LANG, samePackage } from '../tools/graph-jvm.mjs'

type Spec = [string, string]
const java = (text: string, path = 'src/main/java/a/Foo.java'): Spec[] => JAVA_LANG.parse(text, path)
const kt = (text: string, path = 'src/main/kotlin/a/Foo.kt'): Spec[] => KOTLIN_LANG.parse(text, path)
const of = (specs: Spec[], kind: string) => specs.filter(one => one[1] === kind).map(one => one[0])

// A hand-built env: decl = [[pkg, Name, file]...]
function env(decls: [string, string, string][], uses: Record<string, string[]> = {}, extra: string[] = []) {
  const pkg = new Map<string, string[]>()
  const name = new Map<string, string[]>()
  const files = new Set<string>(extra)
  for (const [p, n, f] of decls) {
    files.add(f)
    if (!pkg.has(p)) pkg.set(p, [])
    if (!pkg.get(p)!.includes(f)) pkg.get(p)!.push(f)
    const key = `${p}\0${n}`
    if (!name.has(key)) name.set(key, [])
    name.get(key)!.push(f)
  }
  const map = new Map(Object.entries(uses).map(([k, v]) => [k, new Set(v)]))

  return { files, dirFiles: new Map(), decl: { pkg, name }, uses: map, ctx: undefined }
}

test('Java: package, imports, static, wildcard, names declared', () => {
  const specs = java('package a.b;\nimport java.util.List;\nimport static x.Y.max;\nimport z.w.*;\nimport static q.R.*;\npublic class Foo { }\ninterface Bar {}\nenum Baz {}\n@interface Ann {}\nrecord Rec(int a) {}\n')
  expect(of(specs, 'p')).toEqual(['a.b'])
  expect(of(specs, 'i')).toEqual(['java.util.List', 'x.Y.max', 'z.w.*', 'q.R.*'])
  expect(of(specs, 'n')).toEqual(['Foo', 'Bar', 'Baz', 'Ann', 'Rec'])
})

test('Java: comments between the dotted parts, comments and strings never import', () => {
  expect(of(java('import a./*x*/b.C;\nclass Foo {}'), 'i')).toEqual(['a.b.C'])
  expect(of(java('// import x.Y;\n/* import x.Z; */\nclass Foo { String s = "import a.B;"; String t = """\n import c.D;\n"""; }'), 'i')).toEqual([])
  expect(of(java("class Foo { char c = '\"'; } import a.B;"), 'i')).toEqual([])
})

test('Java: an import after the first class is ignored, module-info yields nothing', () => {
  expect(of(java('import a.B;\nclass Foo {}\nimport c.D;'), 'i')).toEqual(['a.B'])
  expect(java('module a.b { requires c.d; }', 'src/main/java/module-info.java')).toEqual([])
  expect(of(java('package a; class Foo { class Inner {} }'), 'n')).toEqual(['Foo'])
  // `record` as a plain identifier is no declaration
  expect(of(java('class Foo { void f(){ int record = 1; } }'), 'n')).toEqual(['Foo'])
})

test('Java: the capitalised names used, once, in order, not after a dot', () => {
  const specs = java('import a.B;\nclass Foo extends Base { Map<String, Item> m; void f() { Util.go(); x.Hidden.y(); String s = "Quoted"; } } // Comment')
  expect(of(specs, 'u')).toEqual(['Base Map String Item Util'])
})

test('Java: 10 000 import lines parse quickly and in full', () => {
  const text = Array.from({ length: 10000 }, (_, i) => `import a.b.C${i};`).join('\n') + '\nclass Foo {}\n' + 'int x; Foo y;\n'.repeat(15000)
  const start = performance.now()
  const specs = java(text)
  expect(of(specs, 'i').length).toBe(10000)
  expect(performance.now() - start).toBeLessThan(2000)
  // garbage never throws
  expect(() => java('import ; import . * class {{{ """ /*')).not.toThrow()
})

test('Kotlin: package, imports with alias and wildcard, no semicolons needed', () => {
  const specs = kt('@file:JvmName("X")\npackage a.b\n\nimport c.D as E\nimport f.*\nimport g.h.top; import i.J\nclass Foo\n')
  expect(of(specs, 'p')).toEqual(['a.b'])
  expect(of(specs, 'i')).toEqual(['c.D', 'f.*', 'g.h.top', 'i.J'])
  expect(of(specs, 'u')).toEqual(['file JvmName Foo'])
  expect(of(kt('import util.*\nfun run(): String = helper(1).x'), 'u')).toEqual(['run String helper'])
})

test('Kotlin: comments, nested comments, raw strings and templates never import', () => {
  expect(of(kt('/* a /* b */ import x.Y */\nimport real.Z\nclass Foo'), 'i')).toEqual(['real.Z'])
  expect(of(kt('class Foo { val s = "import x.Y"; val r = """\nimport a.B\n""" }\n'), 'i')).toEqual([])
  expect(of(kt('val s = "x ${f("}") + { 1 }} y"\nimport late.A\n'), 'i')).toEqual([])
  expect(of(kt('// import a.B\nimport c.D'), 'i')).toEqual(['c.D'])
})

test('Kotlin: top-level declarations, receivers, generics, modifiers', () => {
  const specs = kt(
    [
      'package p',
      'import a.B',
      'data class Point(val x: Int)',
      'sealed interface Shape',
      'object Util { fun hidden() {} }',
      'typealias Names = List<String>',
      'private fun <T> List<T>.twice(): List<T> = this + this',
      'fun String.shout() = this',
      'suspend fun load(a: Int) {}',
      'val answer = 42',
      'internal var <T> List<T>.last2: T? = null',
      'val lazyOne by lazy { 1 }',
      'fun interface Runner { fun run() }',
      'enum class Color { RED }',
      'val x = Foo::class',
      'class Cfg(val inner: Int)',
    ].join('\n'),
  )
  expect(of(specs, 'n')).toEqual(['Point', 'Shape', 'Util', 'Names', 'twice', 'shout', 'load', 'answer', 'last2', 'lazyOne', 'Runner', 'Color', 'x', 'Cfg'])
})

test('Kotlin: an import after the header is ignored, package may differ from the folder', () => {
  expect(of(kt('package other.place\nimport a.B\nfun f() {}\nimport c.D\n', 'src/main/kotlin/x/y/Foo.kt'), 'i')).toEqual(['a.B'])
  expect(of(kt('package other.place\nclass Foo', 'src/main/kotlin/x/y/Foo.kt'), 'p')).toEqual(['other.place'])
  expect(() => kt('import . class { "${ /* """')).not.toThrow()
})

test('Kotlin: 10 000 import lines parse linearly', () => {
  const text = 'package p\n' + Array.from({ length: 10000 }, (_, i) => `import a.b.C${i}`).join('\n') + '\nclass Foo\n' + 'val x = Foo()\n'.repeat(15000)
  const start = performance.now()
  expect(of(kt(text), 'i').length).toBe(10000)
  expect(performance.now() - start).toBeLessThan(2000)
})

test('resolve: longest prefix, nested classes, static members, multi-module duplicates', () => {
  const e = env([
    ['a.b', 'C', 'm1/a/b/C.java'],
    ['a.b', 'C', 'm2/a/b/C.java'],
    ['a.b', 'Util', 'a/b/Util.kt'],
    ['a.b', 'top', 'a/b/Util.kt'],
  ])
  expect(JAVA_LANG.resolve('x/Y.java', 'a.b.C', 'i', e)).toEqual(['m1/a/b/C.java', 'm2/a/b/C.java'])
  expect(JAVA_LANG.resolve('x/Y.java', 'a.b.C.Inner', 'i', e)).toEqual(['m1/a/b/C.java', 'm2/a/b/C.java'])
  expect(JAVA_LANG.resolve('x/Y.java', 'a.b.C.max', 'i', e)).toEqual(['m1/a/b/C.java', 'm2/a/b/C.java'])
  expect(JAVA_LANG.resolve('x/Y.java', 'a.b.C.*', 'i', e)).toEqual(['m1/a/b/C.java', 'm2/a/b/C.java'])
  expect(JAVA_LANG.resolve('x/Y.java', 'a.b.Nope', 'i', e)).toEqual([])
  expect(JAVA_LANG.resolve('x/Y.java', 'java.util.List', 'i', e)).toEqual([])
  expect(JAVA_LANG.resolve('x/Y.java', 'a.b.C', 'r', e)).toEqual([])
})

test('resolve: the java <-> kotlin cross edge and Kotlin top-level function imports', () => {
  const e = env([
    ['k.p', 'Service', 'src/Service.kt'],
    ['k.p', 'helper', 'src/Helpers.kt'],
    ['j.p', 'Model', 'src/Model.java'],
  ])
  expect(JAVA_LANG.resolve('src/Use.java', 'k.p.Service', 'i', e)).toEqual(['src/Service.kt'])
  expect(KOTLIN_LANG.resolve('src/Use.kt', 'j.p.Model', 'i', e)).toEqual(['src/Model.java'])
  expect(KOTLIN_LANG.resolve('src/Use.kt', 'k.p.helper', 'i', e)).toEqual(['src/Helpers.kt'])
  // a named Kotlin import never falls back to the package
  expect(KOTLIN_LANG.resolve('src/Use.kt', 'k.p.Missing', 'i', e)).toEqual([])
  expect(JAVA_LANG.family).toBe(KOTLIN_LANG.family)
})

test('resolve: a package wildcard is narrowed by the names used; 31 files is wide', () => {
  const decls: [string, string, string][] = []
  for (let i = 0; i < 31; i++) decls.push(['w.p', `T${i}`, `w/T${i}.java`])
  const e = env(decls, { 'u/Use.java': ['T3', 'T5', 'Other'] })
  expect(JAVA_LANG.resolve('u/Use.java', 'w.p.*', 'i', e)).toEqual(['w/T3.java', 'w/T5.java'])
  expect(KOTLIN_LANG.resolve('u/Use.java', 'w.p.*', 'i', e)).toEqual(['w/T3.java', 'w/T5.java'])
  // an importing file the index has no uses for: the whole package, and 31 is too many
  expect(JAVA_LANG.resolve('u/Other.java', 'w.p.*', 'i', e)).toEqual([])
  expect(JAVA_LANG.miss('w.p.*', 'i', e)).toBe('wide')
  const thirty = env(decls.slice(0, 30))
  expect(JAVA_LANG.resolve('u/Other.java', 'w.p.*', 'i', thirty).length).toBe(30)
})

test('miss: project package unresolved, library external', () => {
  const e = env([['a.b', 'C', 'a/b/C.java']])
  expect(JAVA_LANG.miss('a.b.Gone', 'i', e)).toBe('unresolved')
  expect(JAVA_LANG.miss('a.b.sub.Gone', 'i', e)).toBe('unresolved')
  expect(JAVA_LANG.miss('java.util.List', 'i', e)).toBe('ext')
  expect(KOTLIN_LANG.miss('kotlinx.coroutines.*', 'i', e)).toBe('ext')
  expect(KOTLIN_LANG.miss('a.b.*', 'i', e)).toBe('unresolved')
  expect(KOTLIN_LANG.miss('a.b.C', 'p', e)).toBe('ignore')
  expect(JAVA_LANG.context('', new Map(), new Set())).toBe(undefined)
})

test('samePackage: files of the own package that declare a name used', () => {
  const e = env(
    [
      ['a.b', 'Foo', 'a/Foo.java'],
      ['a.b', 'Bar', 'a/Bar.kt'],
      ['a.b', 'Baz', 'a/Baz.java'],
      ['c.d', 'Qux', 'c/Qux.java'],
    ],
    { 'a/Foo.java': ['Bar', 'Qux', 'Foo', 'String'], 'a/Bar.kt': [] },
  )
  expect(samePackage('a/Foo.java', e)).toEqual(['a/Bar.kt'])
  expect(samePackage('a/Bar.kt', e)).toEqual([])
  expect(samePackage('nowhere.java', e)).toEqual([])
})

test('test pairing: stems and the folder key', () => {
  expect(JAVA_LANG.test.stem('src/test/java/com/x/FooTest.java')).toBe('Foo')
  expect(JAVA_LANG.test.stem('src/test/java/com/x/FooTests.java')).toBe('Foo')
  expect(JAVA_LANG.test.stem('src/test/java/com/x/FooIT.java')).toBe('Foo')
  expect(JAVA_LANG.test.stem('src/main/java/com/x/Foo.java')).toBe('Foo')
  expect(JAVA_LANG.test.stem('a/EDIT.java')).toBe('EDIT')
  expect(JAVA_LANG.test.stem('a/Test.java')).toBe('Test')
  expect(KOTLIN_LANG.test.stem('src/test/kotlin/com/x/FooTest.kt')).toBe('Foo')
  expect(JAVA_LANG.test.re.test('src/test/java/com/x/Helper.java')).toBe(true)
  expect(JAVA_LANG.test.re.test('src/main/java/com/x/Foo.java')).toBe(false)
  expect(KOTLIN_LANG.test.re.test('src/main/kotlin/FooTest.kt')).toBe(true)
  const key = JAVA_LANG.test.dirKey
  expect(key('src/test/java/com/x/FooTest.java')).toBe(key('src/main/java/com/x/Foo.java'))
  expect(key('src/main/java/com/x/Foo.java')).toBe('com/x')
  expect(key('mod/src/main/java/com/x/Foo.java')).toBe('mod/com/x')
  expect(key('mod/src/test/java/com/x/FooTest.java')).toBe(key('mod/src/main/java/com/x/Foo.java'))
  expect(key('mod/src/main/java/com/x/Foo.java')).not.toBe(key('other/src/main/java/com/x/Foo.java'))
  expect(KOTLIN_LANG.test.dirKey('src/test/kotlin/com/x/FooTest.kt')).toBe(KOTLIN_LANG.test.dirKey('src/main/java/com/x/Foo.java'))
  expect(key('plain/Foo.java')).toBe('plain')
})

test('module shape', () => {
  expect(JAVA_LANG.ext.test('Foo.java')).toBe(true)
  expect(KOTLIN_LANG.ext.test('build.gradle.kts')).toBe(false)
  expect(KOTLIN_LANG.ext.test('Foo.kt')).toBe(true)
  expect([JAVA_LANG.label('a/B.java'), KOTLIN_LANG.label('a/B.kt')]).toEqual(['java', 'kt'])
})

test('Kotlin: lowercase uses feed wildcard narrowing and the same package; Java stays capitalised', () => {
  expect(of(kt('package a\nimport util.*\nfun run(): String = helper()'), 'u')).toEqual(['run String helper'])
  expect(of(java('class Foo { void run() { helper(); Bar.x(); } }'), 'u')).toEqual(['Bar'])
  const e = env(
    [
      ['util', 'helper', 'util/H.kt'],
      ['util', 'answer', 'util/H.kt'],
      ['util', 'other', 'util/O.kt'],
      ['k', 'local', 'k/L.kt'],
    ],
    { 'k/Use.kt': ['helper', 'answer'], 'k/Same.kt': ['local'] },
    ['k/Use.kt', 'k/Same.kt'],
  )
  expect(KOTLIN_LANG.resolve('k/Use.kt', 'util.*', 'i', e)).toEqual(['util/H.kt'])
  e.decl.pkg.set('k', ['k/L.kt', 'k/Same.kt'])
  expect(samePackage('k/Same.kt', e)).toEqual(['k/L.kt'])
  const specs = kt('package util\nfun helper() = 1\nval answer = 2')
  expect(of(specs, 'n')).toEqual(['helper', 'answer'])
})

test('uses are capped at 300 distinct names', () => {
  const text = 'fun f() {\n' + Array.from({ length: 500 }, (_, i) => `v${i}()`).join('\n') + '\n}'
  expect(of(kt(text), 'u')[0].split(' ').length).toBe(300)
})
