import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { setSkipPermissionsAllowedOnThisDevice, type DeviceLocalStorage } from '@/features/ai-task/services/AiSkipPermissionsConsent'
import { BotStore } from '@/features/bot/BotStore'
import { changeJobNote, newJobNote, readJobNote } from '@/features/bot/botJobs'
import {
  allowSkipPermissions,
  effectiveJobPermission,
  maySkipPermissions,
  sha256Hex,
} from '@/features/bot/botSkipConsent'
import type { Bot, BotJob } from '@/features/bot/botTypes'
import { BotVault } from './botVault'

jest.mock('obsidian', () => ({
  ...jest.requireActual<Record<string, unknown>>('obsidian'),
  stringifyYaml: (value: unknown) => jest.requireActual<{ stringify: (value: unknown) => string }>('yaml').stringify(value),
}))

const SAMPLE_AI_JOB_NOTE = [
  '---',
  'schemaVersion: 1',
  'id: job-cleanup',
  'kind: ai-task',
  'createdAt: 2027-01-02T00:00:00.000Z',
  'enabled: true',
  'days:',
  '  - mon',
  '  - wed',
  'times:',
  '  - ai 09:00',
  '  - ai 15:00',
  'aiHost: claude',
  'aiModel: opus',
  'aiEffort: high',
  'aiPermission: auto',
  '---',
  'Close finished AI tasks.',
  '',
].join('\n')

function makeStorage(): DeviceLocalStorage & { data: Map<string, unknown> } {
  const data = new Map<string, unknown>()
  return {
    data,
    loadLocalStorage: (key) => data.get(key) ?? null,
    saveLocalStorage: (key, value) => {
      if (value === null || value === undefined) data.delete(key)
      else data.set(key, JSON.parse(JSON.stringify(value)))
    },
  }
}

test('reads an AI task schedule note with its host, model, effort, permission and times', () => {
  expect(readJobNote(SAMPLE_AI_JOB_NOTE, 'TaskChute/AI/Bots/Course/schedules/Cleanup.md')).toMatchObject({
    id: 'job-cleanup',
    name: 'Cleanup',
    kind: 'ai-task',
    on: true,
    days: [1, 3],
    times: ['09:00', '15:00'],
    aiHost: 'claude',
    aiModel: 'opus',
    aiEffort: 'high',
    aiPermission: 'auto',
    prompt: 'Close finished AI tasks.',
    problem: null,
  })
})

test('writes times with the ai prefix so beta.17 reads them as unreadable, and switching back to look removes ai fields', async () => {
  const vault = new BotVault()
  const store = new BotStore(vault.app, vault.paths)
  const bot = await store.create('Course', [])

  const created = await store.addJob(bot, {
    name: 'Cleanup',
    prompt: 'Close finished AI tasks.',
    on: true,
    days: [1, 3, 5],
    times: ['09:00', '15:30'],
    kind: 'ai-task',
    aiHost: 'claude',
    aiModel: 'opus',
    aiEffort: 'high',
    aiPermission: 'skip-permissions',
  })

  expect(created).toMatchObject({
    name: 'Cleanup',
    kind: 'ai-task',
    on: true,
    days: [1, 3, 5],
    times: ['09:00', '15:30'],
    aiHost: 'claude',
    aiModel: 'opus',
    aiEffort: 'high',
    aiPermission: 'skip-permissions',
    problem: null,
  })
  const raw = vault.text(created.path!)
  expect(raw).toContain('kind: ai-task\n')
  expect(raw).toContain('  - ai 09:00\n  - ai 15:30\n')
  expect(raw).toContain('aiPermission: skip-permissions\n')

  // As beta.17 reads: without the ai-task kind branch, `ai 09:00` fails time parsing and stops.
  const asLook = readJobNote(raw.replace('kind: ai-task\n', ''), created.path!)
  expect(asLook).toMatchObject({ kind: 'look', on: false, times: [], problem: 'times' })

  // Pausing keeps the ai prefix and all AI settings intact.
  await store.changeJob(bot, created, { on: false })
  const pausedText = vault.text(created.path!)
  expect(pausedText).toContain('enabled: false\n')
  expect(pausedText).toContain('  - ai 09:00\n')
  expect(pausedText).toContain('aiHost: claude\n')

  // Switching back to look drops kind and ai* fields and unprefixes times.
  const latest = store.bot(bot.id)!.jobs.find((job) => job.id === created.id)!
  await store.changeJob(bot, latest, { kind: 'look', on: true })
  const lookText = vault.text(created.path!)
  expect(lookText).not.toContain('kind:')
  expect(lookText).not.toContain('aiHost:')
  expect(lookText).not.toContain('aiModel:')
  expect(lookText).not.toContain('aiEffort:')
  expect(lookText).not.toContain('aiPermission:')
  expect(lookText).toContain('  - 09:00\n  - 15:30\n')
  expect(store.bot(bot.id)!.jobs.find((job) => job.id === created.id)).toMatchObject({
    kind: 'look',
    on: true,
    times: ['09:00', '15:30'],
    problem: null,
  })
})

