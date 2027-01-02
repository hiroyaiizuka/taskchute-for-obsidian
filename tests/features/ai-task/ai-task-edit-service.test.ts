import { ChangedElsewhereError } from '@/utils/changedElsewhere'
import { TaskNoteChanged } from '@/services/taskNoteIdentity'
import type { App } from 'obsidian'
import { TFile } from 'obsidian'
import { parse as parseYaml } from 'yaml'
import {
  AiTaskEditService,
  AiTaskPromptMarkersError,
} from '@/features/ai-task/services/AiTaskEditService'
import {
  EXACT_PROMPT_END_MARKER,
  EXACT_PROMPT_START_MARKER,
  extractPromptSection,
} from '@/features/ai-task/services/PromptExtractor'
import { TaskRecipeAssignmentService } from '@/features/recipe/services/TaskRecipeAssignmentService'

function makeFile(path = 'TaskChute/Task/AI Review.md'): TFile {
  const file = new TFile()
  file.path = path
  file.basename = 'AI Review'
  file.extension = 'md'
  return file
}

function parseFrontmatter(content: string): Record<string, unknown> {
  const match = /^(?:\uFEFF)?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/u.exec(content)
  if (!match) throw new Error('Missing frontmatter')
  return parseYaml(match[1]) as Record<string, unknown>
}

function createHarness(initial: string, cachedReadError?: Error) {
  let content = initial
  const file = makeFile()
  const cachedRead = cachedReadError
    ? jest.fn().mockRejectedValue(cachedReadError)
    : jest.fn(async () => content)
  const read = jest.fn(async () => content)
  const modify = jest.fn(async (_file: TFile, updated: string) => {
    content = updated
  })
  const process = jest.fn(async (_file: TFile, change: (current: string) => string) => (content = change(content)))
  const recipeFile = makeFile('TaskChute/Recipes/Publish.md')
  const app = {
    vault: {
      cachedRead,
      read,
      modify,
      process,
      getAbstractFileByPath: jest.fn((path: string) =>
        path === file.path ? file : path === recipeFile.path ? recipeFile : null,
      ),
    },
  } as unknown as App
  const assignments = new TaskRecipeAssignmentService({
    app,
    getRecipeFolderPath: () => 'TaskChute/Recipes',
  })

  return {
    file,
    service: new AiTaskEditService(app, assignments),
    process,
    cachedRead,
    read,
    modify,
    getContent: () => content,
    changeOutside: (from: string, to: string) => {
      content = content.replace(from, to)
    },
    recipeFile,
  }
}

