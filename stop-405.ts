// @ts-nocheck
/** Real broker, PTY, bootstrap and shell; fake vault and CLI. What the note says when a running session is stopped or AI tasks go off. */
import fs from 'fs'
import os from 'os'
import path from 'path'
import { TFile } from 'obsidian'
import { createAiTaskManager } from '@/features/ai-task'
import { forgetRetainedAiTaskManager } from '@/features/ai-task/services/AiTaskRuntimeLease'
import { createFakeLicenseManager } from '@tests/features/license/fakeLicenseManager'
import { isAlive, waitUntil } from '@tests/features/ai-task/brokerTestUtils'
const out = (row) => fs.appendFileSync(process.env.PROBE_OUT, JSON.stringify({ tree: process.env.PROBE_TREE, ...row }) + '\n')
const CLI = `const fs=require('fs');for(const s of ['SIGTERM','SIGHUP','SIGINT'])process.on(s,()=>process.exit(143));process.on('SIGUSR1',()=>process.exit(0));fs.writeFileSync(__dirname+'/pid-'+process.pid,'');console.log('CLI SAID HELLO');setTimeout(()=>{},600000)`
let root, managers, notes, store
const note = Object.assign(new TFile(), { path: 'T/Plan.md', basename: 'Plan', extension: 'md' })
const pids = () => fs.readdirSync(path.join(root, 'bin')).filter((n) => n.startsWith('pid-')).map((n) => Number(n.slice(4)))
const make = () => {
  const file = (p) => Object.assign(new TFile(), { path: p, basename: p.split('/').pop().replace('.md', ''), extension: 'md' })
  const m = createAiTaskManager({
    app: {
      appId: 'probe',
      loadLocalStorage: (k) => (store.has(k) ? JSON.parse(store.get(k)) : null),
      saveLocalStorage: (k, v) => (v === null ? store.delete(k) : store.set(k, JSON.stringify(v))),
      vault: {
        adapter: { getBasePath: () => path.join(root, 'vault') }, cachedRead: async () => '## Prompt\n\nx\n',
        create: async (p, c) => { notes.set(p, c) }, read: async (f) => notes.get(f.path), on: () => ({}), offref: () => undefined,
        getAbstractFileByPath: (p) => (p === 'T/Plan.md' ? note : notes.has(p) ? file(p) : null),
      },
      workspace: { onLayoutReady: (r) => r() }, metadataCache: { getFileCache: () => ({ frontmatter: { ai_task: true } }) }, fileManager: {},
    },
    settings: { aiTaskEnabled: true, aiTaskClaudePath: path.join(root, 'bin/claude') },
    pathManager: { getTaskFolderPath: () => 'T', getProjectFolderPath: () => null, getLogDataPath: () => 'L', getReviewDataPath: () => 'R', ensureFolderExists: async () => undefined, getAiLogsPath: () => 'Logs', getAiLogsMonthPath: (x) => `Logs/${x}` },
    licenseManager: createFakeLicenseManager(),
  })
  managers.push(m)
  return m
}
const noteRows = () => [...notes.values()].map((c) => ['status', 'exit_code', 'error'].map((k) => (new RegExp(`^${k}: (.*)$`, 'm').exec(c) ?? [])[0]).filter(Boolean).join(' | '))
const tempFiles = () => fs.readdirSync(os.tmpdir()).filter((n) => /^taskchute-.*(cli-exit|\.log)$/.test(n)).map((n) => n.replace(/[0-9a-f-]{20,}/g, 'ID'))
beforeEach(() => {
  if (process.env.RC) fs.writeFileSync(path.join(os.homedir(), '.zshenv'), 'skip_global_compinit=1\n')
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'r1-')))
  for (const n of ['vault', 'bin']) fs.mkdirSync(path.join(root, n))
  fs.writeFileSync(path.join(root, 'bin/cli.js'), CLI)
  fs.writeFileSync(path.join(root, 'bin/claude'), `#!/bin/sh\nexec '${process.execPath}' '${path.join(root, 'bin/cli.js')}' "$@"\n`, { mode: 0o755 })
  managers = []; notes = new Map(); store = new Map()
})
afterEach(async () => {
  for (const m of managers) { forgetRetainedAiTaskManager(m); await m.disposeAndWait().catch(() => undefined) }
  for (const p of pids().filter(isAlive)) process.kill(p, 'SIGKILL')
})
jest.setTimeout(40000)
const shells = (process.env.S ?? 'ksh,zsh,bash,dash,sh').split(',').map((s) => `/bin/${s}`)
const hows = (process.env.H ?? 'stop').split('|')
const times = [...Array(Number(process.env.N ?? 3)).keys()]
test.each(shells.flatMap((s) => hows.flatMap((h) => times.map((i) => [s, h, i]))))('%s: %s #%i', async (shell, how) => {
  process.env.SHELL = shell
  let m = make()
  const prepared = await m.prepareSessionRun(note, { host: 'claude', mode: 'brainstorm', modelId: '', effort: 'automatic', session: { cwd: root, prompt: 'plan' } })
  const { id } = await m.startPreparedRun(prepared)
  await waitUntil(() => pids().length > 0, 'the CLI runs', 15000).catch((error) => {
    for (const n of fs.readdirSync(os.tmpdir()).filter((x) => /^taskchute-.*\.log$/.test(x))) process.stdout.write('SCREEN ' + JSON.stringify(fs.readFileSync(path.join(os.tmpdir(), n), 'utf8').slice(-1500)) + '\n')
    throw error
  })
  await new Promise((r) => setTimeout(r, 300))
  const trail = []
  const t0 = Date.now()
  const watch = (mm) => mm.onChange((r, c) => trail.push(`${Date.now() - t0}ms ${r.status}${r.cliEndedAt ? '+cliEnded' : ''} ${c}`))
  watch(m)
  const exitFile = path.join(os.tmpdir(), `taskchute-${id}.cli-exit`)
  const said = () => { try { return fs.readFileSync(exitFile, 'utf8').slice(-60) } catch { return 'GONE' } }
  let fileAfter
  if (how === 'CLI ends unseen, stop') {
    process.kill(pids()[0], 'SIGUSR1')
    const until = Date.now() + 5000
    while (!/^\d+ \d+\n$/.test(said()) && Date.now() < until) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5)
    trail.push(`file ${JSON.stringify(said())}`)
    m.stopRun(id)
    await waitUntil(() => trail.some((x) => x.endsWith('persisted')), 'persisted', 20000)
  } else if (how === 'CLI ends, seen, stop') {
    process.kill(pids()[0], 'SIGUSR1')
    await waitUntil(() => trail.some((x) => x.includes('+cliEnded')), 'seen', 10000)
    m.stopRun(id)
    await waitUntil(() => trail.some((x) => x.endsWith('persisted')), 'persisted', 20000)
  } else if (how === 'stop, reload') {
    m.stopRun(id)
    m.prepareForRendererReload()
    await new Promise((r) => setTimeout(r, 1500))
    fileAfter = said()
    m = make(); watch(m)
    await waitUntil(() => trail.some((x) => x.endsWith('persisted')), 'persisted', 20000).catch(() => trail.push('never persisted'))
  } else if (how === 'stop') {
    m.stopRun(id)
    await waitUntil(() => trail.some((x) => x.endsWith('persisted')), 'persisted', 20000)
  } else {
    if (how === 'stop, off, on again') m.stopRun(id)
    await m.disposeAndWait().catch(() => undefined)
    forgetRetainedAiTaskManager(m)
    fileAfter = said()
    trail.push(`off; files ${tempFiles()}`)
    m = make(); watch(m)
    await waitUntil(() => trail.some((x) => x.endsWith('persisted')), 'persisted', 20000).catch(() => trail.push('never persisted'))
  }
  await new Promise((r) => setTimeout(r, 200))
  const r = m.getRun(id)
  out({ shell, how, fileAfter, notes: noteRows(), record: r && { status: r.status, exitCode: r.exitCode, cliEnded: r.cliEndedAt !== undefined }, files: tempFiles(), trail })
})
