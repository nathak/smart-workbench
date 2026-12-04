import { expect, test } from 'claude-code/testing'

// @ts-ignore: a plain module of the graph engine; it imports only graph-scan.mjs
import { CS_LANG, ownNamespaces } from '../tools/graph-cs.mjs'

type Spec = [string, string]
const parse = (text: string): Spec[] => CS_LANG.parse(text, 'a/B.cs')
const of = (text: string, kind: string) => parse(text).filter(one => one[1] === kind).map(one => one[0])

type Env = { files: Set<string>; dirFiles: Map<string, string[]>; decl: { pkg: Map<string, string[]>; name: Map<string, string[]> }; uses: Map<string, Set<string>>; ctx: undefined }
const env = (pkg: Record<string, string[]>, name: Record<string, string[]> = {}, uses: Record<string, string[]> = {}): Env => {
  const files = new Set<string>()
  for (const list of Object.values(pkg)) for (const file of list) files.add(file)
  return {
    files,
    dirFiles: new Map(),
    decl: { pkg: new Map(Object.entries(pkg)), name: new Map(Object.entries(name)) },
    uses: new Map(Object.entries(uses).map(([file, names]) => [file, new Set(names)])),
    ctx: undefined,
  }
}

test('module shape', () => {
  expect(CS_LANG.id).toBe('cs')
  expect(CS_LANG.family).toBe('cs')
  expect(CS_LANG.ext.test('A.cs')).toBe(true)
  expect(CS_LANG.ext.test('A.csproj')).toBe(false)
  expect(CS_LANG.label('a/B.cs')).toBe('cs')
  expect(CS_LANG.configNames).toEqual([])
  expect(typeof CS_LANG.approx).toBe('string')
  expect(CS_LANG.context('/r', new Map(), [])).toBe(undefined)
})

test('using forms', () => {
  expect(of('using System;\nusing A.B.C;\nnamespace X {}', 'i')).toEqual(['System', 'A.B.C'])
  expect(of('using static A.B.Helper;', 'i')).toEqual(['A.B.Helper'])
  expect(of('using Alias = A.B.C;', 'i')).toEqual(['A.B.C'])
  expect(of('global using A.B;\nusing C.D;', 'i')).toEqual(['C.D'])
})

test('disposables are not usings', () => {
  const text = 'using System;\nnamespace N {\n  class K { void M() {\n    using (var x = Make()) { }\n    using var y = Make();\n    using Stream z = Open();\n  } }\n}\n'
  expect(of(text, 'i')).toEqual(['System'])
  expect(of('using (var x = Make()) { }\nusing var y = Make();\nusing Foo.Bar;', 'i')).toEqual(['Foo.Bar'])
})

test('strings and comments hide usings', () => {
  const text = [
    'using real;',
    'var a = @"x ""using hidden1;"" y";',
    'var b = $"v {{ {f("}")} using hidden2;";',
    'var c = $@"using hidden3; {x}";',
    'var d = """',
    '  using hidden4;',
    '  """;',
    'var e = $"""using hidden5; {y}""";',
    'var f = "esc \\" using hidden6;";',
    'var g = """"four " quotes using hidden7; """";',
    '// using hidden8;',
    '/* using hidden9; */',
    'using real2;',
  ].join('\n')
  expect(of(text, 'i')).toEqual(['real', 'real2'])
  expect(of(text, 'u').join(' ')).not.toContain('hidden')
})

test('namespaces: file scoped, block and nested', () => {
  expect(of('namespace A.B.C;\nclass X {}', 'p')).toEqual(['A.B.C'])
  expect(of('namespace A { namespace B { class X {} } namespace C.D { } }', 'p')).toEqual(['A', 'A.B', 'A.C.D'])
  expect(of('namespace A {\n class K { void M() { var namespace1 = 1; } }\n}\nnamespace B {}', 'p')).toEqual(['A', 'B'])
  // a using inside a namespace block counts
  expect(of('namespace A { using B.C; class K {} }', 'i')).toEqual(['B.C'])
})

test('declared type names', () => {
  const text = [
    'namespace A;',
    'public sealed class Foo<T> : Base<T> where T : class, new() { class Inner {} }',
    'internal record struct Pt(int X, int Y);',
    'public record Person(string Name);',
    'public record class Rc { }',
    'public interface IThing { }',
    'public enum Color { Red }',
    'public delegate List<int> Handler<T>(T x) where T : class;',
    'public delegate void Plain();',
    'public struct S { }',
    'static partial class Ext { }',
  ].join('\n')
  expect(of(text, 'n')).toEqual(['Foo', 'Pt', 'Person', 'Rc', 'IThing', 'Color', 'Handler', 'Plain', 'S', 'Ext'])
})

test('type names inside a block namespace and none inside a type', () => {
  expect(of('namespace N { class A { class B {} enum E {} } }\nclass Top {}', 'n')).toEqual(['A', 'Top'])
  expect(of('namespace N { class A { void M() { var x = typeof(Foo); } } }', 'n')).toEqual(['A'])
})

