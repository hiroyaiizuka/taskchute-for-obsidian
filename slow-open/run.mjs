// 使い方: node run.mjs <出力先> <claude|codex>
// 過去の会話を開く時間を、製品の AcpClient を通して、本物のアダプターと CLI で測る。API は 127.0.0.1 のにせ物だけ。鍵はダミー。
// 続けて、同じ会話の「記録のファイル」「送り直された更新」「製品の項目の列」を、正解のデータとして残す。
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { startFakeApi, startRefusingProxy } from './lib/fake-api.mjs'
import { normaliser } from './lib/normalise.mjs'
import { conversationsOf, writeVault } from './lib/scenes.mjs'
import { summaryOf } from './lib/summary.mjs'

const [, , outArg, host] = process.argv
if (!outArg || !['claude', 'codex'].includes(host)) { console.error('使い方: node run.mjs <出力先> <claude|codex>'); process.exit(2) }
const HERE = import.meta.dirname
fs.mkdirSync(outArg, { recursive: true })
const OUT = fs.realpathSync(outArg)
const WORK = fs.mkdtempSync(path.join(OUT, 'work-'))
const ON_ACTIONS = process.env.GITHUB_ACTIONS === 'true'
const DRY = process.env.PROBE_DRY === '1' // 手元で流れだけ見る時。にせのアダプターを使い、npm も本物の CLI も使わない。
if (!DRY && !ON_ACTIONS) { console.error('本物は GitHub Actions だけで動かす'); process.exit(2) }
const START = Date.now()
const minutes = (m) => START + m * 60000
const NODE_DIR = path.dirname(process.execPath)
const clean = (text) => String(text).replaceAll(WORK, '<work>')
const notes = []
const note = (text) => { notes.push(clean(text)); console.log(clean(text)) }
const filesIn = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name)) : [])

