import { expect, test } from 'claude-code/testing'

// @ts-ignore: a plain module of the graph engine; it imports only the shared lexer, so a test may import it
import { RUST_LANG as L } from '../tools/graph-rust.mjs'

const parse = (text: string): string[] => L.parse(text, 'src/lib.rs').filter((one: string[]) => one[1] !== 'u').map((one: string[]) => `${one[1]}:${one[0]}`)
const env = (files: string[], configs: Record<string, string> = {}) => {
  const set = new Set(files)
  const map = new Map<string, { path: string; text: string }[]>()
  for (const [path, text] of Object.entries(configs)) {
    const name = path.slice(path.lastIndexOf('/') + 1)
    map.set(name, [...(map.get(name) ?? []), { path, text }])
  }

  return { files: set, dirFiles: new Map(), decl: undefined, uses: undefined, ctx: L.context('', map, set) }
}
const go = (from: string, spec: string, kind: string, e: ReturnType<typeof env>): string[] => L.resolve(from, spec, kind, e)

test('the module shape', () => {
  expect(L.id).toBe('rust')
  expect(L.family).toBe('rust')
  expect(L.ext.test('a.rs')).toBe(true)
  expect(L.ext.test('a.rss')).toBe(false)
  expect(L.label('src/a.rs')).toBe('rs')
  expect(L.configNames).toEqual(['Cargo.toml'])
  expect(typeof L.approx).toBe('string')
})

test('mod x; with visibility, inline nesting and #[path]', () => {
  expect(parse('mod a;\npub mod b;\npub(crate) mod c;\npub(in crate::x) mod d;')).toEqual(['m:a', 'm:b', 'm:c', 'm:d'])
  expect(parse('mod outer { mod inner; pub mod deep { mod z; } mod y; }\nmod top;')).toEqual(['m:outer/inner', 'm:outer/deep/z', 'm:outer/y', 'm:top'])
  expect(parse('#[path = "gen/x.rs"]\nmod x;\nmod y;')).toEqual(['m:path:gen/x.rs', 'm:y'])
  expect(parse('#[cfg(test)]\n#[path = "t.rs"]\npub mod t;')).toEqual(['m:path:t.rs'])
  expect(parse('#[path = "p.rs"]\nfn f() {}\nmod q;')).toEqual(['m:q'])
  expect(parse('#![path = "p.rs"]\nmod q;')).toEqual(['m:q'])
  // an inline module is not a file, and a path attribute is spent when the braces close
  expect(parse('mod a { fn f() { let x = 1; } }\nmod b;')).toEqual(['m:b'])
})

test('use trees: groups, self, alias, glob, pub use, extern crate, include!', () => {
  expect(parse('use crate::a::b;')).toEqual(['i:crate::a::b'])
  expect(parse('use a::{b, c::{d, e}, self, f as g, h::*};')).toEqual(['i:a::b', 'i:a::c::d', 'i:a::c::e', 'i:a', 'i:a::f', 'i:a::h'])
  expect(parse('use super::super::x as y;\nuse self::z;')).toEqual(['i:super::super::x', 'i:self::z'])
  expect(parse('use ::serde::Serialize;')).toEqual(['i:serde::Serialize'])
  expect(parse('use crate::{a::{b, }, c};')).toEqual(['i:crate::a::b', 'i:crate::c'])
  expect(parse('pub use crate::a::B;\npub(crate) use self::c::*;\nuse d::E;')).toEqual(['r:crate::a::B', 'r:self::c', 'i:d::E'])
  expect(parse('extern crate foo;\nextern crate self as me;\nextern crate bar as baz;')).toEqual(['i:foo', 'i:bar'])
  expect(parse('include!("x.rs");\ninclude!(concat!("a", "b"));')).toEqual(['m:path:x.rs'])
  expect(parse('mod m { use super::x; fn f() { use crate::y; } }')).toEqual(['i:super::x', 'i:crate::y'])
})

test('comments, strings and raw strings make no specs; lifetimes and chars do not break the scan', () => {
  const text = [
    '/* a /* nested use hidden; */ mod hidden; */',
    '// use hidden; mod hidden;',
    'const A: &str = r##"use hidden; "# mod hidden;"##;',
    'const B: &str = "use hidden; \\" mod hidden;";',
    'const C: &[u8] = br#"mod hidden;"#;',
    "fn f<'a>(x: &'a str) -> &'static str { let q = '\"'; let n = '\\n'; let e = '\\''; x }",
    "struct S<'a, 'b>(&'a u8, &'b u8);",
    'use real::one;',
    'mod real;',
  ].join('\n')
  expect(parse(text)).toEqual(['i:real::one', 'm:real'])
})