test('uses spec', () => {
  const text = 'namespace N { class A : Base { void M() { Foo.Bar(Baz); x.Qux(); var s = "Hidden"; } } }'
  const names = of(text, 'u')[0].split(' ')
  expect(names).toEqual(['Base', 'Foo', 'Baz'])
  expect(of('class A { }', 'u')).toEqual([])
  const many = Array.from({ length: 500 }, (_, i) => `Name${i}`).join(' ')
  const big = of(`class A { void M() { ${many} } }`, 'u')[0]
  expect(big.split(' ').length).toBeLessThanOrEqual(300)
  expect(big.length).toBeLessThanOrEqual(4000)
})

test('limits on specs', () => {
  const text = Array.from({ length: 3000 }, (_, i) => `using N${i}.M;`).join('\n')
  expect(parse(text).length).toBeLessThanOrEqual(2000)
  expect(parse(`using ${'A'.repeat(500)};`)).toEqual([])
})

test('garbage never throws', () => {
  for (const text of ['', '{{{{', '}}}}', 'namespace', 'namespace A.', 'using', 'using static', 'class', 'delegate', 'record struct', '"""', '$@"{', "'", '/*', 'namespace A { class', 'using A = ;']) {
    expect(() => parse(text)).not.toThrow()
  }
  expect(CS_LANG.parse(undefined as unknown as string, 'x.cs')).toEqual([])
})

test('resolve: exact type', () => {
  const e = env({ 'A.B': ['x/One.cs', 'x/Two.cs'] }, { 'A.B\0C': ['x/Two.cs'] })
  expect(CS_LANG.resolve('y/Me.cs', 'A.B.C', 'i', e)).toEqual(['x/Two.cs'])
  // a nested type falls back to its outer type
  const nested = env({ 'A.B': ['x/Two.cs'] }, { 'A.B\0Outer': ['x/Two.cs'] })
  expect(CS_LANG.resolve('y/Me.cs', 'A.B.Outer.Inner', 'i', nested)).toEqual(['x/Two.cs'])
})

test('resolve: namespace narrowed by the names used', () => {
  const e = env(
    { 'A.B': ['x/One.cs', 'x/Two.cs', 'x/Three.cs'] },
    { 'A.B\0One': ['x/One.cs'], 'A.B\0Two': ['x/Two.cs'], 'A.B\0Three': ['x/Three.cs'] },
    { 'y/Me.cs': ['One', 'Three', 'Other'] },
  )
  expect(CS_LANG.resolve('y/Me.cs', 'A.B', 'i', e).sort()).toEqual(['x/One.cs', 'x/Three.cs'])
  // no entry for the file (it uses no capitalised name): no evidence, no edge
  expect(CS_LANG.resolve('z/Other.cs', 'A.B', 'i', e)).toEqual([])
  expect(CS_LANG.resolve('z/Other.cs', 'A.B', 'i', { ...e, uses: new Map([['z/Other.cs', new Set()]]) })).toEqual([])
  // the file itself is never its own edge
  expect(CS_LANG.resolve('x/One.cs', 'A.B', 'i', e)).not.toContain('x/One.cs')
  expect(CS_LANG.resolve('y/Me.cs', 'A.B', 'r', e)).toEqual([])
})

test('resolve: too wide gives nothing', () => {
  const files = Array.from({ length: 41 }, (_, i) => `w/F${i}.cs`)
  const names = Object.fromEntries(files.map((f, i) => [`Wide\0N${i}`, [f]]))
  const uses = { 'y/Me.cs': files.map((_, i) => `N${i}`) }
  const e = env({ Wide: files }, names, uses)
  expect(CS_LANG.resolve('y/Me.cs', 'Wide', 'i', e)).toEqual([])
  expect(CS_LANG.miss('Wide', 'i', e)).toBe('wide')
  const ok = env({ Wide: files.slice(0, 40) }, names, uses)
  expect(CS_LANG.resolve('y/Me.cs', 'Wide', 'i', ok).length).toBe(40)
})

test('ownNamespaces: the enclosing namespaces', () => {
  const e = env(
    { 'A.B.X': ['a/Me.cs'], 'A.B': ['a/Parent.cs', 'a/Unused.cs'], A: ['a/Root.cs'], Other: ['o/O.cs'] },
    { 'A.B\0Parent': ['a/Parent.cs'], 'A.B\0Unused': ['a/Unused.cs'], 'A\0Root': ['a/Root.cs'] },
    { 'a/Me.cs': ['Parent', 'Root'] },
  )
  expect(ownNamespaces('a/Me.cs', e).sort()).toEqual(['a/Parent.cs', 'a/Root.cs'])
  expect(ownNamespaces('o/O.cs', e)).toEqual([])
  expect(ownNamespaces('nowhere.cs', e)).toEqual([])
})

