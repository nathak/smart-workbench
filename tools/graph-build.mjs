// Builds the import graph of one project for the mod's import_graph tool: `node graph-build.mjs <root>`.
// stdin is optional: the cache a previous run printed, so only changed files are read again. Prints { graph, cache } as JSON.
// The mod cannot read files itself, and the engine is the one the live page uses (live-graph.mjs), so nothing is read that the page would not read.
import { buildGraph, cacheFromJson, CACHE_VERSION } from './live-graph.mjs'

const MAX_CACHE_BYTES = 2 * 1024 * 1024
const MAX_OUT_BYTES = 3 * 1024 * 1024

const root = process.argv[2]
if (!root) {
  process.stderr.write('usage: graph-build.mjs <root>\n')
  process.exit(2)
}
let input = ''
if (!process.stdin.isTTY) for await (const chunk of process.stdin) input += chunk
try {
  const { graph, cache } = await buildGraph(root, cacheFromJson(input))
  const out = { graph }
  const entries = [...cache]
  // The cache rides along only while the whole answer stays small (the caller reads a bounded stdout); without it the next run reads every file again.
  const graphText = JSON.stringify(graph)
  const cacheText = JSON.stringify({ v: CACHE_VERSION, cache: entries })
  if (process.argv[3] !== 'nocache' && Buffer.byteLength(cacheText) <= MAX_CACHE_BYTES && Buffer.byteLength(graphText) + Buffer.byteLength(cacheText) <= MAX_OUT_BYTES) out.cache = { v: CACHE_VERSION, cache: entries }
  process.stdout.write(JSON.stringify(out))
} catch {
  process.stderr.write('graph build failed\n')
  process.exit(1)
}
