#!/usr/bin/env node
/**
 * Times opening the AI pane's session list (refresh + first page) on 500 fake
 * sessions, for two source trees side by side.
 *
 *   git archive a01374fb src | tar -x -C tmp/lev592-base
 *   nice -n 15 node tests/features/ai-task/sessions/bench/run.mjs \
 *     --base tmp/lev592-base --head . --sample tmp/lev592-sample --runs 20
 *
 * The sample is generated once (seeded) into --sample, which must not be a
 * real home folder: it only ever holds the fake sessions written here.
 * "cold" is a new history object (nothing reused); "warm" is a second open of
 * the same object with no file changed. The OS file cache is warm for both.
 */
import { build } from 'esbuild'
import { Buffer } from 'node:buffer'
import process from 'node:process'
import { existsSync, mkdirSync, promises as fsp, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const here = dirname(fileURLToPath(import.meta.url))
const { values: args } = parseArgs({
  options: {
    base: { type: 'string' },
    head: { type: 'string', default: '.' },
    sample: { type: 'string', default: 'tmp/lev592-sample' },
    runs: { type: 'string', default: '20' },
    out: { type: 'string', default: 'tmp/lev592-bench' },
  },
})
if (!args.base) throw new Error('--base <source tree> is required')
const sampleRoot = resolve(args.sample)
if (sampleRoot === homedir() || homedir().startsWith(sampleRoot)) throw new Error('--sample must not be (or contain) the real home folder')

const SESSIONS = { claude: 400, codex: 75, cursor: 25 }
/** Bumped whenever the sessions this script writes change, so an old sample is not timed by mistake. */
const SAMPLE_VERSION = 2
const KB = 1024
const MB = 1024 * KB
const DAY = 24 * 60 * 60 * 1000
const NOW = Date.UTC(2026, 11, 18, 12, 0, 0)
const VAULT = join(sampleRoot, 'Vault')

function random(seed) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const uuid = (kind, index) => `${kind}0000000-0000-4000-8000-${String(index).padStart(12, '0')}`
const iso = (ms) => new Date(ms).toISOString()
const filler = (bytes) => 'x'.repeat(Math.max(0, bytes))

/** Size class, last message time, and whether the file was touched later or ends in non-message lines. */
function shape(rand) {
  const roll = rand()
  const target = roll < 0.3 ? 40 * KB + rand() * 280 * KB : roll < 0.85 ? 320 * KB + rand() * 1.7 * MB : 2 * MB + rand() * 6 * MB
  const lastMessageAt = NOW - Math.floor(rand() * 30 * DAY) - 60_000
  const kind = rand()
  return {
    target,
    lastMessageAt,
    tailNoise: kind < 0.07 ? 300 * KB + rand() * 3.7 * MB : 0,
    touched: kind >= 0.07 && kind < 0.17,
  }
}

function claudeSession(index, rand, s) {
  const id = uuid('c', index)
  const base = { isSidechain: false, userType: 'external', cwd: VAULT, sessionId: id, version: '2.1.296', gitBranch: 'main' }
  const lines = [JSON.stringify({ type: 'ai-title', aiTitle: `claude ${index}`, sessionId: id })]
  const turns = []
  let bytes = 0
  while (bytes < s.target) {
    const toolOutput = Math.floor(2 * KB + rand() * 38 * KB)
    const turn = [
      { ...base, type: 'user', message: { role: 'user', content: `question ${turns.length} ${filler(150)}` } },
      { ...base, type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 't', name: 'Bash', input: { command: filler(300) } }] } },
      { ...base, type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: filler(toolOutput) }] } },
      { ...base, type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: `answer ${filler(1500)}` }] } },
    ]
    // Counted without the folder, so the sample is the same wherever it is written.
    bytes += turn.reduce((sum, line) => sum + JSON.stringify({ ...line, cwd: '' }).length, 0)
    turns.push(turn)
  }
  let time = s.lastMessageAt - turns.length * 4 * 60_000
  for (const turn of turns) {
    for (const line of turn) {
      time += 60_000
      lines.push(JSON.stringify({ ...line, timestamp: iso(time) }))
    }
  }
  const last = turns.length * 4
  // The last line written above is the final answer: make its time the session's.
  lines[last] = JSON.stringify({ ...JSON.parse(lines[last]), timestamp: iso(s.lastMessageAt) })
  lines.push(JSON.stringify({ type: 'system', subtype: 'turn_duration', durationMs: 1000, timestamp: iso(s.lastMessageAt + 1000) }))
  let noise = 0
  while (noise < s.tailNoise) {
    // Lines written after the last message that mention messages without being one.
    const line = rand() < 0.5
      ? { type: 'progress', data: { message: { type: 'assistant', message: { content: [{ type: 'text', text: filler(8 * KB) }] } } }, timestamp: iso(NOW - 3600_000) }
      : { type: 'file-history-snapshot', snapshot: { trackedFileBackups: { file: filler(6 * KB) } } }
    const text = JSON.stringify(line)
    noise += text.length
    lines.push(text)
  }
  return { path: join(sampleRoot, '.claude', 'projects', '-Vault', `${id}.jsonl`), content: `${lines.join('\n')}\n`, title: `claude ${index}` }
}

