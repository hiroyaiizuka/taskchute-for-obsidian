/**
 * The goal tree's "AI ▾" on a task: a human task becomes an AI task on the
 * default AI, keeping its Prompt section, before it is started by taskId.
 */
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

describe('prepareTaskForAiStart', () => {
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
