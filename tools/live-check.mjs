#!/usr/bin/env node
// Smoke test for tools/live.mjs using only node built-ins: node tools/live-check.mjs
import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { get, request as httpRequest } from 'node:http'
import { hostname, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomBytes } from 'node:crypto'

import { ack, take, writePair } from './desktop-channel.mjs'

// A person's own SWB_* variables (a shared address, say) would turn a test hub into a shared one: a test sets what it needs.
for (const name of Object.keys(process.env)) if (name.startsWith('SWB_')) delete process.env[name]

const server = join(dirname(fileURLToPath(import.meta.url)), 'live.mjs')
const dir = mkdtempSync(join(tmpdir(), 'swb-live-'))
const feed = join(dir, '.claude', 'smartworkbench-live.jsonl')
const port = 20000 + Math.floor(Math.random() * 20000)
const sleep = ms => new Promise(done => setTimeout(done, ms))
process.env.SWB_LIVE_PING_MS = '200'
let failed = 0
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`)
  if (!ok) failed++
}

function launch(at = port, where = dir) {
  const child = spawn('node', [server, where, '--port', String(at)], { stdio: ['ignore', 'pipe', 'pipe'] })
  const out = { stdout: '', stderr: '', code: undefined }
  child.stdout.on('data', chunk => (out.stdout += chunk))
  child.stderr.on('data', chunk => (out.stderr += chunk))
  child.on('exit', code => (out.code = code ?? -1))
  return { child, out }
}

// Stays connected to /events and collects every data line that arrives.
function follow() {
  const lines = []
  const raw = { text: '' }
  const req = get({ host: '127.0.0.1', port, path: '/events', headers: { host: `127.0.0.1:${port}` } }, res => {
    res.on('data', chunk => (raw.text += chunk))
    res.on('data', chunk => lines.push(...String(chunk).split('\n').filter(one => one.startsWith('data: '))))
  })
  req.on('error', () => undefined)
  return { lines, raw, close: () => req.destroy() }
}

function headerOf(path, name) {
  return new Promise(done => {
    const req = get({ host: '127.0.0.1', port, path, headers: { host: `127.0.0.1:${port}` } }, res => {
      done(res.headers[name])
      res.resume()
    })
    req.on('error', () => done(undefined))
  })
}

function request(path, host) {
  return new Promise(done => {
    const req = get({ host: '127.0.0.1', port, path, headers: { host } }, res => {
      let body = ''
      res.on('data', chunk => {
        body += chunk
        if (path === '/events' && body.split('data: ').length > 2) req.destroy()
      })
      res.on('end', () => done({ status: res.statusCode, body }))
      res.on('close', () => done({ status: res.statusCode, body }))
    })
    req.on('error', () => undefined)
    setTimeout(() => {
      req.destroy()
      done({ status: 0, body: '' })
    }, 1500)
  })
}

let first
try {
  first = launch()
  for (let i = 0; i < 40 && !first.out.stdout.includes('SmartWorkbench live:'); i++) await sleep(100)
  check(first.out.stdout.includes('SmartWorkbench live:'), 'starts and prints its address')
  check(existsSync(feed), 'creates the feed after listening')
  check(statSync(feed).mode % 0o1000 === 0o600 && statSync(join(dir, '.claude', 'smartworkbench-live.pid')).mode % 0o1000 === 0o600, 'the feed and its note are readable by the user only')
  check(readFileSync(join(dir, '.claude', 'smartworkbench-live.pid'), 'utf8') === `${hostname()} ${first.child.pid}`, 'names its host and process beside the feed')

  appendFileSync(feed, '{"kind":"a"}\n{"kind":"b"}\n')
  await sleep(400)
  const events = await request('/events', `127.0.0.1:${port}`)
  check(events.body.split('data: ').length === 3, 'replays each appended line once')
  check((await request('/', `evil.test:${port}`)).status === 403, 'refuses a foreign Host header')
  check((await request('/', `127.0.0.1:${port}`)).status === 200, 'serves the page on a loopback Host')
  const info = JSON.parse((await request('/info', `127.0.0.1:${port}`)).body || '{}')
  check('git' in info && info.git === null, 'the info names the git branch, and says null for a folder that is not a repository')
  check(info.pid > 0 && typeof info.linesRead === 'number' && typeof info.startedAt === 'number' && typeof info.feed === 'string' && info.feed.endsWith('smartworkbench-live.jsonl') && (await request('/info', `evil.test:${port}`)).status === 403, 'reports where the feed is and how many lines it read, and only to a trusted Host')
  const solo = await request('/graph', `127.0.0.1:${port}`)
  check(solo.status === 200 && JSON.parse(solo.body).v === 1 && Array.isArray(JSON.parse(solo.body).nodes) && (await request('/graph', `evil.test:${port}`)).status === 403, 'the graph of the project is served as version 1 JSON to a loopback Host only')
  check(await headerOf('/', 'content-security-policy').then(value => value?.includes("default-src 'none'")), 'sends a content security policy with the page')

  const second = launch()
  for (let i = 0; i < 40 && second.out.code === undefined; i++) await sleep(100)
  check(second.out.code === 1 && second.out.stderr.includes('EADDRINUSE'), 'a second start on the same port exits 1 with EADDRINUSE')
  check(existsSync(feed), 'a failed second start leaves the running feed in place')

  check((await headerOf('/events', 'x-accel-buffering')) === 'no', 'the stream tells a proxy not to buffer it')
  const idle = follow()
  await sleep(700)
  check(idle.raw.text.includes(': ping'), 'an idle stream gets a keep-alive comment')
  idle.close()

  const watcher = follow()
  await sleep(300)
  const before = watcher.lines.length
  appendFileSync(feed, '{"kind":"c"}\n')
  await sleep(500)
  check(watcher.lines.length === before + 1 && watcher.lines.at(-1) === 'data: {"kind":"c"}', 'a connected page gets a new line exactly once')
  watcher.close()

  // Past the cap the file is emptied once read, and a later line still arrives exactly once.
  appendFileSync(feed, '{"kind":"pad"}\n'.repeat(600000))
  await sleep(2500)
  check(statSync(feed).size === 0, 'empties the feed once it passes the cap')
  const afterCap = follow()
  await sleep(300)
  const seen = afterCap.lines.length
  appendFileSync(feed, '{"kind":"d"}\n')
  await sleep(500)
  check(afterCap.lines.length === seen + 1 && afterCap.lines.at(-1) === 'data: {"kind":"d"}', 'a line after the cap arrives exactly once')
  afterCap.close()

  // A character that is only half written (Korean is three bytes) is decoded once it is whole, and lines that are not JSON are dropped and counted.
  const text = follow()
  await sleep(300)
  const korean = Buffer.from('{"kind":"ko","t":"가나다"}\n')
  appendFileSync(feed, korean.subarray(0, 19))
  await sleep(500)
  appendFileSync(feed, korean.subarray(19))
  appendFileSync(feed, 'this is not json\n{"kind":"after-bad"}\n')
  await sleep(600)
  check(text.lines.filter(one => one === 'data: {"kind":"ko","t":"가나다"}').length === 1, 'a line written in two parts, split inside a Korean character, arrives whole and once')
  check(text.lines.some(one => one.includes('after-bad')) && !text.lines.some(one => one.includes('not json')), 'a line that is not JSON is dropped and the next one still arrives')
  const info2 = JSON.parse((await request('/info', `127.0.0.1:${port}`)).body || '{}')
  check(info2.badLines >= 1, 'the dropped line is counted in /info')
  text.close()

  // The file deleted and made again is read from its start, not from the old position.
  rmSync(feed)
  await sleep(500)
  const again = follow()
  await sleep(300)
  appendFileSync(feed, '{"kind":"reborn"}\n')
  await sleep(600)
  check(again.lines.some(one => one.includes('reborn')), 'a feed that was deleted and made again is read from the start')
  again.close()

  rmSync(feed)
  await sleep(400)
  check(first.out.code === undefined, 'survives the feed file vanishing')

  appendFileSync(feed, '')
  first.child.kill('SIGTERM')
  for (let i = 0; i < 20 && first.out.code === undefined; i++) await sleep(100)
  check(!existsSync(feed) && !existsSync(join(dir, '.claude', 'smartworkbench-live.pid')), 'removes the feed and the process note on exit')

  for (const signal of ['SIGINT', 'SIGHUP']) {
    const otherDir = mkdtempSync(join(tmpdir(), 'swb-live-'))
    const otherFeed = join(otherDir, '.claude', 'smartworkbench-live.jsonl')
    const other = launch(port + 1, otherDir)
    for (let i = 0; i < 40 && !other.out.stdout.includes('SmartWorkbench live:'); i++) await sleep(100)
    other.child.kill(signal)
    for (let i = 0; i < 20 && other.out.code === undefined; i++) await sleep(100)
    check(other.out.code !== undefined && !existsSync(otherFeed), `${signal} ends the server and removes its feed`)
    rmSync(otherDir, { recursive: true, force: true })
  }

  // A feed that is a link (one a repository could ship) is refused, and what it points at is left alone.
  const linkDir = mkdtempSync(join(tmpdir(), 'swb-live-'))
  mkdirSync(join(linkDir, '.claude'))
  const victim = join(linkDir, 'victim.txt')
  writeFileSync(victim, 'keep me')
  symlinkSync(victim, join(linkDir, '.claude', 'smartworkbench-live.jsonl'))
  const linked = launch(port + 2, linkDir)
  for (let i = 0; i < 30 && linked.out.code === undefined; i++) await sleep(100)
  check(linked.out.code === 1 && readFileSync(victim, 'utf8') === 'keep me', 'a feed that is a link is refused and its target is not emptied')
  rmSync(linkDir, { recursive: true, force: true })

  // A second server for the same project is refused instead of emptying the feed the first one reads.
  const crowded = mkdtempSync(join(tmpdir(), 'swb-live-'))
  const one = launch(port + 3, crowded)
  for (let i = 0; i < 40 && !one.out.stdout.includes('SmartWorkbench live:'); i++) await sleep(100)
  appendFileSync(join(crowded, '.claude', 'smartworkbench-live.jsonl'), '{"kind":"keep"}\n')
  const two = launch(port + 4, crowded)
  for (let i = 0; i < 30 && two.out.code === undefined; i++) await sleep(100)
  check(two.out.code === 1 && two.out.stderr.includes('already runs') && readFileSync(join(crowded, '.claude', 'smartworkbench-live.jsonl'), 'utf8').includes('keep'), 'a second view for the same project is refused and the feed is kept')
  // Another project's view on the same port: with --auto the next free port is taken, without it the start fails.
  const other = mkdtempSync(join(tmpdir(), 'swb-live-'))
  const strict = launch(port + 3, other)
  for (let i = 0; i < 30 && strict.out.code === undefined; i++) await sleep(100)
  check(strict.out.code === 1 && strict.out.stderr.includes('EADDRINUSE'), 'an explicit port that is taken fails')
  const moved = spawn('node', [server, other, '--port', String(port + 3), '--auto'], { stdio: ['ignore', 'pipe', 'pipe'] })
  let movedOut = ''
  moved.stdout.on('data', chunk => (movedOut += chunk))
  for (let i = 0; i < 40 && !movedOut.includes('SmartWorkbench live:'); i++) await sleep(100)
  check(movedOut.includes(`http://127.0.0.1:${port + 4}`), 'with --auto a taken port moves to the next free one')
  moved.kill('SIGTERM')
  rmSync(other, { recursive: true, force: true })
  one.child.kill('SIGTERM')
  rmSync(crowded, { recursive: true, force: true })
} finally {
  first?.child.kill('SIGTERM')
  rmSync(dir, { recursive: true, force: true })
}
// ---- a hub kept by the desktop app does not end for lack of sessions ----
{
  const home = mkdtempSync(join(tmpdir(), 'swb-keep-'))
  const base = join(home, 'reg')
  mkdirSync(base, { mode: 0o700 })
  const env = { ...process.env, SWB_LIVE_HOME: base, SWB_LIVE_IDLE_MS: '800' }
  const info = at => new Promise(done => {
    const req = httpRequest({ host: '127.0.0.1', port: at, path: '/info', headers: { host: `127.0.0.1:${at}` } }, res => {
      let text = ''
      res.on('data', chunk => (text += chunk))
      res.on('end', () => done(res.statusCode === 200 ? text : ''))
    })
    req.on('error', () => done(''))
    req.end()
  })
  const kept = spawn('node', [server, '--hub', '--keep', '--port', String(port + 30)], { stdio: 'ignore', env })
  const plain = spawn('node', [server, '--hub', '--port', String(port + 31)], { stdio: 'ignore', env })
  let plainEnded = false
  plain.on('exit', () => (plainEnded = true))
  await sleep(4000)
  check(plainEnded, 'a hub without sessions ends after its idle time')
  check((await info(port + 30)).includes('"hub":"smartworkbench"'), 'a hub started with --keep is still up long after its idle time')
  kept.kill('SIGTERM')
  await sleep(300)
  rmSync(home, { recursive: true, force: true })
}
// ---- answering a guard question from the page: only a hub started with --approve, only a page the app paired, and every answer is a signed command ----
{
  const home = mkdtempSync(join(tmpdir(), 'swb-ask-'))
  const base = join(home, 'reg')
  const desk = join(home, 'desk')
  mkdirSync(base, { mode: 0o700 })
  mkdirSync(desk, { mode: 0o700 })
  writeFileSync(join(desk, 'key'), randomBytes(32), { mode: 0o600 })
  const env = { ...process.env, SWB_LIVE_HOME: base, SWB_DESKTOP_HOME: desk, SWB_LIVE_IDLE_MS: '30000', SWB_LIVE_STALE_MS: '4000', SWB_LIVE_BEAT_MS: '300' }
  const at = port + 40
  const plainAt = port + 41
  const project = mkdtempSync(join(tmpdir(), 'swb-ask-p-'))
  const post = (target, path, body, { origin = `http://127.0.0.1:${target}`, type = 'application/json' } = {}) =>
    new Promise(done => {
      const headers = { host: `127.0.0.1:${target}`, 'content-type': type, ...(origin ? { origin } : {}) }
      const req = httpRequest({ host: '127.0.0.1', port: target, path, method: 'POST', headers }, res => {
        let text = ''
        res.on('data', chunk => (text += chunk))
        res.on('end', () => done({ status: res.statusCode, body: text }))
      })
      req.on('error', () => done({ status: 0, body: '' }))
      req.end(typeof body === 'string' ? body : JSON.stringify(body))
    })
  const infoOf = target =>
    new Promise(done => {
      const req = httpRequest({ host: '127.0.0.1', port: target, path: '/info', headers: { host: `127.0.0.1:${target}` } }, res => {
        let text = ''
        res.on('data', chunk => (text += chunk))
        res.on('end', () => done(res.statusCode === 200 ? JSON.parse(text) : {}))
      })
      req.on('error', () => done({}))
      req.end()
    })
  const hub = spawn('node', [server, '--hub', '--keep', '--approve', '--port', String(at)], { stdio: 'ignore', env })
  const plain = spawn('node', [server, '--hub', '--keep', '--port', String(plainAt)], { stdio: 'ignore', env })
  const joiner = (() => {
    const child = spawn('node', [server, project, '--join', '--session', 'a', '--port', String(at)], { stdio: 'ignore', env })
    return child
  })()
  try {
    await sleep(2500)
    check((await infoOf(at)).approve === true && (await infoOf(plainAt)).approve === false, 'only a hub started with --approve says it takes answers')
    check((await post(plainAt, '/ask', {})).status === 405 && (await post(plainAt, '/pair', {})).status === 405, 'a hub without --approve answers GET only')
    const ask = (body, options) => post(at, '/ask', { session: 'a', id: 'a-1', allow: true, ...body }, options)
    check((await ask({ token: 'nope' })).status === 403 && (await ask({})).status === 403, 'an answer without a token the app gave is refused')
    check((await post(at, '/pair', { code: '0'.repeat(32) })).status === 403, 'a pairing with no code left by the app is refused')
    const code = randomBytes(16).toString('hex')
    writePair(desk, code)
    check((await post(at, '/pair', { code: '1'.repeat(32) })).status === 403 && (await post(at, '/pair', { code })).status === 403, 'a wrong code uses up the one left by the app')
    writePair(desk, code)
    const paired = await post(at, '/pair', { code })
    const token = JSON.parse(paired.body || '{}').token
    check(paired.status === 200 && typeof token === 'string' && token.length > 20, 'the right code is traded for a token')
    check((await post(at, '/pair', { code })).status === 403, 'a code works once')
    check((await ask({ token }, { origin: '' })).status === 403 && (await ask({ token }, { origin: 'http://evil.test' })).status === 403, 'an answer with a good token but not from the hub\'s own origin is refused')
    check((await ask({ token }, { type: 'text/plain' })).status === 403, 'an answer that is not JSON is refused')
    check(!JSON.stringify(await infoOf(at)).includes(token), 'the hub\'s info does not carry the token')
    check((await ask({ token, session: 'nobody' })).status === 404, 'an answer for a session the hub does not list is refused')
    check((await ask({ token, id: '../x' })).status === 400, 'an answer with a bad id is refused')
    // A good answer becomes a signed command for that session, and the page is told how the session ended it.
    const pending = ask({ token })
    let taken
    for (let i = 0; i < 30 && !taken?.commands.length; i++) {
      await sleep(100)
      taken = take(desk, 'a')
    }
    const command = taken?.commands[0]
    check(command?.ops.length === 1 && JSON.stringify(command.ops[0]) === JSON.stringify({ op: 'ask_answer', id: 'a-1', allow: true, by: 'web' }), 'a good answer is a signed command the channel takes')
    check(command && command.expiresAt - Date.now() <= 125 * 1000, 'the command expires within two minutes')
    if (command) ack(desk, command.id, { status: 'rejected', reason: 'settled' })
    const done = await pending
    check(done.status === 200 && JSON.parse(done.body).reason === 'settled', 'the page is told the session\'s answer')
  } finally {
    for (const one of [hub, plain, joiner]) one.kill('SIGTERM')
    await sleep(300)
    rmSync(home, { recursive: true, force: true })
  }
}
// ---- the shared hub: several sessions, one port ----
{
  const home = mkdtempSync(join(tmpdir(), 'swb-hub-'))
  const base = join(home, 'reg')
  mkdirSync(base, { mode: 0o700 })
  const env = { ...process.env, SWB_LIVE_HOME: base, SWB_LIVE_IDLE_MS: '1500', SWB_LIVE_STALE_MS: '1500', SWB_LIVE_BEAT_MS: '300' }
  const hubPort = port + 10
  const projectA = mkdtempSync(join(tmpdir(), 'swb-hub-a-'))
  const projectB = mkdtempSync(join(tmpdir(), 'swb-hub-b-'))
  const join_ = (project, id, extra = [], more = {}, at = hubPort) => {
    const child = spawn('node', [server, project, '--join', '--session', id, '--port', String(at), ...extra], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...env, ...more } })
    const out = { stdout: '', stderr: '', code: undefined }
    child.stdout.on('data', chunk => (out.stdout += chunk))
    child.stderr.on('data', chunk => (out.stderr += chunk))
    child.on('exit', code => (out.code = code ?? -1))
    return { child, out }
  }
  const getJson = (path, host = `127.0.0.1:${hubPort}`, method = 'GET') =>
    new Promise(done => {
      const req = httpRequest({ host: '127.0.0.1', port: hubPort, path, method, headers: { host } }, res => {
        let text = ''
        res.on('data', chunk => (text += chunk))
        res.on('end', () => done({ status: res.statusCode, body: text }))
      })
      req.on('error', () => done({ status: 0, body: '' }))
      req.end()
    })
  const until = async (test, tries = 60) => {
    for (let i = 0; i < tries; i++) {
      if (await test()) return true
      await sleep(100)
    }
    return false
  }
  const a = join_(projectA, 'a')
  const b = join_(projectB, 'b')
  try {
    check(await until(() => a.out.stdout.includes(`http://127.0.0.1:${hubPort}/#s=a`) && b.out.stdout.includes('#s=b'), 100), 'two sessions on one port both print their address with their own tab')
    const info = JSON.parse((await getJson('/info')).body || '{}')
    check(info.hub === 'smartworkbench' && info.pid !== a.child.pid && info.pid !== b.child.pid, 'the hub is a process of its own')
    check(statSync(base).mode % 0o1000 === 0o700 && statSync(join(base, String(hubPort))).mode % 0o1000 === 0o700 && statSync(join(base, String(hubPort), 'a.json')).mode % 0o1000 === 0o600, 'the registry is private to the user')
    const gA = await getJson('/graph?session=a')
    check(gA.status === 200 && JSON.parse(gA.body).v === 1 && (await getJson('/graph?session=nosuch')).status === 404 && (await getJson('/graph')).status === 404 && (await getJson('/graph?session=a', 'evil.test')).status === 403 && (await getJson('/graph?session=a', undefined, 'POST')).status === 405, 'the hub serves the graph of a live session\'s project, and nothing for an unknown session, a foreign Host or a POST')
    appendFileSync(join(projectA, '.claude', 'smartworkbench-live.jsonl'), '{"kind":"prompt","text":"from a"}\n')
    appendFileSync(join(projectB, '.claude', 'smartworkbench-live.jsonl'), '{"kind":"prompt","text":"from b"}\n')
    await sleep(600)
    const list = JSON.parse((await getJson('/sessions')).body)
    check(list.sessions.length === 2 && list.sessions.every(one => one.alive && one.linesRead === 1), 'the hub lists both sessions and has read a line from each')
    const mine = await new Promise(done => {
      let text = ''
      const req = get({ host: '127.0.0.1', port: hubPort, path: '/events?session=a', headers: { host: `127.0.0.1:${hubPort}` } }, res => res.on('data', chunk => (text += chunk)))
      req.on('error', () => undefined)
      setTimeout(() => {
        req.destroy()
        done(text)
      }, 500)
    })
    check(mine.includes('from a') && !mine.includes('from b'), 'a session stream carries only its own lines')
    const all = await new Promise(done => {
      let text = ''
      const req = get({ host: '127.0.0.1', port: hubPort, path: '/events?all=1', headers: { host: `127.0.0.1:${hubPort}` } }, res => res.on('data', chunk => (text += chunk)))
      req.on('error', () => undefined)
      setTimeout(() => {
        req.destroy()
        done(text)
      }, 500)
    })
    check(all.includes('event: sessions') && all.includes('{"s":"a","e":{"kind":"prompt","text":"from a"}}') && all.includes('{"s":"b","e":'), 'the combined stream tags each line with its session')
    check((await getJson('/events?session=nope')).status === 404 && (await getJson('/events?session=..%2Fx')).status === 404, 'an unknown session is 404')
    check((await getJson('/sessions', 'evil.test')).status === 403 && (await getJson('/info', 'evil.test')).status === 403, 'the hub refuses a Host that is not loopback')
    check((await getJson('/sessions', undefined, 'POST')).status === 405, 'the hub answers GET only')
    // A joiner that is killed hard (as on Windows) leaves its registration: it expires by its heartbeat.
    b.child.kill('SIGKILL')
    check(await until(async () => JSON.parse((await getJson('/sessions')).body).sessions.find(one => one.id === 'b')?.alive === false, 80), 'a session that vanished without cleaning up is marked ended')
    a.child.kill('SIGTERM')
    check(await until(() => !existsSync(join(projectA, '.claude', 'smartworkbench-live.jsonl')) && !existsSync(join(base, String(hubPort), 'a.json'))), 'leaving removes the feed, the note and the registration')
    check(await until(async () => (await getJson('/info')).status === 0, 80), 'the hub ends by itself once no session is left')
    // Planted registrations are ignored.
    const plant = (name, body) => writeFileSync(join(base, String(hubPort), name), typeof body === 'string' ? body : JSON.stringify(body))
    const c = join_(projectA, 'c')
    check(await until(() => c.out.stdout.includes('#s=c')), 'a new session starts a new hub')
    const victim = join(home, 'victim.jsonl')
    writeFileSync(victim, '{"kind":"secret"}\n')
    const linked = mkdtempSync(join(tmpdir(), 'swb-hub-l-'))
    mkdirSync(join(linked, '.claude'))
    symlinkSync(victim, join(linked, '.claude', 'smartworkbench-live.jsonl'))
    writeFileSync(join(linked, '.claude', 'smartworkbench-live.pid'), `${hostname()} ${process.pid}`)
    plant('evil.json', { v: 1, id: 'evil', project: linked, host: hostname(), pid: process.pid, startedAt: 1 })
    plant('other.json', { v: 1, id: 'mismatch', project: projectA, host: hostname(), pid: process.pid, startedAt: 1 })
    plant('rel.json', { v: 1, id: 'rel', project: 'relative/path', host: hostname(), pid: process.pid, startedAt: 1 })
    plant('big.json', ' '.repeat(5000))
    await sleep(1800)
    const seen = JSON.parse((await getJson('/sessions')).body).sessions.map(one => one.id)
    check(seen.join() === 'c', `registrations that break a rule are not listed (saw ${seen.join()})`)
    c.child.kill('SIGTERM')
    // A project the hub would ignore is reported as failed, not started.
    const realClaude = mkdtempSync(join(tmpdir(), 'swb-hub-r-'))
    const linkedClaude = mkdtempSync(join(tmpdir(), 'swb-hub-k-'))
    mkdirSync(join(realClaude, 'x'))
    symlinkSync(join(realClaude, 'x'), join(linkedClaude, '.claude'))
    const bad = join_(linkedClaude, 'k', [], {}, hubPort + 1)
    check(await until(() => bad.out.code === 1, 60) && bad.out.stderr.includes('cannot show'), 'a project whose .claude is a link fails to start instead of showing nothing')
    // One hub answers to one list of names: a session with another list does not join it.
    const d = join_(projectA, 'd', [], { SWB_LIVE_HOSTS: 'proxy.test' }, hubPort + 2)
    check(await until(() => d.out.stdout.includes('#s=d')), 'a session with its own host list starts a hub')
    const e = join_(projectB, 'e', [], {}, hubPort + 2)
    check(await until(() => e.out.code === 1, 60) && e.out.stderr.includes('SWB_LIVE_HOSTS'), 'a session whose host list differs is refused on that port')
    const f = join_(projectB, 'f', ['--auto'], {}, hubPort + 2)
    check(await until(() => f.out.stdout.includes(`:${hubPort + 3}/`), 80), 'with --auto it moves to the next port')
    d.child.kill('SIGTERM')
    f.child.kill('SIGTERM')
    rmSync(realClaude, { recursive: true, force: true })
    rmSync(linkedClaude, { recursive: true, force: true })
  } finally {
    for (const one of [a, b]) one.child.kill('SIGKILL')
    await sleep(2500)
    rmSync(home, { recursive: true, force: true })
    rmSync(projectA, { recursive: true, force: true })
    rmSync(projectB, { recursive: true, force: true })
  }
}

