/**
 * The goal tree's "AI ▾" on a task: a human task becomes an AI task on the
 * default AI, keeping its Prompt section, before it is started by taskId.
 */
import { AiTaskManager } from '@/features/ai-task/services/AiTaskManager'
import { TFile } from 'obsidian'
import type { TaskChutePluginLike } from '@/types'
import { readAiTaskConfig } from '@/features/ai-task/services/AiTaskFrontmatterReader'
import { EXACT_PROMPT_END_MARKER, EXACT_PROMPT_START_MARKER } from '@/features/ai-task/services/PromptExtractor'
import { prepareTaskForAiStart } from '@/features/goal/taskAiStart'

/** A vault with one note whose metadata cache follows each write, as Obsidian's does. */
function harness(initial: { content: string; frontmatter: Record<string, unknown> }, settings: Record<string, unknown> = {}) {
  let content = initial.content
  let frontmatter: Record<string, unknown> = { ...initial.frontmatter }
  const file = new TFile()
  file.path = 'TaskChute/Task/Sign-up form.md'
  file.basename = 'Sign-up form'
  file.extension = 'md'

  const listeners = new Set<(changed: TFile) => void>()
  const indexed = () => {
    for (const listener of [...listeners]) listener(file)
  }
  const app = {
    vault: {
      getAbstractFileByPath: jest.fn((path: string): TFile | null => path === file.path ? file : null),
      read: jest.fn(async () => content),
      cachedRead: jest.fn(async () => content),
      modify: jest.fn(async (_file: TFile, updated: string) => {
        content = updated
        const host = /^ai_task_host: (\S+)$/mu.exec(updated)?.[1]
        if (/^ai_task: true$/mu.test(updated)) frontmatter = { ...frontmatter, ai_task: true, ai_task_host: host }
        window.setTimeout(indexed, 0)
      }),
    },
    fileManager: {
      processFrontMatter: jest.fn(async (_file: TFile, edit: (fm: Record<string, unknown>) => void) => {
        const next = { ...frontmatter }
        edit(next)
        frontmatter = next
        window.setTimeout(indexed, 0)
      }),
    },
    metadataCache: {
      getFileCache: () => ({ frontmatter }),
      on: (_name: string, listener: (changed: TFile) => void) => {
        listeners.add(listener)
        return listener
      },
      offref: (ref: (changed: TFile) => void) => {
        listeners.delete(ref)
      },
    },
  }
  const plugin = {
    app,
    settings: settings,
    pathManager: { getTaskFolderPath: () => 'TaskChute/Task' },
  } as unknown as TaskChutePluginLike
  return { plugin, file, app, content: () => content, frontmatter: () => frontmatter }
}

const humanNote = (body: string[]) =>
  ['---', 'tags:', '  - task', 'taskId: tc-task-1', 'scheduled_time: "09:00"', '---', '', '# Sign-up form', '', ...body].join('\n')

