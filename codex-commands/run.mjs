// 使い方: node run.mjs <出力先>
// 本物の Codex に、いろいろな形の命令を動かさせ、記録の `command` と、送り直しの `title` を同じ項目で並べる（slow-p1/bench の写しを小さくした物）。
// API は 127.0.0.1 のにせ物だけ。鍵はダミー。命令は一時の vault の中を読むだけ。
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { COMMANDS, conversation } from './lib/commands.mjs'
import { startFakeApi, startRefusingProxy } from './lib/fake-api.mjs'
import { normaliser } from './lib/normalise.mjs'
import { writeVault } from './lib/scenes.mjs'

const [, , outArg] = process.argv
if (!outArg) { console.error('使い方: node run.mjs <出力先>'); process.exit(2) }
const HERE = import.meta.dirname
fs.mkdirSync(outArg, { recursive: true })
const OUT = fs.realpathSync(outArg)
const WORK = fs.mkdtempSync(path.join(OUT, 'work-'))
const ON_ACTIONS = process.env.GITHUB_ACTIONS === 'true'
const DRY = process.env.PROBE_DRY === '1' // 手元で流れだけを見る時。にせのアダプターを使う。
if (!DRY && !ON_ACTIONS) { console.error('本物は GitHub Actions だけで動かす'); process.exit(2) }
const deadline = Date.now() + 6 * 60000
const NODE_DIR = path.dirname(process.execPath)