function codexSession(index, rand, s) {
  const id = uuid('d', index)
  const lines = [JSON.stringify({ timestamp: iso(s.lastMessageAt - DAY), type: 'session_meta', payload: { id, cwd: VAULT } })]
  const message = (role, text, time) => JSON.stringify({ timestamp: iso(time), type: 'response_item', payload: { type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] } })
  let bytes = 0
  const turns = []
  while (bytes < s.target / 2) {
    const output = Math.floor(2 * KB + rand() * 30 * KB)
    turns.push(output)
    bytes += output + 2 * KB
  }
  let time = s.lastMessageAt - turns.length * 3 * 60_000
  turns.forEach((output, turn) => {
    lines.push(message('user', turn === 0 ? `codex ${index}` : `question ${turn}`, (time += 60_000)))
    lines.push(JSON.stringify({ timestamp: iso((time += 60_000)), type: 'response_item', payload: { type: 'function_call_output', call_id: 'c', output: filler(output) } }))
    lines.push(message('assistant', `answer ${filler(1500)}`, turn === turns.length - 1 ? s.lastMessageAt : (time += 60_000)))
  })
  lines.push(JSON.stringify({ timestamp: iso(s.lastMessageAt + 1000), type: 'event_msg', payload: { type: 'token_count' } }))
  const day = new Date(s.lastMessageAt)
  const folder = join(sampleRoot, '.codex', 'sessions', String(day.getUTCFullYear()), String(day.getUTCMonth() + 1).padStart(2, '0'), String(day.getUTCDate()).padStart(2, '0'))
  return { path: join(folder, `rollout-2026-12-01T00-00-00-${id}.jsonl`), content: `${lines.join('\n')}\n`, title: `codex ${index}` }
}

function cursorSession(index, rand, s) {
  const id = uuid('e', index)
  const meta = { schemaVersion: 1, hasConversation: true, cwd: VAULT, updatedAtMs: s.lastMessageAt }
  return { path: join(sampleRoot, '.cursor', 'chats', 'ws', id, 'meta.json'), content: JSON.stringify(meta), title: 'Vault' }
}

/** Writes the sample once; returns every session with the time it was last talked in. */
function writeSample() {
  const sessions = []
  const make = { claude: claudeSession, codex: codexSession, cursor: cursorSession }
  for (const [host, count] of Object.entries(SESSIONS)) {
    for (let index = 0; index < count; index += 1) {
      // A seed of its own, so one session's length never shifts the next one's numbers.
      const rand = random(592_000 + sessions.length)
      const s = shape(rand)
      const session = make[host](index, rand, s)
      // A touched file, or one that kept being written after the last message, changed minutes ago.
      const mtime = s.touched || s.tailNoise > 0 ? NOW - Math.floor(rand() * 60) * 60_000 : s.lastMessageAt + 2000
      sessions.push({ host, ...s, ...session, mtime })
    }
  }
  const marker = join(sampleRoot, 'sample.json')
  if (existsSync(marker) && JSON.parse(readFileSync(marker, 'utf8')).version !== SAMPLE_VERSION) {
    throw new Error(`${sampleRoot} holds a sample from another version of this script: pass a new --sample folder`)
  }
  if (!existsSync(marker)) {
    mkdirSync(VAULT, { recursive: true })
    for (const session of sessions) {
      mkdirSync(dirname(session.path), { recursive: true })
      writeFileSync(session.path, session.content)
      utimesSync(session.path, new Date(session.mtime), new Date(session.mtime))
    }
    writeFileSync(marker, JSON.stringify({ version: SAMPLE_VERSION, sessions: sessions.length }))
  }
  return sessions.map(({ content, ...rest }) => ({ ...rest, bytes: Buffer.byteLength(content) }))
}

