import { TFile } from 'obsidian'
import {
  TaskActionAiTaskStarter,
  TaskActionTargetNotFoundError,
  type TaskActionAiTaskStarterHost,
} from '@/features/task-actions/TaskActionAiTaskStarter'
import type { TaskInstance } from '@/types'

const TASK_ID = 'tc-task-ai'

function aiInstance(
  state: TaskInstance['state'],
  overrides: { isRoutine?: boolean; taskId?: string; ai?: boolean } = {},
): TaskInstance {
  const file = new TFile()
  file.path = 'TASKS/AI.md'
  file.basename = 'AI'
  return {
    task: {
      file,
      path: file.path,
      name: 'AI',
      taskId: overrides.taskId ?? TASK_ID,
      isRoutine: overrides.isRoutine ?? false,
      frontmatter: overrides.ai === false ? {} : { ai_task: true },
    },
    instanceId: `ai-${state}-${Math.random()}`,
    state,
    slotKey: 'none',
  }
}

function createHost(
  visible: TaskInstance[],
  candidates: TaskInstance[] = [],
  overrides: Partial<TaskActionAiTaskStarterHost> = {},
) {
  const host: TaskActionAiTaskStarterHost = {
    getVisibleInstances: () => visible,
    getCandidateInstances: () => candidates,
    findTaskFileByTaskId: jest.fn(() => null),
    isAiRunActive: jest.fn(() => false),
    loadCandidate: jest.fn(async () => null),
    hasExecutionHistory: jest.fn(async () => false),
    moveCandidateToDay: jest.fn(async () => undefined),
    dropCandidate: jest.fn(),
    startAiTask: jest.fn(async (target: TaskInstance) => target),
    ...overrides,
  }
  return host
}

