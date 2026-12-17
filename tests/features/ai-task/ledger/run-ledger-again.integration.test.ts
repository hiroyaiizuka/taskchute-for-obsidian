/**
 * AI tasks off and on again in one window, by each way there is to do it
 * (LEV-563): the setting, the license, and the plugin switched off for longer
 * than a reload. Another Obsidian held the lock and has just closed, and the AI
 * of its terminal goes on in its broker.
 *
 * Real: the managers createAiTaskManager builds, and the ledger files in a
 * home of the test's own. Fake: Obsidian, and the other Obsidian, which is a
 * line in the lock with a process that is alive.
 */

import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs'
import os from 'os'
import { join } from 'path'
import { createAiTaskManager, type AiTaskPluginLike } from '@/features/ai-task'
import { syncAiTaskManagerToLicense } from '@/features/ai-task/licenseGate'
import { ledgerFiles, type LedgerFiles } from '@/features/ai-task/ledger/runLedgerFile'
import type { RunLedger } from '@/features/ai-task/ledger/RunLedger'
import type { AiTaskManager } from '@/features/ai-task/services/AiTaskManager'
import {
  forgetRetainedAiTaskManager,
  scheduleAiTaskManagerHotReloadHandoff,
} from '@/features/ai-task/services/AiTaskRuntimeLease'
import { AiTaskToggleGuard, handleAiTaskEnabledToggle } from '@/settings/services/aiTaskLifecycle'
import type { PluginWithSettings } from '@/settings/pluginWithSettings'
import { createFakeLicenseManager, type FakeLicenseManager } from '@tests/features/license/fakeLicenseManager'
import { waitUntil } from '../brokerTestUtils'

type Plugin = AiTaskPluginLike & PluginWithSettings & { licenseManager: FakeLicenseManager }

const THEIRS = {
  runId: 'of the other',
  taskId: 'task-1',
  mode: 'terminal',
  status: 'running',
  startedAt: new Date(Date.now() - 60_000).toISOString(),
  endedAt: null,
  log: null,
}

describe('AI tasks off and on again while the terminal of another Obsidian runs (LEV-563)', () => {
  jest.setTimeout(30_000)

  let root: string
  let files: LedgerFiles
  let app: object
  let managers: AiTaskManager[]

  const makePlugin = (): Plugin =>
    ({
      app,
      settings: { aiTaskEnabled: true },
      saveSettings: async () => undefined,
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
      aiTaskManagersPendingDisposal: new Set(),
      _log: () => undefined,
    }) as unknown as Plugin

  const created = (plugin: Plugin): AiTaskManager => {
    const manager = plugin.aiTaskManager
    if (!manager) throw new Error('No AI task manager')
    managers.push(manager)
    return manager
  }

  const ledgerText = (): string => readFileSync(files.ledger, 'utf8')

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(os.tmpdir(), 'taskchute-ledger-again-')))
    const home = join(root, 'home')
    const vault = join(root, 'vault')
    for (const dir of [home, vault]) mkdirSync(dir)
    jest.spyOn(os, 'homedir').mockReturnValue(home)
    if (os.homedir() !== home) throw new Error(`Refusing to run against the home folder ${os.homedir()}`)
    app = {
      vault: { adapter: { getBasePath: () => vault }, cachedRead: async () => '', getAbstractFileByPath: () => null },
      metadataCache: { getFileCache: () => ({ frontmatter: {} }) },
      fileManager: {},
      workspace: { onLayoutReady: (ready: () => void) => ready() },
    }
    managers = []
    files = ledgerFiles(home, vault)
    mkdirSync(files.folder, { recursive: true })
    writeFileSync(files.ledger, JSON.stringify({ schemaVersion: 1, updatedAt: new Date().toISOString(), runs: [THEIRS] }))
    writeFileSync(files.lock, `\n${JSON.stringify({ token: 'other', after: '', pid: process.ppid })}`)
  })

  afterEach(async () => {
    for (const manager of managers) {
      forgetRetainedAiTaskManager(manager)
      await manager.disposeAndWait()
    }
    jest.restoreAllMocks()
    rmSync(root, { recursive: true, force: true })
  })

  test.each([
    ['the setting', async (plugin: Plugin) => {
      const guard = new AiTaskToggleGuard()
      await handleAiTaskEnabledToggle(plugin, guard, false)
      await handleAiTaskEnabledToggle(plugin, guard, true)
      return created(plugin)
    }],
    ['the license', async (plugin: Plugin) => {
      plugin.licenseManager.setActive(false)
      await syncAiTaskManagerToLicense(plugin)
      plugin.licenseManager.setActive(true)
      await syncAiTaskManagerToLicense(plugin)
      return created(plugin)
    }],
    ['the plugin, for longer than a reload', async (plugin: Plugin) => {
      const old = created(plugin)
      scheduleAiTaskManagerHotReloadHandoff(old, undefined, 0)
      await waitUntil(() => old.isDisposed(), 'the plugin let its AI tasks go')
      const next = makePlugin()
      next.aiTaskManager = createAiTaskManager(next)
      return created(next)
    }],
  ])('by %s', async (_way, offAndOn) => {
    const plugin = makePlugin()
    plugin.aiTaskManager = createAiTaskManager(plugin)
    const first = created(plugin)
    await (first as unknown as { ledger: RunLedger }).ledger.ready()
    rmSync(files.lock)
    const before = ledgerText()

    const again = await offAndOn(plugin)

    expect(again).not.toBe(first)
    await waitUntil(() => ledgerText() !== before, 'the new ledger wrote')
    expect((JSON.parse(ledgerText()) as { runs: unknown[] }).runs).toEqual([THEIRS])
  })
})
