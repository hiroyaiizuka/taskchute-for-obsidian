/**
 * The goal tree's "AI ▾ → Brainstorm" on a task: the first prompt asks the AI
 * to agree on the task's purpose and approach with the person before working.
 */
import { TFile } from 'obsidian'
import {
  buildBrainstormBlock,
  composeAiTaskInitialPromptWithContext,
} from '@/features/ai-task/services/AiTaskInitialPrompt'
import { AiTaskManager, type AiTaskManagerDeps } from '@/features/ai-task/services/AiTaskManager'
import type { AiDispatcher } from '@/features/ai-task/services/dispatchers/Dispatcher'

describe('composeAiTaskInitialPromptWithContext with brainstorm', () => {
  test('puts the brainstorm request ahead of the task request', () => {
    const { prompt, context } = composeAiTaskInitialPromptWithContext({
      projectInstructions: null,
      taskPrompt: 'Write the page.',
      brainstorm: true,
    })
    expect(prompt).toBe(`${buildBrainstormBlock()}\n\n---\n\nWrite the page.`)
    expect(prompt).toContain('Do not start the work yet.')
    expect(context).toEqual({ chars: 0, truncated: false })
  })

  test('comes after the project instructions and is not counted as context', () => {
    const { prompt, context } = composeAiTaskInitialPromptWithContext({
      projectInstructions: { projectName: 'Site', text: 'Rule.' },
      taskPrompt: 'Write the page.',
      brainstorm: true,
    })
    const plain = composeAiTaskInitialPromptWithContext({
      projectInstructions: { projectName: 'Site', text: 'Rule.' },
      taskPrompt: 'Write the page.',
    })
    expect(prompt.indexOf('Rule.')).toBeLessThan(prompt.indexOf('Do not start the work yet.'))
    expect(prompt.indexOf('Do not start the work yet.')).toBeLessThan(prompt.indexOf('Write the page.'))
    expect(context).toEqual(plain.context)
  })

  test('stands alone when the task has no request', () => {
    const { prompt } = composeAiTaskInitialPromptWithContext({
      projectInstructions: null,
      taskPrompt: '',
      brainstorm: true,
    })
    expect(prompt).toBe(buildBrainstormBlock())
  })

  test('leaves the prompt as it was without brainstorm', () => {
    const { prompt } = composeAiTaskInitialPromptWithContext({
      projectInstructions: null,
      taskPrompt: 'Write the page.',
    })
    expect(prompt).toBe('Write the page.')
  })
})

describe('AiTaskManager.requestBrainstormStart', () => {
  function createManager(body = '# Write\n\n## Prompt\n\nWrite the page.\n') {
    const dispatcher: AiDispatcher = {
      start: () => ({ pid: 1, stop: jest.fn(), forceKill: jest.fn() }),
    }
    const deps: AiTaskManagerDeps = {
      app: {
        vault: {
          cachedRead: async () => body,
          adapter: { getBasePath: () => '/vault' },
        },
        metadataCache: {
          getFileCache: () => ({
            frontmatter: { ai_task: true, ai_task_host: 'claude' },
            headings: [{ heading: 'Prompt', level: 2, position: { start: { line: 2 } } }],
          }),
        },
      },
      dispatchers: { claude: dispatcher, codex: dispatcher, cursor: dispatcher, antigravity: dispatcher },
      binaryLocator: { resolve: async () => '/bin/agent' },
      logWriter: {
        writeRunLog: async () => 'log.md',
        upsertRunLog: async () => 'log.md',
        pruneOldLogs: async () => undefined,
      },
    }
    return new AiTaskManager(deps)
  }

  function taskFile(path = 'TaskChute/Task/Write.md'): TFile {
    const file = new TFile()
    file.path = path
    file.basename = 'Write'
    file.extension = 'md'
    return file
  }

  test('runs of that task prepared until it is ended open with the brainstorm request', async () => {
    const manager = createManager()
    const end = manager.requestBrainstormStart('TaskChute/Task/Write.md')

    const first = await manager.prepareRun(taskFile(), { mode: 'headless' })
    expect(first.prompt).toBe(`${buildBrainstormBlock()}\n\n---\n\nWrite the page.`)
    // A retry of the same start (e.g. after the skip-permissions question) keeps it.
    const retry = await manager.prepareRun(taskFile(), { mode: 'headless' })
    expect(retry.prompt).toBe(first.prompt)
    const other = await manager.prepareRun(taskFile('TaskChute/Task/Other.md'), { mode: 'headless' })
    expect(other.prompt).toBe('Write the page.')

    end()
    const later = await manager.prepareRun(taskFile(), { mode: 'headless' })
    expect(later.prompt).toBe('Write the page.')
  })

  test('the flag stays until every overlapping request has ended, and ending twice counts once', async () => {
    const manager = createManager()
    const first = manager.requestBrainstormStart('TaskChute/Task/Write.md')
    const second = manager.requestBrainstormStart('TaskChute/Task/Write.md')

    first()
    first()
    const during = await manager.prepareRun(taskFile(), { mode: 'headless' })
    expect(during.prompt).toBe(`${buildBrainstormBlock()}\n\n---\n\nWrite the page.`)

    second()
    const after = await manager.prepareRun(taskFile(), { mode: 'headless' })
    expect(after.prompt).toBe('Write the page.')
  })

  test('a headless brainstorm starts without a Prompt section; an ordinary start still needs one', async () => {
    const manager = createManager('# Write\n')
    await expect(manager.prepareRun(taskFile(), { mode: 'headless' })).rejects.toThrow()

    const end = manager.requestBrainstormStart('TaskChute/Task/Write.md')
    const run = await manager.prepareRun(taskFile(), { mode: 'headless' })
    expect(run.prompt).toBe(buildBrainstormBlock())
    end()
  })
})