test('garbage never throws and an unclosed construct ends quietly', () => {
  for (const text of ['', 'use', 'use {', 'use a::{b', 'mod', 'mod a', '#[', '#[path = "x"', 'pub(', 'use a::{b::{c::{', '}}}}mod x;', '/* open', 'r#"open']) {
    expect(() => L.parse(text, 'a.rs')).not.toThrow()
  }
  expect(L.parse(undefined, 'a.rs')).toEqual([])
  expect(parse('}}}}mod x;')).toEqual(['m:x'])
  expect(parse('use a::{b,')).toEqual(['i:a::b'])
})

test('a deep use tree and a deep module nesting are bounded', () => {
  const deep = `use ${'a::{'.repeat(100)}b${'}'.repeat(100)};`
  expect(() => L.parse(deep, 'a.rs')).not.toThrow()
  const nest = 'mod a {'.repeat(5000) + 'mod z;' + '}'.repeat(5000)
  const specs = L.parse(nest, 'a.rs')
  expect(specs.length).toBe(1)
  expect(specs[0][0].length).toBeLessThanOrEqual(400)
})

test('a 256 KB file parses fast', () => {
  const line = "use crate::a::{b, c as d, e::*}; // use hidden;\nmod m { fn f<'a>(x: &'a str) { let c = '\"'; } }\n"
  const text = line.repeat(Math.ceil(262144 / line.length))
  const started = Date.now()
  const specs = L.parse(text, 'a.rs')
  expect(Date.now() - started).toBeLessThan(500)
  expect(specs.length).toBeGreaterThan(0)
  expect(specs.length).toBeLessThanOrEqual(2000)
})

test('resolve mod: a.rs and mod.rs layouts, inline prefix, #[path]', () => {
  const e = env(['src/lib.rs', 'src/a.rs', 'src/a/b.rs', 'src/c/mod.rs', 'src/c/d.rs', 'src/a/inl/e.rs', 'src/gen/x.rs', 'src/m.rs'])
  expect(go('src/lib.rs', 'a', 'm', e)).toEqual(['src/a.rs'])
  expect(go('src/lib.rs', 'c', 'm', e)).toEqual(['src/c/mod.rs'])
  // a non-root file owns a folder named after it; mod.rs owns its own folder
  expect(go('src/a.rs', 'b', 'm', e)).toEqual(['src/a/b.rs'])
  expect(go('src/c/mod.rs', 'd', 'm', e)).toEqual(['src/c/d.rs'])
  expect(go('src/a.rs', 'inl/e', 'm', e)).toEqual(['src/a/inl/e.rs'])
  expect(go('src/lib.rs', 'path:gen/x.rs', 'm', e)).toEqual(['src/gen/x.rs'])
  expect(go('src/a/b.rs', 'path:../gen/x.rs', 'm', e)).toEqual(['src/gen/x.rs'])
  expect(go('src/lib.rs', 'path:../../x.rs', 'm', e)).toEqual([])
  expect(go('src/lib.rs', 'nope', 'm', e)).toEqual([])
  expect(L.miss('nope', 'm', e)).toBe('unresolved')
  expect(L.miss('path:data.txt', 'm', e)).toBe('ignore')
})

test('resolve use: crate, self, super, super::super, longest module prefix', () => {
  const e = env(['src/lib.rs', 'src/a.rs', 'src/a/b.rs', 'src/a/b/c.rs', 'src/x/mod.rs', 'src/x/y.rs', 'Cargo.toml'].filter(p => p !== 'Cargo.toml'), { 'Cargo.toml': '[package]\nname = "demo"\n' })
  expect(go('src/x/y.rs', 'crate::a::b::Thing', 'i', e)).toEqual(['src/a/b.rs'])
  expect(go('src/x/y.rs', 'crate::a::b::c::f', 'i', e)).toEqual(['src/a/b/c.rs'])
  expect(go('src/x/y.rs', 'crate::Top', 'i', e)).toEqual(['src/lib.rs'])
  expect(go('src/x/y.rs', 'super::Item', 'i', e)).toEqual(['src/x/mod.rs'])
  expect(go('src/x/y.rs', 'super::super::a', 'i', e)).toEqual(['src/a.rs'])
  expect(go('src/x/y.rs', 'super::super::super::a', 'i', e)).toEqual([])
  expect(go('src/a/b/c.rs', 'super::super::Item', 'i', e)).toEqual(['src/a.rs'])
  expect(go('src/a/b/c.rs', 'super::Item', 'i', e)).toEqual(['src/a/b.rs'])
  expect(go('src/a.rs', 'self::b::K', 'i', e)).toEqual(['src/a/b.rs'])
  expect(go('src/x/mod.rs', 'self::y', 'i', e)).toEqual(['src/x/y.rs'])
  expect(go('src/lib.rs', 'super::a', 'i', e)).toEqual([])
  // a pub use of a path resolves the same way
  expect(go('src/lib.rs', 'crate::a::b', 'r', e)).toEqual(['src/a/b.rs'])
  // a path that starts at a child module of this file
  expect(go('src/lib.rs', 'a::b::T', 'i', e)).toEqual(['src/a/b.rs'])
})