describe('TaskActionAiTaskStarter', () => {
  test.each([true, false])('keeps a pick local to the current start (already loaded = %s)', async loaded => {
    const idle = aiInstance('idle')
    const host = createHost(loaded ? [idle] : [], [], {
      findTaskFileByTaskId: () => idle.task.file ?? null,
      loadCandidate: async () => idle,
    })
    const starter = new TaskActionAiTaskStarter(host)
    const choice = { host: 'antigravity', modelId: 'gemini-4-neon', effort: 'high', mode: 'advance' } as const
    await starter.start(TASK_ID, choice, { file: idle.task.file!, path: idle.task.path, current: () => true })
    expect(host.startAiTask).toHaveBeenCalledTimes(1)
    expect(host.startAiTask).toHaveBeenCalledWith(idle, choice)
    await starter.start(TASK_ID)
    expect(host.startAiTask).toHaveBeenLastCalledWith(idle)
  })

  test('does nothing while the AI task is already running', async () => {
    const running = aiInstance('running')
    const host = createHost([aiInstance('done'), running])
    await expect(new TaskActionAiTaskStarter(host).start(TASK_ID)).resolves.toBe('already-running')
    expect(host.startAiTask).not.toHaveBeenCalled()
  })

  test('does nothing while another TaskChute view runs the same AI task', async () => {
    const candidate = aiInstance('idle')
    const host = createHost([], [], {
      findTaskFileByTaskId: jest.fn(() => candidate.task.file as TFile),
      loadCandidate: jest.fn(async () => candidate),
      isAiRunActive: jest.fn(() => true),
    })
    await expect(new TaskActionAiTaskStarter(host).start(TASK_ID)).resolves.toBe('already-running')
    expect(host.loadCandidate).not.toHaveBeenCalled()
    expect(host.startAiTask).not.toHaveBeenCalled()
  })

  test('leaves the date alone when another note with the taskId holds the AI', async () => {
    const candidate = aiInstance('idle')
    const host = createHost([], [], {
      findTaskFileByTaskId: jest.fn(() => candidate.task.file as TFile),
      loadCandidate: jest.fn(async () => candidate),
      isHeldByAnotherNote: jest.fn(() => true),
    })
    await expect(new TaskActionAiTaskStarter(host).start(TASK_ID)).resolves.toBe('already-running')
    expect(host.isHeldByAnotherNote).toHaveBeenCalledWith(TASK_ID, candidate.task.path)
    expect(host.moveCandidateToDay).not.toHaveBeenCalled()
    expect(host.startAiTask).not.toHaveBeenCalled()
  })

  test('does nothing when a row of this view is idle but its AI already runs elsewhere', async () => {
    const host = createHost([aiInstance('idle')], [], { isAiRunActive: jest.fn(() => true) })
    await expect(new TaskActionAiTaskStarter(host).start(TASK_ID)).resolves.toBe('already-running')
    expect(host.startAiTask).not.toHaveBeenCalled()
  })

  test("starts today's not-started row in place", async () => {
    const idle = aiInstance('idle')
    const host = createHost([aiInstance('done'), idle])
    await expect(new TaskActionAiTaskStarter(host).start(TASK_ID)).resolves.toBe('started')
    expect(host.startAiTask).toHaveBeenCalledWith(idle)
  })

  test('says so when the start was refused', async () => {
    const host = createHost([aiInstance('idle')], [], { startAiTask: jest.fn(async () => null) })
    await expect(new TaskActionAiTaskStarter(host).start(TASK_ID)).resolves.toBe('not-started')
  })

  test('hands a done row over, which starts as a duplicate today', async () => {
    const done = aiInstance('done')
    const host = createHost([done])
    await new TaskActionAiTaskStarter(host).start(TASK_ID)
    expect(host.startAiTask).toHaveBeenCalledWith(done)
  })

  test('ignores a non-AI task that happens to carry the id', async () => {
    const human = aiInstance('idle', { ai: false })
    const file = human.task.file as TFile
    const candidate = aiInstance('idle')
    const host = createHost([human], [], {
      findTaskFileByTaskId: jest.fn(() => file),
      loadCandidate: jest.fn(async () => candidate),
    })
    await new TaskActionAiTaskStarter(host).start(TASK_ID)
    expect(host.startAiTask).toHaveBeenCalledWith(candidate)
  })

  test('moves a not-started non-routine task from another day to today, then starts it', async () => {
    const candidate = aiInstance('idle')
    const order: string[] = []
    const host = createHost([], [], {
      findTaskFileByTaskId: jest.fn(() => candidate.task.file as TFile),
      loadCandidate: jest.fn(async () => candidate),
      moveCandidateToDay: jest.fn(async () => {
        order.push('move')
        return undefined
      }),
      startAiTask: jest.fn(async (target: TaskInstance) => {
        order.push('start')
        return target
      }),
    })
    await new TaskActionAiTaskStarter(host).start(TASK_ID)
    expect(order).toEqual(['move', 'start'])
    expect(host.dropCandidate).toHaveBeenCalledWith(candidate)
  })

  test('does not move a non-routine task that already ran on its own day', async () => {
    const candidate = aiInstance('idle')
    const host = createHost([], [], {
      findTaskFileByTaskId: jest.fn(() => candidate.task.file as TFile),
      loadCandidate: jest.fn(async () => candidate),
      hasExecutionHistory: jest.fn(async () => true),
    })
    await expect(new TaskActionAiTaskStarter(host).start(TASK_ID)).resolves.toBe('started')
    expect(host.moveCandidateToDay).not.toHaveBeenCalled()
    expect(host.startAiTask).toHaveBeenCalledWith(candidate)
  })

  test('starts a routine that is not due today without moving it', async () => {
    const candidate = aiInstance('idle', { isRoutine: true })
    const host = createHost([], [], {
      findTaskFileByTaskId: jest.fn(() => candidate.task.file as TFile),
      loadCandidate: jest.fn(async () => candidate),
    })
    await new TaskActionAiTaskStarter(host).start(TASK_ID)
    expect(host.moveCandidateToDay).not.toHaveBeenCalled()
    expect(host.startAiTask).toHaveBeenCalledWith(candidate)
  })

  test('reports a missing AI task', async () => {
    const host = createHost([])
    await expect(new TaskActionAiTaskStarter(host).start(TASK_ID)).rejects.toBeInstanceOf(
      TaskActionTargetNotFoundError,
    )
  })

  test('refuses a note that is not an AI task, and forgets the candidate', async () => {
    const candidate = aiInstance('idle', { ai: false })
    const host = createHost([], [], {
      findTaskFileByTaskId: jest.fn(() => candidate.task.file as TFile),
      loadCandidate: jest.fn(async () => candidate),
    })
    await expect(new TaskActionAiTaskStarter(host).start(TASK_ID)).rejects.toBeInstanceOf(
      TaskActionTargetNotFoundError,
    )
    expect(host.startAiTask).not.toHaveBeenCalled()
    expect(host.dropCandidate).toHaveBeenCalledWith(candidate)
  })
})
