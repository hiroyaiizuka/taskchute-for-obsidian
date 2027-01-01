import { getLanguage, Notice } from 'obsidian'
import { initializeLocaleManager } from '@/i18n'
import type { AiRunRecord } from '@/features/ai-task/types'
import type { AgentSessionListItem } from '@/features/ai-task/sessions/AgentSessionHistory'
import * as goalSession from '@/features/goal/goalSession'
import { startGoalSession } from '@/features/goal/goalSession'
import { resumeChatTask, resumeSessionOfTask, resumeSessionTask } from '@/features/goal/resumeSessionTask'
import { findSessionProposal, registerReview, writtenRecordPath } from '@/features/goal/proposal/ProposalInbox'
import { isSessionTaskNote } from '@/features/goal/sessionTaskNote'
import { VIEW_TYPE_GOAL_TREE } from '@/types'
import { VAULT, frontmatterOf, harness } from './sessionTaskHarness'

jest.mock('obsidian', () => ({
  ...jest.requireActual('obsidian'),
  FileSystemAdapter: class {},
}))

/**
 * LEV-607: a goal or project session opened again from the session history
 * is the same task run once more, with a run id of its own (as LEV-538 gives
 * each continuation). The conversation names its task: the proposal file it
 * was told to write carries the taskId.
 */

// Each run here starts in the same millisecond as the one before, as two can on a fast machine.
beforeEach(() => {
  jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-18T09:00:00.000Z'))
})

afterEach(() => {
  jest.restoreAllMocks()
})

const item = (overrides: Partial<AgentSessionListItem> = {}): AgentSessionListItem => ({
  host: 'codex', id: '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b', path: '/home/.codex/sessions/rollout.jsonl', cwd: VAULT,
  title: 'Brainstorm the TaskChute goal', archived: false, updatedAt: 1, ...overrides,
})

async function startedSession(
  conversation: () => string | null,
  options: { open?: boolean; findStartedWith?: (needle: string) => unknown } = {},
) {
  const h = harness({ conversation, findStartedWith: options.findStartedWith })
  const firstRun = await startGoalSession(h.plugin as never, h.goal, 'brainstorm', {
    choice: { host: 'codex', modelId: '', effort: 'automatic', mode: 'brainstorm' },
  })
  if (!options.open) h.exit(0, { status: 'succeeded', exitCode: 0, signal: null })
  const [{ file }] = h.taskNotes()
  return { h, firstRun: h.manager.getRun(firstRun!) as AiRunRecord, file }
}

test('opening the conversation again adds a run with a new run_id to the same task', async () => {
  let prompt: string | null = null
  const { h, firstRun, file } = await startedSession(() => prompt)
  prompt = (h.start.mock.calls[0][0] as { prompt: string }).prompt
  try {
    const resumed = await resumeSessionTask(h.plugin as never, item())

    expect(resumed).toEqual(expect.any(String))
    expect(resumed).not.toBe(firstRun.id)
    expect(h.taskNotes()).toHaveLength(1)
    const run = h.manager.getRun(resumed!) as AiRunRecord
    expect(run).toMatchObject({ taskPath: file.path, taskId: firstRun.taskId, status: 'running', endsWithProcess: true })
    expect(h.start).toHaveBeenCalledTimes(2)
    const request = h.start.mock.calls[1][0] as { prompt: string; cwd: string; envPatch: Record<string, string> }
    expect(request).toMatchObject({ prompt: '', cwd: VAULT })
    expect(h.startPickedAiTask.mock.calls[1][3].session.resumeSessionId).toBe('0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b')
    expect(request.envPatch).toMatchObject({ TCO_TASK_ID: firstRun.taskId, TCO_RUN_ID: resumed })
  } finally {
    h.manager.dispose()
  }
})

/** The vault finds the task by its path, as the chat view asks for it. */
const findable = (h: Awaited<ReturnType<typeof resumable>>['h'], file: { path: string }): void =>
  void Object.assign(h.plugin.app.vault, { getFileByPath: (path: string) => (path === file.path ? file : null) })

