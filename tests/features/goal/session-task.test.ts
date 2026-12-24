import { Notice, TFile } from 'obsidian'
import type { AiRunRecord } from '@/features/ai-task/types'
import { startGoalCreateSession, startGoalSession, startProjectSession } from '@/features/goal/goalSession'
import { showAiChatRun } from '@/features/ai-task/ui/chat/showAiChat'
import { getToday } from '@/utils/date'
import { VAULT, frontmatterOf, harness, type Harness } from './sessionTaskHarness'

jest.mock('@/features/ai-task/ui/chat/showAiChat', () => ({ showAiChatRun: jest.fn() }))
jest.mock('obsidian', () => ({
  ...jest.requireActual('obsidian'),
  FileSystemAdapter: class {},
}))

/**
 * LEV-607: a conversation started from a goal or a project ("Brainstorm",
 * "Advance", "Create with AI", the project board, the instructions editor)
 * is recorded as an AI task: a task note of its own for today, run the way an
 * AI task row runs, so it is timed, logged, and its AI gets TCO_TASK_ID and
 * TCO_RUN_ID.
 */

const picked = { host: 'codex', modelId: '', effort: 'automatic' } as const
const room = Object.assign(new TFile(), { path: 'Room/AGENTS.md', basename: 'AGENTS' })

const ENTRIES: Array<[string, 'goal' | 'project', (h: Harness) => Promise<string | null>]> = [
  ['tree: goal brainstorm', 'goal', (h) =>
    startGoalSession(h.plugin as never, h.goal, 'brainstorm', { choice: { ...picked, mode: 'brainstorm' } })],
  ['tree: goal advance', 'goal', (h) =>
    startGoalSession(h.plugin as never, h.goal, 'advance', { choice: { ...picked, mode: 'advance' } })],
  ['goal screen: brainstorm', 'goal', (h) =>
    startGoalSession(h.plugin as never, h.goal, 'brainstorm', { hostView: 'taskchute-goals', choice: { ...picked, mode: 'brainstorm' } })],
  ['create with AI: goal', 'goal', (h) => startGoalCreateSession(h.plugin as never, h.goal)],
  ['tree: project brainstorm', 'project', (h) =>
    startProjectSession(h.plugin as never, h.project, {
      mode: 'brainstorm', choice: { ...picked, mode: 'brainstorm' }, goal: h.goal, existingTasks: [], instructionsNote: room,
    })],
  ['tree: project advance', 'project', (h) =>
    startProjectSession(h.plugin as never, h.project, {
      mode: 'advance', choice: { ...picked, mode: 'advance' }, goal: h.goal, existingTasks: ['Outline'], instructionsNote: room,
    })],
  ['create with AI: project', 'project', (h) =>
    startProjectSession(h.plugin as never, h.project, { mode: 'brainstorm', goal: h.goal, existingTasks: [], creating: true, instructionsNote: room })],
  ['project board', 'project', (h) =>
    startProjectSession(h.plugin as never, h.project, {
      mode: 'brainstorm', choice: { ...picked, mode: 'brainstorm' }, goal: h.goal, existingTasks: [], instructionsNote: room,
      goalCurrent: () => true,
    })],
  ['instructions editor', 'project', (h) =>
    startProjectSession(h.plugin as never, h.project, {
      mode: 'brainstorm', anyRevision: true, goal: h.goal, existingTasks: [], instructionsNote: room,
    })],
]

const DEFAULT_AI_ENTRIES = new Set(['create with AI: goal', 'create with AI: project', 'instructions editor'])

beforeEach(() => {
  ;(Notice as unknown as jest.Mock).mockClear()
  jest.mocked(showAiChatRun).mockClear()
})

