import { setSkipPermissionsAllowedOnThisDevice, type DeviceLocalStorage } from '@/features/ai-task/services/AiSkipPermissionsConsent'
import { BotStore } from '@/features/bot/BotStore'
import { changeJobNote, newJobNote, readJobNote } from '@/features/bot/botJobs'
import {
  allowSkipPermissions,
  BOT_SKIP_CONSENT_STORAGE_KEY,
  effectiveJobPermission,
  maySkipPermissions,
} from '@/features/bot/botSkipConsent'
import { runText } from '@/features/bot/ui/botText'
import { setObsidianLanguage } from '@tests/utils/locale'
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
  const clearedModel = changeJobNote(SAMPLE_AI_JOB_NOTE, { aiModel: null })!
  expect(clearedModel).not.toContain('aiModel')
  expect(clearedModel).not.toContain('aiEffort')
  expect(readJobNote(clearedModel, 'schedules/Cleanup.md')).toMatchObject({
    aiModel: null,
    aiEffort: null,
  })
})

test('skip-permissions requires explicit kind and permission, device consent, and an unchanged JSON fingerprint', () => {
  const storage = makeStorage()
  const job = readJobNote(
    SAMPLE_AI_JOB_NOTE.replace('aiPermission: auto', 'aiPermission: skip-permissions'),
    'schedules/Cleanup.md',
  )

  // Missing kind or missing aiPermission is never recorded or allowed.
  setSkipPermissionsAllowedOnThisDevice(storage, true)
  allowSkipPermissions(storage, 'bot-1', { id: job.id, prompt: job.prompt, aiHost: job.aiHost, aiPermission: 'skip-permissions' })
  expect(storage.data.has(BOT_SKIP_CONSENT_STORAGE_KEY)).toBe(false)
  expect(maySkipPermissions(storage, 'bot-1', { id: job.id, prompt: job.prompt, aiHost: job.aiHost, aiPermission: 'skip-permissions' })).toBe(false)
  allowSkipPermissions(storage, 'bot-1', { id: job.id, prompt: job.prompt, kind: 'ai-task', aiHost: job.aiHost })
  expect(storage.data.has(BOT_SKIP_CONSENT_STORAGE_KEY)).toBe(false)
  expect(maySkipPermissions(storage, 'bot-1', { id: job.id, prompt: job.prompt, kind: 'ai-task', aiHost: job.aiHost })).toBe(false)
  setSkipPermissionsAllowedOnThisDevice(storage, false)

  // Note alone is never trusted.
  expect(maySkipPermissions(storage, 'bot-1', job)).toBe(false)
  expect(effectiveJobPermission(storage, 'bot-1', job)).toBe('auto')

  // Device setting alone is not enough without saving this job on this device.
  setSkipPermissionsAllowedOnThisDevice(storage, true)
  expect(maySkipPermissions(storage, 'bot-1', job)).toBe(false)
  expect(effectiveJobPermission(storage, 'bot-1', job)).toBe('auto')

  // Saving in the editor records the plain JSON string; both consents together allow skip-permissions.
  allowSkipPermissions(storage, 'bot-1', job)
  expect(storage.data.get(BOT_SKIP_CONSENT_STORAGE_KEY)).toEqual({
    'bot-1:job-cleanup': JSON.stringify(['claude', 'opus', 'high', 'Close finished AI tasks.']),
  })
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
    kind: 'ai-task',
    prompt: `  ${defaultJob.prompt}  `,
    aiHost: defaultJob.aiHost,
    aiModel: '',
    aiEffort: 'automatic',
    aiPermission: 'skip-permissions',
  })
  expect(maySkipPermissions(storage, 'bot-1', defaultJob)).toBe(true)
})

test('skipped AI-task run texts use the new English and Japanese messages', () => {
  const now = new Date(2027, 0, 2, 12, 0)
  const baseRun = {
    runId: 'r-1',
    kind: 'job-cleanup',
    name: 'Cleanup',
    status: 'skipped' as const,
    startedAt: new Date(2027, 0, 2, 9, 0).toISOString(),
    endedAt: new Date(2027, 0, 2, 9, 0).toISOString(),
    cards: 0,
    suggestions: 0,
    text: '',
    aiTask: true,
  }
  expect(runText({ ...baseRun, skipped: 'busy' }, now)).toContain('Did not start because the previous run was still active')
  expect(runText({ ...baseRun, skipped: 'closed' }, now)).toContain('Did not start because it was more than an hour late')
  setObsidianLanguage('ja')
  try {
    expect(runText({ ...baseRun, skipped: 'busy' }, now)).toContain('前の回がまだ動いていたので、始めませんでした')
    expect(runText({ ...baseRun, skipped: 'closed' }, now)).toContain('1時間より遅れたので、始めませんでした')
  } finally {
    setObsidianLanguage('en')
  }
})

describe('a schedule that was narrowed in its note and then set back', () => {
  async function allowed() {
    const vault = new BotVault()
    const store = new BotStore(vault.app, vault.paths)
    const bot = await store.create('Course', [])
    setSkipPermissionsAllowedOnThisDevice(vault.app, true)
    const input = {
      name: 'Tidy up',
      prompt: 'Close finished AI tasks.',
      on: true,
      days: [1],
      times: ['09:00'],
      kind: 'ai-task' as const,
      aiHost: 'claude' as const,
      aiPermission: 'skip-permissions' as const,
    }
    const job = await store.addJob(bot, input)
    allowSkipPermissions(vault.app, bot.id, job)
    const now = () => store.bot(bot.id)!.jobs.find(({ id }) => id === job.id)!
    const permission = () => effectiveJobPermission(vault.app, bot.id, now())
    /** As a sync writes it, and read here. */
    const write = async (change: (text: string) => string) => {
      vault.write(job.path!, change(vault.text(job.path!)))
      await store.reload()
    }
    return { vault, store, bot, job, permission, write }
  }

  test.each(['manual', 'auto'])('has to be allowed again: %s', async (narrowed) => {
    const { permission, write } = await allowed()
    await write((text) => text)
    expect(permission()).toBe('skip-permissions')
    await write((text) => text.replace('aiPermission: skip-permissions', `aiPermission: ${narrowed}`))
    expect(permission()).toBe(narrowed)
    await write((text) => text.replace(`aiPermission: ${narrowed}`, 'aiPermission: skip-permissions'))
    expect(permission()).toBe('auto')
  })

  test('has to be allowed again after it only looked and asked', async () => {
    const { permission, write } = await allowed()
    await write((text) => text.replace('kind: ai-task\n', ''))
    await write((text) => text.replace('---\n', '---\nkind: ai-task\n'))
    expect(permission()).toBe('auto')
  })

  test('keeps what another schedule, or a copy of it, was not about', async () => {
    const { vault, store, bot, job, permission } = await allowed()
    await store.addJob(store.bot(bot.id)!, { name: 'Other', prompt: 'Look.', on: true, days: [1], times: ['09:00'], kind: 'ai-task', aiHost: 'claude', aiPermission: 'manual' })
    vault.add(job.path!.replace('Tidy up', 'Tidy up copy'), vault.text(job.path!).replace('aiPermission: skip-permissions', 'aiPermission: manual'))
    await store.reload()
    expect(store.bot(bot.id)!.jobs.filter(({ problem }) => problem === 'sameId')).toHaveLength(1)
    expect(permission()).toBe('skip-permissions')
  })
})