test.each(['the history', 'the chat'])('a conversation with an id is started from %s with that id and no message', async (from) => {
  const { h, file, firstRun } = await resumable()
  findable(h, file)
  try {
    if (from === 'the history') await resumeSessionTask(h.plugin as never, item())
    else await resumeChatTask(h.plugin as never, { host: 'codex', sessionId: item().id, cwd: VAULT, title: 'Brainstorm', taskPath: file.path, firstMessage: 'Hello', record: { id: 'run-before', taskId: firstRun.taskId } })
    expect(h.startPickedAiTask.mock.calls[1][3]).toEqual({
      host: 'codex', modelId: '', effort: 'automatic', mode: 'brainstorm', session: { prompt: '', cwd: VAULT, resumeSessionId: item().id },
    })
  } finally {
    h.manager.dispose()
  }
})

test("a session's task whose AI never got a message starts anew with the message its chat shows (LEV-763)", async () => {
  const { h, file } = await resumable()
  findable(h, file)
  const firstMessage = (h.start.mock.calls[0][0] as { prompt: string }).prompt
  const watch = jest.spyOn(goalSession, 'watchSessionProposals')
  try {
    const runId = await resumeChatTask(h.plugin as never, { host: 'codex', cwd: VAULT, title: 'Brainstorm', taskPath: file.path, firstMessage, record: { id: 'run-before' } })
    expect(h.startPickedAiTask.mock.calls[1][3]).toEqual({
      host: 'codex', modelId: '', effort: 'automatic', mode: 'brainstorm', session: { prompt: firstMessage, cwd: VAULT }, cutOffRunId: 'run-before',
    })
    expect(h.start.mock.calls[1][0]).toMatchObject({ prompt: firstMessage })
    // What the AI proposes is written, as in its first run.
    expect(watch.mock.calls.map(([, , id]) => id)).toEqual([runId])
  } finally {
    h.manager.dispose()
  }
})

test('the session is found by the proposal file wherever it ran', async () => {
  let prompt: string | null = null
  const { h, firstRun } = await startedSession(() => prompt)
  prompt = (h.start.mock.calls[0][0] as { prompt: string }).prompt
  try {
    const resumed = await resumeSessionTask(h.plugin as never, item({ cwd: `${VAULT}/AI/LP` }))
    const request = h.start.mock.calls[1][0] as { cwd: string }
    expect(h.manager.getRun(resumed!)?.taskId).toBe(firstRun.taskId)
    expect(request.cwd).toBe(`${VAULT}/AI/LP`)
  } finally {
    h.manager.dispose()
  }
})

test.each([
  ['a conversation that is not a goal or project session', () => 'Fix the failing test in src/main.ts'],
  ['a session from before LEV-607', () => 'Write it to /vault/.taskchute/inbox/proposal-1734500000000-0a1b2.json'],
  ['a session whose task is gone', () => 'Write it to /vault/.taskchute/inbox/proposal-tc-task-gone-1734500000000-0a1b2.json'],
  ['a conversation that cannot be read', () => null],
])('%s is resumed as before, belonging to no task', async (_case, conversation) => {
  const { h } = await startedSession(conversation)
  try {
    await expect(resumeSessionTask(h.plugin as never, item())).resolves.toBeUndefined()
    expect(h.start).toHaveBeenCalledTimes(1)
  } finally {
    h.manager.dispose()
  }
})

/** A session whose conversation names its task, as the first one told it to. */
async function resumable(options: { open?: boolean } = {}) {
  let prompt: string | null = null
  const started = await startedSession(() => prompt, options)
  prompt = (started.h.start.mock.calls[0][0] as { prompt: string }).prompt
  return started
}

