// 使い方: node run.mjs <出力先>
// Obsidian の代わりの親プロセス（製品の NodeProcessGateway と AcpClient）から本物のアダプターと CLI を起こし、
// 親を SIGKILL した後に、どのプロセスがいつまで残るかを測る。API は 127.0.0.1 のにせ物だけ。
import { spawn, execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { startFakeApi, startRefusingProxy } from './lib/fake-api.mjs'

if (process.argv.length !== 3) { console.error('使い方: node run.mjs <出力先>'); process.exit(2) }
const HERE = import.meta.dirname
const OUT = path.resolve(process.argv[2])
fs.mkdirSync(OUT, { recursive: true })
const WORK = fs.mkdtempSync(path.join(OUT, 'work-'))
const DRY = process.env.PROBE_FAKE_CLI ?? '' // 手元で流れだけ見る時の、にせの CLI の置き場
const WAIT_MS = Number(process.env.PROBE_WAIT_MS ?? 60000)
const NODE_DIR = path.dirname(process.execPath)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ---- 入れる
const npmDir = path.join(WORK, 'npm')
const install = { ok: true }
if (!DRY) {
  fs.mkdirSync(npmDir)
  for (const f of ['package.json', 'package-lock.json']) fs.copyFileSync(path.join(HERE, 'npm', f), path.join(npmDir, f))
  const home = fs.mkdtempSync(path.join(WORK, 'npm-home-'))
  execFileSync('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: npmDir, stdio: ['ignore', 'inherit', 'inherit'], env: { PATH: `${NODE_DIR}:/usr/bin:/bin`, HOME: home } })
}
const modules = DRY ? null : path.join(npmDir, 'node_modules')
const adapterOf = (host) => {
  const name = host === 'claude' ? 'claude-agent-acp' : 'codex-acp'
  return path.join(DRY ? path.join(DRY, `../npm-${host}/node_modules`) : modules, '@agentclientprotocol', name, 'dist/index.js')
}
if (!DRY) {
  const version = (name) => JSON.parse(fs.readFileSync(path.join(modules, name, 'package.json'), 'utf8')).version
  install.versions = Object.fromEntries(['@agentclientprotocol/claude-agent-acp', '@agentclientprotocol/codex-acp', '@anthropic-ai/claude-agent-sdk', '@openai/codex'].map((n) => [n, version(n)]))
  const lock = JSON.parse(fs.readFileSync(path.join(npmDir, 'package-lock.json'), 'utf8')).packages
  install.packagesWithInstallScript = Object.entries(lock).filter(([, p]) => p.hasInstallScript).map(([n]) => n)
  const suffix = `${process.platform}-${process.arch}`
  install.cliPackages = [`@anthropic-ai/claude-agent-sdk-${suffix}`, `@openai/codex-${suffix}`].map((n) => ({ name: n, installed: fs.existsSync(path.join(modules, n)) }))
  install.ok = install.cliPackages.every((p) => p.installed)
}

// ---- プロセスの一覧
const execAsync = promisify(execFile) // 測っている間、消えた時刻を見る側を止めない
const table = async () => (await execAsync('ps', ['-axo', 'pid=,ppid=,pgid=,stat=,lstart=,command='], { maxBuffer: 1 << 26 })).stdout.split('\n').flatMap((line) => {
  const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\w+\s+\w+\s+\d+\s+[\d:]+\s+\d+)\s+(.*)$/.exec(line)
  return m ? [{ pid: +m[1], ppid: +m[2], pgid: +m[3], stat: m[4], born: m[5], cmd: m[6] }] : []
})
const descend = async (root) => {
  const all = await table(); const found = []
  const walk = (pid) => all.filter((p) => p.ppid === pid).forEach((p) => { found.push(p); walk(p.pid) })
  walk(root)
  // 1秒ごとに生まれて消える sleep と date は、数えない。
  return found.filter((p) => !/^(\/\S*\/)?(sleep|date)\b/.test(p.cmd) && !/^\(?(sleep|date|ps)\)?$/.test(p.cmd))
}
const roleOf = (cmd) => /written-by-tool|tool\.cjs/.test(cmd) ? '道具' : /(claude-agent-acp|codex-acp)\/dist\/index\.js/.test(cmd) ? 'アダプター' : /claude|codex/i.test(cmd) ? 'CLI' : 'そのほか'
const label = (cmd) => cmd.replaceAll(WORK, '<work>').slice(0, 160)
const outsidePeers = async (pids) => {
  try {
    const text = (await execAsync('lsof', ['-nP', '-a', '-iTCP', '-p', pids.join(','), '-Fn'])).stdout
    return text.split('\n').flatMap((l) => { const m = /^n.*->(.+):\d+$/.exec(l); return m && !/^(127\.|\[::1\])/.test(m[1]) ? [m[1]] : [] })
  } catch { return [] }
}

// ---- 1回分
async function measure(host, state, ending, turn) {
  const name = `${host}-${state}-${ending}-${turn}`
  const run = path.join(WORK, name); const vault = path.join(run, 'vault'); const home = path.join(run, 'home'); const codexHome = path.join(home, '.codex')
  for (const d of [vault, codexHome]) fs.mkdirSync(d, { recursive: true })
  const written = path.join(vault, 'written-by-tool.md')
  const command = `i=0; while [ $i -lt 90 ]; do date +%s >> "${written}"; sleep 1; i=$((i+1)); done`
  const log = []; const outside = {}; let kept = 0
  const api = await startFakeApi({ command, askFirst: state === 'permission', log, keepBody: (b) => { if (kept < 3) fs.writeFileSync(path.join(run, `api-request-${++kept}.json`), JSON.stringify(b, null, 1)) } })
  const proxy = await startRefusingProxy(outside)
  const base = `http://127.0.0.1:${api.port}`
  fs.writeFileSync(path.join(codexHome, 'config.toml'), [
    'model_provider = "probe"', 'cli_auth_credentials_store = "file"', 'check_for_update_on_startup = false',
    '[analytics]', 'enabled = false', '[feedback]', 'enabled = false',
    '[model_providers.probe]', 'name = "probe"', `base_url = "${base}/v1"`, 'env_key = "PROBE_DUMMY"', 'wire_api = "responses"', 'requires_openai_auth = false', 'supports_websockets = false', 'request_max_retries = 0', 'stream_max_retries = 0', ''].join('\n'))
  const via = `http://127.0.0.1:${proxy.port}`
  const env = {
    PATH: `${NODE_DIR}:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: home, USERPROFILE: home, TMPDIR: run, SHELL: '/bin/bash', LANG: 'en_US.UTF-8',
    HTTP_PROXY: via, HTTPS_PROXY: via, ALL_PROXY: via, http_proxy: via, https_proxy: via, all_proxy: via, NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost',
    ANTHROPIC_BASE_URL: base, ANTHROPIC_API_KEY: 'dummy', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1', DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1',
    CODEX_HOME: codexHome, PROBE_DUMMY: 'dummy',
    ...(DRY ? { FAKE_CLI_MODE: 'plain', FAKE_CLI_LOG: path.join(run, 'cli.log'), [host === 'claude' ? 'CLAUDE_CODE_EXECUTABLE' : 'CODEX_PATH']: path.join(DRY, `fake-${host}.cjs`) } : {}),
  }
  const mode = DRY || host === 'claude' ? null : state === 'permission' ? 'workspace-write' : 'agent-full-access'
  const text = state === 'idle' ? '' : DRY ? (state === 'tool' ? 'replying' : 'permission') : 'RUN_TOOL'
  const ready = path.join(run, 'ready.json')
  const parent = spawn(process.execPath, [path.join(HERE, 'lib/parent.cjs'), adapterOf(host), JSON.stringify(mode), state, text, vault, ready], { env, cwd: vault, stdio: ['pipe', 'ignore', fs.openSync(path.join(run, 'parent.err'), 'w')] })
  parent.stdin.on('error', () => undefined)
  const limit = Date.now() + 70000
  while (!fs.existsSync(ready) && parent.exitCode === null && Date.now() < limit) await sleep(50)
  const got = fs.existsSync(ready) ? JSON.parse(fs.readFileSync(ready, 'utf8')) : { failed: '準備が終わらない' }
  const kids = await descend(parent.pid)
  const peers = new Set(kids.length > 0 ? await outsidePeers(kids.map((k) => k.pid)) : [])
  const result = { name, host, state, ending, reached: !got.failed, detail: got, processes: kids.map((k) => ({ role: roleOf(k.cmd), pid: k.pid, pgid: k.pgid, cmd: label(k.cmd) })) }
  if (!got.failed) {
    const t0 = Date.now()
    if (ending === 'crash') process.kill(parent.pid, 'SIGKILL')
    else parent.stdin.write(`${ending}\n`)
    const gone = new Map(); let zombies = new Set(); let watching = true
    const zombieWatch = (async () => { while (watching) { await sleep(1000); zombies = new Set((await table()).filter((p) => p.stat.startsWith('Z')).map((p) => p.pid)) } })()
    while (Date.now() - t0 < WAIT_MS && gone.size < kids.length) {
      // 親に拾われないゾンビは、もう動いていないので、消えた物とする。
      for (const k of kids) {
        if (gone.has(k.pid)) continue
        let alive = !zombies.has(k.pid)
        if (alive) try { process.kill(k.pid, 0) } catch { alive = false }
        if (!alive) gone.set(k.pid, Date.now() - t0)
      }
      await sleep(10)
    }
    watching = false; await zombieWatch
    await sleep(1500) // 止まった後の書き込みが無い事を見る
    result.observedMs = Date.now() - t0
    result.goneAfterMs = kids.map((k) => ({ role: roleOf(k.cmd), ms: gone.get(k.pid) ?? null }))
    result.lastWriteMs = fs.readdirSync(vault).filter((f) => f.startsWith('written-by')).map((f) => ({ file: f, ms: Math.round(fs.statSync(path.join(vault, f)).mtimeMs - t0) }))
  }
  // 後片付け。控えた pid のうち、生まれた時刻と命令が同じ物だけ。
  const now = new Map((await table()).map((p) => [p.pid, p]))
  const left = kids.filter((k) => now.get(k.pid)?.born === k.born && now.get(k.pid)?.cmd === k.cmd && !now.get(k.pid).stat.startsWith('Z'))
  for (const k of left) try { process.kill(k.pid, 'SIGKILL') } catch { /* 今消えた */ }
  if (parent.exitCode === null && parent.signalCode === null) parent.kill('SIGKILL')
  result.endedByHarness = left.map((k) => roleOf(k.cmd))
  result.apiRequests = log; result.outsideViaProxy = outside; result.outsidePeersDirect = [...peers]
  api.close(); proxy.close()
  fs.writeFileSync(path.join(OUT, `${name}.json`), JSON.stringify(result, null, 2))
  console.log(`${name}: ${got.failed ? `到達せず (${got.failed})` : JSON.stringify(result.goneAfterMs)}`)
  return result
}

const PLAN = DRY ? [['tool', 'crash', 1], ['tool', 'stop', 1], ['tool', 'quit', 1], ['permission', 'crash', 1]] : [['tool', 'crash', 1], ['tool', 'crash', 2], ['tool', 'crash', 3], ['tool', 'stop', 1], ['tool', 'quit', 1], ['idle', 'crash', 1], ['permission', 'crash', 1]]
const perHost = async (host) => { const all = []; for (const [state, ending, turn] of PLAN) all.push(await measure(host, state, ending, turn)); return all }
const results = install.ok ? (await Promise.all([perHost('claude'), perHost('codex')])).flat() : []

const ms = (r, role) => {
  const all = (r.goneAfterMs ?? []).filter((g) => g.role === role)
  if (all.length === 0) return '–'
  return all.some((g) => g.ms === null) ? `残る（${Math.round(r.observedMs / 1000)}秒まで見た）` : `${Math.max(...all.map((g) => g.ms))}`
}
const outsideTotal = {}
for (const r of results) for (const [h, n] of Object.entries(r.outsideViaProxy)) outsideTotal[h] = (outsideTotal[h] ?? 0) + n
const direct = [...new Set(results.flatMap((r) => r.outsidePeersDirect))]
const summary = [
  `# 落ちた後に残るプロセス（${process.platform} ${process.arch}, Node ${process.version}${DRY ? ', にせの CLI' : ''}）`, '',
  install.versions ? `版: ${Object.entries(install.versions).map(([n, v]) => `${n} ${v}`).join(' / ')}` : '版: –',
  install.ok ? '' : `CLI 本体が入っていません: ${install.cliPackages.filter((p) => !p.installed).map((p) => p.name).join(', ')}`,
  `postinstall のあるパッケージ: ${install.packagesWithInstallScript?.join(', ') || 'なし'}`, '',
  '| 回 | 到達 | アダプター ms | CLI ms | 道具 ms | そのほか ms | 最後の書き込み ms |', '|---|---|---|---|---|---|---|',
  ...results.map((r) => `| ${r.name} | ${r.reached ? 'した' : `せず: ${String(r.detail.failed).replace(/[|\n]/g, ' ').slice(0, 120)}`} | ${ms(r, 'アダプター')} | ${ms(r, 'CLI')} | ${ms(r, '道具')} | ${ms(r, 'そのほか')} | ${(r.lastWriteMs ?? []).map((w) => w.ms).join(', ') || '–'} |`), '',
  `外への要求（proxy で断った）: ${Object.values(outsideTotal).reduce((a, b) => a + b, 0)} 件 ${JSON.stringify(outsideTotal)}`,
  `proxy を通らない外への接続（終わらせる直前に1回見た）: ${direct.length} 件 ${direct.join(', ')}`, ''].join('\n')
fs.writeFileSync(path.join(OUT, 'summary.md'), summary)
fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify({ platform: process.platform, arch: process.arch, node: process.version, install, results }, null, 2))
console.log(summary)
process.exit(install.ok ? 0 : 1)
