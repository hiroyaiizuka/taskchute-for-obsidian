import { TFile, TFolder, type App } from 'obsidian'
import { parseAiProposal, AI_PROPOSAL_LIMITS, type AiProposal } from '@/features/goal/proposal/AiProposal'
import { TaskCreationService } from '@/features/core/services/TaskCreationService'
import { applyAiProposal, fillSection, type AiProposalApplierDeps } from '@/features/goal/proposal/AiProposalApplier'

const headings = { purpose: '目的', successLine: '達成ライン', notes: 'メモ' }

describe('parseAiProposal', () => {
  test('reads a project proposal and fills what was left out', () => {
    const result = parseAiProposal(
      JSON.stringify({
        version: 1,
        target: { kind: 'project', name: '講座の準備' },
        tasks: [{ name: ' 第1回の  スライドを作る ', date: '2026-12-05', extra: true }, { name: '告知文を書く' }],
      }),
    )
    expect(result).toEqual({
      ok: true,
      proposal: {
        version: 1,
        target: { kind: 'project', name: '講座の準備' },
        tasks: [
          { name: '第1回の スライドを作る', date: '2026-12-05', memo: null },
          { name: '告知文を書く', date: null, memo: null },
        ],
        goals: [],
        log: [],
      },
    })
  })

  test('reads child goals and log lines for a goal', () => {
    const result = parseAiProposal({
      version: 1,
      target: { kind: 'goal', name: '講座を出す' },
      tasks: [],
      goals: [{ name: '台本を固める', due: '2026-12-20', purpose: '話す順を決める', successLine: '全 5 回の台本がある' }],
      log: [{ date: '2026-12-04', text: '対象は初心者に絞る' }],
    })
    expect(result.ok).toBe(true)
  })

  test.each([
    ['not JSON', '{'],
    ['a wrong version', { version: 2, target: { kind: 'goal', name: 'g' }, tasks: [] }],
    ['an unknown target kind', { version: 1, target: { kind: 'task', name: 'g' }, tasks: [] }],
    ['an impossible date', { version: 1, target: { kind: 'goal', name: 'g' }, tasks: [{ name: 't', date: '2026-02-30' }] }],
    ['a name with a slash', { version: 1, target: { kind: 'goal', name: 'g' }, tasks: [{ name: '../消す' }] }],
    ['a name with a link', { version: 1, target: { kind: 'goal', name: 'g' }, tasks: [{ name: '[[別のノート]]' }] }],
    ['an empty name', { version: 1, target: { kind: 'goal', name: 'g' }, tasks: [{ name: '  ' }] }],
    ['a repeated task', { version: 1, target: { kind: 'goal', name: 'g' }, tasks: [{ name: 'a' }, { name: 'a' }] }],
    ['goals on a project', { version: 1, target: { kind: 'project', name: 'p' }, tasks: [], goals: [{ name: 'c', successLine: 's' }] }],
    ['a log on a project', { version: 1, target: { kind: 'project', name: 'p' }, tasks: [], log: [{ date: '2026-12-04', text: 'x' }] }],
    ['a goal without a success line', { version: 1, target: { kind: 'goal', name: 'g' }, tasks: [], goals: [{ name: 'c' }] }],
    [
      'too many tasks',
      { version: 1, target: { kind: 'goal', name: 'g' }, tasks: Array.from({ length: AI_PROPOSAL_LIMITS.items + 1 }, (_, i) => ({ name: `t${i}` })) },
    ],
  ])('refuses %s', (_label, input) => {
    const result = parseAiProposal(input)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.errors.length).toBeGreaterThan(0)
  })
})

describe('fillSection', () => {
  test('puts the text under its heading', () => {
    expect(fillSection('## 目的\n\n\n## 達成ライン\n\n', '目的', '話す順を決める')).toBe(
      '## 目的\n\n話す順を決める\n\n\n## 達成ライン\n\n',
    )
  })
})