// ---- 入れる
const npmDir = path.join(WORK, 'npm')
const modules = path.join(npmDir, 'node_modules')
const install = {}
if (!DRY) {
  fs.mkdirSync(npmDir)
  for (const f of ['package.json', 'package-lock.json']) fs.copyFileSync(path.join(HERE, 'npm', f), path.join(npmDir, f))
  const npmHome = fs.mkdtempSync(path.join(WORK, 'npm-home-'))
  execFileSync('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: npmDir, stdio: ['ignore', 'inherit', 'inherit'], env: { PATH: `${NODE_DIR}:/usr/bin:/bin`, HOME: npmHome } })
  const version = (name) => JSON.parse(fs.readFileSync(path.join(modules, name, 'package.json'), 'utf8')).version
  install.versions = Object.fromEntries(['@agentclientprotocol/claude-agent-acp', '@agentclientprotocol/codex-acp', '@anthropic-ai/claude-agent-sdk', '@openai/codex'].map((n) => [n, version(n)]))
}
const adapter = DRY ? path.join(HERE, 'fake/fake-adapter.cjs') : path.join(modules, '@agentclientprotocol', host === 'claude' ? 'claude-agent-acp' : 'codex-acp', 'dist/index.js')
const suffix = `${process.platform}-${process.arch}`
const cli = DRY ? null : filesIn(path.join(modules, host === 'claude' ? `@anthropic-ai/claude-agent-sdk-${suffix}` : `@openai/codex-${suffix}`)).find((f) => path.basename(f) === host)

// ---- 場所と環境
const vault = path.join(WORK, 'vault')
const home = path.join(WORK, 'home')
const codexHome = path.join(home, '.codex')
const temp = path.join(WORK, 'tmp')
const jobDir = path.join(WORK, 'jobs')
for (const d of [vault, codexHome, temp, jobDir]) fs.mkdirSync(d, { recursive: true })
writeVault(vault)
const { conversations, scripts } = conversationsOf(host, vault)
const api = { log: [], delayMs: 0 }
const net = { outside: [], delayMs: 0 }
const toolsSeen = new Map()
const keepTools = (tools, entry) => {
  const names = tools.map((t) => t.name ?? t.type).join(',')
  if (!toolsSeen.has(names)) toolsSeen.set(names, { at: entry.n, tools })
}
const server = await startFakeApi({ scenes: () => scripts, state: api, keepTools })
const proxy = await startRefusingProxy(net)
const base = `http://127.0.0.1:${server.port}`
const via = `http://127.0.0.1:${proxy.port}`
fs.writeFileSync(path.join(codexHome, 'config.toml'), [
  'model_provider = "probe"', 'cli_auth_credentials_store = "file"', 'check_for_update_on_startup = false',
  'model_context_window = 100000000', 'model_auto_compact_token_limit = 90000000', 'model_reasoning_summary = "auto"',
  '[features]', 'multi_agent = true',
  '[analytics]', 'enabled = false', '[feedback]', 'enabled = false',
  '[model_providers.probe]', 'name = "probe"', `base_url = "${base}/v1"`, 'env_key = "PROBE_DUMMY"', 'wire_api = "responses"',
  'requires_openai_auth = false', 'supports_websockets = false', 'request_max_retries = 0', 'stream_max_retries = 0', 'stream_idle_timeout_ms = 200000', ''].join('\n'))
const env = {
  PATH: `${NODE_DIR}:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: home, USERPROFILE: home, TMPDIR: temp, SHELL: '/bin/bash', LANG: 'en_US.UTF-8',
  HTTP_PROXY: via, HTTPS_PROXY: via, ALL_PROXY: via, http_proxy: via, https_proxy: via, all_proxy: via, NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost',
  ANTHROPIC_BASE_URL: base, ANTHROPIC_API_KEY: 'dummy', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1', DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1',
  CODEX_HOME: codexHome, PROBE_DUMMY: 'dummy',
}
let jobs = 0
async function parent(job, deadline) {
  jobs += 1
  const name = `${jobs}-${job.op}`
  const file = path.join(jobDir, `${name}.json`)
  const out = path.join(jobDir, `${name}.out.json`)
  const mode = host === 'codex' && !DRY ? 'agent-full-access' : null
  fs.writeFileSync(file, JSON.stringify({ host, adapter, cwd: vault, out, deadline, canDropCaches: ON_ACTIONS, settleMs: DRY ? 50 : 800, mode, ...job }))
  const child = spawn(process.execPath, [path.join(HERE, 'lib/parent.cjs'), file], { env, cwd: vault, stdio: ['ignore', 'inherit', 'pipe'] })
  let err = ''
  child.stderr.on('data', (d) => { err = (err + d).slice(-4000) })
  const timer = setTimeout(() => child.kill('SIGKILL'), Math.max(1000, deadline - Date.now()) + 100000)
  const code = await new Promise((resolve) => child.on('exit', resolve))
  clearTimeout(timer)
  if (code !== 0) note(`${name} が ${code} で終わった: ${err.slice(-1500)}`)
  return fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : null
}

// ---- 1. 録る。短いのと、いろいろ入りが先、長いのは最後。
if (DRY) for (const c of conversations) if (c.isLong) Object.assign(c, { minTurns: 30, minBytes: 1 })
const recorded = (await parent({ op: 'record', conversations }, minutes(10))) ?? []
const byName = new Map(recorded.map((r) => [r.name, r]))
const good = (name) => (byName.get(name)?.bytes > 0 ? byName.get(name) : undefined)
note(`録るのに ${Math.round((Date.now() - START) / 1000)} 秒（入れる時間を含む）`)

// 枝分かれ: 本物の記録を写し、2つ目の発言を言い直した枝を後ろに足す（Claude だけ。足した2行は CLI が書いた物ではない）。
function makeBranch() {
  const { sessionId, file } = good('short-1')
  const id = '11111111-2222-4333-8444-555555555555'
  const lines = fs.readFileSync(file, 'utf8').replaceAll(sessionId, id).split('\n').filter(Boolean).map((l) => JSON.parse(l))
  const oldAt = lines.findIndex((r) => r.type === 'user' && JSON.stringify(r.message.content).includes('短い会話1の2つ目'))
  const reply = lines.slice(oldAt).find((r) => r.type === 'assistant')
  const { timestamp } = lines.findLast((r) => r.timestamp)
  const ask = { ...structuredClone(lines[oldAt]), uuid: '11111111-2222-4333-8444-00000000000a', timestamp }
  ask.message.content = [{ type: 'text', text: '言い直します。いちばん高い物はどれですか。' }]
  const told = { ...structuredClone(reply), uuid: '11111111-2222-4333-8444-00000000000b', parentUuid: ask.uuid, timestamp }
  told.message.id = 'msg_branch_1'
  told.message.content = [{ type: 'text', text: '**浅煎り**が 500円で、いちばん高いです。' }]
  const copy = path.join(path.dirname(file), `${id}.jsonl`)
  fs.writeFileSync(copy, `${[...lines, ask, told].map((l) => JSON.stringify(l)).join('\n')}\n`)
  byName.set('branched', { name: 'branched', sessionId: id, file: copy, bytes: fs.statSync(copy).size, made: true })
}
if (host === 'claude' && good('short-1') && !DRY) {
  try { makeBranch() } catch (error) { note(`枝分かれの写しを作れない: ${error.message}`) }
}

// ---- 2. 測る
const id = (name) => good(name)?.sessionId
const five = [1, 2, 3, 4, 5].map((n) => `short-${n}`).filter(good)
const both = ['short-1', 'long'].filter(good)
const withLong = [...five, ...(good('long') ? ['long'] : [])]
const N = DRY ? 2 : 10
const FEW = DRY ? 1 : 3
const repeat = (n, make) => Array.from({ length: n }, () => make()).flat()
const opening = (name, extra = {}) => ({ kind: 'open', name, sessionId: id(name), ...extra })
const main = both.length === 0 ? null : await parent({
  op: 'measure',
  steps: [
    // ファイルの控えを捨てた後の1回目（冷えた状態）。
    ...repeat(FEW, () => both.flatMap((name) => [{ kind: 'dropCaches' }, opening(name, { cold: true })])),
    ...both.map((name) => opening(name, { warmup: true })),
    // 短い・長いを交互に。
    ...repeat(N, () => both.map((name) => opening(name))),
    // 起動と initialize を分ける一言を入れなくても、合計が変わらない事を見る。
    ...repeat(DRY ? 1 : 5, () => [opening(both[0], { split: false, plain: true })]),
    ...both.map((name) => ({ kind: 'readFile', name, sessionId: id(name), times: 20 })),
  ],
}, minutes(14.5))
const others = five.length < 5 ? null : await parent({
  op: 'measure',
  steps: [
    ...repeat(N, () => [{ kind: 'switchWait', sessionIds: five.map(id) }, { kind: 'switchFast', sessionIds: five.map(id), gapMs: 300 }]),
    { kind: 'oneProcess', sessionIds: withLong.map(id), names: withLong, rounds: N },
    { kind: 'sessionRead', sessionIds: withLong.map(id), names: withLong, rounds: N, warm: true },
    ...repeat(DRY ? 1 : 5, () => both.map((name) => ({ kind: 'sessionRead', sessionIds: [id(name)], names: [name], rounds: 1 }))),
  ],
}, minutes(18.5))
// 外との通信と API の返事を、どちらも 1.5 秒遅らせる。開く時間が伸びれば、その待ちが混ざっている。
api.delayMs = 1500
net.delayMs = 1500
const slow = both.length === 0 ? null : await parent({ op: 'measure', steps: repeat(FEW, () => [opening(both[0], { slowNet: true })]) }, minutes(19.5))
api.delayMs = 0
net.delayMs = 0
/** 開いている間に、どこへ何回、要求が出たか。 */
function requestsWithin(result) {
  const inside = ({ at }) => at >= result.wallStart && at <= result.wallStart + result.total
  const count = {}
  const add = (key) => { count[key] = (count[key] ?? 0) + 1 }
  api.log.filter(inside).forEach((e) => add(`api ${e.method} ${e.path}`))
  net.outside.filter(inside).forEach((e) => add(`外 ${e.host}`))
  return count
}
for (const r of [...(main?.results ?? []), ...(slow?.results ?? [])]) if (r.step.kind === 'open' && !r.failed) r.requests = requestsWithin(r)

// 何で決まるかの物差し: Node だけ・アダプターを読み込むだけ・CLI だけの起動。
const spent = (command, args) => Array.from({ length: DRY ? 2 : 10 }, () => {
  const t = performance.now()
  const { status } = spawnSync(command, args, { env, cwd: vault, timeout: 60000 })
  return status === 0 ? performance.now() - t : null
})
const baselines = { 'Node だけ': spent(process.execPath, ['-e', '0']), 'アダプター --version': spent(process.execPath, [adapter, '--version']), ...(cli ? { 'CLI --version': spent(cli, ['--version']) } : {}) }

// アダプターの控えの記録を1回だけ出させ、時刻と段の名前だけを残す（中身は残さない）。
const phases = []
if (!DRY) {
  for (const name of both) {
    const dir = path.join(WORK, 'logs', name)
    await parent({ op: 'measure', steps: [opening(name, { env: { CLAUDE_AGENT_LOGS: dir, APP_SERVER_LOGS: dir } })] }, minutes(20))
    const lines = filesIn(dir).flatMap((f) => fs.readFileSync(f, 'utf8').split('\n')).flatMap((line) => {
      const time = line.slice(0, 25)
      const phase = /\[session\/\w+\].*?phase=\S+(?: durationMs=\d+)?(?: totalMs=\d+)?/.exec(line)?.[0].replace(/sessionId=\S+ /, '')
      const method = /"method":\s*"([\w/$-]+)"/.exec(line)?.[1]
      const words = /Claude ACP started|Logger initialized|Load existing session|Loading session|Session loaded/.exec(line)?.[0]
      const what = phase ?? (method ? `method ${method}` : words)
      return what ? [`${time} ${what}`] : []
    })
    phases.push({ name, lines: lines.slice(0, 400) })
  }
}

// ---- 3. 正解のデータ
const wantedGolden = [...byName.values()].filter((r) => r.bytes > 0 && !/^short-[2-5]$/.test(r.name))
const golden = (await parent({ op: 'golden', conversations: wantedGolden.map(({ name, sessionId }) => ({ name, sessionId })) }, minutes(21.5))) ?? {}
const encoded = (p) => p.replace(/[^a-zA-Z0-9]/g, '-')
const PLACES = [[vault, '/work/vault'], [home, '/work/home'], [temp, '/work/tmp'], [modules, '/work/modules'], [WORK, '/work'], [encoded(vault), '-work-vault'], [process.execPath, '/work/node']]
const checks = {}
const rebuild = {}
const itemsOf = {}
/** 会話の記録と、一緒にある物（サブエージェントの記録）。 */
function recordsOf({ name, file, sessionId }) {
  const beside = filesIn(path.join(path.dirname(file), sessionId)).filter((f) => /\.jsonl?$/.test(f))
  const children = host === 'codex' && name === 'subagent' ? filesIn(path.dirname(file)).filter((f) => f !== file && fs.readFileSync(f, 'utf8').slice(0, 20000).includes(sessionId)) : []
  return [file, ...beside, ...children]
}
for (const [name, result] of Object.entries(golden)) {
  if (result.failed) { checks[name] = { failed: result.failed }; continue }
  const files = recordsOf(byName.get(name))
  const texts = files.map((f) => fs.readFileSync(f, 'utf8'))
  const change = normaliser(texts, PLACES)
  const dir = path.join(OUT, 'golden', host, name)
  const put = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text) }
  files.forEach((f, i) => put(path.join(dir, 'home', change(path.relative(home, f)).replace(/sessions\/\d{4}\/\d\d\/\d\d/, 'sessions/2026/01/01').replace(/rollout-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d/, 'rollout-2026-01-01T00-00-00')), change(texts[i])))
  const updates = result.updates.map((u) => change(JSON.stringify(u)))
  put(path.join(dir, 'updates.jsonl'), `${updates.join('\n')}\n`)
  itemsOf[name] = change(JSON.stringify(result.items))
  rebuild[name] = updates.map((u) => JSON.parse(u))
  put(path.join(dir, 'items.json'), JSON.stringify(JSON.parse(itemsOf[name]), null, 1))
  const { live } = byName.get(name)
  if (live) put(path.join(dir, 'live-items.json'), JSON.stringify(JSON.parse(change(JSON.stringify(live))), null, 1))
  const written = [...texts.map(change), ...updates].join('\n')
  const kinds = {}
  for (const u of result.updates) kinds[u.update.sessionUpdate] = (kinds[u.update.sessionUpdate] ?? 0) + 1
  checks[name] = {
    phase: result.phase.kind, message: result.phase.message?.slice(0, 300), recordBytes: texts.reduce((s, t) => s + Buffer.byteLength(t), 0),
    files: files.length, updates: kinds, items: result.items.length,
    leftOver: [WORK, os.userInfo().username, os.hostname()].filter((w) => w.length > 2 && written.includes(w)).length,
  }
}
const again = (await parent({ op: 'rebuild', updates: rebuild }, minutes(22))) ?? {}
for (const name of Object.keys(itemsOf)) checks[name].rebuildsSameItems = JSON.stringify(again[name]) === JSON.stringify(JSON.parse(itemsOf[name]))
server.close()
proxy.close()

// ---- まとめ
const hosts = {}
for (const e of net.outside) hosts[e.host] = (hosts[e.host] ?? 0) + 1
note(`全部で ${Math.round((Date.now() - START) / 1000)} 秒`)
const slim = [...byName.values()].map(({ live, file, ...r }) => r)
const summary = clean(summaryOf({
  title: `${host}（${process.platform} ${process.arch}, Node ${process.version}${DRY ? '、にせのアダプター' : ''}）`,
  machine: `CPU ${os.cpus().length} 個 ${os.cpus()[0]?.model}。版 ${JSON.stringify(install.versions ?? {})}`,
  main, others, slow, baselines, checks, recorded: slim, hosts, notes,
}))
fs.writeFileSync(path.join(OUT, 'summary.md'), summary)
fs.writeFileSync(path.join(OUT, 'home-files.txt'), filesIn(home).map((f) => `${fs.statSync(f).size}\t${path.relative(home, f).replaceAll(encoded(vault), '-work-vault')}`).join('\n'))
fs.writeFileSync(path.join(OUT, 'tools-offered.json'), clean(JSON.stringify([...toolsSeen.values()], null, 1)))
const requests = api.log.map(({ n, at, ...e }) => e)
fs.writeFileSync(path.join(OUT, 'result.json'), clean(JSON.stringify({ host, platform: process.platform, arch: process.arch, node: process.version, cpus: os.cpus().length, install, recorded: slim, main, others, slow, baselines, phases, checks, requests }, null, 1)))
console.log(summary)
process.exit(0)