describe('one-off launch through the task dispatcher', () => {
  const choice = { host: 'antigravity', modelId: 'gemini-4-neon', effort: 'low', mode: 'advance' } as const
  const saved = { taskId: 'tc-task-1', ai_task: true, ai_task_host: 'claude',
    ai_task_args: ['--dangerously-skip-permissions', '--model=opus', '--effort=high', '--unknown'] }
  function runtime(h: ReturnType<typeof harness>, missing = 'claude') {
    const start = jest.fn(() => ({ pid: 1, stop: jest.fn(), forceKill: jest.fn() }))
    const other = { start: jest.fn() }
    const resolve = jest.fn(async (host: string) => {
      if (host === missing) throw new Error('missing')
      return '/fake/' + host
    })
    const manager = new AiTaskManager({
      app: { ...h.app, vault: { ...h.app.vault, adapter: { getBasePath: () => '/vault' } } },
      dispatchers: { claude: other, codex: other, cursor: other, antigravity: { start } },
      binaryLocator: { resolve },
      logWriter: { writeRunLog: async () => 'log.md', pruneOldLogs: async () => undefined },
    })
    return { manager, resolve, start, other }
  }

  test('the dispatcher refuses a picked effort the current catalog no longer offers', async () => {
    const h = harness({ content: humanNote(['## Prompt', '', 'Draft']), frontmatter: saved })
    const { manager, start } = runtime(h)
    const { AiModelCatalog } = await import('@/features/ai-task/models/AiModelCatalog')
    const catalog = new AiModelCatalog({}, async () => [
      { id: choice.modelId, label: 'Neon', reasoningLevels: ['low'] },
    ])
    await catalog.refresh(choice.host)
    jest.spyOn(manager, 'getModelCatalog').mockReturnValue(catalog)
    await expect(manager.preparePickedRun(h.file, { ...choice, effort: 'high' })).rejects.toThrow(/effort/i)
    const valid = await manager.preparePickedRun(h.file, choice)
    expect(valid.extraArgs).toEqual(['--mode', 'auto', '--model=gemini-4-neon', '--effort', 'low'])
    expect(start).not.toHaveBeenCalled()
    manager.dispose()
  })

  test('a picked task keeps the exact validated preparation through dispatch', async () => {
    const h = harness({ content: humanNote(['## Prompt', '', 'Draft']), frontmatter: saved })
    const { manager, start } = runtime(h)
    // The runtime can key its ownership checks by the frozen preparation.
    const core = jest.spyOn(manager as unknown as { prepareRunCore(): Promise<unknown> }, 'prepareRunCore')
    try {
      const prepared = await manager.preparePickedRun(h.file, choice)
      expect(core).toHaveBeenCalledTimes(1)
      expect(prepared).toBe(await core.mock.results[0].value)
      await manager.startPreparedRun(prepared)
      expect(start).toHaveBeenCalledTimes(1)
    } finally {
      manager.dispose()
    }
  })

  test.each(['ordinary', 'picked', 'replaced'])('a running manager without picker fields supports %s preparations', async route => {
    const h = harness({ content: humanNote(['## Prompt', '', 'Draft']), frontmatter: saved })
    const { manager, start, other } = runtime(h, 'none')
    other.start.mockReturnValue({ pid: 1, stop: jest.fn(), forceKill: jest.fn() })
    // A live instance can gain new methods without running the new constructor.
    Reflect.deleteProperty(manager, 'pickedChecks')
    try {
      const prepared = route === 'ordinary'
        ? await manager.prepareRun(h.file)
        : await manager.preparePickedRun(h.file, choice)
      const pending = manager.startPreparedRun(prepared)
      if (route === 'replaced') {
        h.app.vault.getAbstractFileByPath.mockReturnValue(Object.assign(new TFile(), { path: h.file.path }))
        await expect(pending).rejects.toThrow()
        expect(manager.hasTaskRunLifecycle(h.file.path)).toBe(false)
        expect(manager.getRuns()).toEqual([])
      } else {
        await expect(pending).resolves.toMatchObject({ host: route === 'ordinary' ? 'claude' : choice.host })
      }
      expect(other.start).toHaveBeenCalledTimes(route === 'ordinary' ? 1 : 0)
      expect(start).toHaveBeenCalledTimes(route === 'picked' ? 1 : 0)
    } finally {
      manager.dispose()
    }
  })

  test.each(['file', 'effort'])('rechecks %s inside the last asynchronous dispatch boundary', async change => {
    const h = harness({ content: humanNote(['## Prompt', '', 'Draft']), frontmatter: saved })
    const { manager, start } = runtime(h)
    const { AiModelCatalog } = await import('@/features/ai-task/models/AiModelCatalog')
    const catalog = new AiModelCatalog({})
    jest.spyOn(manager, 'getModelCatalog').mockReturnValue(catalog)
    try {
      const prepared = await manager.preparePickedRun(h.file, choice)
      const pending = manager.startPreparedRun(prepared)
      if (change === 'file') h.app.vault.getAbstractFileByPath.mockReturnValue(Object.assign(new TFile(), { path: h.file.path }))
      else jest.spyOn(catalog, 'find').mockReturnValue({ id: choice.modelId, label: 'Neon', reasoningLevels: ['high'] })
      await expect(pending).rejects.toThrow()
      expect(manager.hasTaskRunLifecycle(h.file.path)).toBe(false)
      expect(manager.getRuns()).toEqual([])
      expect(start).not.toHaveBeenCalled()
    } finally {
      manager.dispose()
    }
  })

  test('concurrent preparations of one task keep brainstorm instructions local to the pick', async () => {
    const h = harness({ content: humanNote(['## Prompt', '', 'Draft']), frontmatter: saved })
    const { manager, start } = runtime(h, 'none')
    let resume!: (body: string) => void
    h.app.vault.cachedRead.mockReturnValueOnce(new Promise(resolve => { resume = resolve }))
    const pending = manager.preparePickedRun(h.file, { ...choice, mode: 'brainstorm' })
    const advance = await manager.preparePickedRun(h.file, choice)
    const ordinary = await manager.prepareRun(h.file)
    resume(h.content())
    const brainstorm = await pending
    await manager.startPreparedRun(advance)
    manager.dispose()
    const instruction = 'Do not start the work yet.'
    expect(brainstorm.prompt).toContain(instruction)
    expect(ordinary.prompt).not.toContain(instruction)
    expect(advance.prompt).not.toContain(instruction)
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ prompt: advance.prompt }), expect.anything())
  })

  test.each([true, false])('only the selected CLI receives the original prompt, AI note = %s', async ai => {
    const h = harness({ content: humanNote(['## Prompt', '', 'Keep this request.', '']),
      frontmatter: ai ? saved : { taskId: 'tc-task-1' } })
    await prepareTaskForAiStart(h.plugin, h.file, 'Draft')
    const before = h.content()
    const { manager, start, other, resolve } = runtime(h)
    const prepared = await manager.preparePickedRun(h.file, choice, { mode: 'headless', allowSkipPermissions: true })
    await manager.startPreparedRun(prepared)
    expect(start).toHaveBeenCalledTimes(1)
    expect(start).toHaveBeenCalledWith(expect.objectContaining({
      binaryPath: '/fake/antigravity', prompt: expect.stringContaining('Keep this request.'),
      extraArgs: ['--mode', 'auto', '--model=gemini-4-neon', '--effort', 'low'],
    }), expect.anything())
    expect(resolve.mock.calls).toEqual([['antigravity']])
    expect(other.start).not.toHaveBeenCalled()
    expect(h.content()).toBe(before)
    expect(h.frontmatter().ai_task_host).toBe('claude')
    if (ai) expect(h.frontmatter()).toEqual(saved)
    manager.dispose()
  })

  test('missing picked CLI never falls back, and ordinary preparation still uses the note', async () => {
    const h = harness({ content: humanNote(['## Prompt', '', 'Draft']), frontmatter: saved })
    const { manager, start, other } = runtime(h, 'antigravity')
    await expect(manager.preparePickedRun(h.file, choice)).rejects.toThrow('missing')
    const brainstorm = await manager.preparePickedRun(h.file, {
      ...choice, host: 'claude', modelId: 'opus', mode: 'brainstorm',
    })
    expect(brainstorm.prompt).toContain('Do not start the work yet.')
    const normal = await manager.prepareRun(h.file)
    expect(normal.prompt).not.toContain('Do not start the work yet.')
    expect(normal.host).toBe('claude')
    expect(normal.extraArgs).toEqual(['--permission-mode', 'auto', '--model=opus', '--effort=high'])
    const auto = await manager.preparePickedRun(h.file, { ...choice, host: 'claude', modelId: 'opus', effort: 'automatic' })
    expect(auto.extraArgs).toEqual(['--permission-mode', 'auto', '--model=opus'])
    expect(auto.skipPermissionsDowngraded).toBe(true)
    expect(start).not.toHaveBeenCalled()
    expect(other.start).not.toHaveBeenCalled()
    manager.dispose()
  })
})

