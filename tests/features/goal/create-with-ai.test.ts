/**
 * Projects and goals made with AI: the proposal's `update` (what is written
 * into the target note), the prompts that ask for it, and the two buttons of
 * the "Create" dialogs.
 */
import { TFile, type App } from 'obsidian'
import { AI_PROPOSAL_LIMITS, parseAiProposal, type AiProposal } from '@/features/goal/proposal/AiProposal'
import { applyAiProposal, replaceSection } from '@/features/goal/proposal/AiProposalApplier'
import { receiveProposal } from '@/features/goal/proposal/receiveProposal'
import { goalCreatePrompt, projectBrainstormPrompt } from '@/features/goal/goalSession'
import { aiTemplateFile } from '@/features/goal/createWithAi'
import { GoalFormModal } from '@/features/goal/ui/GoalFormModal'
import { ProjectEditModal } from '@/features/project/instructions/ui/ProjectEditModal'

const headings = { purpose: '目的', successLine: '達成ライン', notes: 'メモ' }
const flush = async () => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve()
}

describe('parseAiProposal: update', () => {
  const project = (update: unknown) =>
    parseAiProposal({ version: 1, target: { kind: 'project', name: '講座の準備' }, tasks: [], update })
  const goal = (update: unknown) => parseAiProposal({ version: 1, target: { kind: 'goal', name: '講座を出す' }, update })

  test('reads the note body and instructions for a project, and the sections for a goal', () => {
    expect(project({ content: ' ## 概要\n\n初心者向け ', instructions: '丁寧に答える', purpose: null })).toMatchObject({
      ok: true,
      proposal: { update: { content: '## 概要\n\n初心者向け', instructions: '丁寧に答える' } },
    })
    expect(goal({ purpose: '学び直しの場を作る', successLine: '10 人が受講する' })).toMatchObject({
      ok: true,
      proposal: { update: { purpose: '学び直しの場を作る', successLine: '10 人が受講する' } },
    })
  })

  test('leaves update out when it is missing or empty, as a version 1 proposal always was', () => {
    const empty = project({ content: '   ' })
    expect(empty.ok && 'update' in empty.proposal).toBe(false)
    const none = project(undefined)
    expect(none.ok && 'update' in none.proposal).toBe(false)
  })

  test('refuses fields for the other kind, non-strings, frontmatter and runaway text', () => {
    const refused = [
      project({ purpose: '…' }),
      goal({ content: '…' }),
      project({ instructions: 3 }),
      project({ content: '---\ntags: [x]\n---\n本文' }),
      project({ content: 'x'.repeat(AI_PROPOSAL_LIMITS.body + 1) }),
      goal({ successLine: 'x'.repeat(AI_PROPOSAL_LIMITS.text + 1) }),
      project('本文'),
    ]
    for (const result of refused) expect(result.ok).toBe(false)
  })
})

describe('replaceSection', () => {
  test('replaces the text of the section, up to the next heading of its level', () => {
    const note = '## 目的\n\n古い目的\n\n### 補足\n\n細かいこと\n\n## 達成ライン\n\n残す\n'
    expect(replaceSection(note, ['目的'], '目的', '新しい目的')).toBe('## 目的\n\n新しい目的\n\n## 達成ライン\n\n残す\n')
  })

  test('adds the section when the note has none, and keeps the text from ending its section', () => {
    expect(replaceSection('# メモ\n', ['purpose'], 'Purpose', '# 見出しに見える行')).toBe(
      '# メモ\n\n## Purpose\n\n\\# 見出しに見える行\n',
    )
  })

  test('escapes setext underlines too', () => {
    expect(replaceSection('## 目的\n\n古い\n', ['目的'], '目的', '対象\n===\n詳細\n---')).toBe(
      '## 目的\n\n対象\n\\===\n詳細\n\\---\n',
    )
  })

  test('a goal heading in fenced code prevents replacing its section or appending a duplicate', () => {
    const note = '## 目的\n\n```md\n## Notes\n```\n\n## 達成ライン\n\n残す\n'
    expect(() => replaceSection(note, ['目的'], '目的', '新しい')).toThrow('Ambiguous goal section boundary')
    expect(() => replaceSection('```\n## 目的\n```\n', ['目的'], '目的', '新しい')).toThrow('Ambiguous goal section boundary')
  })
})

