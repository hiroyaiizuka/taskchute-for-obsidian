import { TaskActionRunner, type TaskActionRunnerHost } from '@/features/task-actions/TaskActionRunner'

function createHost(overrides: Partial<TaskActionRunnerHost> = {}) {
  const calls: string[] = []
  const host: TaskActionRunnerHost = {
    openUrl: jest.fn((url: string) => {
      calls.push(`open ${url}`)
    }),
    canRunAiTasks: jest.fn(() => true),
    startAiTask: jest.fn(async (taskId: string) => {
      calls.push(`ai ${taskId}`)
    }),
    notifyFailure: jest.fn(),
    ...overrides,
  }
  return { host, calls }
}

describe('TaskActionRunner', () => {
  test('runs actions top to bottom, each once', async () => {
    const { host, calls } = createHost()
    await new TaskActionRunner(host).run([
      { type: 'open_url', url: 'https://a.example', openIn: 'obsidian' },
      { type: 'run_ai_task', taskId: 'tc-1' },
      { type: 'open_url', url: 'zoommtg://zoom.us/join', openIn: 'obsidian' },
    ])
    expect(calls).toEqual(['open https://a.example', 'ai tc-1', 'open zoommtg://zoom.us/join'])
  })

  test('a failing action is reported and the next one still runs', async () => {
    const { host, calls } = createHost({
      startAiTask: jest.fn(async () => {
        throw new Error('boom')
      }),
    })
    await new TaskActionRunner(host).run([
      { type: 'run_ai_task', taskId: 'tc-1' },
      { type: 'open_url', url: 'https://a.example', openIn: 'obsidian' },
    ])
    expect(host.notifyFailure).toHaveBeenCalledTimes(1)
    expect(calls).toEqual(['open https://a.example'])
  })

  test('never opens javascript: or data: URLs', async () => {
    const { host } = createHost()
    await new TaskActionRunner(host).run([
      { type: 'open_url', url: 'javascript:alert(1)', openIn: 'obsidian' },
      { type: 'open_url', url: 'data:text/html,hi', openIn: 'obsidian' },
    ])
    expect(host.openUrl).not.toHaveBeenCalled()
    expect(host.notifyFailure).toHaveBeenCalledTimes(2)
  })

  test('skips run_ai_task silently where AI tasks cannot run (mobile, no license)', async () => {
    const { host, calls } = createHost({ canRunAiTasks: () => false })
    await new TaskActionRunner(host).run([
      { type: 'run_ai_task', taskId: 'tc-1' },
      { type: 'open_url', url: 'https://a.example', openIn: 'obsidian' },
    ])
    expect(host.startAiTask).not.toHaveBeenCalled()
    expect(host.notifyFailure).not.toHaveBeenCalled()
    expect(calls).toEqual(['open https://a.example'])
  })

  test('passes where to open each URL to the host', async () => {
    const { host } = createHost()
    await new TaskActionRunner(host).run([
      { type: 'open_url', url: 'https://zoom.us/j/1', openIn: 'browser' },
      { type: 'open_url', url: 'https://a.example', openIn: 'obsidian' },
    ])
    expect(host.openUrl).toHaveBeenNthCalledWith(1, 'https://zoom.us/j/1', 'browser', expect.anything())
    expect(host.openUrl).toHaveBeenNthCalledWith(2, 'https://a.example', 'obsidian', expect.anything())
  })

  test('a slow AI start does not hold back the links after it', async () => {
    let finish: () => void = () => undefined
    const { host, calls } = createHost({
      startAiTask: jest.fn(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve
          }),
      ),
    })
    const done = new TaskActionRunner(host).run([
      { type: 'run_ai_task', taskId: 'tc-1' },
      { type: 'open_url', url: 'https://a.example', openIn: 'obsidian' },
    ])
    await Promise.resolve()
    expect(calls).toEqual(['open https://a.example'])
    finish()
    await done
  })
})
