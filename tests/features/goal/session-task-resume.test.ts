import type { AiRunRecord } from '@/features/ai-task/types'
import type { AgentSessionListItem } from '@/features/ai-task/sessions/AgentSessionHistory'
import { startGoalSession } from '@/features/goal/goalSession'
import { resumeSessionTask } from '@/features/goal/resumeSessionTask'
import { VAULT, harness } from './sessionTaskHarness'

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

const item = (overrides: Partial<AgentSessionListItem> = {}): AgentSessionListItem => ({
  host: 'codex', id: '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b', path: '/home/.codex/sessions/rollout.jsonl', cwd: VAULT,
  title: 'Brainstorm the TaskChute goal', archived: false, updatedAt: 1, ...overrides,
})

async function startedSession(conversation: () => string | null) {
  const h = harness({ conversation })
  const firstRun = await startGoalSession(h.plugin as never, h.goal, 'brainstorm', {
    choice: { host: 'codex', modelId: '', effort: 'automatic', mode: 'brainstorm' },
  })
  h.exit(0, { status: 'succeeded', exitCode: 0, signal: null })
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
    const request = h.start.mock.calls[1][0] as { prompt: string; cwd: string; extraArgs: string[]; envPatch: Record<string, string> }
    expect(request).toMatchObject({ prompt: '', cwd: VAULT, extraArgs: ['resume', '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b'] })
    expect(request.envPatch).toMatchObject({ TCO_TASK_ID: firstRun.taskId, TCO_RUN_ID: resumed })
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