function makeFile(path: string): TFile {
  const file = new TFile()
  file.path = path
  file.basename = path.split('/').pop()!.replace(/\.md$/, '')
  file.extension = 'md'
  const parent = new TFolder()
  parent.path = path.slice(0, path.lastIndexOf('/'))
  file.parent = parent
  return file
}

function createVault() {
  const notes = new Map<string, { file: TFile; content: string; frontmatter: Record<string, unknown> }>()
  const folder = new TFolder()
  folder.path = 'Goals'
  ;(folder as unknown as { children: TFile[] }).children = []
  const add = (path: string, content: string) => {
    const file = makeFile(path)
    notes.set(path, { file, content, frontmatter: {} })
    if (path.startsWith('Goals/')) (folder as unknown as { children: TFile[] }).children.push(file)
    return file
  }
  const note = (file: TFile) => [...notes.values()].find((n) => n.file === file)!
  const app = {
    vault: {
      getAbstractFileByPath: (path: string) => (path === 'Goals' ? folder : notes.get(path)?.file ?? null),
      getFolderByPath: (path: string) => (path === 'Goals' ? folder : null),
      create: async (path: string, content: string) => add(path, content),
      createFolder: async () => undefined,
      process: async (file: TFile, fn: (content: string) => string) => {
        note(file).content = fn(note(file).content)
        return note(file).content
      },
    },
    metadataCache: {
      getFileCache: (file: TFile) => ({ frontmatter: note(file).frontmatter }),
      getFirstLinkpathDest: (linkpath: string) => [...notes.values()].find((n) => n.file.basename === linkpath)?.file ?? null,
      fileToLinktext: (file: TFile) => file.basename,
    },
    fileManager: {
      processFrontMatter: async (file: TFile, fn: (fm: Record<string, unknown>) => void) => fn(note(file).frontmatter),
    },
  } as unknown as App
  return { app, notes, add, note }
}

