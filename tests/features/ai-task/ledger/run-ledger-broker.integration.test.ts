/**
 * What the run ledger says when AI tasks are switched off (LEV-563).
 * Real: the manager as the plugin makes it, the broker, the PTY, the processes
 * and the ledger in a temporary home. Fake: Obsidian and the CLI.
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import { TFile } from 'obsidian'
import { createAiTaskManager, type AiTaskPluginLike } from '@/features/ai-task'
import { ledgerFiles, type LedgerFiles } from '@/features/ai-task/ledger/runLedgerFile'
import type { LedgerRun } from '@/features/ai-task/ledger/runLedgerFormat'
import type { AiTaskManager } from '@/features/ai-task/services/AiTaskManager'
import { forgetRetainedAiTaskManager } from '@/features/ai-task/services/AiTaskRuntimeLease'
import type { AiRunMode } from '@/features/ai-task/types'
import { createFakeLicenseManager } from '@tests/features/license/fakeLicenseManager'
import { isAlive, waitUntil } from '@tests/features/ai-task/brokerTestUtils'
import { describePosix } from '@tests/support/platform'

/** Each case takes seconds; raise it to look for a race. */
const ROUNDS = 1
const CLI = `
const fs = require('fs')
const ignore = fs.existsSync(__dirname + '/ignore-signals')
for (const s of ['SIGTERM', 'SIGHUP', 'SIGINT']) process.on(s, () => { if (!ignore) process.exit(143) })
fs.writeFileSync(__dirname + '/pid-' + process.pid, '')
console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'sess-1' }))
setTimeout(() => {}, 600000)
`