test('resolve use: the standard crates and dependencies are not edges, and miss tells which', () => {
  const e = env(['src/lib.rs', 'src/std.rs'], { 'Cargo.toml': '[package]\nname = "demo"\n' })
  expect(go('src/lib.rs', 'std::fmt::Display', 'i', e)).toEqual([])
  expect(go('src/lib.rs', 'core::mem', 'i', e)).toEqual([])
  expect(go('src/lib.rs', 'serde::Serialize', 'i', e)).toEqual([])
  expect(L.miss('std::fmt', 'i', e)).toBe('ext')
  expect(L.miss('alloc::vec', 'i', e)).toBe('ext')
  expect(L.miss('serde::Serialize', 'i', e)).toBe('ext')
  expect(L.miss('crate::gone::X', 'i', e)).toBe('unresolved')
  expect(L.miss('self::gone', 'i', e)).toBe('unresolved')
  expect(L.miss('super::gone', 'r', e)).toBe('unresolved')
  expect(L.miss('demo::gone', 'i', e)).toBe('unresolved')
  expect(L.miss('serde', 'i', undefined)).toBe('ext')
})

test('Cargo.toml: package name, workspace, crate roots', () => {
  const files = [
    'Cargo.toml',
    'src/main.rs',
    'src/bin/tool.rs',
    'src/bin/multi/main.rs',
    'src/bin/multi/helper.rs',
    'tests/it.rs',
    'tests/common/mod.rs',
    'examples/ex.rs',
    'crates/my-lib/src/lib.rs',
    'crates/my-lib/tests/t.rs',
  ]
  const e = env(files, {
    'Cargo.toml': '[workspace]\nmembers = ["crates/*"]\n\n[package]\nname = "root-app" # the app\nversion = "1.0.0"\n\n[dependencies]\nname = "ignored"\n',
    'crates/my-lib/Cargo.toml': '[package]\nversion = "0.1.0"\nname = "my-lib"\n',
  })
  const crates = e.ctx.crates
  expect(crates.length).toBe(2)
  const app = crates.find((one: { name: string }) => one.name === 'root_app')
  expect(app.workspace).toBe(true)
  expect(app.dir).toBe('')
  expect(app.lib).toBe(undefined)
  expect([...app.roots].sort()).toEqual(['examples/ex.rs', 'src/bin/multi/main.rs', 'src/bin/tool.rs', 'src/main.rs', 'tests/it.rs'])
  const lib = crates.find((one: { name: string }) => one.name === 'my_lib')
  expect(lib.workspace).toBe(false)
  expect(lib.dir).toBe('crates/my-lib')
  expect(lib.lib).toBe('crates/my-lib/src/lib.rs')
  expect([...lib.roots].sort()).toEqual(['crates/my-lib/src/lib.rs', 'crates/my-lib/tests/t.rs'])
  // a manifest with no package (a virtual workspace) is no crate, and a missing config gives no crates
  expect(env(['a.rs'], { 'Cargo.toml': '[workspace]\nmembers = []\n' }).ctx.crates).toEqual([])
  expect(L.context('', new Map(), new Set()).crates).toEqual([])
})

test('workspace crate reached by its package name with a hyphen; bin files are roots', () => {
  const files = ['app/src/main.rs', 'app/src/bin/tool.rs', 'app/src/bin/tool2/main.rs', 'app/src/bin/tool2/util.rs', 'app/src/util.rs', 'my-lib/src/lib.rs', 'my-lib/src/shapes.rs', 'my-lib/src/shapes/round.rs']
  const e = env(files, {
    'app/Cargo.toml': '[package]\nname = "app"\n',
    'my-lib/Cargo.toml': '[package]\nname = "my-lib"\n',
  })
  expect(go('app/src/main.rs', 'my_lib::shapes::round::Circle', 'i', e)).toEqual(['my-lib/src/shapes/round.rs'])
  expect(go('app/src/main.rs', 'my_lib::Top', 'i', e)).toEqual(['my-lib/src/lib.rs'])
  expect(go('app/src/main.rs', 'my_lib', 'i', e)).toEqual(['my-lib/src/lib.rs'])
  expect(go('app/src/main.rs', 'my-lib::x', 'i', e)).toEqual([])
  expect(L.miss('my_lib::gone', 'i', e)).toBe('unresolved')
  expect(L.miss('other_lib::x', 'i', e)).toBe('ext')
  // crate:: inside a binary is that binary, not the lib or main of the package
  expect(go('app/src/bin/tool.rs', 'crate::helper', 'i', e)).toEqual(['app/src/bin/tool.rs'])
  expect(go('app/src/bin/tool2/util.rs', 'crate::util::X', 'i', e)).toEqual(['app/src/bin/tool2/util.rs'])
  expect(go('app/src/bin/tool2/main.rs', 'self::util', 'i', e)).toEqual(['app/src/bin/tool2/util.rs'])
  // a binary root owns the folder it sits in, so `mod x;` in src/bin/tool.rs is src/bin/x.rs
  const f = env(['app/src/bin/tool.rs', 'app/src/bin/x.rs'], { 'app/Cargo.toml': '[package]\nname = "app"\n' })
  expect(go('app/src/bin/tool.rs', 'x', 'm', f)).toEqual(['app/src/bin/x.rs'])
  // the package's own name in an integration test reaches its lib
  const g = env(['src/lib.rs', 'src/a.rs', 'tests/it.rs'], { 'Cargo.toml': '[package]\nname = "my-pkg"\n' })
  expect(go('tests/it.rs', 'my_pkg::a::f', 'i', g)).toEqual(['src/a.rs'])
})

