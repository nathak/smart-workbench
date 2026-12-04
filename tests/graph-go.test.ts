import { expect, test } from 'claude-code/testing'

// @ts-ignore: a plain module of the graph engine; it imports only graph-scan.mjs
import { GO_LANG } from '../tools/graph-go.mjs'

const specs = (text: string): string[] => GO_LANG.parse(text, 'a.go').map((one: string[]) => `${one[1]}:${one[0]}`)

const env = (files: string[], ctx: unknown) => {
  const dirFiles = new Map<string, string[]>()
  for (const file of files) {
    const dir = file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : ''
    dirFiles.set(dir, [...(dirFiles.get(dir) ?? []), file])
  }

  return { files: new Set(files), dirFiles, decl: { pkg: new Map(), name: new Map() }, uses: new Map(), ctx }
}
const ctxOf = (mods: Array<[string, string]>) => GO_LANG.context('/', new Map([['go.mod', mods.map(([path, text]) => ({ path, text }))]]), new Set())

test('single imports, aliases, dot and blank', () => {
  expect(specs('package a\nimport "fmt"\nimport f "os"\nimport . "strings"\nimport _ "embed"\n')).toEqual(['i:fmt', 'i:os', 'i:strings', 'i:embed'])
})

test('grouped imports with aliases, comments and line breaks', () => {
  const text = `package a

import (
  "fmt" // the printer
  /* block "no/such" */
  str "strings"
  . "example.com/mod/dot"
  _ "example.com/mod/blank"

  \`example.com/mod/raw\`
)

func main() {}
`
  expect(specs(text)).toEqual(['i:fmt', 'i:strings', 'i:example.com/mod/dot', 'i:example.com/mod/blank', 'i:example.com/mod/raw'])
})

test('the word import in strings, raw strings and comments is no import', () => {
  expect(specs('// import "a/b"\n/* import "c/d" */\npackage x\nimport "real/one"\n')).toEqual(['i:real/one'])
  expect(specs('package x\nvar s = `import "no/raw"`\nimport "late/one"\n')).toEqual([])
  expect(specs('package x\nvar s = "import \\"no/str\\""\n')).toEqual([])
})

test('cgo "C" is skipped; nothing is read after the first declaration', () => {
  expect(specs('package a\nimport "C"\nimport (\n  "C"\n  "ok/pkg"\n)\n')).toEqual(['i:ok/pkg'])
  expect(specs('package a\nimport "one"\nfunc f() {}\nimport "two"\n')).toEqual(['i:one'])
  expect(specs('package a\nimport "one"\ntype T int\nimport "two"\n')).toEqual(['i:one'])
})

test('garbage never throws', () => {
  expect(specs('import (\n"unterminated')).toEqual(['i:unterminated'])
  expect(specs('import ( ( ) \' " ` ')).toEqual([])
  expect(specs('')).toEqual([])
})

test('a 256 KB file parses fast', () => {
  const body = 'x := "a string with import \\"no\\"" // comment\n'.repeat(Math.ceil(262144 / 45))
  const text = `package a\nimport (\n  "fmt"\n)\n${'/* c */ // d\n'.repeat(8000)}${body}`
  const start = performance.now()
  const out = GO_LANG.parse(text, 'a.go')
  expect(performance.now() - start).toBeLessThan(100)
  expect(out).toEqual([['fmt', 'i']])
  // a long run of strings and comments after only imports (no declaration to stop at)
  const only = `import "a/b"\n${'"s" // c\n'.repeat(30000)}`
  const t2 = performance.now()
  GO_LANG.parse(only, 'a.go')
  expect(performance.now() - t2).toBeLessThan(100)
})