describe('applyAiProposal', () => {
  function deps(vault: ReturnType<typeof createVault>) {
    const service = new TaskCreationService({ app: vault.app, pathManager: { getTaskFolderPath: () => 'Tasks' } })
    const createTask: AiProposalApplierDeps['createTask'] = (name, date, options) =>
      service.createTaskFile(name, date, undefined, options)
    return {
      app: vault.app,
      createTask: jest.fn(createTask),
      goalFolder: 'Goals',
      headings,
      today: () => '2026-12-04',
    }
  }

  test('a project proposal makes task notes linked to the project', async () => {
    const vault = createVault()
    const project = vault.add('Projects/講座の準備.md', '')
    const proposal: AiProposal = {
      version: 1,
      target: { kind: 'project', name: '講座の準備' },
      tasks: [
        { name: 'スライドを作る', date: '2026-12-05', memo: '第1回だけ' },
        { name: '告知文を書く', date: null, memo: null },
      ],
      goals: [],
      log: [],
    }

    const result = await applyAiProposal(deps(vault), proposal, project)

    expect(result.failed).toEqual([])
    expect(result.created.map((f) => f.basename)).toEqual(['スライドを作る', '告知文を書く'])
    const slide = vault.notes.get('Tasks/スライドを作る.md')!
    expect(slide.content).toContain('target_date: "2026-12-05"')
    expect(slide.content).toContain('project: "[[講座の準備]]"')
    expect(slide.content.endsWith('# スライドを作る\n\n第1回だけ\n')).toBe(true)
    expect(vault.notes.get('Tasks/告知文を書く.md')!.content).toContain('target_date: "2026-12-04"')
  })

  test('a goal proposal makes child goals and tasks under the goal and logs into its body', async () => {
    const vault = createVault()
    const goal = vault.add('Goals/講座を出す.md', '## 目的\n\n\n## 達成ライン\n\n\n## メモ\n\n')
    const proposal: AiProposal = {
      version: 1,
      target: { kind: 'goal', name: '講座を出す' },
      tasks: [{ name: '構成を考える', date: '2026-12-05', memo: null }],
      goals: [{ name: '台本を固める', due: '2026-12-20', purpose: '話す順を決める', successLine: '全 5 回の台本がある' }],
      log: [{ date: '2026-12-04', text: '対象は初心者に\n絞る' }],
    }

    const result = await applyAiProposal(deps(vault), proposal, goal)

    expect(result.failed).toEqual([])
    expect(result.logged).toBe(1)
    expect(vault.notes.get('Tasks/構成を考える.md')!.content).toContain('goal: "[[講座を出す]]"')
    const child = vault.notes.get('Goals/台本を固める.md')!
    expect(child.frontmatter).toMatchObject({ parent_goal: '[[講座を出す]]', status: 'todo', due: '2026-12-20' })
    expect(child.content).toContain('## 目的\n\n話す順を決める\n')
    expect(child.content).toContain('## 達成ライン\n\n全 5 回の台本がある\n')
    expect(vault.note(goal).content.endsWith('\n- 2026-12-04 対象は初心者に 絞る\n')).toBe(true)
  })

  test.each([
    ['purpose', '# Purpose\nBuild\n## Notes\nFriday\n# Success line\nOne'],
    ['success line', '# Purpose\nBuild\n# Success line\nOne\n## Notes\nFriday'],
  ])('an unsafe %s stops both proposed edits', async (_, original) => {
    const vault = createVault()
    const goal = vault.add('Goals/Map.md', original)
    const result = await applyAiProposal(deps(vault), {
      version: 1, target: { kind: 'goal', name: 'Map' }, update: { purpose: 'Preview', successLine: 'Two' },
      tasks: [], goals: [], log: [],
    }, goal)
    expect(vault.note(goal).content).toBe(original)
    expect(result.updatedFields).toEqual([])
    expect(result.failed).toMatchObject([{ kind: 'target', name: 'Map' }])
  })

  test.each(['success line', 'log'])('a proposed %s cannot duplicate a heading hidden by a list', async kind => {
    const vault = createVault()
    const original = '## Purpose\n- run\n  ```sh\n  make\n\n## Success line\nOne\n\n## nOtEs\n```sh\nmake\n```'
    const goal = vault.add('Goals/Map.md', original)
    const result = await applyAiProposal(deps(vault), {
      version: 1, target: { kind: 'goal', name: 'Map' }, tasks: [], goals: [],
      update: kind === 'success line' ? { successLine: 'Two' } : undefined,
      log: kind === 'log' ? [{ date: '2026-12-04', text: 'Started' }] : [],
    }, goal)
    expect(vault.note(goal).content).toBe(original)
    expect(result.failed).toMatchObject([{ kind: 'target' }])
    expect(result.logged).toBe(0)
  })

  test('an ambiguous fence fails the proposed purpose update without changing the goal', async () => {
    const vault = createVault()
    const original = '## Purpose\n\n```js\na\n```js\n\n## Success line\n\nOne demo\n'
    const goal = vault.add('Goals/Map.md', original)
    const result = await applyAiProposal(deps(vault), {
      version: 1, target: { kind: 'goal', name: 'Map' }, update: { purpose: 'Preview' },
      tasks: [], goals: [], log: [],
    }, goal)
    expect(result.failed).toMatchObject([{ kind: 'target', name: 'Map' }])
    expect(result.updated).toBe(0)
    expect(vault.note(goal).content).toBe(original)
  })

  test('one failed task does not stop the rest', async () => {
    const vault = createVault()
    const project = vault.add('Projects/p.md', '')
    const d = deps(vault)
    d.createTask.mockRejectedValueOnce(new Error('disk full'))
    const proposal: AiProposal = {
      version: 1,
      target: { kind: 'project', name: 'p' },
      tasks: [
        { name: 'a', date: null, memo: null },
        { name: 'b', date: null, memo: null },
      ],
      goals: [],
      log: [],
    }

    const result = await applyAiProposal(d, proposal, project)

    expect(result.failed).toEqual([{ kind: 'task', name: 'a', reason: 'disk full' }])
    expect(result.created.map((f) => f.basename)).toEqual(['b'])
  })
})