test('miss', () => {
  const e = env({ 'MyApp.Core': ['c/A.cs'] })
  expect(CS_LANG.miss('System.Linq', 'i', e)).toBe('ext')
  expect(CS_LANG.miss('Microsoft.Extensions.Logging', 'i', e)).toBe('ext')
  expect(CS_LANG.miss('MyApp.Core', 'i', e)).toBe('unresolved')
  expect(CS_LANG.miss('MyApp.Core.Deep', 'i', e)).toBe('unresolved')
  expect(CS_LANG.miss('MyApp.Other', 'i', e)).toBe('ext')
  expect(CS_LANG.miss('System', 'i', { ...e, decl: undefined })).toBe('ext')
})

test('test files and stems', () => {
  const re = CS_LANG.test.re
  expect(re.test('src/FooTests.cs')).toBe(true)
  expect(re.test('src/FooTest.cs')).toBe(true)
  expect(re.test('App.Tests/Foo.cs')).toBe(true)
  expect(re.test('src/Foo.cs')).toBe(false)
  expect(re.test('src/Contest.cs')).toBe(false)
  expect(CS_LANG.test.stem('src/FooTests.cs')).toBe('Foo')
  expect(CS_LANG.test.stem('src/FooTest.cs')).toBe('Foo')
  expect(CS_LANG.test.stem('other/Foo.cs')).toBe('Foo')
  expect(CS_LANG.test.stem('x/Tests.cs')).toBe('Tests')
})

test('fast on 256 KB', () => {
  const unit = 'using System.Text;\nnamespace A.B { public class Foo<T> : Base { void M() { var s = $"x {y} using q;"; Bar.Baz(s); } } }\n'
  const text = unit.repeat(Math.ceil(262144 / unit.length))
  const started = Date.now()
  const specs = CS_LANG.parse(text, 'a.cs')
  expect(Date.now() - started).toBeLessThan(1500)
  expect(specs.length).toBeGreaterThan(0)
  const deep = '{'.repeat(100000) + 'namespace'.repeat(5000)
  const t2 = Date.now()
  CS_LANG.parse(deep, 'b.cs')
  expect(Date.now() - t2).toBeLessThan(1500)
})

test('ownNamespaces: the same namespace needs no using', () => {
  const file = env({ App: ['a/Alpha.cs', 'a/Beta.cs'] }, { 'App\0Alpha': ['a/Alpha.cs'], 'App\0Beta': ['a/Beta.cs'] }, { 'a/Alpha.cs': ['Beta'] })
  expect(ownNamespaces('a/Alpha.cs', file)).toEqual(['a/Beta.cs'])
  // the same from a parsed file-scoped and block namespace
  expect(of('namespace App;\nclass Alpha { Beta b; }', 'p')).toEqual(['App'])
  expect(of('namespace App { class Alpha { Beta b; } }', 'p')).toEqual(['App'])
  // own namespace first, then the parent
  const both = env({ 'App.Sub': ['a/Me.cs', 'a/Sib.cs'], App: ['a/Par.cs'] }, { 'App.Sub\0Sib': ['a/Sib.cs'], 'App\0Par': ['a/Par.cs'] }, { 'a/Me.cs': ['Sib', 'Par'] })
  // no uses at all: no edges
  expect(ownNamespaces('a/Me.cs', env({ 'App.Sub': ['a/Me.cs', 'a/Sib.cs'] }, { 'App.Sub\0Sib': ['a/Sib.cs'] }))).toEqual([])
  expect(ownNamespaces('a/Me.cs', both)).toEqual(['a/Sib.cs', 'a/Par.cs'])
  // narrowing by uses
  const narrow = env({ App: ['a/Me.cs', 'a/B.cs', 'a/C.cs'] }, { 'App\0B': ['a/B.cs'], 'App\0C': ['a/C.cs'] }, { 'a/Me.cs': ['C'] })
  expect(ownNamespaces('a/Me.cs', narrow)).toEqual(['a/C.cs'])
  // never itself
  expect(ownNamespaces('a/Me.cs', env({ App: ['a/Me.cs'] }))).toEqual([])
  // too wide
  const many = Array.from({ length: 41 }, (_, i) => `a/F${i}.cs`)
  const wide = env({ App: ['a/Me.cs', ...many] }, Object.fromEntries(many.map((f, i) => [`App\0N${i}`, [f]])), { 'a/Me.cs': many.map((_, i) => `N${i}`) })
  expect(ownNamespaces('a/Me.cs', wide)).toEqual([])
})

test('the uses spec survives the spec cap', () => {
  const text = Array.from({ length: 2500 }, (_, i) => `using N${i}.M;`).join('\n') + '\nnamespace A.B { class Foo : Base { } }\n'
  const specs = parse(text)
  expect(specs.length).toBeLessThanOrEqual(2000)
  expect(specs.filter(one => one[1] === 'u').length).toBe(1)
})
