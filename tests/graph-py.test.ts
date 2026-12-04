import { expect, test } from 'claude-code/testing'

// @ts-ignore: a plain module of the graph engine; it imports only graph-scan.mjs
import { PY_LANG } from '../tools/graph-py.mjs'

type Spec = [string, string]
const parse = (text: string, path = 'pkg/m.py'): Spec[] => PY_LANG.parse(text, path)
const specs = (text: string, path?: string): string[] => parse(text, path).map(one => one[0])
const env = (paths: string[], roots: string[] = ['']) => {
  const files = new Set(paths)
  const ctx = PY_LANG.context('', new Map(), files) ?? { roots }

  return { files, dirFiles: new Map(), decl: { pkg: new Map(), name: new Map() }, uses: new Map(), ctx }
}
const res = (from: string, spec: string, paths: string[], kind = 'i') => PY_LANG.resolve(from, spec, kind, env(paths)) as string[]

test('strings, docstrings and comments hold no imports', () => {
  expect(specs('"""import a\nfrom b import c"""\nimport real')).toEqual(['real'])
  expect(specs("x = 'import a'\ny = \"from b import c\"\n# import d\nz = f'import {e}'")).toEqual([])
  expect(specs("s = r'''\nimport hidden\n'''\nimport ok")).toEqual(['ok'])
})

test('a line continuation before import is not a statement start', () => {
  expect(specs('x = 1 + \\\nimport a')).toEqual([])
  expect(specs('x = 1\r\nimport a')).toEqual(['a'])
})

test('multi-line parenthesised from-imports with comments and a trailing comma', () => {
  const text = 'from pkg.sub import (\n  a,  # first\n  b as bee,\n  # c,\n  d,\n)\nimport z'
  expect(parse(text)).toEqual([['pkg.sub|a', 'i'], ['pkg.sub|b', 'i'], ['pkg.sub|d', 'i'], ['z', 'i']])
  expect(parse('from a import b, \\\n  c')).toEqual([['a|b', 'i'], ['a|c', 'i']])
})

test('try/except/else, function bodies, one-line blocks and semicolons', () => {
  const text = 'try:\n  import fast\nexcept ImportError:\n  import slow\nelse:\n  import extra\ndef f():\n  import inner\nif X: import y\nTYPE = 1; import z\nif T: from a import B'
  expect(specs(text)).toEqual(['fast', 'slow', 'extra', 'inner', 'y', 'z', 'a|B'])
})

test('aliases, dotted names and relative forms', () => {
  expect(parse('import a.b as ab, c')).toEqual([['a.b', 'i'], ['c', 'i']])
  expect(parse('from .x import *')).toEqual([['.x|*', 'i']])
  expect(parse('from ..pkg import y\nfrom . import x\nfrom ... import w\nfrom a.b import *')).toEqual([['..pkg|y', 'i'], ['.|x', 'i'], ['...|w', 'i'], ['a.b|*', 'i']])
})

test('__future__ is dropped; yield from and raise from are no imports', () => {
  expect(specs('from __future__ import annotations\nimport a')).toEqual(['a'])
  expect(specs('def f():\n  yield from g()\n  raise E from e\nx = y.import_\nfrom\n')).toEqual([])
})

test('dynamic imports only with a literal argument', () => {
  const text = "import importlib\nm = importlib.import_module('a.b')\nn = import_module('c')\no = __import__('d')\nimportlib.import_module(name)\nimport_module('.rel')\nimport_module(f'x{y}')\nimport_module('a' + b)\nimport_module('e', 'pkg')"
  expect(parse(text)).toEqual([['importlib', 'i'], ['a.b', 'd'], ['c', 'd'], ['d', 'd'], ['e', 'd']])
})

test('a relative import in __init__.py is a re-export', () => {
  expect(parse('from .x import y\nfrom a import b\nimport c', 'pkg/__init__.py')).toEqual([['.x|y', 'r'], ['a|b', 'i'], ['c', 'i']])
  expect(parse('from .x import y', 'pkg/other.py')).toEqual([['.x|y', 'i']])
})

test('garbage input does not throw', () => {
  expect(() => parse('from (((', 'a.py')).not.toThrow()
  expect(parse('import', 'a.py')).toEqual([])
  expect(parse('from . import (', 'a.py')).toEqual([])
  expect(parse('"""unterminated\nimport a', 'a.py')).toEqual([])
})

test('a 256 KB generated file parses quickly', () => {
  const line = 'from pkg.mod import (a, b as c)  # note\nimport os.path, sys\nx = foo("import y")\n'
  const text = line.repeat(Math.ceil(262144 / line.length))
  const started = performance.now()
  const out = parse(text)
  expect(performance.now() - started).toBeLessThan(500)
  expect(out.length).toBeGreaterThan(2000)
})