test('context: a root go.mod, a quoted module path, nested modules sorted longest first', () => {
  expect(ctxOf([['go.mod', 'module example.com/app\n\ngo 1.22\n']]).modules).toEqual([{ dir: '', module: 'example.com/app' }])
  expect(ctxOf([['go.mod', 'module "example.com/q"\n']]).modules).toEqual([{ dir: '', module: 'example.com/q' }])
  const ctx = ctxOf([
    ['go.mod', 'module example.com/app'],
    ['tools/go.mod', 'module example.com/app/tools'],
    ['broken/go.mod', 'nothing here'],
  ])
  expect(ctx.modules).toEqual([
    { dir: 'tools', module: 'example.com/app/tools' },
    { dir: '', module: 'example.com/app' },
  ])
  expect(GO_LANG.context('/', new Map(), new Set()).modules).toEqual([])
})

test('resolve: the folder of the package, test files excluded, the longest module wins', () => {
  const files = ['main.go', 'util/a.go', 'util/b.go', 'util/a_test.go', 'tools/cmd/x.go', 'cmd/x.go', 'tools/util/t.go']
  const ctx = ctxOf([
    ['go.mod', 'module example.com/app'],
    ['tools/go.mod', 'module example.com/app/tools'],
  ])
  const e = env(files, ctx)
  expect(GO_LANG.resolve('main.go', 'example.com/app/util', 'i', e)).toEqual(['util/a.go', 'util/b.go'])
  // the nested module owns its prefix, even though the root module is a prefix as well
  expect(GO_LANG.resolve('main.go', 'example.com/app/tools/cmd', 'i', e)).toEqual(['tools/cmd/x.go'])
  expect(GO_LANG.resolve('main.go', 'example.com/app/cmd', 'i', e)).toEqual(['cmd/x.go'])
  // the module root itself
  expect(GO_LANG.resolve('util/a.go', 'example.com/app', 'i', e)).toEqual(['main.go'])
  // a module path is matched whole, not as a text prefix
  expect(GO_LANG.resolve('main.go', 'example.com/application/util', 'i', e)).toEqual([])
})

test('resolve and miss: standard library, other modules, no files, too many files', () => {
  const many = Array.from({ length: 51 }, (_, at) => `big/f${at}.go`)
  const e = env(['main.go', 'only/x_test.go', ...many], ctxOf([['go.mod', 'module m.io/app']]))
  expect(GO_LANG.resolve('main.go', 'fmt', 'i', e)).toEqual([])
  expect(GO_LANG.miss('fmt', 'i', e)).toBe('ext')
  expect(GO_LANG.miss('github.com/other/lib', 'i', e)).toBe('ext')
  expect(GO_LANG.miss('m.io/app/missing', 'i', e)).toBe('unresolved')
  expect(GO_LANG.miss('m.io/app/only', 'i', e)).toBe('unresolved')
  expect(GO_LANG.resolve('main.go', 'm.io/app/big', 'i', e)).toEqual([])
  expect(GO_LANG.miss('m.io/app/big', 'i', e)).toBe('wide')
  // exactly 50 is still drawn
  const fifty = env(many.slice(0, 50), ctxOf([['go.mod', 'module m.io/app']]))
  expect(GO_LANG.resolve('main.go', 'm.io/app/big', 'i', fifty).length).toBe(50)
  // without a go.mod everything is outside
  expect(GO_LANG.miss('m.io/app/big', 'i', env([], undefined))).toBe('ext')
})

test('module facts: ext, label, tests and stems', () => {
  expect(GO_LANG.id).toBe('go')
  expect(GO_LANG.ext.test('a.go')).toBe(true)
  expect(GO_LANG.ext.test('a.gox')).toBe(false)
  expect(GO_LANG.label('a/b.go')).toBe('go')
  expect(GO_LANG.configNames).toEqual(['go.mod', 'go.work'])
  expect(GO_LANG.test.re.test('pkg/x_test.go')).toBe(true)
  expect(GO_LANG.test.re.test('pkg/x.go')).toBe(false)
  expect(GO_LANG.test.stem('pkg/x_test.go')).toBe(GO_LANG.test.stem('pkg/x.go'))
  expect(GO_LANG.test.stem('pkg/x_test.go')).toBe('x')
})