describe('AiTaskEditService', () => {
  describe('load', () => {
    test('loads normalized AI config, prompt, schedule, file, and display name', async () => {
      const content = [
        '---',
        'ai_task: true',
        'ai_task_host: codex',
        'ai_task_args:',
        '  - "--model=gpt-5.6-sol"',
        '  - "--config"',
        '  - "model_reasoning_effort=\\"max\\""',
        'ai_task_cwd: "/Users/demo/My Project"',
        'scheduled_time: "08:00"',
        '---',
        '# AI Review',
        '## Prompt',
        EXACT_PROMPT_START_MARKER,
        'Review this week.',
        EXACT_PROMPT_END_MARKER,
      ].join('\n')
      const harness = createHarness(content)
      const frontmatter = parseFrontmatter(content)

      await expect(
        harness.service.load(harness.file, frontmatter, 'AI CEO Review'),
      ).resolves.toEqual({
        file: harness.file,
        taskName: 'AI CEO Review',
        isAiTask: true,
        host: 'codex',
        args: [
          '--model=gpt-5.6-sol',
          '--config',
          'model_reasoning_effort="max"',
        ],
        cwd: '/Users/demo/My Project',
        prompt: 'Review this week.',
        scheduledTime: '08:00',
      })
      expect(harness.cachedRead).toHaveBeenCalledWith(harness.file)
      expect(harness.read).not.toHaveBeenCalled()
    })

    test('returns null without reading a non-AI task', async () => {
      const harness = createHarness('# Human task')

      await expect(
        harness.service.load(harness.file, { ai_task: false }, 'Human task'),
      ).resolves.toBeNull()
      expect(harness.cachedRead).not.toHaveBeenCalled()
      expect(harness.read).not.toHaveBeenCalled()
    })

    test('falls back to an uncached read when cachedRead fails', async () => {
      const content = [
        '---',
        'ai_task: true',
        '---',
        '## Prompt',
        'fallback content',
      ].join('\n')
      const harness = createHarness(content, new Error('stale cache'))

      const value = await harness.service.load(
        harness.file,
        { ai_task: true, '開始時刻': '09:30' },
        'Fallback',
      )

      expect(value).toMatchObject({
        host: 'claude',
        args: [],
        prompt: 'fallback content',
        scheduledTime: '09:30',
      })
      expect(harness.read).toHaveBeenCalledWith(harness.file)
    })
  })

  describe('save', () => {
    test('sets and explicitly clears recipe while undefined preserves it', async () => {
      const initial = [
        '---',
        'ai_task: true',
        'ai_task_host: claude',
        'recipe: "[[TaskChute/Recipes/Old.md]]"',
        '---',
        '## Prompt',
        EXACT_PROMPT_START_MARKER,
        'old',
        EXACT_PROMPT_END_MARKER,
      ].join('\n')
      const harness = createHarness(initial)

      await harness.service.save(harness.file, undefined, {
        host: 'claude',
        args: [],
        prompt: 'new',
        recipePath: harness.recipeFile.path,
      })
      expect(parseFrontmatter(harness.getContent()).recipe).toBe(
        '[[TaskChute/Recipes/Publish.md]]',
      )

      await harness.service.save(harness.file, undefined, {
        host: 'claude',
        args: [],
        prompt: 'new',
        recipePath: null,
      })
      expect(parseFrontmatter(harness.getContent())).not.toHaveProperty('recipe')
    })

    describe('from a dialog, when the note changed elsewhere since it opened', () => {
      async function openDialog() {
        const harness = createHarness([
          '---', 'ai_task: true', 'ai_task_host: claude', 'scheduled_time: "07:00"', '---',
          '## Prompt', EXACT_PROMPT_START_MARKER, 'Review.', EXACT_PROMPT_END_MARKER,
        ].join('\n'))
        const shown = (await harness.service.load(harness.file, parseFrontmatter(harness.getContent()), 'AI Review'))!
        const aiTask = { host: 'claude' as const, args: [], prompt: 'Review.' }
        return { ...harness, aiTask, opened: { shown, scheduledTime: '07:00', aiTask, selection: { file: harness.file } } }
      }

      test('rejects a new ID after the service reads the selected note', async () => {
        const h = await openDialog()
        const replacement = h.getContent().replace('ai_task: true', 'taskId: tc-B\nai_task: true')
        h.read.mockImplementationOnce(async () => {
          const original = h.getContent()
          h.changeOutside(original, replacement)
          return original
        })
        await expect(h.service.save(h.file, '08:00', h.aiTask, undefined, h.opened)).rejects.toBeInstanceOf(TaskNoteChanged)
        expect(h.getContent()).toBe(replacement)
      })

      test('rejects unreadable fields at the update even for an ID-less selection', async () => {
        const h = await openDialog()
        const invalid = h.getContent().replace('ai_task: true', 'broken: [\nai_task: true')
        h.process.mockImplementationOnce(async (_file, change) => {
          h.changeOutside(h.getContent(), invalid)
          return change(invalid)
        })
        await expect(h.service.save(h.file, '08:00', h.aiTask, undefined, h.opened)).rejects.toBeInstanceOf(TaskNoteChanged)
        expect(h.getContent()).toBe(invalid)
      })

      test('what was not edited stays as it is now', async () => {
        const { service, file, aiTask, opened, changeOutside, getContent } = await openDialog()
        changeOutside('Review.', 'Review it all.')
        await service.save(file, '08:00', aiTask, undefined, opened)
        expect(extractPromptSection(getContent())).toBe('Review it all.')
        expect(parseFrontmatter(getContent()).scheduled_time).toBe('08:00')
      })

      test.each([
        ['the prompt', 'Review.', 'Review it all.'],
        ['its kind', 'ai_task: true\nai_task_host: claude\n', ''],
      ])('%s was edited in both: nothing is saved', async (_what, from, to) => {
        const { service, file, aiTask, opened, changeOutside, getContent } = await openDialog()
        changeOutside(from, to)
        const before = getContent()
        await expect(service.save(file, '08:00', { ...aiTask, prompt: 'Review half.' }, undefined, opened)).rejects.toBeInstanceOf(ChangedElsewhereError)
        expect(getContent()).toBe(before)
      })
    })

    test('a non-dialog caller can still cancel before writing', async () => {
      const initial = '---\ntags: [task]\n---\nOriginal body'
      const h = createHarness(initial)
      const saved = await h.service.save(h.file, undefined, { host: 'claude', prompt: 'Review', args: [] }, () => false)
      expect(saved).toBeUndefined()
      expect(h.getContent()).toBe(initial)
      expect(h.modify).not.toHaveBeenCalled()
      expect(h.process).not.toHaveBeenCalled()
    })

    test('updates only managed frontmatter and marked prompt while preserving task metadata and custom Markdown', async () => {
      const customBody = [
        '## Notes',
        'Do not rewrite this paragraph.',
        '### Custom subsection',
        '- [ ] untouched',
      ].join('\n')
      const initial = [
        '---',
        'target_date: "2026-07-16"',
        'taskId: "task-keep-me"',
        'tags:',
        '  - task',
        '  - custom-tag',
        'routine:',
        '  enabled: true',
        '  frequency: weekly',
        'obsidian_sync: true',
        'obsidian_sync_task_name: "CEO Review"',
        'reminder_time: "07:55"',
        'custom_field:',
        '  nested: keep',
        'ai_task: true',
        'ai_task_host: claude',
        'ai_task_args: "--model old --effort low"',
        'ai_task_cwd: "/old/path"',
        'scheduled_time: "07:00"',
        '---',
        '',
        '# AI Review',
        '',
        '## Prompt',
        '',
        EXACT_PROMPT_START_MARKER,
        'old prompt',
        EXACT_PROMPT_END_MARKER,
        '',
        customBody,
        '',
      ].join('\n')
      const harness = createHarness(initial)

      await harness.service.save(harness.file, '08:30', {
        host: 'codex',
        args: ['--model=gpt-5.6-sol', '--config', 'model_reasoning_effort="max"'],
        cwd: '/new/project',
        prompt: 'new prompt\nwith details',
      })

      const updated = harness.getContent()
      const frontmatter = parseFrontmatter(updated)
      expect(frontmatter).toMatchObject({
        target_date: '2026-07-16',
        taskId: 'task-keep-me',
        tags: ['task', 'custom-tag'],
        routine: { enabled: true, frequency: 'weekly' },
        obsidian_sync: true,
        obsidian_sync_task_name: 'CEO Review',
        reminder_time: '07:55',
        custom_field: { nested: 'keep' },
        ai_task: true,
        ai_task_host: 'codex',
        ai_task_args: [
          '--model=gpt-5.6-sol',
          '--config',
          'model_reasoning_effort="max"',
        ],
        ai_task_cwd: '/new/project',
        scheduled_time: '08:30',
      })
      expect(extractPromptSection(updated)).toBe('new prompt\nwith details')
      expect(updated).toContain(`${EXACT_PROMPT_END_MARKER}\n\n${customBody}\n`)
      expect(harness.modify).toHaveBeenCalledTimes(1)
      expect(harness.modify).toHaveBeenCalledWith(harness.file, updated)
    })

    test('safely round-trips raw and pre-escaped hash-leading prompt lines', async () => {
      const initial = [
        '---',
        'ai_task: true',
        'ai_task_host: claude',
        '---',
        '## Prompt',
        EXACT_PROMPT_START_MARKER,
        'old',
        EXACT_PROMPT_END_MARKER,
      ].join('\n')
      const harness = createHarness(initial)
      const prompt = '# Overview\n  ## Steps\n\\# literal\n    # code comment'

      await harness.service.save(harness.file, undefined, {
        host: 'claude',
        args: ['--effort=max'],
        prompt,
      })

      const updated = harness.getContent()
      expect(updated).toContain('\\# Overview\n  \\## Steps\n\\\\# literal\n    # code comment')
      expect(extractPromptSection(updated)).toBe(prompt)
    })

    test('clears optional cwd and both canonical and legacy scheduled time fields', async () => {
      const initial = [
        '---',
        'taskId: keep',
        'scheduled_time: "08:00"',
        '開始時刻: "09:00"',
        'ai_task: true',
        'ai_task_host: codex',
        'ai_task_args:',
        '',
        '  - "--old"',
        'ai_task_cwd: "/old"',
        '---',
        '## Prompt',
        EXACT_PROMPT_START_MARKER,
        'old',
        EXACT_PROMPT_END_MARKER,
      ].join('\n')
      const harness = createHarness(initial)

      await harness.service.save(harness.file, undefined, {
        host: 'claude',
        args: [],
        cwd: '   ',
        prompt: '',
      })

      expect(parseFrontmatter(harness.getContent())).toEqual({
        taskId: 'keep',
        ai_task: true,
        ai_task_host: 'claude',
      })
      expect(extractPromptSection(harness.getContent())).toBeNull()
    })

    test('adds markers to a legacy Prompt section without deleting its unknown body', async () => {
      const initial = [
        '---',
        'taskId: keep',
        'ai_task: true',
        '---',
        '# Legacy AI task',
        '## Prompt',
        'legacy text must remain',
        '## Notes',
        'also remain',
      ].join('\n')
      const harness = createHarness(initial)

      await harness.service.save(harness.file, '10:00', {
        host: 'codex',
        prompt: 'edited prompt',
      })

      const updated = harness.getContent()
      expect(extractPromptSection(updated)).toBe('edited prompt')
      expect(updated).toContain(
        `${EXACT_PROMPT_END_MARKER}\nlegacy text must remain\n## Notes\nalso remain`,
      )
    })

    test('rejects incomplete markers without modifying the file', async () => {
      const initial = [
        '---',
        'ai_task: true',
        '---',
        '## Prompt',
        EXACT_PROMPT_START_MARKER,
        'unterminated',
      ].join('\n')
      const harness = createHarness(initial)

      await expect(
        harness.service.save(harness.file, undefined, {
          host: 'claude',
          prompt: 'replacement',
        }),
      ).rejects.toBeInstanceOf(AiTaskPromptMarkersError)
      expect(harness.modify).not.toHaveBeenCalled()
      expect(harness.getContent()).toBe(initial)
    })
  })
})