test('resolve: absolute, src layout and several roots', () => {
  const files = ['src/app/__init__.py', 'src/app/core.py', 'src/app/sub/__init__.py', 'tests/test_core.py', 'tool.py']
  expect(res('tests/test_core.py', 'app.core|run', files)).toEqual(['src/app/core.py'])
  expect(res('tests/test_core.py', 'app.core', files)).toEqual(['src/app/core.py'])
  expect(res('tests/test_core.py', 'app.sub', files)).toEqual(['src/app/sub/__init__.py'])
  expect(res('tests/test_core.py', 'app|sub', files)).toEqual(['src/app/sub/__init__.py'])
  expect(res('tests/test_core.py', 'app|*', files)).toEqual(['src/app/__init__.py'])
  expect(res('tool.py', 'nothing.here', files)).toEqual([])
  expect(PY_LANG.context('', new Map(), new Set(files)).roots).toEqual(['', 'src'])
})

test('resolve: a script finds its neighbour first; top-level package parents are roots', () => {
  const files = ['scripts/run.py', 'scripts/helper.py', 'helper.py', 'lib/pkg/__init__.py', 'lib/pkg/a.py', 'lib/pkg/deep/__init__.py']
  expect(res('scripts/run.py', 'helper|go', files)).toEqual(['scripts/helper.py'])
  expect(res('lib/pkg/a.py', 'helper|go', files)).toEqual(['helper.py'])
  expect(res('scripts/run.py', 'pkg.a|f', files)).toEqual(['lib/pkg/a.py'])
  expect(PY_LANG.context('', new Map(), new Set(files)).roots).toEqual(['', 'lib'])
})

test('resolve: a namespace package (no __init__.py) resolves by path', () => {
  const files = ['ns/inner/mod.py', 'main.py']
  expect(res('main.py', 'ns.inner.mod|f', files)).toEqual(['ns/inner/mod.py'])
  expect(res('main.py', 'ns.inner|mod', files)).toEqual(['ns/inner/mod.py'])
})

test('resolve: from . import submodule versus name', () => {
  const files = ['pkg/__init__.py', 'pkg/a.py', 'pkg/b.py']
  expect(res('pkg/a.py', '.|b', files)).toEqual(['pkg/b.py'])
  expect(res('pkg/a.py', '.|thing', files)).toEqual(['pkg/__init__.py'])
  expect(res('pkg/a.py', '.b|thing', files)).toEqual(['pkg/b.py'])
  expect(res('pkg/a.py', '.|*', files)).toEqual(['pkg/__init__.py'])
  expect(res('pkg/a.py', '.missing|x', files)).toEqual([])
  // one dot up from pkg/ is the project root: `from .. import pkg` is the package itself
  expect(res('pkg/a.py', '..|pkg', files)).toEqual(['pkg/__init__.py'])
})

test('resolve: dots that climb out of the root give nothing', () => {
  const files = ['pkg/__init__.py', 'pkg/a.py', 'top.py']
  expect(res('pkg/a.py', '..top|x', files)).toEqual(['top.py'])
  expect(res('pkg/a.py', '...top|x', files)).toEqual([])
  expect(res('top.py', '..x|y', files)).toEqual([])
})

test('resolve: .pyi after .py of the same stem, and only family members', () => {
  expect(res('a.py', 'm|f', ['m.pyi', 'a.py'])).toEqual(['m.pyi'])
  expect(res('a.py', 'm|f', ['m.pyi', 'm.py', 'a.py'])).toEqual(['m.py'])
  expect(res('a.py', 'pkg', ['pkg/__init__.pyi'])).toEqual(['pkg/__init__.pyi'])
  expect(res('a.py', 'm', ['m.js'])).toEqual([])
})

test('miss: relative and in-project names are unresolved, libraries are external', () => {
  const e = env(['app/__init__.py', 'app/x.py', 'ns/deep/y.py', 'single.py'])
  expect(PY_LANG.miss('.gone|x', 'i', e)).toBe('unresolved')
  expect(PY_LANG.miss('app.gone|x', 'i', e)).toBe('unresolved')
  expect(PY_LANG.miss('ns.other', 'i', e)).toBe('unresolved')
  expect(PY_LANG.miss('single.zzz', 'd', e)).toBe('unresolved')
  expect(PY_LANG.miss('os.path', 'i', e)).toBe('ext')
  expect(PY_LANG.miss('numpy|array', 'i', e)).toBe('ext')
})

test('module description: ext, labels and the test pairing', () => {
  expect(PY_LANG.ext.test('a.py')).toBe(true)
  expect(PY_LANG.ext.test('a.pyi')).toBe(true)
  expect(PY_LANG.ext.test('a.pyc')).toBe(false)
  expect(PY_LANG.label('a.py')).toBe('py')
  expect(PY_LANG.label('a.pyi')).toBe('pyi')
  expect(PY_LANG.configNames).toEqual([])
  const { re, stem } = PY_LANG.test
  for (const yes of ['tests/test_core.py', 'test_core.py', 'core_test.py', 'a/conftest.py', 'conftest.py']) expect(re.test(yes)).toBe(true)
  for (const no of ['core.py', 'contest.py', 'tests/helpers.py', 'attest_x.py', 'test_core.pyi']) expect(re.test(no)).toBe(false)
  expect(stem('tests/test_core.py')).toBe('core')
  expect(stem('src/core_test.py')).toBe('core')
  expect(stem('src/core.py')).toBe('core')
  expect(stem('src/core.pyi')).toBe('core')
  expect(stem('conftest.py')).toBe('conftest')
})