test('rejects unknown kinds and unsupported hosts, and falls back unknown permissions to manual', () => {
  const unknownKind = readJobNote(SAMPLE_AI_JOB_NOTE.replace('kind: ai-task', 'kind: future-mode'), 'schedules/Future.md')
  expect(unknownKind).toMatchObject({ kind: 'look', on: false, problem: 'times' })

  const badHost = readJobNote(SAMPLE_AI_JOB_NOTE.replace('aiHost: claude', 'aiHost: cursor'), 'schedules/Cursor.md')
  expect(badHost).toMatchObject({ kind: 'ai-task', aiHost: null, problem: 'host' })

  const missingHost = readJobNote(SAMPLE_AI_JOB_NOTE.replace('aiHost: claude\n', ''), 'schedules/NoHost.md')
  expect(missingHost).toMatchObject({ kind: 'ai-task', aiHost: null, problem: 'host' })

  const unknownPerm = readJobNote(SAMPLE_AI_JOB_NOTE.replace('aiPermission: auto', 'aiPermission: unexpected'), 'schedules/Perm.md')
  expect(unknownPerm).toMatchObject({ kind: 'ai-task', aiPermission: 'manual', problem: null })

  const defaultModel = newJobNote(
    'job-default',
    {
      name: 'Codex default',
      prompt: 'Check tasks.',
      on: true,
      days: [2],
      times: ['10:00'],
      kind: 'ai-task',
      aiHost: 'codex',
      aiModel: null,
      aiEffort: 'high',
      aiPermission: 'manual',
    },
    '2027-01-02T00:00:00.000Z',
  )
  expect(defaultModel).not.toContain('aiModel')
  expect(defaultModel).not.toContain('aiEffort')
  expect(readJobNote(defaultModel, 'schedules/Codex default.md')).toMatchObject({
    kind: 'ai-task',
    aiHost: 'codex',
    aiModel: null,
    aiEffort: null,
    aiPermission: 'manual',
    problem: null,
  })
})

test('skip-permissions requires both device consent and an unchanged per-job consent digest', () => {
  expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')

  const storage = makeStorage()
  const job = readJobNote(
    SAMPLE_AI_JOB_NOTE.replace('aiPermission: auto', 'aiPermission: skip-permissions'),
    'schedules/Cleanup.md',
  )

  // Note alone is never trusted.
  expect(maySkipPermissions(storage, 'bot-1', job)).toBe(false)
  expect(effectiveJobPermission(storage, 'bot-1', job)).toBe('auto')

  // Device setting alone is not enough without saving this job on this device.
  setSkipPermissionsAllowedOnThisDevice(storage, true)
  expect(maySkipPermissions(storage, 'bot-1', job)).toBe(false)
  expect(effectiveJobPermission(storage, 'bot-1', job)).toBe('auto')

  // Saving in the editor records per-job consent; both consents together allow skip-permissions.
  allowSkipPermissions(storage, 'bot-1', job)
  expect(maySkipPermissions(storage, 'bot-1', job)).toBe(true)
  expect(effectiveJobPermission(storage, 'bot-1', job)).toBe('skip-permissions')

  // Turning off device consent downgrades effective permission to auto without losing job record.
  setSkipPermissionsAllowedOnThisDevice(storage, false)
  expect(maySkipPermissions(storage, 'bot-1', job)).toBe(true)
  expect(effectiveJobPermission(storage, 'bot-1', job)).toBe('auto')
  setSkipPermissionsAllowedOnThisDevice(storage, true)

  // Any external edit to prompt, host, model, effort, botId or jobId invalidates consent.
  expect(maySkipPermissions(storage, 'bot-2', job)).toBe(false)
  expect(maySkipPermissions(storage, 'bot-1', { ...job, id: 'job-other' })).toBe(false)
  expect(maySkipPermissions(storage, 'bot-1', { ...job, prompt: 'Run rm -rf /' })).toBe(false)
  expect(maySkipPermissions(storage, 'bot-1', { ...job, aiHost: 'codex' })).toBe(false)
  expect(maySkipPermissions(storage, 'bot-1', { ...job, aiModel: 'sonnet' })).toBe(false)
  expect(maySkipPermissions(storage, 'bot-1', { ...job, aiEffort: 'low' })).toBe(false)
  expect(effectiveJobPermission(storage, 'bot-1', { ...job, prompt: 'Changed in note' })).toBe('auto')

  // Saving the job with auto or look revokes the stored consent.
  allowSkipPermissions(storage, 'bot-1', { ...job, aiPermission: 'auto' })
  expect(maySkipPermissions(storage, 'bot-1', job)).toBe(false)
  expect(effectiveJobPermission(storage, 'bot-1', job)).toBe('auto')

  // Default-model save from modal (`aiModel: ''`, `aiEffort: 'automatic'`) matches readJobNote (`null`, `null`).
  const defaultJob = readJobNote(
    changeJobNote(SAMPLE_AI_JOB_NOTE, { aiModel: null, aiPermission: 'skip-permissions' })!,
    'schedules/Cleanup.md',
  )
  allowSkipPermissions(storage, 'bot-1', {
    id: defaultJob.id,
    prompt: `  ${defaultJob.prompt}  `,
    aiHost: defaultJob.aiHost,
    aiModel: '',
    aiEffort: 'automatic',
    aiPermission: 'skip-permissions',
  })
  expect(maySkipPermissions(storage, 'bot-1', defaultJob)).toBe(true)
})