// ---- sessions that keep their own live view: one project, a feed and a tab each ----
{
  const home = mkdtempSync(join(tmpdir(), 'swb-per-'))
  const base = join(home, 'reg')
  mkdirSync(base, { mode: 0o700 })
  const env = { ...process.env, SWB_LIVE_HOME: base, SWB_LIVE_IDLE_MS: '1500', SWB_LIVE_STALE_MS: '1500', SWB_LIVE_BEAT_MS: '300' }
  const at = port + 40
  const project = mkdtempSync(join(tmpdir(), 'swb-per-p-'))
  const start = (id, extra = []) => {
    const child = spawn('node', [server, project, '--join', '--session', id, '--per-session', '--port', String(at), ...extra], { stdio: ['ignore', 'pipe', 'pipe'], env })
    const out = { stdout: '', stderr: '', code: undefined }
    child.stdout.on('data', chunk => (out.stdout += chunk))
    child.stderr.on('data', chunk => (out.stderr += chunk))
    child.on('exit', code => (out.code = code ?? -1))
    return { child, out }
  }
  const getText = path =>
    new Promise(done => {
      let text = ''
      const req = get({ host: '127.0.0.1', port: at, path, headers: { host: `127.0.0.1:${at}` } }, res => res.on('data', chunk => (text += chunk)))
      req.on('error', () => done(''))
      setTimeout(() => {
        req.destroy()
        done(text)
      }, 500)
    })
  const feed = id => join(project, '.claude', 'smartworkbench-live', `${id}.jsonl`)
  const until = async (test, tries = 60) => {
    for (let i = 0; i < tries; i++) {
      if (await test()) return true
      await sleep(100)
    }
    return false
  }
  const one = start('s1')
  const two = start('s2')
  try {
    check(await until(() => one.out.stdout.includes('#s=s1') && two.out.stdout.includes('#s=s2'), 100), 'two sessions of one project each get their own address')
    check(existsSync(feed('s1')) && existsSync(feed('s2')) && !existsSync(join(project, '.claude', 'smartworkbench-live.jsonl')), 'each has its own feed and the project feed is not made')
    check(readFileSync(join(project, '.claude', 'smartworkbench-live', '.gitignore'), 'utf8') === '*\n', 'the folder ignores itself')
    appendFileSync(feed('s1'), '{"kind":"prompt","text":"only one"}\n')
    appendFileSync(feed('s2'), '{"kind":"prompt","text":"only two"}\n')
    await sleep(600)
    const one1 = await getText('/events?session=s1')
    const two1 = await getText('/events?session=s2')
    check(one1.includes('only one') && !one1.includes('only two') && two1.includes('only two') && !two1.includes('only one'), 'a session stream carries only its own feed')
    const list = JSON.parse(await getText('/sessions') || '{"sessions":[]}').sessions
    check(list.length === 2 && list.every(row => row.alive && row.name.includes(' · s')), 'the tabs name the session')
    // A process that stops beating but still runs is "quiet", not ended: its tab keeps its feed and has no close button.
    one.child.kill('SIGSTOP')
    const quietRow = async () => JSON.parse((await getText('/sessions')) || '{"sessions":[]}').sessions.find(row => row.id === 's1')
    check(await until(async () => (await quietRow())?.alive === false && (await quietRow())?.quiet === true, 80), 'a session whose heartbeat stopped but whose process runs is marked quiet, not ended')
    one.child.kill('SIGCONT')
    check(await until(async () => (await quietRow())?.alive === true && (await quietRow())?.quiet === false, 80), 'it is live again once it beats')
    // A session that ended without cleaning up: its files go when the next one starts.
    writeFileSync(feed('dead'), '')
    writeFileSync(join(project, '.claude', 'smartworkbench-live', 'dead.pid'), `${hostname()} 2147483646`)
    two.child.kill('SIGTERM')
    check(await until(() => !existsSync(feed('s2'))), 'leaving removes only that session\'s files')
    const three = start('s3')
    check(await until(() => three.out.stdout.includes('#s=s3')) && !existsSync(feed('dead')) && existsSync(feed('s1')), 'starting sweeps the files of a dead session and leaves live ones')
    three.child.kill('SIGTERM')
    // A bad id and a linked folder are refused.
    const bad = spawn('node', [server, project, '--join', '--session', '../x', '--per-session', '--port', String(at)], { stdio: 'ignore', env })
    check(await until(() => bad.exitCode === 1, 40), 'an id that is not a plain name is refused')
    one.child.kill('SIGTERM')
    check(await until(() => !existsSync(feed('s1'))), 'the last one leaving removes its files')
  } finally {
    for (const run of [one, two]) run.child.kill('SIGKILL')
    await sleep(2500)
    rmSync(home, { recursive: true, force: true })
    rmSync(project, { recursive: true, force: true })
  }
}