test('with no Cargo.toml the crate root is the nearest lib.rs or main.rs above', () => {
  const e = env(['proj/src/lib.rs', 'proj/src/a.rs', 'other/main.rs'])
  expect(e.ctx).toEqual({ crates: [] })
  expect(go('proj/src/a.rs', 'crate::a', 'i', e)).toEqual(['proj/src/a.rs'])
  expect(go('proj/src/a.rs', 'crate::Top', 'i', e)).toEqual(['proj/src/lib.rs'])
  expect(go('lone/x.rs', 'crate::y', 'i', e)).toEqual([])
  expect(go('proj/src/a.rs', 'crate::y', 'i', { ...e, ctx: undefined })).toEqual(['proj/src/lib.rs'])
})

test('test files and their stems', () => {
  expect(L.test.re.test('tests/parser.rs')).toBe(true)
  expect(L.test.re.test('crates/x/tests/parser.rs')).toBe(true)
  expect(L.test.re.test('src/parser_test.rs')).toBe(true)
  expect(L.test.re.test('tests/sub/mod.rs')).toBe(false)
  expect(L.test.re.test('src/parser.rs')).toBe(false)
  expect(L.test.stem('tests/parser.rs')).toBe('parser')
  expect(L.test.stem('src/parser_test.rs')).toBe('parser')
  expect(L.test.stem('src/parser.rs')).toBe('parser')
})

test('#[path] modules are followed by use paths through the declaring file mapping', () => {
  const marks = (text: string) => L.parse(text, 'src/lib.rs').filter((one: string[]) => one[1] === 'u')
  expect(marks('#[path = "other.rs"]\nmod foo;\nmod bar;\n#[path = "a b.rs"]\nmod sp;')).toEqual([['foo>other.rs', 'u']])
  expect(marks('mod a;\nuse x::y;')).toEqual([])
  const uses = (m: Record<string, string[]>) => new Map(Object.entries(m).map(([k, v]) => [k, new Set(v)]))
  const e = env(['src/lib.rs', 'src/client.rs', 'src/other.rs', 'src/deep/inner.rs', 'src/deep.rs', 'src/real/q.rs'], { 'Cargo.toml': '[package]\nname = "p"\n' })
  const withUses = (m: Record<string, string[]>) => ({ ...e, uses: uses(m) })
  const one = withUses({ 'src/lib.rs': ['foo>other.rs'] })
  expect(go('src/client.rs', 'crate::foo::run', 'i', one)).toEqual(['src/other.rs'])
  // two levels: the mapping of the file reached is read at the next step
  const two = withUses({ 'src/lib.rs': ['foo>other.rs'], 'src/other.rs': ['bar>deep/inner.rs'] })
  expect(go('src/client.rs', 'crate::foo::bar::f', 'i', two)).toEqual(['src/deep/inner.rs'])
  // a missing mapped file falls back to the conventional lookup
  const gone = withUses({ 'src/lib.rs': ['deep>nope.rs'] })
  expect(go('src/client.rs', 'crate::deep::x', 'i', gone)).toEqual(['src/deep.rs'])
  // without any mapping nothing changes
  expect(go('src/client.rs', 'crate::foo::run', 'i', e)).toEqual(['src/lib.rs'])
  expect(go('src/lib.rs', 'foo', 'm', one)).toEqual([])
})

test('the #[path] mapping survives a file with more than 2000 specs', () => {
  const text = 'use a::b;\n'.repeat(2500) + '#[path = "other.rs"]\nmod foo;\n'
  const specs = L.parse(text, 'src/lib.rs')
  expect(specs.length).toBeLessThanOrEqual(2000)
  expect(specs.some((one: string[]) => one[1] === 'u' && one[0] === 'foo>other.rs')).toBe(true)
})