describe('prepareTaskForAiStart', () => {
  test.each(['cachedRead', 'read'] as const)('does not convert a replacement during %s', async operation => {
    const h = harness({ content: humanNote(['## Prompt', '', 'Draft']), frontmatter: { taskId: 'tc-task-1' } })
    h.app.vault[operation].mockImplementationOnce(async () => {
      h.app.vault.getAbstractFileByPath.mockReturnValue(Object.assign(new TFile(), { path: h.file.path }))
      return h.content()
    })
    const result = await prepareTaskForAiStart(h.plugin, h.file, 'Draft')
    expect(result).toBeNull()
    expect(h.app.vault.modify).not.toHaveBeenCalled()
  })

  test('makes a human task an AI task on the default AI, keeping its Prompt section and start time', async () => {
    const h = harness(
      {
        content: humanNote(['## Prompt', '', EXACT_PROMPT_START_MARKER, 'Build the form.', EXACT_PROMPT_END_MARKER, '']),
        frontmatter: { tags: ['task'], taskId: 'tc-task-1', scheduled_time: '09:00' },
      },
      { aiTaskDefaultHost: 'codex' },
    )

    const target = await prepareTaskForAiStart(h.plugin, h.file, 'Sign-up form')

    expect(target).toEqual({ taskId: 'tc-task-1', changed: true })
    expect(h.content()).toContain('ai_task: true')
    expect(h.content()).toContain('ai_task_host: codex')
    expect(h.content()).toContain('scheduled_time: "09:00"')
    expect(h.content()).toContain('taskId: tc-task-1')
    // The execution mode a new AI task gets (auto), not the CLI's own default.
    expect(h.content()).toContain('--approve-for-me')
    expect(h.content().split(EXACT_PROMPT_START_MARKER)).toHaveLength(2)
    expect(h.content()).toContain(`${EXACT_PROMPT_START_MARKER}\nBuild the form.\n${EXACT_PROMPT_END_MARKER}`)
    // Resolved only once the cache has the change, so the start reads an AI task.
    expect(readAiTaskConfig(h.frontmatter())?.host).toBe('codex')
  })

  test('asks the AI for the task by its name when the note has no Prompt section', async () => {
    const h = harness({
      content: humanNote(['Notes by hand.', '']),
      frontmatter: { tags: ['task'], taskId: 'tc-task-1' },
    })

    await prepareTaskForAiStart(h.plugin, h.file, 'Sign-up form')

    expect(h.content()).toContain('ai_task_host: claude')
    expect(h.content()).toContain('Notes by hand.')
    expect(h.content()).toContain(`## Prompt\n\n${EXACT_PROMPT_START_MARKER}\nSign-up form\n${EXACT_PROMPT_END_MARKER}`)
  })

  test('falls back to Claude Code for an unknown default', async () => {
    const h = harness(
      { content: humanNote(['']), frontmatter: { tags: ['task'], taskId: 'tc-task-1' } },
      { aiTaskDefaultHost: 'gpt' },
    )

    await prepareTaskForAiStart(h.plugin, h.file, 'Sign-up form')

    expect(h.content()).toContain('ai_task_host: claude')
  })

  test('gives a task without a taskId one before making it an AI task', async () => {
    const h = harness({
      content: ['---', 'tags:', '  - task', '---', '', '# Sign-up form', ''].join('\n'),
      frontmatter: { tags: ['task'] },
    })

    const target = await prepareTaskForAiStart(h.plugin, h.file, 'Sign-up form')

    expect(target?.taskId).toMatch(/^tc-task-/)
    expect(h.frontmatter().taskId).toBe(target?.taskId)
    expect(h.app.fileManager.processFrontMatter).toHaveBeenCalledTimes(1)
    expect(h.app.vault.modify).toHaveBeenCalledTimes(1)
  })

  test('falls back to the first enabled AI when the stored default AI is disabled', async () => {
    const h = harness(
      { content: humanNote(['']), frontmatter: { tags: ['task'], taskId: 'tc-task-1' } },
      { aiTaskDefaultHost: 'claude', aiTaskEnabledHosts: ['antigravity'] },
    )

    await prepareTaskForAiStart(h.plugin, h.file, 'Sign-up form')

    expect(h.content()).toContain('ai_task_host: antigravity')
    expect(h.content()).toContain('--mode')
    expect(h.content()).toContain('auto')
  })

  test('leaves an AI task as it is', async () => {
    const content = ['---', 'ai_task: true', 'ai_task_host: cursor', 'taskId: tc-task-1', '---', ''].join('\n')
    const h = harness(
      { content, frontmatter: { ai_task: true, ai_task_host: 'cursor', taskId: 'tc-task-1' } },
      { aiTaskDefaultHost: 'codex' },
    )

    const target = await prepareTaskForAiStart(h.plugin, h.file, 'Sign-up form')

    expect(target).toEqual({ taskId: 'tc-task-1', changed: false })
    expect(h.app.vault.modify).not.toHaveBeenCalled()
    expect(h.app.fileManager.processFrontMatter).not.toHaveBeenCalled()
    expect(h.content()).toBe(content)
  })
})

test('a prompt edited right after the conversion write cancels the start instead of becoming its revision', async () => {
  const h = harness({
    content: humanNote(['## Prompt', '', 'Draft']),
    frontmatter: { tags: ['task'], taskId: 'tc-task-1', scheduled_time: '09:00' },
  })
  const write = h.app.vault.modify.getMockImplementation()!
  h.app.vault.modify.mockImplementation(async (file: TFile, updated: string) => {
    await write(file, updated)
    // The user edits the prompt before save() resolves.
    h.app.vault.read.mockImplementation(async () => updated.replace('Draft', 'Edited'))
  })
  const written = jest.fn()

  await expect(prepareTaskForAiStart(h.plugin, h.file, 'Sign-up form', undefined, () => true, written)).resolves.toBeNull()
  expect(written).not.toHaveBeenCalled()
})