// Feed text must only reach the page through textContent.
const page = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'live.html'), 'utf8')
check(!/innerHTML|insertAdjacentHTML|outerHTML|document\.write|\beval\(|new Function/.test(page), 'the page never builds markup or code from feed text')

// The routing table is a pure function between the flow markers; run it here without a browser.
const flowCode = page.slice(page.indexOf('// flow:begin'), page.indexOf('// flow:end'))
const { routeOf, returnRoute, hopOf, promptHits, ctxLevel } = new Function(`${flowCode}\nreturn { routeOf, returnRoute, hopOf, promptHits, ctxLevel }`)()
const paths = (ev, ctx = {}) => routeOf(ev, ctx).map(one => `${one.path.join('>')}:${one.cls}${one.park ? ':park' : ''}`)
check(paths({ kind: 'prompt', origin: 'user' })[0] === 'u>l:info', 'a prompt moves from the user to the lead')
check(paths({ kind: 'prompt', origin: 'user', loop: true }).join() === 'u>l:info,p>l:loop', 'a loop prompt also moves from the loop to the lead')
check(paths({ kind: 'prompt', origin: 'plugin' }, { looping: true })[0] === 'p>l:info', 'a plugin prompt during a loop comes from the loop')
check(paths({ kind: 'tool.start', tool: 'Edit', policy: 'allow' })[0] === 'l>g>w:allow', 'an edit goes lead, guard, worker')
check(paths({ kind: 'tool.start', tool: 'Read', policy: 'allow' })[0] === 'l>g:allow', 'a read stops at the guard')
check(paths({ kind: 'tool.start', tool: 'Agent', subagent: 'smartworkbench:advisor', policy: 'allow' })[0] === 'l>g>o:allow', 'the advisor is reached through the guard')
check(paths({ kind: 'tool.start', tool: 'Agent', subagent: 'smartworkbench:explorer', policy: 'allow' })[0] === 'l>g>d>e:allow', 'an explorer is reached through the dispatcher')
check(paths({ kind: 'tool.start', tool: 'Workflow', policy: 'allow' })[0] === 'l>g>d:allow', 'a workflow is started through the dispatcher')
check(paths({ kind: 'tool.start', tool: 'Bash', policy: 'ask' })[0] === 'l>g:ask:park', 'an ask parks at the guard')
check(paths({ kind: 'tool.start', tool: 'Bash', policy: 'block' })[0] === 'l>g:block', 'a block stops at the guard')
check(paths({ kind: 'tool.start', agent: 'a1', tool: 'Read' }, { onlyAdvisor: true })[0] === 'o>g:allow', 'a call by a lone advisor comes from Opus')
check(paths({ kind: 'tool.start', agent: 'a1', tool: 'Read' })[0] === 'e>d>g:allow', 'a subagent call comes up from the explorer')
check(paths({ kind: 'turn', aborted: true })[0] === 'l>u:block', 'an aborted turn returns to the user in red')
check(paths({ kind: 'tool.start', tool: 'Bash', codex: 'review', policy: 'allow' })[0] === 'l>g>x:allow', 'a Codex review goes lead, guard, Codex')
check(paths({ kind: 'tool.start', tool: 'Bash', codex: 'task', codexWrite: true, policy: 'ask' })[0] === 'l>g:ask:park', 'a Codex write waits at the guard for an answer')
check(paths({ kind: 'tool.start', tool: 'Bash', codex: 'status', agent: 'a1', policy: 'allow' })[0] === 'd>g>x:allow', 'a subagent reaches Codex through the dispatcher')
check(hopOf('g', 'x')?.id === 'x-g' && hopOf('g', 'x')?.rev === true, 'the Codex link is walked backwards from the guard')
check(paths({ kind: 'contract.set' }).length === 0, 'contract events move nothing')
check(returnRoute({ full: ['l', 'g', 'w'] }, 'ok').path.join('>') === 'w>g>l', 'a finished call walks back the way it went')
check(returnRoute({ full: ['l', 'g', 'w'] }, 'blocked').path.join('>') === 'g>l', 'a refused call comes back from the guard')
check(hopOf('w', 'g')?.rev === true && hopOf('l', 'u')?.id === 'u-l' && hopOf('x', 'y') === null, 'hops know their link and direction')
check(ctxLevel(undefined) === 'none' && ctxLevel(null) === 'none' && ctxLevel(59) === 'allow' && ctxLevel(60) === 'ask' && ctxLevel(79) === 'ask' && ctxLevel(80) === 'block', 'the context gauge changes colour at 60 and 80 percent')
check(promptHits(['l', 'g', 'o'], { type: 'edge', id: 'g-o' }) && promptHits(['l', 'g', 'd', 'e'], { type: 'edge', id: 'd-e' }) && promptHits(['l', 'g', 'x'], { type: 'edge', id: 'x-g' }) && promptHits(['u', 'l'], { type: 'node', id: 'u' }), 'a prompt belongs to the boxes and links on its path')
check(!promptHits(['u', 'l'], { type: 'edge', id: 'g-w' }) && !promptHits(['u', 'l'], { type: 'node', id: 'o' }), 'a prompt is not listed on a link or box it did not cross')
check(page.includes('id="s-wf"'), 'the dispatcher box counts started workflows')
check(page.includes('id="ctx"') && page.includes('pre.full') && page.includes('pre-wrap'), 'the page has the context gauge and shows a whole prompt as preformatted text')

// Every hop a route takes must be a drawn link, or the packet silently goes nowhere.
const samples = [
  { kind: 'prompt', origin: 'user' }, { kind: 'prompt', origin: 'user', loop: true }, { kind: 'prompt', origin: 'plugin' },
  { kind: 'tool.start', tool: 'Edit', policy: 'allow' }, { kind: 'tool.start', tool: 'Read', policy: 'ask' }, { kind: 'tool.start', tool: 'Bash', policy: 'block' },
  { kind: 'tool.start', tool: 'Agent', subagent: 'smartworkbench:advisor', policy: 'allow' }, { kind: 'tool.start', tool: 'Agent', subagent: 'smartworkbench:explorer', policy: 'allow' },
  { kind: 'tool.start', tool: 'Workflow', policy: 'allow' }, { kind: 'tool.start', tool: 'Workflow', agent: 'a1', policy: 'allow' },
  { kind: 'tool.start', tool: 'Bash', codex: 'review', policy: 'allow' }, { kind: 'tool.start', tool: 'Bash', codex: 'task', agent: 'a1', policy: 'ask' },
  ...['loop.start', 'loop.pass', 'loop.done', 'loop.stop', 'loop.cancel', 'turn', 'guard.block', 'guard.ask', 'team.design-required', 'team.plan-review-required', 'team.final-check-required'].map(kind => ({ kind })),
]
const missingHops = samples.flatMap(ev => routeOf(ev, { looping: true }).flatMap(route => route.path.slice(1).map((to, i) => [route.path[i], to])).filter(([a, b]) => hopOf(a, b) === null).map(([a, b]) => `${ev.kind}:${a}>${b}`))
check(missingHops.length === 0, `every hop of every route is a drawn link${missingHops.length ? ' (missing ' + missingHops.join(', ') + ')' : ''}`)

// ---- page structure: translations, ids, external resources, contrast ----
const dictBody = /var DICT = \{([\s\S]*?)\n\};/.exec(page)?.[1] ?? ''
const dict = new Function(`return {${dictBody}}`)()
check(Object.keys(dict).length > 20 && Object.entries(dict).every(([, v]) => Array.isArray(v) && v.length === 2 && v[0] && v[1]), 'every DICT entry has an English and a Korean text')
const usedKeys = [...page.matchAll(/data-i="([^"]+)"/g)].map(m => m[1]).concat([...page.matchAll(/\bT\('([^']+)'\)/g)].map(m => m[1]))
const missingKeys = [...new Set(usedKeys)].filter(key => !(key in dict))
const dynamicKeys = ['ok', 'error', 'blocked', 'declined', 'aborted', 'running', 'bg', 'ask'].map(one => `s-${one}`).concat(['timeline', 'guard', 'agents', 'flow', 'graph'].map(one => `tab-${one}`)).concat(['lim-5h', 'lim-7d', 'lim-spend'])
const missingDynamic = dynamicKeys.filter(key => !(key in dict))
check(missingDynamic.length === 0, `the keys built at run time (statuses and tabs) are in DICT${missingDynamic.length ? ' (missing ' + missingDynamic.join(', ') + ')' : ''}`)
check(missingKeys.length === 0, `every data-i and T() key is in DICT${missingKeys.length ? ' (missing ' + missingKeys.join(', ') + ')' : ''}`)
const ids = [...page.slice(0, page.indexOf('<script>')).matchAll(/\bid="([^"]+)"/g)].map(m => m[1])
const dupes = ids.filter((id, i) => ids.indexOf(id) !== i)
check(dupes.length === 0, `no id appears twice${dupes.length ? ' (' + [...new Set(dupes)].join(', ') + ')' : ''}`)
check(!/\bsrc=|href="https?:|@import|url\(/.test(page), 'the page loads nothing from outside')
check(!/\son[a-z]+=/.test(page.slice(0, page.indexOf('<script>'))), 'no inline event handler attributes')
check(/<button id="appstatus" hidden>/.test(page) && /typeof window\.swbApp\.openStatus === 'function'\) \{ var openApp[^;]*;[^;]*; \$\('appstatus'\)\.hidden = false/.test(page) && (page.match(/swbApp\.openStatus\(/g) ?? []).length === 1 && /\$\('g-open-status'\)\.hidden = false/.test(page) && /<button id="g-open-status" hidden>/.test(page), 'the status button is hidden unless the desktop app window offers the call, and the page calls only that one function')
check(page.includes('role="tablist"') && page.includes('role="tab"') && page.includes('role="tabpanel"'), 'the views are tabs with tab and tabpanel roles')

const tokens = theme => {
  const block = theme === 'dark' ? /:root\{([\s\S]*?)\n\}/.exec(page)?.[1] : /:root\[data-theme=light\]\{([\s\S]*?)\n\}/.exec(page)?.[1]
  return Object.fromEntries([...(block ?? '').matchAll(/--([a-z0-9-]+):(#[0-9a-fA-F]{6})/g)].map(m => [m[1], m[2]]))
}
const lum = hex => {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05) }
for (const theme of ['dark', 'light']) {
  const t = tokens(theme)
  const bad = []
  for (const bg of ['bg', 'surface', 'surface-2']) {
    for (const fg of ['fg', 'fg-muted']) if (ratio(t[fg], t[bg]) < 4.5) bad.push(`${fg} on ${bg}`)
    for (const c of ['ok', 'warn', 'bad', 'hold', 'loop', 'opus', 'sonnet', 'haiku', 'codex', 'guard']) if (ratio(t[c], t[bg]) < 4.5) bad.push(`${c} on ${bg}`)
  }
  for (const [c, bg] of [['ok', 'ok-bg'], ['warn', 'warn-bg'], ['bad', 'bad-bg'], ['hold', 'hold-bg'], ['loop', 'loop-bg']]) if (ratio(t[c], t[bg]) < 4.5) bad.push(`${c} on ${bg}`)
  for (const bg of ['bg', 'surface']) for (const c of ['border-strong', 'focus']) if (ratio(t[c], t[bg]) < 3) bad.push(`${c} on ${bg}`)
  // The "new calls" pill is page background text on a focus-coloured pill, and a search hit is body text on the warn background.
  if (ratio(t.bg, t.focus) < 4.5) bad.push('bg on focus')
  if (ratio(t.fg, t['warn-bg']) < 4.5) bad.push('fg on warn-bg')
  if (ratio(t.focus, t['surface-2']) < 3) bad.push('focus on surface-2')
  check(Object.keys(t).length >= 20 && bad.length === 0, `${theme} theme text is 4.5:1 and controls 3:1 against their backgrounds${bad.length ? ' (' + bad.join(', ') + ')' : ''}`)
}

// ---- the data model: pure, so it runs here on synthetic events ----
const modelCode = page.slice(page.indexOf('// model:begin'), page.indexOf('// model:end'))
const M = new Function(`${modelCode}\nreturn { rebuild, bgStatus, bgList, bgCounts, BG_STALE_MS, limitsOf, untilOf, newTrace, ingest, kpis, pct, buckets, statusOf, spanDur, latencyOf, selKey, buildHash, parseHash, agentStats, turnWarns, parseQuery, matchQuery, marksOf, criticalPath, runsOf, decisionOf, guardRows, sortRows, groupRows, guardStats, attention, kindStats, rebuild }`)()
const feedOf = list => { const tr = M.newTrace(); let at = 1000; for (const ev of list) { at += 100; M.ingest(tr, { at, ...ev }) } return tr }
// The rate-limit windows: only known kinds with a number survive the page's own check, whatever the feed holds.
{
  const lim = feedOf([{ kind: 'wb', limits: [{ kind: 'five_hour', pct: 5000, resetsAt: 5e12 }, { kind: 'evil', pct: 5 }, { kind: 'seven_day', pct: 'x' }, 's', null, { kind: 'spend_limit', pct: 104.2, resetsAt: 'soon' }] }]).wb.limits
  check(lim.length === 2 && lim[0].kind === 'five_hour' && lim[0].pct === 1000 && lim[0].at === 5e12 && lim[1].kind === 'spend_limit' && lim[1].at === null, 'the page keeps only known rate-limit windows with numbers, clamped')
  check(feedOf([{ kind: 'wb' }]).wb.limits.length === 0 && feedOf([{ kind: 'wb', limits: 'x' }]).wb.limits.length === 0, 'a state line without windows shows none')
  check(M.untilOf(1e6 + 130 * 60000, 1e6) === 130 && M.untilOf(1e6, 1e6) === null && M.untilOf(null, 1e6) === null && M.untilOf(5, 1e6) === null, 'the minutes to a reset are whole, and none once it has passed')
}
check(page.includes('id="ctx-lim"') && page.includes('function drawLimits'), 'the context tile has a place for the rate-limit rows')

// Background work: a start opens it, a notice closes it; no end is never shown as finished.
{
  const T0 = 1000
  const feed = list => { const tr = M.newTrace(); let at = T0; for (const ev of list) { at += ev.gap ?? 100; M.ingest(tr, { at, ...ev }) } return tr }
  const one = tr => M.bgList(tr, tr.lastAt)[0]
  const t1 = feed([{ kind: 'bg.start', id: 'u1', task: 'b1', tool: 'Bash', btype: 'shell', summary: 'sleep 20' }, { kind: 'bg.end', task: 'b1', id: 'u1', status: 'completed', ms: 20000, by: 'note' }])
  check(one(t1).st === 'done' && one(t1).dur === 20000 && one(t1).b.summary === 'sleep 20', 'a background start closed by its notice is done, with the duration the notice gave')
  const t2 = feed([{ kind: 'bg.start', id: 'u2', task: 'b2', tool: 'Agent', btype: 'agent', summary: 'review' }, { kind: 'bg.end', task: 'b2', status: 'failed', by: 'note' }])
  check(one(t2).st === 'failed', 'a notice with only the task id closes the start by that id')
  const t3 = feed([{ kind: 'bg.end', task: 'zz', status: 'completed', by: 'note' }])
  check(one(t3).st === 'done' && one(t3).b.orphan === true && one(t3).dur === null, 'an end with no start is kept, marked, with no made-up duration')
  const t4 = feed([{ kind: 'bg.start', id: 'u4', task: 'b4', tool: 'Bash', btype: 'shell', summary: 'x' }])
  const at4 = t4.bg.get('u4').at
  check(M.bgStatus(t4.bg.get('u4'), at4 + M.BG_STALE_MS - 1) === 'running' && M.bgStatus(t4.bg.get('u4'), at4 + M.BG_STALE_MS + 1) === 'unknown', 'without an end it runs, then after the stale time shows no end seen, never done')
  const t5 = feed([{ kind: 'bg.start', id: 'u5', task: 'b5', tool: 'Agent', btype: 'agent' }, { kind: 'bg.end', task: 'b5', status: 'completed', by: 'turn' }, { kind: 'bg.end', task: 'b5', id: 'u5', status: 'failed', ms: 5, by: 'note' }])
  check(one(t5).st === 'failed' && one(t5).b.endAt === t5.bg.get('u5').endAt, 'a notice after the turn end decides the status and the first end time stays')
  const many = feed(Array.from({ length: 50 }, (_, i) => ({ kind: 'bg.start', id: `m${i}`, task: `t${i}`, tool: 'Bash', btype: 'shell' })).concat([{ kind: 'bg.end', task: 't3', status: 'completed', by: 'note' }, { kind: 'bg.start', id: 'm50', task: 't50', tool: 'Bash', btype: 'shell' }]))
  check(many.bg.size === 50 && !many.bg.has('m3') && many.bg.has('m0') && many.bg.has('m50'), 'beyond 50 the oldest finished one goes first, a running one is kept')
  const kept = M.rebuild([{ at: 5000, kind: 'bg.end', task: 'r1', status: 'completed', by: 'note' }], feed([{ kind: 'bg.start', id: 'r1', task: 'r1', tool: 'Bash', btype: 'shell', summary: 'long run' }, { kind: 'bg.start', id: 'r2', task: 'r2', tool: 'Bash', btype: 'shell' }]))
  check(kept.bg.get('r1').orphan === false && kept.bg.get('r1').status === 'completed' && kept.bg.get('r1').summary === 'long run' && M.bgStatus(kept.bg.get('r2'), kept.lastAt) === 'running', 'a rebuild keeps the work whose start the buffer no longer holds, and merges a later end into it')
  const hostile = feed([{ kind: 'bg.start', id: { a: 1 }, task: 5 }, { kind: 'bg.start', id: 'h', task: 'h', summary: { x: 1 }, btype: 'nope' }, { kind: 'bg.end', id: 'h', status: 'weird', ms: -5, by: 'x' }, { kind: 'bg.end' }])
  const hb = hostile.bg.get('h')
  check(hostile.bg.size === 1 && hb.btype === 'other' && hb.ms === null && M.bgStatus(hb, 5000) === 'ended', 'odd bg lines are given a fixed shape, never an exception')
  check(M.bgList(feedOf([{ kind: 'tool.start', id: 'a', tool: 'Read' }]), 5).length === 0, 'a feed without bg lines has none')
  const c = M.bgCounts(feed([{ kind: 'bg.start', id: 'c1', task: 'c1', tool: 'Bash', btype: 'shell' }, { kind: 'bg.start', id: 'c2', task: 'c2', tool: 'Bash', btype: 'shell' }, { kind: 'bg.end', task: 'c2', status: 'killed', by: 'note' }]), 2000)
  check(c.running === 1 && c.stopped === 1 && c.done === 0, 'the counts tell running from stopped')
  // A progress notice is no end; a busy agent is not stale; a finished task id that starts again is a new run; a rebuild keeps the state line and drops the oldest.
  const prog = feed([{ kind: 'bg.start', id: 'p1', task: 'p1', tool: 'Monitor', btype: 'monitor' }, { kind: 'bg.end', task: 'p1', status: 'other', by: 'note', summary: 'line of output' }])
  check(one(prog).st === 'running' && prog.bg.get('p1').lastSeen > 0, 'a notice that is neither an ending nor a stop leaves the work running')
  const fin = feed([{ kind: 'bg.start', id: 'p2', task: 'p2', tool: 'Monitor', btype: 'monitor' }, { kind: 'bg.end', task: 'p2', status: 'other', by: 'note', summary: 'Monitor ended' }])
  check(one(fin).st === 'ended', 'a notice whose summary says it ended closes the work')
  const stopped = feed([{ kind: 'bg.start', id: 'p3', task: 'p3', tool: 'Monitor', btype: 'monitor' }, { kind: 'bg.end', task: 'p3', status: 'other', by: 'note', summary: 'Monitor "tail log" was stopped' }])
  check(one(stopped).st === 'ended', 'a notice with no known status whose summary says it was stopped closes the work')
  const late = feed([{ kind: 'bg.start', id: 'p4', task: 'p4', tool: 'Bash', btype: 'shell' }, { kind: 'bg.end', task: 'p4', status: 'failed', by: 'note' }, { kind: 'bg.end', task: 'p4', status: 'other', by: 'note', summary: 'progress' }])
  check(one(late).st === 'failed', 'a late progress notice does not overwrite how the work ended')
  const busy = feed([{ kind: 'bg.start', id: 'a1', task: 'ag1', tool: 'Agent', btype: 'agent' }, { kind: 'tool.start', id: 'x1', tool: 'Read', agent: 'ag1', gap: M.BG_STALE_MS - 10 }])
  check(M.bgStatus(busy.bg.get('a1'), busy.lastAt + 1000) === 'running' && M.bgStatus(busy.bg.get('a1'), busy.lastAt + M.BG_STALE_MS + 1000) === 'unknown', 'an agent that is still calling tools is judged quiet from its last call, not from its start')
  const again = feed([{ kind: 'bg.start', id: 's1', task: 'same', tool: 'Bash', btype: 'shell' }, { kind: 'bg.end', task: 'same', status: 'completed', by: 'note' }, { kind: 'bg.start', id: 's2', task: 'same', tool: 'Bash', btype: 'shell' }])
  check(again.bg.size === 2 && again.bg.get('s1').status === 'completed' && again.bg.get('s2').endAt === null, 'a finished task id that starts again is a new run, the old one stays done')
  const lateStart = feed([{ kind: 'bg.end', task: 'o1', status: 'completed', by: 'note' }, { kind: 'bg.start', id: 'o1', task: 'o1', tool: 'Bash', btype: 'shell' }])
  check(lateStart.bg.get('o1') ? lateStart.bg.get('o1').at !== null : [...lateStart.bg.values()].every(b => b.at !== null), 'an end seen before its start gets the start time when the start comes')
  check(feed([{ kind: 'bg.end', task: 'nobody', status: 'other', by: 'turn' }]).bg.size === 0, 'a turn end for a task that was never opened is no entry')
  const withWb = feed([{ kind: 'wb', goal: 'g', conds: [], limits: [{ kind: 'five_hour', pct: 12, at: 9e12 }] }])
  check(M.rebuild([], withWb).wb !== null, 'a rebuild with no state line in the buffer keeps the last one')
  const crowd = M.rebuild(Array.from({ length: 49 }, (_, i) => ({ at: 9000 + i, kind: 'bg.start', id: `n${i}`, task: `n${i}`, tool: 'Bash', btype: 'shell' })), feed([{ kind: 'bg.start', id: 'old1', task: 'old1', tool: 'Bash', btype: 'shell' }, { kind: 'bg.end', task: 'old1', status: 'completed', by: 'note' }, { kind: 'bg.start', id: 'old2', task: 'old2', tool: 'Bash', btype: 'shell' }, { kind: 'bg.end', task: 'old2', status: 'completed', by: 'note' }]))
  check(crowd.bg.size === 50 && !crowd.bg.has('old1') && crowd.bg.has('old2'), 'with too many, the oldest finished entry goes even when it was carried over from the trace being replaced')
  check(page.includes('id="bgchip"') && page.includes('id="a-bg"') && /'a-bg': \[/.test(page), 'the page has the background chip and the list')
}

const tr1 = feedOf([
  { kind: 'tool.start', id: 'x0', tool: 'Read', policy: 'allow' }, { kind: 'tool.end', id: 'x0', outcome: 'ok', ms: 30 },
  { kind: 'prompt', text: 'one', origin: 'user' },
  { kind: 'tool.start', id: 'a', tool: 'Read', policy: 'allow' }, { kind: 'tool.end', id: 'a', outcome: 'ok', ms: 100 },
  { kind: 'tool.start', id: 'b', tool: 'Bash', policy: 'allow' }, { kind: 'tool.end', id: 'b', outcome: 'error', ms: 900 },
  { kind: 'tool.start', id: 'c', tool: 'Bash', policy: 'ask' }, { kind: 'guard.ask', id: 'c', reason: 'r', answer: 'allowed' }, { kind: 'tool.end', id: 'c', outcome: 'ok', ms: 5000 },
  { kind: 'tool.start', id: 'd', tool: 'Bash', policy: 'block' }, { kind: 'tool.end', id: 'd', outcome: 'blocked', ms: 0 },
  { kind: 'tool.start', id: 'e', tool: 'Agent', policy: 'allow' }, { kind: 'tool.end', id: 'e', outcome: 'ok', ms: 7000, agentRun: 'sa' },
  { kind: 'tool.start', id: 'f', tool: 'Workflow', policy: 'allow' }, { kind: 'tool.end', id: 'f', outcome: 'ok', ms: 40, workflowBg: true },
  { kind: 'tool.start', id: 'g', tool: 'Read', policy: 'ask' },
  { kind: 'turn.agent', agent: 'sa', model: 'claude-haiku-4-5', tokensIn: 50, tokensOut: 5 },
  { kind: 'turn', aborted: false, contextTokens: 50000, contextWindow: 200000, tokensIn: 1000, tokensOut: 100, model: 'claude-sonnet-5-5' },
  { kind: 'prompt', text: 'two', origin: 'plugin', loop: true },
  { kind: 'turn', aborted: true },
  { kind: 'loop.stop', done: 2 },
])
const k1 = M.kpis(tr1, 5000)
check(k1.p50 === 100 && k1.p95 === 900 && k1.latN === 3, 'latency leaves out asks, blocked, Agent, Workflow, running and zero-length calls (the pre-prompt Read is the third)')
const trWait = feedOf([{ kind: 'prompt', text: 'p' }, { kind: 'tool.start', id: 'w1', tool: 'Bash', policy: 'ask' }])
check(M.kpis(trWait, 5000).askPending === 1 && M.kpis(trWait, 5000).askAge !== null && k1.askPending === 0, 'an ask with no answer or end counts as waiting; one that was answered does not; one cut short by the next prompt is not waiting')
check(k1.blocked === 1 && k1.errors === 1 && k1.aborted === 1 && k1.fails === 3, 'blocks, errors and an aborted turn make the failure count')
check(k1.tokIn === 1050 && k1.tokOut === 105, 'tokens add up the lead turns and the subagents')
check(k1.ctx && k1.ctx.p === 25, 'context percent is computed from tokens and window when the turn gives no percent')
check(tr1.turns.length === 3 && tr1.turns[0].early && tr1.turns[1].spans.length === 7 && tr1.turns[2].loop === true && tr1.turns[2].origin === 'plugin', 'events before the first prompt form an early turn; a prompt starts a turn; a plugin prompt is its own turn')
check(tr1.turns[2].marks.some(m => m.kind === 'loop.stop'), 'a loop event after a turn is marked on that turn')
check(M.statusOf(tr1.spans.get('f')) === 'bg' && M.statusOf(trWait.spans.get('w1')) === 'running' && M.statusOf(tr1.spans.get('g')) === 'aborted' && M.statusOf(tr1.spans.get('d')) === 'blocked', 'span statuses: background start, running, cut short by the next prompt, blocked')
check(Object.keys(M.criticalPath([], 9)).length === 0 && M.pct([], 50) === null && M.pct([5], 95) === 5 && M.pct([1, 2, 3, 4], 50) === 2 && M.pct([1, 2, 3, 4], 95) === 4, 'percentiles use the nearest rank')
check(M.buckets([100, 190, 250, 9999], 300, 3, 100).join() === '1,1,1' && M.buckets([-5], 300, 3, 100).join() === '0,0,0', 'buckets count events into equal slices ending now and ignore the future and the too old')
const trWb = feedOf([
  { kind: 'prompt', text: 'p' },
  { kind: 'wb', goal: 'g', met: 1, total: 2, conds: [{ id: 'a', t: 'x', link: 'test', s: 'verified' }], profile: 'balanced' },
  { kind: 'evidence', id: 'e1', ekind: 'test', command: 'npm test', ok: true }, { kind: 'evidence', id: 'e2', ekind: 'lint', command: 'npm run lint', ok: false }, { kind: 'evidence', id: 'e3', ekind: 'x', command: 'c', ok: 'maybe' },
  { kind: 'guard.profile', profile: 'strict' }, { kind: 'wb', goal: 'g2', met: 2, total: 2, conds: [], profile: 'strict' },
])
check(trWb.wb?.goal === 'g2' && trWb.wb.met === 2 && trWb.evid.length === 3 && trWb.evid[0].ok === true && trWb.evid[1].ok === false && trWb.evid[2].ok === null && trWb.evid[0].kind === 'test', 'the latest state line is kept and each evidence line is a result with a known or unknown outcome')
const trTeam = feedOf([{ kind: 'wb', goal: 'g', roles: { lead: 5, explorer: 'x'.repeat(99), advisor: {} }, efforts: 'high', team: 'yes', codex: 1, codexReview: true, gates: { editLines: 6, editChars: -3, turnLines: 'x', repeat: 1e9 } }])
check(trTeam.wb.roles.lead === null && trTeam.wb.roles.explorer.length === 40 && trTeam.wb.roles.advisor === null && Object.values(trTeam.wb.efforts).every(v => v === null) && trTeam.wb.team === false && trTeam.wb.codex === false && trTeam.wb.codexReview === true && trTeam.wb.codexRescue === false && trTeam.wb.gates.editLines === 6 && trTeam.wb.gates.editChars === null && trTeam.wb.gates.turnLines === null && trTeam.wb.gates.repeat === 100000, 'the team fields of a state line are given a fixed shape: short texts or null, true only for true, positive numbers or null')
check(trWb.audit.some(a => a.kind === 'guard.profile') && !trWb.audit.some(a => a.kind === 'wb' || a.kind === 'evidence'), 'guard and team events go to the audit list; the state and evidence lines do not')
const trRate = feedOf([
  { kind: 'prompt', text: 'a', at: 0 }, { kind: 'tool.start', id: 'r1', tool: 'Read', policy: 'allow', at: 1000 }, { kind: 'tool.start', id: 'r2', tool: 'Read', policy: 'allow', at: 2000 }, { kind: 'turn', at: 60000 },
  { kind: 'prompt', text: 'b', at: 60000 }, { kind: 'tool.start', id: 'r3', tool: 'Read', policy: 'allow', at: 61000 }, { kind: 'tool.start', id: 'r4', tool: 'Read', policy: 'allow', at: 62000 }, { kind: 'tool.start', id: 'r5', tool: 'Read', policy: 'allow', at: 63000 }, { kind: 'turn', at: 120000 },
])
check(M.kpis(trRate, 120000).rateDelta === 50 && M.kpis(feedOf([{ kind: 'prompt', text: 'a' }]), 5000).rateDelta === null, 'the rate is compared with the previous turn, and a single turn has nothing to compare with')
const { gitOf, gitRefresh } = await import('./live-git.mjs')
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
await gitRefresh(repoRoot); await gitRefresh(join(tmpdir(), 'swb-no-such-dir-x'))
{ const fresh = join(tmpdir(), 'swb-git-dedupe'); const one = gitRefresh(fresh); check(gitRefresh(fresh) === one && gitOf(fresh) === null, 'two refreshes for one project share a single run, and the answer before the first one is null'); await one }
check(gitOf('relative/path') === null && gitOf(join(tmpdir(), 'swb-no-such-dir-x')) === null && (!existsSync(join(repoRoot, '.git')) || typeof gitOf(repoRoot)?.branch === 'string'), 'the branch comes only for an absolute path that is a git repository')
const tr2 = feedOf([
  { kind: 'prompt', text: 'p' },
  { kind: 'tool.start', id: 'A', tool: 'Agent', subagent: 'x:explorer' },
  { kind: 'tool.start', id: 's1', tool: 'Read', agent: 'sub1' },
])
check(tr2.spans.get('s1').parent === 'A' && tr2.spans.get('s1').est === true, 'with one Agent call open a subagent call is attached to it as a guess')
const tr3 = feedOf([
  { kind: 'prompt', text: 'p' },
  { kind: 'tool.start', id: 'A', tool: 'Agent' }, { kind: 'tool.start', id: 'B', tool: 'Agent' },
  { kind: 'tool.start', id: 's1', tool: 'Read', agent: 'sub1' },
])
check(tr3.spans.get('s1').parent === null, 'with two Agent calls open a subagent call stays unattached')
M.ingest(tr3, { at: 9000, kind: 'tool.end', id: 'B', outcome: 'ok', agentRun: 'sub1' })
check(tr3.spans.get('s1').parent === 'B' && tr3.spans.get('s1').est === false, 'the Agent call that returns agentRun settles which call its subagent belongs to')
check(M.spanDur({ ms: 50, end: 10, at: 0 }, 99) === 50 && M.spanDur({ ms: null, end: 30, at: 10 }, 99) === 20 && M.spanDur({ ms: null, end: null, at: 10 }, 99) === 89, 'a span lasts ms, else end minus start, else until now')
const big = M.newTrace(); const t0 = Date.now()
for (let i = 0; i < 2000; i++) { M.ingest(big, { at: i * 10, kind: 'tool.start', id: 'i' + i, tool: 'Read', policy: 'allow' }); M.ingest(big, { at: i * 10 + 5, kind: 'tool.end', id: 'i' + i, outcome: 'ok', ms: 5 }) }
M.kpis(big, 30000)
check(Date.now() - t0 < 2000, 'two thousand calls ingest and summarise in a couple of seconds at most')

const h1 = M.buildHash({ tab: 'timeline', sel: M.selKey('call', 'a/b c&d=e'), q: 'tool:Bash -policy:allow' })
const p1 = M.parseHash(h1)
check(p1.tab === 'timeline' && p1.sel === 'call:a/b c&d=e' && p1.q === 'tool:Bash -policy:allow', 'an address round-trips a tab, a selected call and a query, whatever characters the id holds')
check(M.parseHash('#tab=%E0%A4%A&sel=call:x').sel === 'call:x' && M.parseHash('#sel=<script>').sel === null && M.parseHash('#tab=../../x').tab === null && M.parseHash(undefined).tab === null, 'a damaged or hostile address is dropped piece by piece without an exception')
const trA = feedOf([
  { kind: 'prompt', text: 'p' },
  { kind: 'tool.start', id: 'A', tool: 'Agent' },
  { kind: 'tool.start', id: 's1', tool: 'Read', agent: 'sub1' }, { kind: 'tool.end', id: 's1', outcome: 'error', ms: 5 },
  { kind: 'tool.start', id: 's2', tool: 'Read', agent: 'sub1' }, { kind: 'tool.end', id: 's2', outcome: 'ok', ms: 5 },
  { kind: 'turn.agent', agent: 'sub1', model: 'claude-haiku-4-5', tokensIn: 7, tokensOut: 3 },
  { kind: 'tool.end', id: 'A', outcome: 'ok', ms: 100, agentRun: 'sub1' },
])
const stA = M.agentStats(trA, trA.spans.get('A'))
check(stA.calls === 2 && stA.fails === 1 && stA.tokIn === 7 && stA.tokOut === 3, 'a subagent run adds up its calls, its failures and its own tokens')
const trW = feedOf([{ kind: 'prompt', text: 'p' }, ...[1, 2, 3].flatMap(i => [{ kind: 'tool.start', id: 'r' + i, tool: 'Bash', summary: 'npm test' }, { kind: 'tool.end', id: 'r' + i, outcome: 'error', ms: 9 }])])
check(M.turnWarns(trW.turns[0]).map(w => w.kind).join() === 'repeat,errors', 'the same call three times in a row, and three failures, each raise a note on the turn')
check(M.turnWarns(feedOf([{ kind: 'prompt', text: 'p' }, { kind: 'tool.start', id: 'q1', tool: 'Bash', summary: 'a' }, { kind: 'tool.start', id: 'q2', tool: 'Bash', summary: 'b' }, { kind: 'tool.start', id: 'q3', tool: 'Bash', summary: 'a' }]).turns[0]).length === 0, 'different calls in a row raise no note')
check(page.includes('role="tree"') && page.includes("'treeitem'"), 'the timeline is a tree of tree items')

const q1 = M.parseQuery('tool:Bash -policy:allow "npm test" ms:>500 foo is:fail bogus:x')
check(q1.terms.length === 7 && q1.terms[0].field === 'tool' && q1.terms[1].neg && q1.terms[1].field === 'policy' && q1.terms[2].val === 'npm test' && q1.terms[3].cmp.op === '>' && q1.terms[3].cmp.n === 500 && q1.terms[5].field === 'is' && q1.terms[6].field === null && q1.terms[6].val === 'bogus:x', 'the query parser reads fields, exclusions, phrases, comparisons and keeps an unknown field as plain text')
check(M.parseQuery('ms:abc').terms[0].field === null && M.parseQuery('   ').terms.length === 0 && M.parseQuery('x'.repeat(1000)).text.length === 300, 'a bad comparison is plain text, a blank query is empty, a long one is cut')
const sp1 = trW.spans.get('r1'), sp9 = tr1.spans.get('c')
const m = (text, sp, now = 99999) => M.matchQuery(M.parseQuery(text), sp, now)
check(m('tool:bash', sp1) && !m('tool:read', sp1) && m('npm', sp1) && m('"npm test" is:fail', sp1) && !m('-npm', sp1) && m('outcome:error', sp1) && m('ms:>5', sp1) && !m('ms:>10', sp1), 'search matches tool, text, outcome, phrase and duration, ANDs the words and honours exclusion')
check(m('policy:ask', sp9) && m('is:ask -is:fail', sp9) && m('turn:1', sp9) && !m('turn:>1', sp9), 'search matches policy, the ask flag and the turn')
check(M.marksOf('Run npm test, npm run', M.parseQuery('npm -run tool:x')).join('|') === '4,7|14,17', 'highlights cover the plain words, merged, ignoring exclusions and fields')
const spn = (id, s, e) => ({ id, at: s, end: e })
const cp = M.criticalPath([spn('a', 0, 100), spn('b', 10, 50), spn('c', 100, 300), spn('d', 120, 200)], 999)
check(Object.keys(cp).sort().join() === 'a,c' && M.criticalPath([], 9) !== null, 'the critical path follows the latest finisher back through what ended before it started')
check(M.runsOf([{ tool: 'B', summary: 'x' }, { tool: 'B', summary: 'x' }, { tool: 'B', summary: 'x' }, { tool: 'R', summary: 'y' }]).map(r => (r.run ? 'run' + r.run.length : 'one')).join() === 'run3,one' && M.runsOf([{ tool: 'B', summary: 'x' }, { tool: 'B', summary: 'x' }]).every(r => r.one), 'three or more neighbours that are the same call fold into a run; two do not')
check(page.includes('id="mini"') && page.includes('id="tl-q"') && page.includes('type="search"'), 'the timeline has an overview strip and a search box')

const ds = id => M.decisionOf(tr1.spans.get(id))
check(ds('a') === 'allow' && ds('c') === 'ask' && ds('d') === 'block' && ds('g') === 'aborted' && M.decisionOf(trWait.spans.get('w1')) === 'asking', 'a call is allow, asked and answered yes, blocked, cut short, or still asking')
const trD = feedOf([
  { kind: 'prompt', text: 'p' },
  { kind: 'tool.start', id: 'p1', tool: 'Bash', policy: 'ask', risk: 'high', category: 'external' }, { kind: 'guard.ask', id: 'p1', reason: 'send', answer: 'declined' }, { kind: 'tool.end', id: 'p1', outcome: 'declined', ms: 10 },
  { kind: 'tool.start', id: 'p2', tool: 'Bash', policy: 'block', risk: 'high', category: 'destructive' }, { kind: 'guard.block', id: 'p2', reason: 'rm', input: 'rm -rf x' }, { kind: 'tool.end', id: 'p2', outcome: 'blocked', ms: 0 },
  { kind: 'tool.start', id: 'p3', tool: 'Bash', policy: 'block', risk: 'high', category: 'destructive' }, { kind: 'guard.block', id: 'p3', reason: 'rm', input: 'rm -rf y' }, { kind: 'tool.end', id: 'p3', outcome: 'blocked', ms: 0 },
  { kind: 'tool.start', id: 'p4', tool: 'Read', policy: 'allow', risk: 'low', category: 'read' }, { kind: 'tool.end', id: 'p4', outcome: 'ok', ms: 3 },
  { kind: 'tool.start', id: 'p5', tool: 'Bash', policy: 'ask', risk: 'high', category: 'external' },
  { kind: 'feed.recovered', missed: 4 }, { kind: 'team.final-check-required' },
])
check(M.decisionOf(trD.spans.get('p1')) === 'declined', 'an ask a person answered no is declined')
const trAsk = feedOf([
  { kind: 'tool.start', id: 'k1', tool: 'Bash', policy: 'ask' }, { kind: 'ask.open', id: 'a-1', callId: 'k1', until: 5000 },
  { kind: 'ask.open', callId: 'k2' }, { kind: 'ask.remote', id: 'a-1', refused: 'paused' }, { kind: 'ask.remote', id: 'nope', refused: 'x' },
])
check(trAsk.asks.size === 1 && trAsk.asks.get('a-1').callId === 'k1' && trAsk.asks.get('a-1').refused === 'paused', 'an open question is kept with its call and why it cannot be answered here; a line without an id or for an unknown one is ignored')
M.ingest(trAsk, { at: 9000, kind: 'ask.close', id: 'a-1', by: 'app', allow: true })
check(trAsk.asks.size === 0, 'a closed question is dropped')
M.ingest(trAsk, { at: 9100, kind: 'ask.open', id: 'a-2', callId: 'k1', until: 1 })
M.ingest(trAsk, { at: 9200, kind: 'tool.end', id: 'k1', outcome: 'declined' })
check(trAsk.asks.size === 0, 'a question ends with its call')
const gr = M.guardRows(trD, 9999)
check(M.groupRows(gr.filter(r => r.decision === 'block')).length === 1 && M.groupRows(gr.filter(r => r.decision === 'block'))[0].n === 2, 'blocks of the same tool and reason are one line counted twice')
check(M.sortRows(gr, 'risk', -1)[0].risk === 'high' && M.sortRows(gr, 'at', -1)[0].key === 'call:p5' && M.sortRows(gr, 'at', 1)[0].key === 'call:p1', 'rows sort by risk rank and by time in either direction')
const gs = M.guardStats(trD)
check(gs.destructive.block === 2 && gs.external.declined === 1 && gs.external.asking === 1 && gs.read.allow === 1, 'decisions are counted per category')
const at1 = M.attention(trD, 99999)
check(at1[0].type === 'ask' && at1[0].sp.id === 'p5' && at1.slice(1).map(a => a.kind).join() === 'team.final-check-required,feed.recovered', 'attention lists waiting asks first, then notes newest first')
const kstat = M.kindStats(feedOf([
  { kind: 'prompt', text: 'p' },
  { kind: 'tool.start', id: 'k1', tool: 'Agent', subagent: 'smartworkbench:explorer' }, { kind: 'tool.end', id: 'k1', outcome: 'ok', ms: 100 },
  { kind: 'tool.start', id: 'k2', tool: 'Agent', subagent: 'smartworkbench:explorer' }, { kind: 'tool.end', id: 'k2', outcome: 'ok', ms: 300 },
  { kind: 'tool.start', id: 'k3', tool: 'Agent', subagent: 'smartworkbench:advisor' },
]), 9999)
check(kstat.length === 2 && kstat.find(e => e.kind === 'explorer').runs === 2 && kstat.find(e => e.kind === 'explorer').avg === 200 && kstat.find(e => e.kind === 'advisor').avg === null, 'agents are summed by kind with the average of the runs that ended')
check(!/addLog|addFlag|id="log"|id="flags"/.test(page), 'the old log and flag lists are gone')

check(page.includes('<dialog id="help"') && page.includes('id="keys-off"') && page.includes('id="helpb"'), 'a keyboard help dialog with a switch for single-key shortcuts exists')
check((page.match(/aria-live="assertive"/g) ?? []).length === 1 && page.includes('id="live-polite"') && page.includes('id="live-assertive"'), 'one assertive live region, kept for asks and blocks, beside the polite summary')
check(page.includes("aria-busy") && page.includes('prefers-reduced-motion'), 'the timeline is marked busy while rebuilding and motion respects the system setting')
check(page.includes("e.key === '?'") && page.includes("keysOff"), 'shortcuts are bound to keys and can be switched off')

const trBg = feedOf([
  { kind: 'prompt', text: 'p' },
  { kind: 'tool.start', id: 'A', tool: 'Agent' }, { kind: 'tool.end', id: 'A', outcome: 'ok', ms: 5, agentRun: 'bg1' },
  { kind: 'tool.start', id: 'B', tool: 'Agent' },
  { kind: 'tool.start', id: 'late', tool: 'Read', agent: 'bg1' },
])
check(trBg.spans.get('late').parent === 'A' && trBg.spans.get('late').est === false, 'a subagent call that arrives after its Agent call ended is attached to it, not guessed onto another open Agent call')
const same = Array.from({ length: 40 }, (_, i) => ({ id: 'z' + i, at: 100, end: 100 }))
const t1 = Date.now()
check(Object.keys(M.criticalPath(same, 100)).length >= 1 && Date.now() - t1 < 1000, 'calls that start and end at the same moment do not make the critical path loop')
const trG = feedOf([{ kind: 'prompt', text: 'a' }, { kind: 'turn', aborted: false }, { kind: 'turn', aborted: false, tokensIn: 5, model: 'claude-x' }, { kind: 'prompt', text: 'b' }])
check(trG.turns.length === 2 && trG.activeMs > 0, 'a second turn line after a turn closed adds no empty turn')
const trF = feedOf([{ kind: 'prompt', text: 'p' }, { kind: 'tool.start', id: 'f1', tool: 'Bash' }, { kind: 'tool.end', id: 'f1', outcome: 'error', ms: 1 }, { kind: 'turn', aborted: true }])
check(trF.failTotal === 2, 'failures are counted for the screen reader summary whatever the buffer holds')
const rb = M.rebuild([{ at: 1, kind: 'prompt', text: 'x' }, { at: 2, kind: 'tool.start', id: 'r', tool: 'Read' }, null, { at: 3, kind: 'tool.end', id: 'r', outcome: 'ok', ms: 1 }])
check(rb.turns.length === 1 && rb.spans.size === 1 && rb.events === 3, 'a rebuilt trace comes from the events given and survives a bad entry')
check(M.statusOf({ end: 1, outcome: 'constructor', workflowBg: false }) === 'ok' && M.statusOf({ end: 1, outcome: '__proto__', workflowBg: false }) === 'ok', 'an outcome named like an object property is just text')

const trR = feedOf([
  { kind: 'prompt', text: 'task' }, { kind: 'tool.start', id: 'a1', tool: 'Read' }, { kind: 'tool.end', id: 'a1', outcome: 'ok', ms: 1 }, { kind: 'turn', aborted: false },
  { kind: 'tool.start', id: 'a2', tool: 'Agent', subagent: 'smartworkbench:advisor' }, { kind: 'tool.end', id: 'a2', outcome: 'ok', ms: 1, agentRun: 'x1' },
  { kind: 'tool.start', id: 'a3', tool: 'Grep', agent: 'x1' }, { kind: 'turn', aborted: false },
])
check(trR.turns.length === 2 && trR.turns[1].resumed === true && trR.turns[1].spans.map(s => s.id).join() === 'a2,a3' && trR.turns[0].spans.length === 1, 'calls after a turn ended with no prompt start a resumed turn instead of piling into the old one')
check(page.includes('id="errs"') && page.includes('function safe(') && !/catch \(e\) \{\}\s*\n\s*try \{ flow/.test(page), 'a failure while reading or drawing is shown in the status bar, not swallowed')


// ---- the import graph (tools/live-graph.mjs)
const G = await import('./live-graph.mjs')
{
  const specs = text => G.parseSpecs(text).map(([spec, kind]) => `${kind}:${spec}`).join(' ')
  check(specs("import a from './a'; import { b } from \"./b\"; import './side'; export * from './c'; export { d } from './d'; const e = require('./e'); const f = await import('./f')") === 'i:./a i:./b i:./side r:./c r:./d i:./e d:./f', 'import, side-effect import, export-from, require and dynamic import are found, each with its kind')
  check(specs("import type { T } from './t'\nimport x, * as y from './xy'") === 'i:./t i:./xy', 'type imports and namespace imports are found')
  check(specs("// import a from './no'\n/* import b from './no2' */\nconst s = \"import c from './no3'\"\nconst t = `from './no4' ${'./no5'}`\nconst r = /import x from '.\\/no6'/.test(s)\nconst d = 4 / 2; import ok from './yes'") === 'i:./yes', 'a specifier inside a comment, a string, a template or a regular expression is not taken')
  check(specs("require(name); require(`./t`); import(x); obj.from('./no'); const from = 1; fn(require)('./no')") === '', 'a require or import that is not a plain string literal, or a property named from, is ignored')
  const set = new Set(['src/a.ts', 'src/b.tsx', 'src/dir/index.ts', 'src/c.js', 'lib/x.ts', 'index.ts'])
  const r = (from, spec, al) => G.resolveSpec(from, spec, set, al)
  check(r('src/a.ts', './b') === 'src/b.tsx' && r('src/a.ts', './dir') === 'src/dir/index.ts' && r('src/a.ts', './b.js') === 'src/b.tsx' && r('src/a.ts', './c.js') === 'src/c.js' && r('src/a.ts', '../lib/x') === 'lib/x.ts', 'a relative specifier resolves with an extension, a .js that names a .ts, or an index file')
  check(r('src/a.ts', '../../outside') === null && r('src/a.ts', '../../../etc/passwd') === null && r('src/a.ts', 'react') === null && r('src/a.ts', './missing') === null, 'a specifier that leaves the project, names a package or names nothing resolves to nothing')
  check(r('src/a.ts', '@app/x', { baseUrl: '', paths: [{ prefix: '@app/', suffix: '', targets: ['lib/*'] }] }) === 'lib/x.ts' && r('src/a.ts', 'lib/x', { baseUrl: '', paths: [] }) === 'lib/x.ts' && r('src/a.ts', 'lib/x', { baseUrl: null, paths: [] }) === null, 'tsconfig paths and baseUrl name files inside the project, and without them a bare name is a package')
  {
    const decl = new Set(['types/index.d.ts', 'src/a.ts', 'src/utils/index.ts', 'index.ts', 'src/own/x.ts', 'config.ts'])
    const d = (from, spec, al) => G.resolveSpec(from, spec, decl, al)
    check(d('src/a.ts', '../types') === 'types/index.d.ts' && G.resolveSpec('src/a.ts', '../types.js', new Set(['types.d.ts'])) === 'types.d.ts', 'a declaration file (.d.ts) is what `../types` and `../types.js` name')
    check(d('src/a.ts', 'utils-merge', { baseUrl: null, pathsBase: '', paths: [{ wild: false, prefix: 'utils', suffix: '', targets: ['src/utils'] }] }) === null && d('src/a.ts', 'utils', { baseUrl: null, pathsBase: '', paths: [{ wild: false, prefix: 'utils', suffix: '', targets: ['src/utils'] }] }) === 'src/utils/index.ts', 'a tsconfig path without a star matches that specifier exactly, not any that starts with it')
    check(d('src/a.ts', 'config', { baseUrl: null, pathsBase: '', paths: [{ wild: true, prefix: '@/', suffix: '', targets: ['src/*'] }] }) === null && d('src/a.ts', '@/own/x', { baseUrl: null, pathsBase: '', paths: [{ wild: true, prefix: '@/', suffix: '', targets: ['src/*'] }] }) === 'src/own/x.ts', 'paths without a baseUrl do not make a bare name a file of the project')
    check(G.resolveSpec('a.ts', '.', new Set(['a.ts', 'index.ts'])) === 'index.ts', 'a dot specifier at the project root is its index file')
  }
}
{
  const proj = mkdtempSync(join(tmpdir(), 'swb-graph-'))
  const outside = mkdtempSync(join(tmpdir(), 'swb-graph-out-'))
  const put = (path, text) => { mkdirSync(dirname(join(proj, path)), { recursive: true }); writeFileSync(join(proj, path), text) }
  writeFileSync(join(outside, 'marker.ts'), "export const OUTSIDE_MARKER = 1\n")
  put('src/a.ts', "import { b } from './b.js'\nimport x from 'react'\nexport const a = b\n")
  put('src/b.ts', "export const b = 1\n")
  put('src/b.test.ts', "import { b } from './b'\n")
  put('src/a.test.ts', "// no import: paired by name\n")
  put('tests/c.test.ts', "export {}\n")
  put('src/c.ts', "export {}\n")
  put('.env', 'TOKEN=ghp_SECRETSECRETSECRETSECRETSECRETSECRET12\n')
  put('keys/server.pem', 'x')
  put('node_modules/dep/index.js', "module.exports = 1\n")
  put('dist/out.js', 'x')
  put('src/big.ts', `export const big = '${'x'.repeat(300 * 1024)}'\n`)
  put('tsconfig.json', '{ // comment\n "compilerOptions": { "baseUrl": ".", "paths": { "@s/*": ["src/*"], }, }, }\n')
  put('src/viaalias.ts', "import { b } from '@s/b'\n")
  try { symlinkSync(proj, join(proj, 'src', 'loop')); symlinkSync(join(outside, 'marker.ts'), join(proj, 'src', 'link.ts')) } catch {}
  const { graph, cache } = await G.buildGraph(proj)
  const names = graph.nodes.map(n => n.p)
  const id = p => names.indexOf(p)
  const has = (a, b, kind) => graph.edges.some(e => e[0] === id(a) && e[1] === id(b) && (kind === undefined || e[2] === kind))
  check(graph.v === 1 && names.includes('src/a.ts') && has('src/a.ts', 'src/b.ts', 'i') && has('src/viaalias.ts', 'src/b.ts', 'i'), 'the graph holds the files and their imports, through a .js name and a tsconfig alias (with comments and trailing commas in the tsconfig)')
  check(graph.nodes[id('src/a.ts')].ext === 1, 'an outside package is counted, not named')
  check(has('src/b.test.ts', 'src/b.ts', 'i') && !has('src/b.test.ts', 'src/b.ts', 't') && has('src/a.test.ts', 'src/a.ts', 't') && has('tests/c.test.ts', 'src/c.ts', 't'), 'a test is tied to the file it is named after, in its folder or (when unique) in another one, unless it already imports it')
  const text = JSON.stringify(graph)
  check(!names.some(n => /\.env|\.pem|node_modules|^dist\//.test(n)) && !text.includes('SECRETSECRET') && graph.skipped.secret >= 2 && graph.skipped.generated >= 2, 'secret and generated files are left out, counted and never named')
  check(!names.includes('src/link.ts') && !names.some(n => n.startsWith('src/loop')) && !text.includes('OUTSIDE_MARKER') && graph.skipped.link >= 1, 'links, to a folder (a loop) or to a file outside the project, are not followed')
  check(graph.nodes[id('src/big.ts')].big === 1 && cache.get('src/big.ts').specs.length === 0 && graph.skipped.big === 1, 'a file over the size limit is a node without being read')
  // The CLI the mod's import_graph tool runs: the same engine, a cache handed back in, a broken or hostile cache read as none.
  {
    const runCli = input => { const r = spawnSync(process.execPath, [join(import.meta.dirname, 'graph-build.mjs'), proj], { input, encoding: 'utf8' }); return { code: r.status, out: r.stdout ? JSON.parse(r.stdout) : null } }
    const one = runCli('')
    check(one.code === 0 && one.out.graph.nodes.length === graph.nodes.length && !JSON.stringify(one.out).includes('SECRETSECRET') && !one.out.graph.nodes.some(n => /\.env|\.pem/.test(n.p)), 'the graph CLI builds the same graph and reads no secret')
    const two = runCli(JSON.stringify(one.out.cache))
    check(two.code === 0 && JSON.stringify(two.out.graph.edges) === JSON.stringify(one.out.graph.edges), 'the graph CLI given its own cache answers the same')
    const bad = runCli('{')
    const hostile = runCli(JSON.stringify({ v: 1, cache: [['src/a.ts', { size: 1, mtimeMs: 1, specs: [['x'.repeat(500), 'i']] }], ['src/b.ts', { size: 'x' }], 'junk', ['src/c.ts', { size: 1, mtimeMs: 1, specs: [['../../etc/passwd', 'q']] }]] }))
    check(bad.code === 0 && hostile.code === 0 && JSON.stringify(hostile.out.graph.edges) === JSON.stringify(one.out.graph.edges), 'a broken or hostile cache is dropped and the files are read again')
    check(spawnSync(process.execPath, [join(import.meta.dirname, 'graph-build.mjs')], { encoding: 'utf8' }).status === 2, 'the graph CLI without a root exits with usage')
  }
  const again = await G.buildGraph(proj, cache)
  check(again.cache.get('src/a.ts') === cache.get('src/a.ts') && JSON.stringify(again.graph.edges) === JSON.stringify(graph.edges) && again.graph.skipped.big === 1, 'a second build reuses what it read before and gives the same edges')
  for (let k = 0; k < 6; k++) put(`many/f${k}.ts`, `import './f${(k + 1) % 6}'\n`)
  put('.ssh/id.js', 'export const k = 1\n')
  put('src/secret.pem.js', 'export const s = 1\n')
  const ssh = await G.buildGraph(proj)
  check(!ssh.graph.nodes.some(n => n.p.startsWith('.ssh/')) && ssh.graph.skipped.secret >= 3, 'a secret path whose name ends in a code extension is left out too')
  // A file the build ran out of time for is read on the next build, not remembered as empty.
  put('late/x.ts', "import './y'\n"); put('late/y.ts', 'export {}\n')
  // The clock runs out only after the walk and three reads, so the rest of the files meet the budget in the read loop.
  let counted = 0
  const full = await G.buildGraph(proj, new Map(), () => (counted++, 0))
  const readsNeeded = full.graph.nodes.filter(n => !n.big).length
  let calls = 0
  const slow = () => (calls++ < counted - readsNeeded + 3 ? 0 : 5000)
  const cut = await G.buildGraph(proj, new Map(), slow)
  check(cut.graph.truncated && cut.graph.truncated.time === true && [...cut.cache.values()].some(e => e.stale), 'the files the budget ran out for are marked, not remembered as empty')
  const next = await G.buildGraph(proj, cut.cache)
  const edgeOf = g => g.edges.some(e => g.nodes[e[0]].p === 'src/viaalias.ts' && g.nodes[e[1]].p === 'src/b.ts')
  check(!edgeOf(cut.graph) && edgeOf(next.graph), 'a file skipped for lack of time has no links in the cut build and is read again by the next one')
  const small = await G.buildGraph(proj, new Map(), (() => { let t = 0; return () => (t += 800) })())
  check(small.graph.truncated && small.graph.truncated.time === true, 'a build over the time budget says it was cut short')
  let builds = 0, fail = true
  const svc = G.graphService(async () => { builds++; await sleep(30); if (fail) throw new Error('x'); return { graph: { v: 1, nodes: [], edges: [] }, cache: new Map() } })
  const both = await Promise.allSettled([svc('/p', 0), svc('/p', 0)])
  check(builds === 1 && both.every(r => r.status === 'rejected'), 'two requests for one project share a single build, and a failed build is an error for both')
  fail = false
  const [g1, g2] = await Promise.all([svc('/p', 0), svc('/p', 0)])
  const g3 = await svc('/p', 60000)
  check(builds === 2 && g1 === g2 && g3 === g1, 'the next request builds again after a failure, and a fresh answer is reused within its age')
  check(['.env', 'a/.env.local', 'x/server.pem', 'id_rsa', 'a/credentials.json'].every(p => G.kindOfPath(p) === 'secret') && G.kindOfPath('.env.example') !== 'secret' && G.kindOfPath('dist/x.js') === 'generated' && G.kindOfPath('src/a.test.ts') === 'test', 'the path rules agree with the secret and generated rules')
  const rules = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'hooks', 'files.ts'), 'utf8')
  check(rules.includes(G.SECRET.source) && rules.includes(G.GENERATED.source), 'the secret and generated rules are the same text as in hooks/files.ts')
}


// ---- more languages: one mixed project through the engine, the cache of version 2, the shares of the file limit
{
  const proj = mkdtempSync(join(tmpdir(), 'swb-graph-langs-'))
  const put = (rel, text) => {
    mkdirSync(dirname(join(proj, rel)), { recursive: true })
    writeFileSync(join(proj, rel), text)
  }
  put('py/pkg/__init__.py', 'from .core import run\n')
  put('py/pkg/core.py', '"""import hidden"""\nimport os\nfrom . import util\nfrom pkg.util import helper\n')
  put('py/pkg/util.py', 'def helper(): pass\n')
  put('py/test_core.py', 'import pkg.core\n')
  put('java/src/main/java/com/x/App.java', 'package com.x;\nimport com.x.util.Tool;\nimport java.util.List;\npublic class App { Helper h; }\n')
  put('java/src/main/java/com/x/util/Tool.java', 'package com.x.util; public class Tool {}\n')
  put('java/src/main/java/com/x/Helper.java', 'package com.x; class Helper {}\n')
  put('java/src/test/java/com/x/AppTest.java', 'package com.x; class AppTest { }\n')
  put('go/go.mod', 'module example.com/m\n')
  put('go/main.go', 'package main\nimport (\n  "fmt"\n  "example.com/m/sub"\n)\n')
  put('go/sub/s.go', 'package sub\n')
  put('rs/Cargo.toml', '[package]\nname = "app"\n')
  put('rs/src/main.rs', 'mod util;\nuse crate::util::f;\n')
  put('rs/src/util.rs', 'pub fn f() {}\n')
  put('cs/Q.cs', 'using A.B;\nnamespace Z { class Q { Repo r; } }\n')
  put('cs/R.cs', 'namespace A.B { class Repo { } }\n')
  put('dart/pubspec.yaml', 'name: app\n')
  put('dart/lib/a.dart', "import 'package:app/b.dart';\n")
  put('dart/lib/b.dart', 'class B {}\n')
  put('c/main.c', '#include "util.h"\n#include <stdio.h>\n')
  put('c/util.h', 'int f();\n')
  put('web/src/a.ts', "import {a} from './b'\n")
  put('web/src/b.ts', 'export const a = 1\n')
  put('web/src/x.swift', 'x\n')
  put('py/.venv/lib/site.py', 'import pkg.core\n')
  put('py/__pycache__/core.py', 'import pkg.core\n')
  const { graph, cache } = await G.buildGraph(proj)
  const nameOf = i => graph.nodes[i].p
  const has = (a, b, kind) => graph.edges.some(e => nameOf(e[0]) === a && nameOf(e[1]) === b && (kind === undefined || e[2] === kind))
  check(has('py/pkg/core.py', 'py/pkg/util.py', 'i') && has('py/pkg/__init__.py', 'py/pkg/core.py', 'r') && has('py/test_core.py', 'py/pkg/core.py'), 'Python: relative and absolute imports, a re-export in __init__.py, a test that imports its module')
  check(has('java/src/main/java/com/x/App.java', 'java/src/main/java/com/x/util/Tool.java') && has('java/src/main/java/com/x/App.java', 'java/src/main/java/com/x/Helper.java'), 'Java: an import, and a class of the same package that no import names')
  check(has('java/src/test/java/com/x/AppTest.java', 'java/src/main/java/com/x/App.java', 't'), 'Java: a test belongs to the class it is named after, in the same package')
  check(has('go/main.go', 'go/sub/s.go') && has('rs/src/main.rs', 'rs/src/util.rs') && has('cs/Q.cs', 'cs/R.cs') && has('dart/lib/a.dart', 'dart/lib/b.dart') && has('c/main.c', 'c/util.h') && has('web/src/a.ts', 'web/src/b.ts'), 'Go, Rust, C#, Dart, C and TypeScript each draw their edge')
  const family = i => G.langOf(nameOf(i).split('/').pop())?.family
  check(graph.edges.length > 8 && graph.edges.every(e => family(e[0]) === family(e[1])), 'no edge joins files of two language families')
  check(!graph.nodes.some(n => /\.venv|__pycache__/.test(n.p)), 'a virtual environment and a bytecode folder are not walked')
  check(graph.noParser?.['.swift'] === 1 && graph.langs.py.files === 4 && graph.langs.java.files === 4, 'the answer says how many files of each language it read and which ones no parser reads')
  check(graph.approx?.c !== undefined && graph.approx?.cs !== undefined && graph.approx?.py === undefined, 'a language whose edges are a guess says so, and the others do not')
  const text = JSON.stringify({ v: G.CACHE_VERSION, cache: [...cache] })
  check(G.cacheFromJson(text).size === cache.size, 'the cache of version 2 is taken back whole')
  check(G.cacheFromJson(JSON.stringify({ v: 1, cache: [...cache] })).size === 0, 'a cache of version 1 is dropped')
  check(G.cacheFromJson(text.replace('"lang":"py"', '"lang":"go"')).size < cache.size, 'an entry whose language is not the one of its file is dropped')
  check(G.cacheFromJson(text.replace('"i"]', '"x"]')).size < cache.size, 'an entry with a kind of specifier nobody knows is dropped')
  const again = await G.buildGraph(proj, cache)
  check(again.graph.edges.length === graph.edges.length && [...again.cache.values()].every(e => e.stale === false), 'a second build from the cache gives the same edges')

  // The shares of the file limit: a language that sorts late is not starved by one that sorts first.
  const crowd = mkdtempSync(join(tmpdir(), 'swb-graph-share-'))
  const putCrowd = (rel, text) => {
    mkdirSync(dirname(join(crowd, rel)), { recursive: true })
    writeFileSync(join(crowd, rel), text)
  }
  for (let i = 0; i < 30; i++) putCrowd(`a-web/f${String(i).padStart(2, '0')}.ts`, 'export const x = 1\n')
  for (let i = 0; i < 3; i++) putCrowd(`z-go/g${i}.go`, 'package z\n')
  const small = await G.buildGraph(crowd, new Map(), Date.now, { ...G.LIMITS, files: 10 })
  check(small.graph.langs.go.files === 3 && small.graph.langs.js.files === 7 && small.graph.langs.js.cut === 23 && small.graph.truncated.files === true, 'with more files than the limit the small language keeps all it has and the big one takes the rest')

  // A file with more imports than the limit is cut and marked, and what it uses is kept: its same-package edge stays.
  const cutProj = mkdtempSync(join(tmpdir(), 'swb-graph-cut-'))
  mkdirSync(join(cutProj, 'k'), { recursive: true })
  writeFileSync(join(cutProj, 'k', 'A.kt'), `package p\n${Array.from({ length: 2100 }, (_, i) => `import z.Q${i}`).join('\n')}\nclass A { val h = Helper() }\n`)
  writeFileSync(join(cutProj, 'k', 'Helper.kt'), 'package p\nclass Helper\n')
  const cutBuild = await G.buildGraph(cutProj)
  const cutName = i => cutBuild.graph.nodes[i].p
  check(cutBuild.graph.truncated?.specs === true && cutBuild.graph.edges.some(e => cutName(e[0]) === 'k/A.kt' && cutName(e[1]) === 'k/Helper.kt'), 'a file cut at the specifier limit is marked and keeps its same-package edge')
  const cutAgain = await G.buildGraph(cutProj, cutBuild.cache)
  check(cutAgain.graph.truncated?.specs === true, 'the mark of a cut file survives the cache')
  rmSync(cutProj, { recursive: true, force: true })

  // hooks/graph.ts accepts the same extensions as the engine's languages.
  const tool = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'hooks', 'graph.ts'), 'utf8')
  const toolExt = /const CODE_EXT = \/(.*)\/i\n/.exec(tool)
  const names = ['a.ts', 'a.tsx', 'a.mjs', 'a.py', 'a.pyi', 'A.java', 'a.kt', 'a.go', 'a.rs', 'a.cs', 'a.dart', 'a.c', 'a.cc', 'a.cpp', 'a.cxx', 'a.c++', 'a.h', 'a.hh', 'a.hpp', 'a.hxx', 'a.h++', 'a.inl', 'a.ipp', 'a.tpp', 'a.kts', 'a.txt', 'a.swift']
  const toolRe = toolExt ? new RegExp(toolExt[1], 'i') : null
  check(toolRe !== null && names.every(name => (G.langOf(name) !== undefined) === toolRe.test(name)), 'the tool and the engine accept the same file extensions')
  rmSync(proj, { recursive: true, force: true })
  rmSync(crowd, { recursive: true, force: true })
}

// ---- the page's side of the graph: the answer is re-shaped, and the neighbours of a file come out as drawn
{
  const graphCode = page.slice(page.indexOf('// graph:begin'), page.indexOf('// graph:end'))
  const P = new Function(`${modelCode}\n${graphCode}\nreturn { graphData, graphIndex, graphNeighbors, graphMatches, graphTokens, graphResolve, graphTouches, graphRelation, graphTrail, graphImpact }`)()
  check(P.graphData({ v: 2, nodes: [], edges: [] }) === null && P.graphData(null) === null && P.graphData({ v: 1, nodes: 'x', edges: [] }) === null, 'a graph that is not version 1 or not well formed is refused')
  const raw = { v: 1, builtAt: 5, truncated: { time: true, evil: true }, nodes: [{ p: 'a.ts', c: 'source', l: 'ts', s: 10 }, { p: 'b.ts', c: 'weird', l: 'x', s: 'NaN' }, { p: 'a.test.ts', c: 'test', l: 'ts', s: 1 }, { p: 'c.ts', c: 'source', l: 'ts', s: 1 }, null], edges: [[0, 1, 'i'], [2, 0, 't'], [2, 1, 'i'], [1, 3, 'r'], [0, 99, 'i'], [-1, 0, 'i'], [0, 1, 'x'], 'no', [1.5, 0, 'i']] }
  const d = P.graphData(raw)
  check(d.nodes.length === 5 && d.nodes[1].c === 'source' && d.nodes[1].l === 'js' && d.nodes[1].s === 0 && d.nodes[4].p === '' && d.edges.length === 4 && d.truncated.join() === 'time', 'every node and edge is given a fixed shape, and an edge outside the nodes is dropped')
  const ix = P.graphIndex(d)
  const nbA = P.graphNeighbors(d, ix, 0, 1)
  check(nbA.imports.map(x => x.i).join() === '1' && nbA.by.length === 0 && nbA.tests.map(x => x.i).join() === '2', 'a file lists what it imports, what imports it, and the tests that name or import it')
  const nbB = P.graphNeighbors(d, ix, 1, 1)
  check(nbB.by.map(x => x.i).join() === '0' && nbB.tests.map(x => x.i).join() === '2' && nbB.imports.map(x => x.i).join() === '3', 'a test is a test, not an importer')
  const nbA2 = P.graphNeighbors(d, ix, 0, 2)
  check(nbA2.imports.map(x => x.i + ':' + x.step + ':' + x.via).join() === '1:1:-1,3:2:1', 'depth 2 adds what the neighbours import, with the file each came through')
  const bd = { nodes: ['lib.ts', 'index.ts', 'a.test.ts'].map((p, i) => ({ p, c: i === 2 ? 'test' : 'source', l: 'ts', s: 1, big: false, ext: 0 })), edges: [[1, 0, 'r'], [2, 1, 'i']], sig: 'x', builtAt: 0, truncated: [], unresolved: 0 }
  const nbBarrel = P.graphNeighbors(bd, P.graphIndex(bd), 0, 1)
  check(nbBarrel.tests.length === 1 && nbBarrel.tests[0].i === 2 && nbBarrel.tests[0].via === 1 && nbBarrel.tests[0].step === 2, 'a test that imports a barrel re-exporting the file is a test of it, through the barrel')
  check(P.graphMatches(d, ix, 'B.T', '').join() === '1' && P.graphMatches(d, ix, '', 'test').join() === '2' && P.graphMatches(d, ix, 'zzz', '').length === 0, 'the search is by path part without case, and the category narrows it')
  check(page.includes('id="p-graph"') && /\bTABS = \[[^\]]*'graph'\]/.test(page) && page.includes("'flow', 'graph'") && !page.slice(page.indexOf('// ---- graph tab'), page.indexOf('// ---- tabs: roving')).includes('innerHTML'), 'the graph tab is in the tab list and the key list, and its code draws no markup from text')
  // ---- what the session touched, and how it moved between files
  const mkG = (paths, edges) => { const g = P.graphData({ v: 1, nodes: paths.map(p => ({ p, c: /test/.test(p) ? 'test' : 'source', l: 'ts', s: 1 })), edges }); return [g, P.graphIndex(g)] }
  const sp = (id, tool, summary, at, extra = {}) => ({ id, tool, summary, at, end: at + 1, outcome: 'ok', agent: null, parent: null, turn: 1, ...extra })
  {
    const [g, gx] = mkG(['src/a.ts', 'src/b.ts', 'src/c.ts'], [])
    const T = P.graphTouches(g, gx, [sp('1', 'Read', '/p/src/a.ts', 1), sp('2', 'Edit', '/p/src/b.ts', 2), sp('3', 'Bash', 'cat src/c.ts', 3)])
    check(T.order.join() === '2,1,0' && T.files[0].reads === 1 && T.files[1].edits === 1 && T.files[2].shells === 1 && T.by[1].edit === true && T.by[0].edit === false, 'a Read, an Edit and a Bash command naming a node each count as a touch of that file, newest first')
    const none = P.graphTouches(g, gx, [sp('1', 'Grep', 'src/a.ts', 1), sp('2', 'Glob', '/p/src/b.ts', 2), sp('3', 'Agent', '/p/src/c.ts', 3)])
    check(none.order.length === 0 && none.steps.length === 0, 'a Grep or Glob call is not a touch of any file')
    const bad = P.graphTouches(g, gx, [sp('1', 'Edit', '/p/src/a.ts', 1, { outcome: 'error' }), sp('2', 'Edit', '/p/src/b.ts', 2, { end: null, outcome: null }), sp('3', 'Edit', '/p/src/c.ts', 3, { outcome: 'blocked' })])
    check(bad.files[0].fails === 1 && bad.files[0].edits === 0 && bad.files[0].lastEdit === 0 && bad.files[2].fails === 1 && bad.files[1].edits === 1 && bad.files[1].lastEdit === 0 && P.graphImpact(g, gx, bad, 1) === null, 'a failed or blocked edit counts as a failure, not an edit, and a running call has no outcome yet')
    const cutLong = 'echo ' + 'z '.repeat(54) + 'src/a.ts'
    const whole = 'echo ' + 'z '.repeat(40) + 'src/a.ts'
    check(cutLong.length >= 120 && whole.length < 120 && P.graphTouches(g, gx, [sp('1', 'Bash', cutLong, 1)]).order.length === 0 && P.graphTouches(g, gx, [sp('1', 'Bash', whole, 1)]).order.join() === '0', 'the last word of a summary cut at 120 characters is not matched to a file')
    const warm = new Map()
    const first = P.graphTouches(g, gx, [sp('1', 'Read', '/p/src/a.ts', 1)], warm)
    const again = P.graphTouches(g, gx, [sp('1', 'Read', '/p/src/b.ts', 1)], warm)
    check(first.order.join() === '0' && again.order.join() === '1', 'a call whose words changed under the same id is resolved again, not read from the cache')
  }
  {
    const [g, gx] = mkG(['index.ts', 'src/index.ts', 'lib/index.ts'], [])
    const T = P.graphTouches(g, gx, [sp('1', 'Read', '/p/src/index.ts', 1), sp('2', 'Read', '/p/index.ts', 2), sp('3', 'Bash', 'cat lib/index.ts', 3), sp('4', 'Bash', 'cat index.ts', 4)])
    check(T.files[1].reads === 1 && T.files[0].reads === 1 && T.files[0].shells === 1 && T.files[2].shells === 1 && T.files[2].reads === 0, 'the longest path ending wins: src/index.ts and lib/index.ts are told apart, and a bare index.ts is only the root one')
  }
  {
    const [g, gx] = mkG(['src/a.ts', 'src/b.ts'], [])
    const T = P.graphTouches(g, gx, [sp('1', 'Read', '/p/src/a.ts', 1), sp('2', 'Read', '/p/src/a.ts', 2), sp('3', 'Read', '/p/src/b.ts', 3), sp('4', 'Read', '/q/src/a.ts', 4), sp('5', 'Read', '/p/README.md', 5), sp('6', 'Bash', 'cat README.md src/zzz.ts src/a.ts', 6)])
    check(T.root === '/p/' && T.files[0].reads === 2 && T.files[0].shells === 1 && T.steps.every(s => s.path !== '/q/src/a.ts') && T.outside.some(o => o.path === '/q/src/a.ts' && o.reads === 1), 'an absolute path under another root is marked far and left out of the counts')
    check(T.outside.map(o => o.path).sort().join() === '/q/src/a.ts,README.md' && T.outside.find(o => o.path === 'README.md').reads === 1, 'a file read that is not in the graph is listed outside the graph, a Bash word that is not a node is not')
    const twice = P.graphTouches(g, gx, [sp('1', 'Bash', 'diff src/a.ts src/b.ts src/a.ts', 1)])
    const tr = P.graphTrail(g, gx, twice.steps, 300)
    check(twice.steps.length === 2 && twice.files[0].shells === 1 && tr.length === 2 && tr[0].i === 1 && tr[0].rel === 'samecall', 'a span naming the same file twice is one touch; two files in one call are related as the same call')
  }
  {
    // 0 a, 1 b, 2 a.test, 3 barrel, 4 c, 5 d, 6 lone
    const [g, gx] = mkG(['src/a.ts', 'src/b.ts', 'src/a.test.ts', 'src/index.ts', 'src/c.ts', 'src/d.ts', 'src/lone.ts'], [[2, 0, 'i'], [0, 1, 'i'], [3, 0, 'r'], [3, 0, 'i'], [4, 5, 'i'], [4, 1, 'i']])
    const rel = (a, b) => { const r = P.graphRelation(g, gx, a, b); return r.rel + (r.via >= 0 ? ':' + r.via : '') }
    check(rel(0, 2) === 'test' && rel(2, 0) === 'tested', 'a step to the file that names or imports it is a test, before an import')
    check(rel(3, 0) === 'reexp' && rel(0, 3) === 'reexp', 'a re-export is told before an import')
    check(rel(0, 1) === 'dep' && rel(1, 0) === 'caller' && rel(5, 1) === 'near:4' && rel(6, 0) === 'jump' && rel(-1, 0) === 'outside' && rel(0, -1) === 'outside', 'the relation to the step before is import, then caller, near through a shared file, else a jump')
    const spokes = n => ({ paths: ['hub.ts', ...Array.from({ length: n }, (_, k) => `x${k}.ts`)], edges: Array.from({ length: n }, (_, k) => [k + 1, 0, 'i']) })
    const big = spokes(250), small = spokes(5)
    const [bg, bx] = mkG(big.paths, big.edges)
    const [sg, sx] = mkG(small.paths, small.edges)
    check(P.graphRelation(bg, bx, 1, 2).rel === 'jump' && P.graphRelation(sg, sx, 1, 2).rel === 'near', 'a hub with very many links does not make every pair near')
  }
  {
    // lead reads a, a subagent reads c in between, the lead goes on to b: a imports b
    const [g, gx] = mkG(['src/a.ts', 'src/b.ts', 'src/c.ts'], [[0, 1, 'i']])
    const spans = [sp('1', 'Read', '/p/src/a.ts', 1), sp('P', 'Agent', 'look', 2, { subagent: 'smartworkbench:explorer' }), sp('2', 'Read', '/p/src/c.ts', 3, { agent: 'ag1', parent: 'P' }), sp('3', 'Read', '/p/src/b.ts', 4)]
    const T = P.graphTouches(g, gx, spans)
    const tr = P.graphTrail(g, gx, T.steps, 300)
    const b = tr.find(e => e.i === 1), c = tr.find(e => e.i === 2)
    check(b.rel === 'dep' && b.from === 0 && c.who === 'explorer' && c.prev === null && T.files[2].who.explorer === 1, 'steps are related within one agent: a subagent\'s calls between two lead calls do not break the lead\'s chain')
    const [g2, gx2] = mkG(['src/a.ts'], [])
    const T2 = P.graphTouches(g2, gx2, [sp('1', 'Read', '/p/src/a.ts', 1), sp('2', 'Read', '/p/src/a.ts', 2), sp('3', 'Edit', '/p/src/a.ts', 3)])
    const tr2 = P.graphTrail(g2, gx2, T2.steps, 300)
    check(tr2.length === 1 && tr2[0].n === 3 && tr2[0].ops.join() === 'read,edit', 'repeated touches of one file by one agent fold into one step with a count')
  }
  {
    // 0 a, 1 a.test, 2 a2.test, 3 user, 4 user2
    const [g, gx] = mkG(['src/a.ts', 'src/a.test.ts', 'src/a2.test.ts', 'src/user.ts', 'src/user2.ts'], [[1, 0, 'i'], [2, 0, 'i'], [3, 0, 'i'], [4, 0, 'i']])
    const T = P.graphTouches(g, gx, [sp('1', 'Read', '/p/src/a2.test.ts', 1), sp('2', 'Read', '/p/src/user2.ts', 2), sp('3', 'Bash', 'bun test', 3), sp('4', 'Edit', '/p/src/a.ts', 10), sp('5', 'Bash', 'bun test src/a.test.ts', 11), sp('6', 'Read', '/p/src/user.ts', 12)])
    const im = P.graphImpact(g, gx, T, 0)
    check(im && im.at === 10 && im.tests.seen.join() === '1' && im.tests.not.join() === '2' && im.by.seen.join() === '3' && im.by.not.join() === '4', 'after an edit, the tests run and the importers read afterwards are counted, earlier ones are not')
    check(im.suite === false, 'a test run before the edit is not a whole-suite run after it')
    const T2 = P.graphTouches(g, gx, [sp('4', 'Edit', '/p/src/a.ts', 10), sp('5', 'Bash', 'bun test', 11)])
    check(P.graphImpact(g, gx, T2, 0).suite === true && T2.order.join() === '0', 'a test run naming no file after an edit is reported as a whole-suite run')
  }
  {
    const [g, gx] = mkG(['src/a.ts', 'src/b.ts'], [[0, 1, 'i']])
    const hostile = [null, 5, 'x', {}, { tool: 'Read' }, { tool: 'Read', summary: 12345, at: 'x' }, { tool: 'Bash', summary: { a: 1 }, at: NaN }, { tool: 'Read', summary: '/p/src/a.ts', at: 1, agent: 7, parent: {}, id: null }]
    for (let k = 0; k < 4000; k++) hostile.push(sp('h' + k, 'Read', `/p/d${k}/x.md`, k + 10))
    let T, error = ''
    try { T = P.graphTouches(g, gx, hostile); P.graphTrail(g, gx, T.steps, 300); P.graphImpact(g, gx, T, 0) } catch (e) { error = String(e) }
    check(!error && T.outside.length === 200 && T.order.length === 1 && T.steps.length <= 4010 && P.graphTouches(g, gx, new Map([['a', sp('a', 'Read', '/p/src/a.ts', 1)]])).order.join() === '0', 'hostile spans (no summary, numbers, 4000 long paths) give bounded lists and no error')
    const many = []
    for (let k = 0; k < 500; k++) many.push(sp('m' + k, 'Read', k % 2 ? '/p/src/a.ts' : '/p/src/b.ts', k + 1))
    const T2 = P.graphTouches(g, gx, many)
    const tr = P.graphTrail(g, gx, T2.steps, 300)
    check(tr.length === 300 && tr[0].at === 500 && tr[299].at === 201, 'the trail is capped and keeps the newest steps')
  }
  {
    const [g, gx] = mkG(['src/deep/a.ts', 'src/deep/a.tsx'], [])
    const root = '/home/u/' + 'very/'.repeat(25)
    const full = root + 'src/deep/a.tsx'
    const cutSummary = full.slice(0, 120)
    const withPath = P.graphTouches(g, gx, [sp('1', 'Read', cutSummary, 1, { path: full })])
    check(cutSummary.length === 120 && withPath.order.join() === '1' && withPath.root === root, 'a span keeps the whole file path of the feed and touches use it over a cut summary')
    const cutAtLimit = P.graphTouches(g, gx, [sp('1', 'Read', cutSummary, 1, { path: root + 'src/deep/a.ts…' }), sp('2', 'Read', cutSummary, 2, { path: 'x'.repeat(400) })])
    check(cutAtLimit.order.length === 0, 'a path cut at the ledger limit is not matched')
    const older = P.graphTouches(g, gx, [sp('1', 'Read', '/p/src/deep/a.ts', 1)])
    check(older.order.join() === '0', 'an old feed without path still matches through the summary')
  }
  {
    const [g, gx] = mkG(['src/a.ts', 'src/a.test.ts', 'src/user.ts'], [[1, 0, 'i'], [2, 0, 'i']])
    const running = P.graphTouches(g, gx, [sp('1', 'Edit', '/p/src/a.ts', 10), sp('2', 'Read', '/p/src/a.test.ts', 11, { end: null, outcome: null }), sp('3', 'Read', '/p/src/user.ts', 12, { outcome: 'error' }), sp('4', 'Bash', 'npm test', 13, { end: null, outcome: null })])
    const im = P.graphImpact(g, gx, running, 0)
    check(im.tests.seen.length === 0 && im.tests.not.join() === '1' && im.by.not.join() === '2' && im.suite === false, 'a call still running, or one that failed, does not count as looked at or run after an edit')
    const suiteOf = text => P.graphTouches(g, gx, [sp('1', 'Bash', text, 1)]).suite.length === 1
    check(['npm test', 'bun test --run', 'cd x && npx vitest', 'claude plugin test . > out.txt 2>&1', 'pytest -q', 'cargo test', 'go test ./...', 'timeout 110 claude plugin test . 2>&1 | tail -3', 'CI=1 npm run test'].every(suiteOf), 'a test runner started without a file or folder is a whole-suite run')
    check(['echo test', 'git diff -- tests/', 'bun test tests/', 'bun test foo.py', 'cat testing.md', 'ls | grep test', 'git commit -m "fix vitest config"', 'echo jest', 'cd x && cat pytest.ini'].every(text => !suiteOf(text)), 'a word test, a targeted run or a command that only mentions tests is not a whole-suite run')
    const [g2, gx2] = mkG(['src/a.ts', 'src/b.ts'], [])
    const T = P.graphTouches(g2, gx2, [sp('1', 'Read', '/p/src/a.ts', 1), sp('2', 'Read', '/p/src/b.ts', 2, { agent: 'ag1' }), sp('3', 'Read', '/p/src/a.ts', 3)])
    const tr = P.graphTrail(g2, gx2, T.steps, 300)
    check(tr.map(e => e.path).join() === 'src/a.ts,src/b.ts' && tr[0].at === 3 && tr[0].n === 2, 'a folded step is placed by the time of its last touch, newest first')
  }
  {
    const [g, gx] = mkG(['src/a.ts'], [])
    const base = [sp('1', 'Read', '/p/src/a.ts', 5), sp('2', 'Read', '/p/src/a.ts', 6, { outcome: 'error' })]
    const one = P.graphTouches(g, gx, [...base, sp('3', 'Read', '/q/src/a.ts', 7)])
    const two = P.graphTouches(g, gx, [...base, sp('3', 'Read', '/q/src/a.ts', 7), sp('4', 'Read', '/q/src/a.ts', 8)])
    check(one.sig !== two.sig && P.graphTouches(g, gx, base.slice(1)).sig !== P.graphTouches(g, gx, base).sig, 'the signature changes when a file in another place is touched again or the oldest call is gone')
    const tr = P.graphTrail(g, gx, P.graphTouches(g, gx, [...base, sp('5', 'Read', '/p/src/a.ts', 9)]).steps, 300)
    check(tr.length === 1 && tr[0].failed === true && tr[0].n === 3 && tr[0].at0 === 5 && tr[0].at === 9, 'a folded step remembers a failure among its touches and keeps its first time')
  }
  check(/summary[^\n]*\.dataset\.fk = 'gr-trail'|sum\.dataset\.fk = 'gr-trail'/.test(page) && /addEventListener\('toggle'[^\n]*drawGraphFocus/.test(page) && page.includes("'gr-c-'"), 'the trail summary keeps the keyboard focus across a redraw, opening it draws its list at once, and the columns have their own focus keys')
  check(page.includes('id="gr-cat-recent"') && page.includes("'gr-recent'") && page.includes('graphTrailBlock'), 'the graph tab has a Recent chip and a trail')
}

// A tsconfig that extends one relative config, a jsconfig alone, and a test that reaches a file through a barrel.
{
  const base = mkdtempSync(join(tmpdir(), 'swb-graph-ext-'))
  const put = (path, text) => { mkdirSync(dirname(join(base, path)), { recursive: true }); writeFileSync(join(base, path), text) }
  put('tsconfig.json', '{ "extends": "./config/base" }\n')
  put('config/base.json', '{ "compilerOptions": { "baseUrl": "..", "paths": { "@x/*": ["lib/*"] } } }\n')
  put('lib/a.ts', 'export const a = 1\n')
  put('src/b.ts', "import { a } from '@x/a'\n")
  const viaExtends = await G.buildGraph(base)
  const nm = viaExtends.graph.nodes.map(n => n.p)
  check(viaExtends.graph.edges.some(e => e[0] === nm.indexOf('src/b.ts') && e[1] === nm.indexOf('lib/a.ts')) && viaExtends.graph.nodes[nm.indexOf('src/b.ts')].ext === 0, 'paths and baseUrl from the one config a tsconfig extends are used, relative to that config')
  const js = mkdtempSync(join(tmpdir(), 'swb-graph-js-'))
  const putJs = (path, text) => { mkdirSync(dirname(join(js, path)), { recursive: true }); writeFileSync(join(js, path), text) }
  putJs('jsconfig.json', '{ "compilerOptions": { "baseUrl": "src" } }\n')
  putJs('src/util.js', 'export const u = 1\n')
  putJs('src/main.js', "import { u } from 'util'\n")
  const viaJs = await G.buildGraph(js)
  const nj = viaJs.graph.nodes.map(n => n.p)
  check(viaJs.graph.edges.some(e => e[0] === nj.indexOf('src/main.js') && e[1] === nj.indexOf('src/util.js')), 'a jsconfig.json is read when there is no tsconfig.json')
  const outside = mkdtempSync(join(tmpdir(), 'swb-graph-esc-'))
  writeFileSync(join(outside, 'base.json'), '{ "compilerOptions": { "baseUrl": ".", "paths": { "@o/*": ["*"] } } }')
  put('tsconfig.json', `{ "extends": "../${outside.split('/').pop()}/base.json" }`)
  const escaped = await G.buildGraph(base)
  check(escaped.graph.nodes.find(n => n.p === 'src/b.ts').ext === 1, 'a config outside the project is not followed')
  // A folder of the project that is a link to somewhere else is not a way to a config either.
  const elsewhere = mkdtempSync(join(tmpdir(), 'swb-graph-lnk-'))
  // The same aliases the project's own config would give: if the link were followed, `@x/a` would turn into lib/a.ts.
  writeFileSync(join(elsewhere, 'base.json'), '{ "compilerOptions": { "baseUrl": "..", "paths": { "@x/*": ["lib/*"] } } }')
  try {
    symlinkSync(elsewhere, join(base, 'linked'))
    put('tsconfig.json', '{ "extends": "./linked/base" }')
    const viaLink = await G.buildGraph(base)
    check(viaLink.graph.nodes.find(n => n.p === 'src/b.ts').ext === 1, 'a config reached through a folder that is a link out of the project is not followed')
  } catch {}
}

// Found by running the page in a browser: a state line with missing numbers shows zeros, and the phone layout does not scroll sideways.
check(/pins: Number\(ev\.pins\) \|\| 0,\s+files: Number\(ev\.files\) \|\| 0,\s+added: Number\(ev\.added\) \|\| 0,\s+removed: Number\(ev\.removed\) \|\| 0/.test(page), 'a state line with no pin or file counts is shown as zeros, not "undefined"')
check(page.includes('.sidenav nav.tabs{min-width:0;position:relative}') && page.includes('#e-matrix td:nth-child(3)'), 'the tab bar scrolls inside itself on a phone and the condition matrix keeps its short columns whole')

process.exit(failed === 0 ? 0 : 1)