describe('applyAiProposal: update', () => {
  function vault(content: string) {
    const notes = new Map<TFile, string>()
    const target = Object.assign(new TFile(), { path: 'P/講座の準備.md', basename: '講座の準備', extension: 'md' })
    notes.set(target, content)
    const app = {
      vault: {
        read: async (file: TFile) => notes.get(file),
        getAbstractFileByPath: (path: string) => path === target.path ? target : null,
        process: jest.fn(async (file: TFile, fn: (text: string) => string) => {
          notes.set(file, fn(notes.get(file) ?? ''))
          return notes.get(file)
        }),
      },
      metadataCache: {},
      fileManager: { processFrontMatter: jest.fn() },
    } as unknown as App
    return { app, target, text: () => notes.get(target) }
  }
  const deps = (app: App, saveInstructions?: (project: TFile, text: string) => Promise<TFile | null | void>) => ({
    app,
    createTask: jest.fn(),
    goalFolder: 'Goals',
    headings,
    today: () => '2026-12-05',
    saveInstructions,
  })
  const proposal = (kind: 'project' | 'goal', update: AiProposal['update']): AiProposal => ({
    version: 1,
    target: { kind, name: '講座の準備' },
    tasks: [],
    goals: [],
    log: [],
    update,
  })

  test('a project gets its body under the frontmatter it has, and its instructions through the store', async () => {
    const v = vault('---\nstatus: todo\n---\n\n## 概要\n\n')
    const save = jest.fn(async () => undefined)
    const result = await applyAiProposal(deps(v.app, save), proposal('project', { content: '## 概要\n\n初心者向け', instructions: '丁寧に' }), v.target)
    expect(v.text()).toBe('---\nstatus: todo\n---\n\n## 概要\n\n初心者向け\n')
    expect(save).toHaveBeenCalledWith(v.target, '丁寧に')
    expect(result).toMatchObject({ updated: 2, failed: [] })
  })

  test('a log for a note ending in its success line goes under a notes heading, so rewriting the success line keeps it', async () => {
    const v = vault('---\nstatus: todo\n---\n## 目的\n\n\n## 達成ライン\n\n')
    await applyAiProposal(deps(v.app), { ...proposal('goal', { successLine: '10 人' }), log: [{ date: '2026-12-05', text: '始めた' }] }, v.target)
    await applyAiProposal(deps(v.app), proposal('goal', { successLine: '20 人' }), v.target)
    expect(v.text()).toMatch(/## 達成ライン\n\n20 人\n\n## メモ\n\n- 2026-12-05 始めた\n$/)
  })

  test('a goal gets its purpose and success line in their sections', async () => {
    const v = vault('---\nstatus: todo\n---\n## 目的\n\n\n## 達成ライン\n\n\n## メモ\n\n')
    const result = await applyAiProposal(deps(v.app), proposal('goal', { purpose: '学び直し', successLine: '10 人' }), v.target)
    expect(v.text()).toBe('---\nstatus: todo\n---\n## 目的\n\n学び直し\n\n## 達成ライン\n\n10 人\n\n## メモ\n\n')
    expect(result.updated).toBe(2)
  })

  test('says what it could not write and writes the rest', async () => {
    const v = vault('')
    const result = await applyAiProposal(deps(v.app), proposal('project', { content: '本文', instructions: '指示' }), v.target)
    expect(v.text()).toBe('本文\n')
    expect(result.updated).toBe(1)
    expect(result.failed).toEqual([{ kind: 'target', name: '講座の準備', reason: expect.any(String) }])
  })

  test('receiveProposal writes a proposal that only updates the note', async () => {
    const v = vault('')
    const notify = jest.fn()
    const result = await receiveProposal(
      { app: v.app, createTask: jest.fn(), goalFolder: 'Goals', headings, notify,
        confirmProjectUpdate: async () => ({ content: true, instructions: false }) },
      JSON.stringify({ version: 1, target: { kind: 'project', name: '講座の準備' }, tasks: [], update: { content: '本文' } }),
      v.target,
      'project',
    )
    expect(result?.updated).toBe(1)
    expect(notify).toHaveBeenCalledWith(expect.stringMatching(/1/))
  })
})

describe('prompts for things made with AI', () => {
  const json = (prompt: string) => JSON.parse(prompt.slice(prompt.indexOf('```json') + 7, prompt.lastIndexOf('```'))) as unknown

  test('a new project is brainstormed into its body, instructions and tasks, along its template', () => {
    const prompt = projectBrainstormPrompt({
      projectName: '講座の準備',
      projectNotePath: '/v/Projects/講座の準備.md',
      instructionsPath: '/v/AI/講座の準備/AGENTS.md',
      existingTasks: [],
      proposalPath: '/v/.taskchute/inbox/p.json',
      creating: true,
      templatePath: '/v/Templates/AI project.md',
    })
    expect(prompt).toContain('Brainstorm the TaskChute project "講座の準備" with me.')
    expect(prompt).toContain('I have just made this project')
    expect(prompt).toContain('/v/Templates/AI project.md')
    expect(prompt).toContain('`update.content`')
    expect(prompt).toContain('write it to /v/.taskchute/inbox/p.json as JSON')
    expect(prompt).toContain('The proposal file is the only file you write.')
    expect(prompt).toContain('review and select changes')
    // A project proposal has no child goals or log lines, so the AI is not told of them.
    expect(prompt).toContain('New tasks appear in the tree immediately')
    expect(prompt).not.toContain('child goals')
    expect(prompt).not.toContain('shows it to me')
    expect(json(prompt)).toMatchObject({ target: { kind: 'project' }, update: { content: '…', instructions: '…' } })
  })

  test('a project brainstorm from the row says nothing of being new or of a template', () => {
    const prompt = projectBrainstormPrompt({
      projectName: '講座の準備',
      projectNotePath: '/v/Projects/講座の準備.md',
      existingTasks: ['台本を書く'],
      proposalPath: '/v/p.json',
    })
    expect(prompt).not.toContain('I have just made')
    expect(prompt).not.toContain('template')
    expect(prompt).toContain('  - 台本を書く')
    expect(prompt).toContain('review and select changes')
  })

  test('a new goal is brainstormed into its purpose and success line', () => {
    const prompt = goalCreatePrompt({ goalName: '講座を出す', goalNotePath: '/v/Goals/講座を出す.md', proposalPath: '/v/p.json' })
    expect(prompt).toContain('Brainstorm the new TaskChute goal "講座を出す" with me.')
    expect(prompt).toContain('`update.purpose`')
    expect(prompt).toContain('a purpose or success line that is still empty at once')
    expect(json(prompt)).toMatchObject({ target: { kind: 'goal', name: '講座を出す' }, update: { purpose: '…', successLine: '…' } })
  })
})

describe('aiTemplateFile', () => {
  test('is the note at the path, or null when unset or missing', () => {
    const template = Object.assign(new TFile(), { path: 'Templates/AI goal.md' })
    const app = { vault: { getAbstractFileByPath: (path: string) => (path === template.path ? template : null) } }
    expect(aiTemplateFile(app as never, ' Templates/AI goal.md ')).toBe(template)
    expect(aiTemplateFile(app as never, 'Templates/none.md')).toBeNull()
    expect(aiTemplateFile(app as never, null)).toBeNull()
  })
})

describe('the "Create" dialogs', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })
  const buttons = () =>
    Array.from(document.querySelectorAll<HTMLButtonElement>('.modal-button-container button')).map((b) => b.textContent)

  test('a goal: "Create with AI" on the left for Pro, then Cancel and Create', async () => {
    const onSubmit = jest.fn(async () => undefined)
    const onSubmitWithAi = jest.fn(async () => undefined)
    new GoalFormModal({ app: {} as App, mode: 'create', parents: [], onSubmit, onSubmitWithAi }).open()
    expect(buttons()).toEqual(['Create with AI', 'Cancel', 'Create'])
    document.querySelector<HTMLInputElement>('.goal-form-name')!.value = '講座を出す'
    document.querySelector<HTMLButtonElement>('.goal-form-create-ai')!.click()
    await flush()
    expect(onSubmitWithAi).toHaveBeenCalledWith(expect.objectContaining({ name: '講座を出す' }))
    expect(onSubmit).not.toHaveBeenCalled()

    document.body.innerHTML = ''
    new GoalFormModal({ app: {} as App, mode: 'create', parents: [], onSubmit }).open()
    expect(buttons()).toEqual(['Cancel', 'Create'])
  })

  test('a project: the same shape when creating; editing has "Brainstorm with AI" on the left for Pro', async () => {
    const onSubmitWithAi = jest.fn(async () => undefined)
    new ProjectEditModal({ app: {} as App, mode: 'create', onSubmit: jest.fn(), onSubmitWithAi }).open()
    expect(document.querySelector('.project-instructions-input')).toBeNull()
    expect(buttons()).toEqual(['Create with AI', 'Cancel', 'Create'])
    document.querySelector<HTMLInputElement>('.project-edit-title')!.value = '講座の準備'
    document.querySelector<HTMLButtonElement>('.project-edit-ai')!.click()
    await flush()
    expect(onSubmitWithAi).toHaveBeenCalledWith(expect.objectContaining({ title: '講座の準備', instructions: null, goalPath: undefined }))

    document.body.innerHTML = ''
    new ProjectEditModal({
      app: {} as App,
      mode: 'edit',
      projectName: '講座の準備',
      instructions: '',
      onSubmit: jest.fn(),
      onSubmitWithAi,
    }).open()
    expect(document.querySelector('.project-instructions-input')).not.toBeNull()
    expect(buttons()).toEqual(['Brainstorm with AI', 'Cancel', 'Save'])
    onSubmitWithAi.mockClear()
    document.querySelector<HTMLButtonElement>('.project-edit-ai')!.click()
    await flush()
    expect(onSubmitWithAi).toHaveBeenCalledWith(expect.objectContaining({ title: '講座の準備', instructions: '' }))

    // Greyed out, with why, where it can't run (goals off, say).
    document.body.innerHTML = ''
    new ProjectEditModal({
      app: {} as App,
      mode: 'edit',
      projectName: '講座の準備',
      instructions: '',
      onSubmit: jest.fn(),
      onSubmitWithAi,
      withAiUnavailableReason: 'Turn on the goal feature',
    }).open()
    const ai = document.querySelector<HTMLButtonElement>('.project-edit-ai')!
    expect(ai.disabled).toBe(true)
    expect(ai.title).toBe('Turn on the goal feature')

    document.body.innerHTML = ''
    new ProjectEditModal({ app: {} as App, mode: 'edit', projectName: '講座の準備', instructions: '', onSubmit: jest.fn() }).open()
    expect(buttons()).toEqual(['Cancel', 'Save'])
  })
})