test.each(['immediate', 'later', 'unchanged'])('resume and retry of a failed task (%s)', async timing => {
  jest.useFakeTimers()
  const { h } = await resumable({ open: true })
  try {
    const prompt = (h.start.mock.calls[0][0] as { prompt: string }).prompt
    const { proposalPath } = findSessionProposal(prompt)!
    const record = writtenRecordPath(proposalPath)
    const text = JSON.stringify({
      version: 1, target: { kind: 'goal', name: h.goal.basename }, tasks: [{ name: 'First' }, { name: 'Next' }],
    })
    const files = new Map([[proposalPath, text]])
    let mtime = 101
    Object.assign(h.plugin.app.vault.adapter, {
      exists: async (path: string) => files.has(path),
      stat: async () => ({ mtime }),
      read: async (path: string) => files.get(path),
      write: async (path: string, data: string) => void files.set(path, data),
      remove: async (path: string) => void files.delete(path),
    })
    const vault = h.plugin.app.vault
    const create = jest.spyOn(vault, 'create')
    create.mockImplementationOnce(create.getMockImplementation()!).mockRejectedValueOnce(new Error('offline'))
    const poll = () => jest.advanceTimersByTimeAsync(1600)
    await poll()
    expect(JSON.parse(files.get(record)!)).toEqual(['task:first'])
    expect(files.get(proposalPath)).toBe(text)
    h.exit(0, { status: 'succeeded', exitCode: 0, signal: null })
    await poll()
    await expect(resumeSessionTask(h.plugin as never, item())).resolves.toEqual(expect.any(String))
    if (timing === 'later') await poll()
    if (timing !== 'unchanged') {
      files.set(proposalPath, text)
      mtime++
    }
    await poll()
    await poll()
    const retried = timing !== 'unchanged'
    expect(create.mock.calls.map(([p]) => p)).toEqual([
      'Tasks/First.md', 'Tasks/Next.md', ...(retried ? ['Tasks/Next.md'] : []),
    ])
    expect(JSON.parse(files.get(record)!)).toEqual(retried ? ['task:first', 'task:next'] : ['task:first'])
    expect(files.has(proposalPath)).toBe(!retried)
  } finally {
    h.manager.dispose()
    jest.useRealTimers()
  }
})

test('opening the conversation again while its task runs shows that run', async () => {
  const { h, firstRun } = await resumable({ open: true })
  firstRun.sessionId = item().id
  try {
    await expect(resumeSessionTask(h.plugin as never, item())).resolves.toBe(firstRun.id)
    expect(h.start).toHaveBeenCalledTimes(1)
  } finally {
    h.manager.dispose()
  }
})

test('a session of an AI turned off in the settings is resumed as before', async () => {
  const { h } = await resumable()
  Object.assign(h.plugin.settings, { aiTaskEnabledHosts: ['claude'] })
  try {
    await expect(resumeSessionTask(h.plugin as never, item())).resolves.toBeUndefined()
    expect(h.start).toHaveBeenCalledTimes(1)
  } finally {
    h.manager.dispose()
  }
})

test('a session whose task note is no AI task any more is resumed as before', async () => {
  const { h, file } = await resumable()
  const taskId = String(frontmatterOf(h.files.get(file.path)!.content).taskId)
  h.files.set(file.path, { file, content: `---\ntaskId: ${taskId}\n---\n` })
  try {
    await expect(resumeSessionTask(h.plugin as never, item())).resolves.toBeUndefined()
    expect(h.start).toHaveBeenCalledTimes(1)
  } finally {
    h.manager.dispose()
  }
})

test('what the reopened run proposes is written to its goal', async () => {
  const { h } = await resumable()
  const watch = jest.spyOn(goalSession, 'watchSessionProposals')
  try {
    const resumed = await resumeSessionTask(h.plugin as never, item())
    expect(watch).toHaveBeenCalledTimes(1)
    const [, , runId, proposalPath, note, kind, hostView] = watch.mock.calls[0]
    expect({ runId, note: note.path, kind, hostView }).toEqual({ runId: resumed, note: h.goal.path, kind: 'goal', hostView: VIEW_TYPE_GOAL_TREE })
    expect(proposalPath).toMatch(/proposal-tc-task-.+\.json$/)
  } finally {
    watch.mockRestore()
    h.manager.dispose()
  }
})

test('going on from the chat list also writes what the AI proposes', async () => {
  const { h, file } = await resumable()
  Object.assign(h.plugin.app.vault, { getFileByPath: (path: string) => (path === file.path ? file : null) })
  const firstMessage = (h.start.mock.calls[0][0] as { prompt: string }).prompt
  const watch = jest.spyOn(goalSession, 'watchSessionProposals')
  try {
    const chat = { host: 'codex' as const, sessionId: item().id, cwd: VAULT, title: 'Brainstorm', taskPath: file.path, firstMessage }
    const resumed = await resumeChatTask(h.plugin as never, chat)
    expect(watch).toHaveBeenCalledTimes(1)
    const [, , runId, proposalPath, note] = watch.mock.calls[0]
    expect({ runId, note: note.path }).toEqual({ runId: resumed, note: h.goal.path })
    expect(proposalPath).toMatch(/proposal-tc-task-.+\.json$/)
  } finally {
    watch.mockRestore()
    h.manager.dispose()
  }
})