describePosix('AI tasks are switched off while an AI runs (LEV-563)', () => {
  jest.setTimeout(60_000)
  const shell = process.env.SHELL
  let root: string
  let files: LedgerFiles
  let managers: AiTaskManager[]
  /** How many AIs were alive each time the ledger said that they had ended. */
  let aliveWhenEnded: number[]

  const bin = (name: string) => path.join(root, 'bin', name)
  const pids = () =>
    fs.readdirSync(path.join(root, 'bin')).filter((name) => name.startsWith('pid-')).map((name) => Number(name.slice(4)))
  const read = (file: string) => (JSON.parse(fs.readFileSync(file, 'utf8')) as { runs: LedgerRun[] }).runs
  const runs = () => read(files.ledger)
  const isLocked = () => fs.existsSync(files.lock)

  const brokerOf = (manager: AiTaskManager) =>
    (manager as unknown as { deps: { terminal: { dispatcher: { broker: {
      lastAuthenticatedDescriptor: { pid: number }
      options: { shutdownTimeoutMs?: number }
    } } } } }).deps.terminal.dispatcher.broker

  const makeManager = (): AiTaskManager => {
    const manager = createAiTaskManager({
      app: {
        vault: {
          adapter: { getBasePath: () => path.join(root, 'vault') },
          cachedRead: async () => '## Prompt\n\nDo the thing\n',
          getAbstractFileByPath: () => null,
        },
        workspace: { onLayoutReady: (ready: () => void) => ready() },
        metadataCache: { getFileCache: () => ({ frontmatter: { ai_task: true } }) },
        fileManager: {},
      },
      settings: { aiTaskEnabled: true, aiTaskClaudePath: bin('claude') },
      pathManager: {
        getTaskFolderPath: () => 'TaskChute/Task',
        getProjectFolderPath: () => null,
        getLogDataPath: () => 'TaskChute/Log',
        getReviewDataPath: () => 'TaskChute/Review',
        ensureFolderExists: async () => undefined,
        getAiLogsPath: () => 'TaskChute/AI/Logs',
        getAiLogsMonthPath: (month: string) => `TaskChute/AI/Logs/${month}`,
      },
      licenseManager: createFakeLicenseManager(),
    } as unknown as AiTaskPluginLike)
    if (!manager) throw new Error('no manager')
    managers.push(manager)
    // A CLI that ignores signals takes most of the real 2.5 s; a busy machine goes past it.
    brokerOf(manager).options.shutdownTimeoutMs = 20_000
    return manager
  }

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lev563-broker-')))
    for (const name of ['vault', 'bin']) fs.mkdirSync(path.join(root, name))
    files = ledgerFiles(os.homedir(), path.join(root, 'vault'))
    fs.writeFileSync(bin('cli.js'), CLI)
    fs.writeFileSync(bin('claude'), `#!/bin/sh\nexec '${process.execPath}' '${bin('cli.js')}' "$@"\n`, { mode: 0o755 })
    process.env.SHELL = '/bin/sh'
    managers = []
    aliveWhenEnded = []
    const rename = fs.renameSync
    jest.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (to === files.ledger && read(String(from)).some((run) => run.endedAt !== null)) {
        aliveWhenEnded.push(pids().filter(isAlive).length)
      }
      rename(from, to)
    })
  })

  afterEach(async () => {
    for (const manager of managers) {
      forgetRetainedAiTaskManager(manager)
      await manager.disposeAndWait().catch(() => undefined)
    }
    for (const pid of pids().filter(isAlive)) process.kill(pid, 'SIGKILL')
    process.env.SHELL = shell
    jest.restoreAllMocks()
    fs.rmSync(root, { recursive: true, force: true })
  })

  const startAi = async (manager: AiTaskManager, mode: AiRunMode): Promise<string> => {
    const note = new TFile()
    Object.assign(note, { path: 'TaskChute/Task/Task.md', basename: 'Task', extension: 'md' })
    const { id } = await manager.startRun(note, { mode })
    await waitUntil(() => pids().length > 0 && manager.getRun(id)?.pid !== undefined, 'the AI runs')
    expect(runs()).toMatchObject([{ runId: id, status: 'running', endedAt: null }])
    return id
  }

  for (const mode of ['terminal', 'headless'] as const) {
    for (const ignores of [false, true]) {
      test.each(Array.from({ length: ROUNDS }, (_, i) => i))(
        `${mode}, ${ignores ? 'ignores' : 'obeys'} signals: cut off, said only once it was gone (#%i)`,
        async () => {
          if (ignores) fs.writeFileSync(bin('ignore-signals'), '')
          const manager = makeManager()
          const runId = await startAi(manager, mode)
          manager.dispose()
          expect(runs()[0].status).toBe('running')
          await waitUntil(() => runs()[0].endedAt !== null, 'the ledger says it ended', 30_000)
          expect(runs()).toMatchObject([{ runId, status: 'interrupted', log: 'none' }])
          expect(aliveWhenEnded).toEqual([0])
          await waitUntil(() => !isLocked(), 'the lock is given back')
        },
      )
    }
  }

  test.each(Array.from({ length: ROUNDS }, (_, i) => i))(
    'the broker died first: the AI it left stays running, and the lock is given back (#%i)',
    async () => {
      fs.writeFileSync(bin('ignore-signals'), '')
      const manager = makeManager()
      await startAi(manager, 'terminal')
      process.kill(brokerOf(manager).lastAuthenticatedDescriptor.pid, 'SIGKILL')
      // Fails or not by whether the broker had told the AI's process id in time.
      await manager.disposeAndWait().catch(() => undefined)
      await waitUntil(() => !isLocked(), 'the lock is given back')
      expect(runs()[0]).toMatchObject({ status: 'running', endedAt: null })
      expect(aliveWhenEnded).toEqual([])
    },
  )

  test.each((['terminal', 'headless'] as const).flatMap((mode) => Array.from({ length: ROUNDS }, (_, i) => [mode, i] as const)))(
    'on again at once, %s: one writer, and no AI said to have ended while it lived (#%i)',
    async (mode) => {
      const old = makeManager()
      const first = await startAi(old, mode)
      old.dispose()
      forgetRetainedAiTaskManager(old)
      makeManager()
      await waitUntil(() => runs()[0].endedAt !== null, 'the new one settled it')
      const said = runs()
      await old.disposeAndWait().catch(() => undefined)
      await new Promise((resolve) => setTimeout(resolve, 100))
      expect(runs()).toEqual(said)
      expect(said).toMatchObject([{ runId: first, status: 'interrupted', log: 'none' }])
      expect(aliveWhenEnded[0]).toBe(0)
      expect(isLocked()).toBe(true)
    },
  )
})
