/**
 * LEV-419: the project's AI instructions open the first prompt of every run,
 * for every agent, and are not sent again on a follow-up.
 */
import { TFile } from 'obsidian'
import {
  AiTaskManager,
  type AiTaskManagerDeps,
} from '@/features/ai-task/services/AiTaskManager'
import type {
  AiDispatcher,
  AiRunCallbacks,
  AiRunRequest,
} from '@/features/ai-task/services/dispatchers/Dispatcher'

class CapturingDispatcher implements AiDispatcher {
  readonly requests: AiRunRequest[] = []
  readonly callbacks: AiRunCallbacks[] = []

  start(request: AiRunRequest, callbacks: AiRunCallbacks) {
    this.requests.push(request)
    this.callbacks.push(callbacks)
    return { pid: 123, stop: jest.fn(), forceKill: jest.fn() }
  }
}

function taskFile(): TFile {
  const file = new TFile()
  file.path = 'TaskChute/Task/Write.md'
  file.basename = 'Write'
  file.extension = 'md'
  return file
}

type GoalPathResult = {
  entries: Array<{ name: string; purpose: string; successLine: string; notePath: string }>
} | null

function createManager(
  host: 'claude' | 'codex' | 'cursor',
  instructions: { projectName: string; text: string; notePath: string } | null,
  goalPath: GoalPathResult = null,
) {
  const dispatcher = new CapturingDispatcher()
  const deps: AiTaskManagerDeps = {
    app: {
      vault: {
        cachedRead: async () => '# Write\n\n## Prompt\n\nWrite the page.\n',
        adapter: { getBasePath: () => '/vault' },
      },
      metadataCache: {
        getFileCache: () => ({
          frontmatter: { ai_task: true, ai_task_host: host, project: '[[Site]]' },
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
    projectInstructionsProvider: { getInstructions: async () => instructions },
    goalPathProvider: { getGoalPath: async () => goalPath },
  }
  return { manager: new AiTaskManager(deps), dispatcher }
}

describe('AiTaskManager project instructions', () => {
  test('the first prompt starts with the project instructions, then the task prompt', async () => {
    const { manager } = createManager('claude', {
      projectName: 'Site',
      text: 'Write in Japanese.',
      notePath: 'Projects/Site AI instructions.md',
    })
    const prepared = await manager.prepareRun(taskFile(), { mode: 'headless' })
    expect(prepared.prompt.startsWith('# Project instructions')).toBe(true)
    expect(prepared.prompt).toContain('Write in Japanese.')
    expect(prepared.prompt.indexOf('Write in Japanese.')).toBeLessThan(
      prepared.prompt.indexOf('Write the page.'),
    )
  })

  test('without instructions the prompt is unchanged', async () => {
    const withNone = createManager('claude', null)
    const prepared = await withNone.manager.prepareRun(taskFile(), { mode: 'headless' })
    expect(prepared.prompt).toBe('Write the page.')
  })

  test('Claude Code, Codex and Cursor get the same prompt', async () => {
    const instructions = { projectName: 'Site', text: 'Rule.', notePath: 'Projects/Site AI instructions.md' }
    const prompts = await Promise.all(
      (['claude', 'codex', 'cursor'] as const).map(async (host) => {
        const { manager } = createManager(host, instructions)
        return (await manager.prepareRun(taskFile(), { mode: 'headless' })).prompt
      }),
    )
    expect(new Set(prompts).size).toBe(1)
  })

  test('a long note is cut and named by its absolute path', async () => {
    const { manager } = createManager('claude', {
      projectName: 'Site',
      text: 'x'.repeat(5000),
      notePath: 'Projects/Site AI instructions.md',
    })
    const prepared = await manager.prepareRun(taskFile(), { mode: 'headless' })
    expect(prepared.prompt).toContain('Read the rest in: /vault/Projects/Site AI instructions.md')
  })

  test('a follow-up does not send the instructions again', async () => {
    const { manager, dispatcher } = createManager('claude', {
      projectName: 'Site',
      text: 'Rule.',
      notePath: 'Projects/Site AI instructions.md',
    })
    const record = await manager.startPreparedRun(
      await manager.prepareRun(taskFile(), { mode: 'headless' }),
    )
    dispatcher.callbacks[0].onEvent({ kind: 'init', sessionId: 's-1' })
    dispatcher.callbacks[0].onExit({ status: 'succeeded', exitCode: 0, signal: null })
    await manager.followUp(record.id, 'One more thing')
    expect(dispatcher.requests[1].prompt).toBe('One more thing')
  })

  test('LEV-425: the goal path comes first and the run records what was sent', async () => {
    const goalPath = {
      entries: [
        { name: 'Launch', purpose: 'Open the course', successLine: 'Live on 12/23', notePath: 'Goals/Launch.md' },
        { name: 'Get students', purpose: 'Fill the seats', successLine: '50 sign-ups', notePath: 'Goals/Get students.md' },
      ],
    }
    const { manager } = createManager(
      'claude',
      { projectName: 'Site', text: 'Rule.', notePath: 'Projects/Site AI instructions.md' },
      goalPath,
    )
    const prepared = await manager.prepareRun(taskFile(), { mode: 'headless' })
    expect(prepared.prompt.startsWith('# Goal path')).toBe(true)
    expect(prepared.prompt.indexOf('Purpose: Fill the seats')).toBeLessThan(
      prepared.prompt.indexOf('# Project instructions'),
    )
    expect(prepared.prompt).toContain('Note: /vault/Goals/Get students.md')
    const record = await manager.startPreparedRun(prepared)
    expect(record).toMatchObject({
      promptGoalNotes: ['Goals/Launch.md', 'Goals/Get students.md'],
      promptInstructionsNote: 'Projects/Site AI instructions.md',
      promptContextTruncated: false,
    })
    expect(record.promptContextChars).toBe(prepared.prompt.length - 'Write the page.'.length)
  })

  test('LEV-425: Claude Code, Codex and Cursor get the same goal path', async () => {
    const goalPath = {
      entries: [{ name: 'Launch', purpose: 'Open', successLine: 'Live', notePath: 'Goals/Launch.md' }],
    }
    const prompts = await Promise.all(
      (['claude', 'codex', 'cursor'] as const).map(async (host) => {
        const { manager } = createManager(host, null, goalPath)
        return (await manager.prepareRun(taskFile(), { mode: 'headless' })).prompt
      }),
    )
    expect(new Set(prompts).size).toBe(1)
  })

  test('a run with neither goal nor instructions records nothing extra', async () => {
    const { manager } = createManager('claude', null, null)
    const record = await manager.startPreparedRun(await manager.prepareRun(taskFile(), { mode: 'headless' }))
    expect(record.promptGoalNotes).toBeUndefined()
    expect(record.promptContextChars).toBeUndefined()
  })

  test('LEV-430: without a recipe, the goal path asks for the progress report', async () => {
    const goalPath = {
      entries: [{ name: 'Launch', purpose: 'Open', successLine: 'Live by 12/23', notePath: 'Goals/Launch.md' }],
    }
    const { manager } = createManager('claude', null, goalPath)
    const prepared = await manager.prepareRun(taskFile(), { mode: 'headless' })
    expect(prepared.prompt).toContain('how far this work moved toward the success line of "Launch"')
    expect(prepared.prompt).not.toContain('# TaskChute execution contract')
  })
})