test.each(['ja', 'en'] as const)('resume names the selective save in progress (%s)', async locale => {
  const { h } = await resumable()
  const { proposalPath } = findSessionProposal(h.start.mock.calls[0][0].prompt)!
  const release = registerReview(h.plugin.app.vault.adapter, proposalPath, () => false)
  try {
    jest.mocked(getLanguage).mockReturnValue(locale)
    initializeLocaleManager()
    jest.mocked(Notice).mockClear()
    await expect(resumeSessionTask(h.plugin as never, item())).resolves.toBeNull()
    expect(h.start).toHaveBeenCalledTimes(1)
    expect(Notice).toHaveBeenCalledWith(locale === 'ja'
      ? '選択した項目を保存しています。保存が終わってから会話を再開してください。'
      : 'Saving the selected items. Resume the conversation when saving finishes.')
  } finally {
    release()
    jest.mocked(getLanguage).mockReturnValue('en')
    initializeLocaleManager()
    h.manager.dispose()
  }
})

const NOT_STARTED = 'Could not start working on the goal with AI.'

test.each([
  // ▶ or the CLI's end has not caught up with the timer yet.
  ['TaskChute still counts as running says so once', 'already-running', 1],
  ['TaskChute refused to start leaves saying why to that start', 'not-started', 0],
] as const)('a reopened session %s', async (_case, outcome, notices) => {
  const { h } = await resumable()
  h.startPickedAiTask.mockImplementation(async () => outcome)
  ;(Notice as unknown as jest.Mock).mockClear()
  try {
    await expect(resumeSessionTask(h.plugin as never, item())).resolves.toBeNull()
    expect((Notice as unknown as jest.Mock).mock.calls.filter(([message]) => message === NOT_STARTED)).toHaveLength(notices)
    expect(h.start).toHaveBeenCalledTimes(1)
  } finally {
    h.manager.dispose()
  }
})

test('a reopened session no TaskChute view could be made for says it did not start', async () => {
  const { h } = await resumable()
  Object.assign(h.plugin.taskChuteViews!, { createBackgroundView: jest.fn(async () => null) })
  ;(Notice as unknown as jest.Mock).mockClear()
  try {
    await expect(resumeSessionTask(h.plugin as never, item())).resolves.toBeNull()
    expect((Notice as unknown as jest.Mock).mock.calls).toEqual([[NOT_STARTED]])
    expect(h.start).toHaveBeenCalledTimes(1)
  } finally {
    h.manager.dispose()
  }
})

describe('▶ or ☑️ on the row of a session\'s task (LEV-607)', () => {
  test('its note is marked as a session\'s task', async () => {
    const { h, file } = await startedSession(() => null)
    expect(isSessionTaskNote(h.plugin.app.metadataCache.getFileCache(file)?.frontmatter)).toBe(true)
  })

  test('reopens its last conversation, found by the proposal file its first message names', async () => {
    let prompt: string | null = null
    const needles: string[] = []
    const { h, firstRun, file } = await startedSession(() => prompt, {
      findStartedWith: (needle) => {
        needles.push(needle)
        return item()
      },
    })
    prompt = (h.start.mock.calls[0][0] as { prompt: string }).prompt
    const resumed = await resumeSessionOfTask(h.plugin as never, file)

    expect(needles).toEqual([`proposal-${firstRun.taskId}-`])
    expect(resumed).toEqual(expect.any(String))
    expect(h.taskNotes()).toHaveLength(1)
    expect(h.startPickedAiTask.mock.calls[1][3].session).toMatchObject({ prompt: '', resumeSessionId: '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b' })
  })

  test('with no conversation of it on this device, says so and starts nothing', async () => {
    const { h, file } = await startedSession(() => null, { findStartedWith: () => null })
    const notice = Notice as unknown as jest.Mock

    expect(await resumeSessionOfTask(h.plugin as never, file)).toBeNull()
    expect(h.start).toHaveBeenCalledTimes(1)
    expect(notice.mock.calls.at(-1)?.[0]).toContain('not on this device')
  })
})

test('another conversation of a task that is running is not mixed up with the one that runs', async () => {
  const { h, firstRun, file } = await resumable({ open: true })
  Object.assign(h.plugin.app.vault, { getFileByPath: (path: string) => (path === file.path ? file : null) })
  try {
    const past = { host: 'codex' as const, cwd: VAULT, title: 'Brainstorm', taskPath: file.path }
    await expect(resumeChatTask(h.plugin as never, { ...past, sessionId: item().id })).resolves.toBeNull()
    expect(Notice).toHaveBeenCalledWith('An AI run is already in progress for this task.')

    firstRun.sessionId = item().id
    await expect(resumeChatTask(h.plugin as never, { ...past, sessionId: item().id })).resolves.toBe(firstRun.id)
  } finally {
    h.manager.dispose()
  }
})