async function bundle(root, name) {
  const src = resolve(root, 'src')
  const outfile = resolve(args.out, `${name}.mjs`)
  await build({
    entryPoints: [join(here, 'entry.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile,
    logLevel: 'error',
    plugins: [{
      name: 'src-alias',
      setup(b) {
        b.onResolve({ filter: /^@\// }, (a) => b.resolve(`./${a.path.slice(2)}`, { resolveDir: src, kind: a.kind }))
      },
    }],
  })
  return import(pathToFileURL(outfile).href)
}

const quantile = (values, q) => {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]
}
const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = sorted.length / 2
  return sorted.length % 2 ? sorted[Math.floor(mid)] : (sorted[mid - 1] + sorted[mid]) / 2
}

const sessions = writeSample()
const versions = { base: await bundle(args.base, 'base'), head: await bundle(args.head, 'head') }
const runs = Number(args.runs)
const times = { base: { cold: [], warm: [] }, head: { cold: [], warm: [] } }
const firstPage = {}
const readsOf = {}
for (let run = -1; run < runs; run += 1) {
  const order = run % 2 === 0 ? ['base', 'head'] : ['head', 'base']
  for (const name of order) {
    const history = versions[name].createHistory(sampleRoot)
    const cold = await versions[name].openList(history, VAULT)
    const warm = await versions[name].openList(history, VAULT)
    firstPage[name] = cold.titles
    readsOf[name] = { cold: { reads: cold.reads, MB: cold.readMB }, warm: { reads: warm.reads, MB: warm.readMB } }
    if (run < 0) continue
    times[name].cold.push(cold.ms)
    times[name].warm.push(warm.ms)
  }
}

const expected = [...sessions].sort((a, b) => b.lastMessageAt - a.lastMessageAt).slice(0, 50).map((s) => s.title)
const samePage = (titles) => titles.length === expected.length && titles.every((title, index) => title === expected[index])
// Counted from what was written: a file can end up larger than the size it was drawn for.
const sizes = { under320KB: 0, '320KBto2MB': 0, '2MBto8MB': 0, over8MB: 0 }
for (const s of sessions) {
  if (s.host === 'cursor') continue
  const key = s.bytes < 320 * KB ? 'under320KB' : s.bytes < 2 * MB ? '320KBto2MB' : s.bytes < 8 * MB ? '2MBto8MB' : 'over8MB'
  sizes[key] += 1
}
const writtenAfter = (s) => s.mtime > s.lastMessageAt + 60_000
await fsp.mkdir(resolve(args.out), { recursive: true })
const report = {
  sessions: SESSIONS,
  sizeClasses: sizes,
  totalMB: Math.round(sessions.reduce((sum, s) => sum + s.bytes, 0) / MB),
  // Only Claude Code sessions are written with non-message lines after the last message.
  endsInNonMessageLines: sessions.filter((s) => s.host === 'claude' && s.tailNoise > 0).length,
  onlyTimeChanged: sessions.filter((s) => writtenAfter(s) && !(s.host === 'claude' && s.tailNoise > 0)).length,
  runs,
  ms: Object.fromEntries(Object.entries(times).map(([name, t]) => [name, {
    coldMedian: median(t.cold), coldP90: quantile(t.cold, 0.9), warmMedian: median(t.warm), warmP90: quantile(t.warm, 0.9),
  }])),
  fileReads: readsOf,
  firstPageInLastMessageOrder: { base: samePage(firstPage.base), head: samePage(firstPage.head) },
  expectedTop10: expected.slice(0, 10),
  firstPageTop10: { base: firstPage.base.slice(0, 10), head: firstPage.head.slice(0, 10) },
}
writeFileSync(resolve(args.out, 'report.json'), JSON.stringify({ ...report, raw: times }, null, 2))
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
