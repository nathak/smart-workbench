// The language modules of the import graph beyond JS/TS (which live in live-graph.mjs). One import and one entry for each; see the contract
// at the language table in live-graph.mjs. A module imports nothing but ./graph-scan.mjs, so a test can import it.
import { C_LANG } from './graph-c.mjs'
import { CS_LANG, ownNamespaces } from './graph-cs.mjs'
import { DART_LANG } from './graph-dart.mjs'
import { GO_LANG } from './graph-go.mjs'
import { JAVA_LANG, KOTLIN_LANG, samePackage } from './graph-jvm.mjs'
import { PY_LANG } from './graph-py.mjs'
import { RUST_LANG } from './graph-rust.mjs'

// `implicit` adds what no import statement says: a class of the same package (Java, Kotlin) or a namespace that encloses the file's own (C#).
export const LANG_MODULES = [
  PY_LANG,
  { ...JAVA_LANG, implicit: samePackage },
  { ...KOTLIN_LANG, implicit: samePackage },
  GO_LANG,
  RUST_LANG,
  { ...CS_LANG, implicit: ownNamespaces },
  DART_LANG,
  C_LANG,
]