test('a session id does not start another task at the original path', async () => {
  const { h, file } = await resumable()
  findable(h, file)
  try {
    const resumed = await resumeChatTask(h.plugin as never, {
      host: 'codex', sessionId: item().id, cwd: VAULT, title: 'Brainstorm', taskPath: file.path,
      record: { id: 'run-before', taskId: 'tc-other' },
    })
    expect(resumed).toBeUndefined()
    expect(h.startPickedAiTask).toHaveBeenCalledTimes(1)
  } finally {
    h.manager.dispose()
  }
})

test.each(['history', 'chat', 'row'])('a renamed session task resumes from its %s', async from => {
  let prompt: string | null = null
  const { h, firstRun, file } = await startedSession(() => prompt, { findStartedWith: () => item() })
  prompt = (h.start.mock.calls[0][0] as { prompt: string }).prompt
  const note = h.files.get(file.path)!
  h.files.delete(file.path)
  file.path = 'Tasks/Renamed.md'
  h.files.set(file.path, note)
  findable(h, file)
  try {
    const plugin = h.plugin as never
    const id = await (from === 'history' ? resumeSessionTask(plugin, item()) :
      from === 'row' ? resumeSessionOfTask(plugin, file) : resumeChatTask(plugin, {
        host: 'codex', sessionId: item().id, cwd: VAULT, title: 'Brainstorm', taskPath: file.path, record: firstRun,
      }))
    expect(h.manager.getRun(id!)).toMatchObject({ taskId: firstRun.taskId, taskPath: file.path })
    expect(h.startPickedAiTask.mock.calls[1][3].session).toMatchObject({ resumeSessionId: item().id, prompt: '' })
  } finally {
    h.manager.dispose()
  }
})

test.each(['explicit', 'inferred', 'reversed'])('a chat-only run finds the task with an id among mixed paths (%s)', async kind => {
  const { h, firstRun, file } = await resumable()
  findable(h, file)
  const original = { ...firstRun, sessionId: item().id, taskId: 'tc-original' }
  const later = { ...original, startedAt: firstRun.startedAt + 1, taskId: firstRun.taskId }
  const runs = [
    { ...original, id: 'no-id', taskId: undefined },
    { ...later, id: 'elsewhere', taskPath: 'Tasks/Elsewhere.md' },
    { ...later, id: 'replacement' },
    original,
  ]
  const explicit = kind === 'explicit'
  if (explicit) runs[1].startedAt = original.startedAt - 1
  jest.spyOn(h.manager, 'getRuns').mockReturnValueOnce(kind === 'reversed' ? runs.reverse() : runs)
  try {
    const resumed = await resumeChatTask(h.plugin as never, {
      host: 'codex', sessionId: item().id, cwd: VAULT, title: 'Brainstorm',
      taskPath: explicit ? file.path : undefined, record: { id: 'chat-only' },
    })
    expect(resumed).toBeUndefined()
    expect(h.startPickedAiTask).toHaveBeenCalledTimes(1)
  } finally {
    h.manager.dispose()
  }
})

test.each(['run', 'note'])('a missing id on the %s still allows the same session', async missing => {
  const { h, firstRun, file } = await resumable()
  findable(h, file)
  const active = { ...firstRun, sessionId: item().id }
  if (missing === 'note') {
    const note = h.files.get(file.path)!
    note.content = note.content.replace(/^taskId:.*$/m, '')
    expect(frontmatterOf(note.content).taskId).toBeUndefined()
  }
  jest.spyOn(h.manager, 'getRuns').mockReturnValueOnce([{ ...active, taskId: missing === 'run' ? undefined : 'tc-original' }])
  jest.spyOn(h.manager, 'getActiveRunForTask').mockReturnValue(active)
  try {
    expect(await resumeChatTask(h.plugin as never, {
      host: 'codex', sessionId: item().id, cwd: VAULT, title: 'Brainstorm', taskPath: file.path, record: { id: 'chat-only' },
    })).toBe(active.id)
  } finally {
    h.manager.dispose()
  }
})