const npmDir = path.join(WORK, 'npm')
const modules = path.join(npmDir, 'node_modules')
let versions = {}
if (!DRY) {
  fs.mkdirSync(npmDir)
  for (const f of ['package.json', 'package-lock.json']) fs.copyFileSync(path.join(HERE, 'npm', f), path.join(npmDir, f))
  const npmHome = fs.mkdtempSync(path.join(WORK, 'npm-home-'))
  execFileSync('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: npmDir, stdio: ['ignore', 'inherit', 'inherit'], env: { PATH: `${NODE_DIR}:/usr/bin:/bin`, HOME: npmHome } })
  versions = Object.fromEntries(['@agentclientprotocol/codex-acp', '@openai/codex'].map((n) => [n, JSON.parse(fs.readFileSync(path.join(modules, n, 'package.json'), 'utf8')).version]))
}
const adapter = DRY ? path.join(HERE, 'fake/fake-adapter.cjs') : path.join(modules, '@agentclientprotocol/codex-acp/dist/index.js')

const vault = path.join(WORK, 'vault')
const home = path.join(WORK, 'home')
const codexHome = path.join(home, '.codex')
const temp = path.join(WORK, 'tmp')
const jobDir = path.join(WORK, 'jobs')
for (const d of [vault, codexHome, temp, jobDir]) fs.mkdirSync(d, { recursive: true })
writeVault(vault)
const api = { log: [], delayMs: 0 }
const net = { outside: [], delayMs: 0 }
const server = await startFakeApi({ scenes: () => conversation.scenes, state: api, keepTools: () => undefined })
const proxy = await startRefusingProxy(net)
const via = `http://127.0.0.1:${proxy.port}`
fs.writeFileSync(path.join(codexHome, 'config.toml'), [
  'model_provider = "probe"', 'cli_auth_credentials_store = "file"', 'check_for_update_on_startup = false',
  'model_context_window = 100000000', 'model_auto_compact_token_limit = 90000000',
  '[analytics]', 'enabled = false', '[feedback]', 'enabled = false',
  '[model_providers.probe]', 'name = "probe"', `base_url = "http://127.0.0.1:${server.port}/v1"`, 'env_key = "PROBE_DUMMY"', 'wire_api = "responses"',
  'requires_openai_auth = false', 'supports_websockets = false', 'request_max_retries = 0', 'stream_max_retries = 0', 'stream_idle_timeout_ms = 200000', ''].join('\n'))
const env = {
  PATH: `${NODE_DIR}:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: home, USERPROFILE: home, TMPDIR: temp, SHELL: '/bin/bash', LANG: 'en_US.UTF-8',
  HTTP_PROXY: via, HTTPS_PROXY: via, ALL_PROXY: via, http_proxy: via, https_proxy: via, all_proxy: via, NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost',
  CODEX_HOME: codexHome, PROBE_DUMMY: 'dummy',
}
async function parent(job) {
  const file = path.join(jobDir, `${job.op}.json`)
  const out = path.join(jobDir, `${job.op}.out.json`)
  fs.writeFileSync(file, JSON.stringify({ host: 'codex', adapter, cwd: vault, out, deadline, canDropCaches: false, settleMs: DRY ? 50 : 500, mode: DRY ? null : 'agent-full-access', ...job }))
  const child = spawn(process.execPath, [path.join(HERE, 'lib/parent.cjs'), file], { env, cwd: vault, stdio: ['ignore', 'inherit', 'inherit'] })
  const timer = setTimeout(() => child.kill('SIGKILL'), Math.max(1000, deadline - Date.now()) + 30000)
  await new Promise((resolve) => child.on('exit', resolve))
  clearTimeout(timer)
  return fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : null
}

const problems = []
const [recorded] = (await parent({ op: 'record', conversations: [conversation] })) ?? []
if (!recorded?.file) problems.push(`録れていない: ${recorded?.failed ?? ''}`)
for (const { key, end } of recorded?.scenes ?? []) if (end !== 'end:end_turn') problems.push(`${key} が ${end}`)
const replayed = recorded?.file ? (await parent({ op: 'golden', conversations: [{ name: 'commands', sessionId: recorded.sessionId }] }))?.commands : null
if (recorded?.file && (!replayed || replayed.failed)) problems.push(`送り直せていない: ${replayed?.failed ?? ''}`)
server.close()
proxy.close()

const rows = []
if (recorded?.file && replayed?.updates) {
  const text = fs.readFileSync(recorded.file, 'utf8')
  const encoded = vault.replace(/[^a-zA-Z0-9]/g, '-')
  const change = normaliser([text], [[vault, '/work/vault'], [home, '/work/home'], [temp, '/work/tmp'], [modules, '/work/modules'], [WORK, '/work'], [encoded, '-work-vault'], [process.execPath, '/work/node']])
  const golden = path.join(OUT, 'golden/codex/commands')
  const put = (file, body) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, body) }
  const updates = replayed.updates.map((u) => change(JSON.stringify(u)))
  put(path.join(golden, 'home/.codex/sessions/2026/01/01/rollout-2026-01-01T00-00-00-00000000-0000-4000-8000-000000000001.jsonl'), change(text))
  put(path.join(golden, 'updates.jsonl'), `${updates.join('\n')}\n`)
  put(path.join(golden, 'items.json'), JSON.stringify(JSON.parse(change(JSON.stringify(replayed.items))), null, 1))

  const calls = new Map()
  for (const { update } of updates.map((u) => JSON.parse(u))) if (update.toolCallId) calls.set(update.toolCallId, { ...calls.get(update.toolCallId), ...update })
  const items = change(text).split('\n').filter(Boolean).map((l) => JSON.parse(l)).map((r) => r.payload?.item).filter(Boolean)
  let shape = -1
  for (const item of items) {
    if (item.type === 'UserMessage') shape += 1
    if (item.type !== 'CommandExecution') continue
    const [name, sent] = COMMANDS[shape] ?? []
    const call = calls.get(item.id)
    rows.push({ shape: shape + 1, name, sent, command: item.command, commandIs: Array.isArray(item.command) ? 'array' : typeof item.command, parsed: item.parsed_cmd, status: item.status, kind: call?.kind, title: call?.title, rawInput: call?.rawInput })
  }
  COMMANDS.forEach(([name], index) => {
    const found = rows.filter((row) => row.shape === index + 1)
    if (found.length !== 1) problems.push(`形${index + 1}（${name}）の命令が ${found.length} 個`)
    else if (typeof found[0].title !== 'string') problems.push(`形${index + 1}（${name}）の題が無い`)
  })
  const written = [change(text), ...updates].join('\n')
  if ([WORK, os.userInfo().username, os.hostname()].some((w) => w.length > 2 && written.includes(w))) problems.push('場所か利用者の名前が残っている')
}
fs.writeFileSync(path.join(OUT, 'forms.json'), JSON.stringify({ versions, platform: process.platform, problems, rows }, null, 1))
const cell = (value) => `\`\`${JSON.stringify(value)?.replaceAll('|', '\\|') ?? ''}\`\``
fs.writeFileSync(path.join(OUT, 'summary.md'), [
  `# Codex の命令の形（${process.platform}、${JSON.stringify(versions)}）`, '', problems.length ? `**そろっていない:** ${problems.join('／')}` : 'そろっている。', '',
  '| 形 | 記録の command | parsed の数と種類 | 送り直しの title |', '|---|---|---|---|',
  ...rows.map((r) => `| ${r.shape} ${String(r.name).replaceAll('|', '\\|')} | ${cell(r.command)} | ${r.parsed?.length} ${r.parsed?.map((p) => p.type).join(',')} | ${cell(r.title)} |`), ''].join('\n'))
console.log(fs.readFileSync(path.join(OUT, 'summary.md'), 'utf8'))

// 上げる前に、要るファイルがそろっているかを見る。
for (const f of ['forms.json', 'golden/codex/commands/updates.jsonl', 'golden/codex/commands/items.json', 'golden/codex/commands/home/.codex/sessions/2026/01/01/rollout-2026-01-01T00-00-00-00000000-0000-4000-8000-000000000001.jsonl']) {
  if (!fs.existsSync(path.join(OUT, f)) || fs.statSync(path.join(OUT, f)).size === 0) problems.push(`${f} が無い`)
}
if (problems.length > 0) console.error(problems.join('\n'))
process.exit(problems.length > 0 ? 1 : 0)
