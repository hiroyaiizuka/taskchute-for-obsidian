/**
 * Reads TCO_TASK_ID and TCO_RUN_ID from inside the processes AI tasks start.
 *
 * Real: the manager createAiTaskManager builds, the environment, the terminal
 * broker, the PTY, the user's login shell with its startup files, and every
 * spawn. Fake: Obsidian, and the AI CLI, which writes down what it can read.
 */

import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs'
import os from 'os'
import { join } from 'path'
import { TFile } from 'obsidian'
import { createAiTaskManager, type AiTaskPluginLike } from '@/features/ai-task'
import type { AiTaskManager } from '@/features/ai-task/services/AiTaskManager'
import { forgetRetainedAiTaskManager } from '@/features/ai-task/services/AiTaskRuntimeLease'
import type { AiRunRecord } from '@/features/ai-task/types'
import { describePosix, resolveBinary } from '@tests/support/platform'
import { createFakeLicenseManager } from '../license/fakeLicenseManager'
import { waitUntil } from './brokerTestUtils'

/** One line of what the fake CLI saw. A variable that is not set is null. */
interface Seen {
  label: string
  taskId: string | null
  runId: string | null
  startupFiles: string
}

const FAKE_CLI_SOURCE = `
const fs = require('fs')
const env = process.env
const argv = process.argv.slice(2)
fs.appendFileSync(__dirname + '/seen.jsonl', JSON.stringify({
  label: argv.includes('--resume') ? 'resume' : argv[0] === 'typed' ? 'typed' : 'start',
  taskId: env.TCO_TASK_ID ?? null,
  runId: env.TCO_RUN_ID ?? null,
  startupFiles: env.SEEN_STARTUP_FILES ?? '',
}) + '\\n')
console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'sess-1' }))
console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok' }))
`

const ENV_KEYS = ['HOME', 'ZDOTDIR', 'SHELL', 'TCO_TASK_ID', 'TCO_RUN_ID'] as const