describe.each(ENTRIES)('%s', (_entry, kind, begin) => {
  test('is recorded as an AI task: a note for today, a running run of it, the ids passed to the AI', async () => {
    const h = harness()
    try {
      const runId = await begin(h)

      expect(runId).toEqual(expect.any(String))
      const notes = h.taskNotes()
      expect(notes).toHaveLength(1)
      const { file, content } = notes[0]
      const frontmatter = frontmatterOf(content)
      expect(frontmatter).toMatchObject({ target_date: getToday(), ai_task: true })
      expect(frontmatter.taskId).toEqual(expect.stringMatching(/^tc-task-/))
      const linked = kind === 'goal' ? h.goal : h.project
      expect(frontmatter[kind]).toBe(`[[${linked.basename}]]`)
      expect(frontmatter[kind === 'goal' ? 'project' : 'goal']).toBeUndefined()
      // The note keeps the session's name, not its first message (which holds this device's paths).
      expect(content).toContain(linked.basename)
      expect(content).not.toContain(VAULT)

      const run = h.manager.getRun(runId!) as AiRunRecord
      // The task, its tab and its row carry the session's name (LEV-600).
      expect(run).toMatchObject({ taskPath: file.path, taskId: frontmatter.taskId, taskName: file.basename, status: 'running' })
      // Picked in the AI ▾ menu, or the default AI for the entries without one.
      expect(run.host).toBe(DEFAULT_AI_ENTRIES.has(_entry) ? 'claude' : 'codex')
      expect(run.endsWithProcess).toBe(true)
      expect(h.manager.hasTaskRunLifecycle(file.path)).toBe(true)
      expect(h.start).toHaveBeenCalledTimes(1)
      const request = h.start.mock.calls[0][0] as { prompt: string; cwd: string; envPatch: Record<string, string> }
      expect(request.cwd).toBe(VAULT)
      expect(request.prompt).toContain(`proposal-${String(frontmatter.taskId)}-`)
      expect(request.envPatch).toMatchObject({ TCO_TASK_ID: frontmatter.taskId, TCO_RUN_ID: runId })
      expect(showAiChatRun).toHaveBeenCalledWith(h.plugin.app, runId)
      expect(h.close).toHaveBeenCalled()
      expect(h.sessionState.load().find((item) => item.record.id === runId)?.record.endsWithProcess).toBe(true)
    } finally {
      h.manager.dispose()
    }
  })
})

describe('what stays as it was', () => {
  test.each([
    ['a runtime from before LEV-607', { sessionRuntime: false }],
    ['no TaskChute views to start it in', { views: false }],
  ] as const)('with %s, the session belongs to no task, as before', async (_case, options) => {
    const h = harness(options)
    try {
      const runId = await startGoalSession(h.plugin as never, h.goal, 'brainstorm', { choice: { ...picked, mode: 'brainstorm' } })
      expect(runId).toEqual(expect.any(String))
      expect(h.taskNotes()).toHaveLength(0)
      expect(h.manager.getRun(runId!)).toMatchObject({ taskPath: '', host: 'shell' })
      expect(h.startPickedAiTask).not.toHaveBeenCalled()
    } finally {
      h.manager.dispose()
    }
  })

  const NOT_STARTED = 'Could not start working on the goal with AI.'
  /** Its own, not the "Created task" each new note shows. */
  const notStarted = () => (Notice as unknown as jest.Mock).mock.calls.filter(([message]) => message === NOT_STARTED).length

  test('a session no TaskChute view could be made for says it did not start, and leaves no task', async () => {
    const h = harness()
    Object.assign(h.plugin.taskChuteViews!, { createBackgroundView: jest.fn(async () => null) })
    try {
      await expect(startGoalSession(h.plugin as never, h.goal, 'brainstorm', { choice: { ...picked, mode: 'brainstorm' } })).resolves.toBeNull()
      expect(notStarted()).toBe(1)
      expect(h.taskNotes()).toHaveLength(0)
    } finally {
      h.manager.dispose()
    }
  })

  test('a session whose note Obsidian never reads says it did not start, and leaves no task', async () => {
    jest.useFakeTimers()
    const h = harness()
    const read = h.plugin.app.metadataCache.getFileCache
    Object.assign(h.plugin.app.metadataCache, { getFileCache: (file: TFile) => (file.path.startsWith('Tasks/') ? null : read(file)) })
    try {
      const started = startGoalSession(h.plugin as never, h.goal, 'brainstorm', { choice: { ...picked, mode: 'brainstorm' } })
      await jest.advanceTimersByTimeAsync(3_000)
      await expect(started).resolves.toBeNull()
      expect(notStarted()).toBe(1)
      expect(h.startPickedAiTask).not.toHaveBeenCalled()
      expect(h.taskNotes()).toHaveLength(0)
    } finally {
      h.manager.dispose()
      jest.useRealTimers()
    }
  })

  test('a session whose start is refused leaves no task behind', async () => {
    const h = harness()
    h.startPickedAiTask.mockImplementation(async () => 'not-started')
    try {
      const runId = await startGoalSession(h.plugin as never, h.goal, 'brainstorm', { choice: { ...picked, mode: 'brainstorm' } })
      expect(runId).toBeNull()
      expect(h.taskNotes()).toHaveLength(0)
      expect(h.trashed).toHaveLength(1)
      expect(showAiChatRun).not.toHaveBeenCalled()
      // The start that refused said why.
      expect(notStarted()).toBe(0)
    } finally {
      h.manager.dispose()
    }
  })
})