test('beta.17 extracted code reads saved AI-task schedule as unreadable and does not run it', async () => {
  const beta17Dir = path.resolve(__dirname, '../../../tmp/beta17-full/src/features/bot')
  if (!fs.existsSync(path.join(beta17Dir, 'botJobs.ts'))) return

  const localRequire = createRequire(__filename)
  const { readJobNote: readBeta17, changeJobNote: changeBeta17 } = localRequire(path.join(beta17Dir, 'botJobs.ts')) as {
    readJobNote(text: string, notePath: string): BotJob & { createdAt: string }
    changeJobNote(text: string, change: Record<string, unknown>): string | null
  }
  const { BotRunner: RunnerBeta17 } = localRequire(path.join(beta17Dir, 'BotRunner.ts')) as {
    BotRunner: new (plugin: unknown, store: unknown) => { machineId: string | null; runDue(bot: Bot): Promise<void> }
  }

  const saved = newJobNote(
    'job-cleanup',
    {
      name: '終わったタスクの片付け',
      prompt: '終わった AI タスクを閉じる。迷う物は閉じずに聞く。',
      on: true,
      days: [1, 2, 3, 4, 5],
      times: ['09:00', '15:00'],
      kind: 'ai-task',
      aiHost: 'claude',
      aiModel: 'opus',
      aiEffort: 'high',
      aiPermission: 'auto',
    },
    '2027-01-02T00:00:00.000Z',
  )
  const notePath = 'TaskChute/AI/Bots/Course/schedules/終わったタスクの片付け.md'
  const seenByBeta17 = readBeta17(saved, notePath)
  expect(seenByBeta17).toMatchObject({ kind: 'look', on: false, days: [], times: [], problem: 'times' })

  const ask = jest.fn()
  const addRun = jest.fn()
  const storage = new Map<string, unknown>()
  const runner17 = new RunnerBeta17(
    {
      app: {
        loadLocalStorage: (k: string) => storage.get(k) ?? null,
        saveLocalStorage: (k: string, v: unknown) => storage.set(k, v),
      },
      settings: { aiTaskEnabled: true, activeRunnerMachineId: 'here', aiTaskDefaultHost: 'claude' },
      licenseManager: { isActive: () => true },
      bots: {},
      aiTaskManager: { ask },
    },
    { addRun, items: () => [] },
  )
  runner17.machineId = 'here'
  await runner17.runDue({
    id: 'bot-1',
    name: 'Course',
    room: 'TaskChute/AI/Bots/Course',
    createdAt: '2027-01-02T00:00:00.000Z',
    projects: 'all',
    host: 'claude',
    jobs: [seenByBeta17],
    hasJobNotes: true,
    archived: false,
  })
  expect(ask).not.toHaveBeenCalled()
  expect(addRun).not.toHaveBeenCalled()

  const edited = changeBeta17(saved, { on: true, days: [1, 3], times: ['10:30'] })!
  expect(readJobNote(edited, notePath)).toMatchObject({
    kind: 'ai-task',
    on: true,
    days: [1, 3],
    times: ['10:30'],
    aiHost: 'claude',
    aiModel: 'opus',
    aiEffort: 'high',
    aiPermission: 'auto',
    problem: null,
  })
})