describePosix('ids read by the processes of AI tasks', () => {
  jest.setTimeout(60_000)

  const savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]))
  // zsh is the macOS default; bash stands in where zsh is not installed.
  const shell = resolveBinary('zsh') ?? '/bin/bash'
  const startupFiles = shell.endsWith('zsh') ? 'zprofile,zshrc' : 'bash_profile'
  let root: string
  let cli: string
  let frontmatter: Record<string, unknown>
  let manager: AiTaskManager

  const seen = (): Seen[] =>
    existsSync(join(root, 'bin', 'seen.jsonl'))
      ? readFileSync(join(root, 'bin', 'seen.jsonl'), 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line) as Seen)
      : []

  const waitForSeen = (count: number) =>
    waitUntil(() => seen().length >= count, `the fake CLI ran ${String(count)} times`)

  const waitForEnd = (record: AiRunRecord) =>
    waitUntil(() => record.endedAt !== undefined, `${record.id} ended`)

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(os.tmpdir(),'taskchute-run-env-')))
    const home = join(root, 'home')
    for (const dir of [home, join(root, 'vault'), join(root, 'bin')]) mkdirSync(dir)

    const note = (name: string) =>
      `export SEEN_STARTUP_FILES="\${SEEN_STARTUP_FILES:+$SEEN_STARTUP_FILES,}${name}"\n`
    writeFileSync(
      join(home, '.zprofile'),
      `${note('zprofile')}export PATH="$HOME/.local/bin:$PATH"\n`,
    )
    writeFileSync(
      join(home, '.zshrc'),
      `${note('zshrc')}export EDITOR=vim\nalias ll='ls -l'\nautoload -Uz compinit && compinit -D\nPROMPT='%~ %# '\n`,
    )
    writeFileSync(
      join(home, '.bash_profile'),
      `${note('bash_profile')}export PATH="$HOME/.local/bin:$PATH"\n`,
    )

    writeFileSync(join(root, 'bin', 'fake-cli.js'), FAKE_CLI_SOURCE)
    cli = join(root, 'bin', 'claude')
    writeFileSync(
      cli,
      `#!/bin/sh\nexec '${process.execPath}' '${join(root, 'bin', 'fake-cli.js')}' "$@"\n`,
      { mode: 0o755 },
    )

    process.env.HOME = home
    process.env.SHELL = shell
    delete process.env.ZDOTDIR
    // What Obsidian would inherit when it is opened from inside another run.
    process.env.TCO_TASK_ID = 'stale-task'
    process.env.TCO_RUN_ID = 'stale-run'
    // Jest's process.env is a copy, which os.homedir() in this process does not
    // read. Children do get it, so ask one of them too before starting any.
    jest.spyOn(os, 'homedir').mockReturnValue(home)
    const childHome = execFileSync(process.execPath, ['-p', 'os.homedir()'], {
      encoding: 'utf8',
      env: process.env,
    }).trim()
    if (os.homedir() !== home || childHome !== home) {
      throw new Error(`Refusing to run against the home folder ${childHome}`)
    }

    frontmatter = { ai_task: true, taskId: 'tc-task-1' }
    const created = createAiTaskManager({
      app: {
        vault: {
          adapter: { getBasePath: () => join(root, 'vault') },
          cachedRead: async () => '## Prompt\n\nDo the thing\n',
        },
        metadataCache: { getFileCache: () => ({ frontmatter }) },
        fileManager: {},
        workspace: { onLayoutReady: (ready: () => void) => ready() },
      },
      settings: { aiTaskEnabled: true, aiTaskClaudePath: cli },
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
      _log: () => undefined,
    } as unknown as AiTaskPluginLike)
    if (!created) throw new Error('The AI task manager was not created')
    manager = created
  })

  afterEach(async () => {
    forgetRetainedAiTaskManager(manager)
    await manager.disposeAndWait()
    jest.restoreAllMocks()
    for (const key of ENV_KEYS) {
      const value = savedEnv[key]
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    rmSync(root, { recursive: true, force: true })
  })

  function taskFile(): TFile {
    const file = new TFile()
    file.path = 'TaskChute/Task/Report.md'
    file.basename = 'Report'
    file.extension = 'md'
    return file
  }

  test('terminal: through the login shell, again on a rerun, and not in a + terminal', async () => {
    const first = await manager.startRun(taskFile(), { mode: 'terminal' })
    await waitForSeen(1)
    const shellSession = manager.startShellSession({ parentRunId: first.id })
    manager.sendTerminalInput(shellSession.id, `'${cli}' typed\n`)
    await waitForSeen(2)
    manager.stopRun(first.id)
    await waitForEnd(first)
    const second = await manager.startRun(taskFile(), { mode: 'terminal' })
    await waitForSeen(3)

    expect(second.id).not.toBe(first.id)
    expect(seen()).toEqual([
      { label: 'start', taskId: 'tc-task-1', runId: first.id, startupFiles },
      { label: 'typed', taskId: null, runId: null, startupFiles },
      { label: 'start', taskId: 'tc-task-1', runId: second.id, startupFiles },
    ])
  })

  test('terminal: a resumed agent session has neither', async () => {
    await manager.resumeAgentSession({
      host: 'claude',
      sessionId: '4b2c1d3e-0a1b-4c2d-8e3f-abc123abc123',
      cwd: join(root, 'vault'),
      name: 'Past session',
    })
    await waitForSeen(1)

    expect(seen()).toEqual([{ label: 'resume', taskId: null, runId: null, startupFiles }])
  })

  test('conversation: on the start, a follow-up and a rerun', async () => {
    const first = await manager.startRun(taskFile(), { mode: 'headless' })
    await waitForEnd(first)
    await manager.followUp(first.id, 'continue')
    await waitForEnd(first)
    const second = await manager.startRun(taskFile(), { mode: 'headless' })
    await waitForEnd(second)

    expect(new Set([first.id, first.turns?.runId, second.id]).size).toBe(3)
    expect(seen()).toEqual([
      { label: 'start', taskId: 'tc-task-1', runId: first.id, startupFiles: '' },
      { label: 'resume', taskId: 'tc-task-1', runId: first.turns?.runId, startupFiles: '' },
      { label: 'start', taskId: 'tc-task-1', runId: second.id, startupFiles: '' },
    ])
  })

  test.each(['terminal', 'headless'] as const)(
    '%s: a note without a taskId passes the run id alone',
    async (mode) => {
      frontmatter = { ai_task: true }

      const record = await manager.startRun(taskFile(), { mode })
      await waitForSeen(1)

      expect(seen()).toEqual([
        {
          label: 'start',
          taskId: null,
          runId: record.id,
          startupFiles: mode === 'terminal' ? startupFiles : '',
        },
      ])
    },
  )
})
