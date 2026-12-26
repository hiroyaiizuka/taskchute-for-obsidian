import { ChangedElsewhereError } from '@/utils/changedElsewhere'
import { TFile, TFolder, type App } from 'obsidian'
import { GoalNameTakenError, GoalRepository } from '@/features/goal/GoalRepository'
import { goalFileName, goalName, setGoalTitlePrefix } from '@/features/goal/GoalConfig'

interface Note {
  file: TFile
  content: string
  frontmatter: Record<string, unknown>
}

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

/** Goals keyed by name, each with the name of its parent (or null). */
function createVault(goals: Record<string, string | null>) {
  const notes = new Map<string, Note>()
  const folder = new TFolder()
  folder.path = 'Goals'
  ;(folder as unknown as { children: TFile[] }).children = []
  const add = (path: string, content: string, frontmatter: Record<string, unknown>) => {
    const file = makeFile(path)
    notes.set(path, { file, content, frontmatter })
    ;(folder as unknown as { children: TFile[] }).children.push(file)
    return file
  }
  for (const [name, parent] of Object.entries(goals)) {
    add(`Goals/${name}.md`, '', parent ? { parent_goal: `[[${parent}]]` } : {})
  }
  const byFile = (file: TFile) => [...notes.values()].find((note) => note.file === file)!
  const app = {
    vault: {
      getAbstractFileByPath: (path: string) => (path === 'Goals' ? folder : notes.get(path)?.file ?? null),
      getFolderByPath: (path: string) => (path === 'Goals' ? folder : null),
      create: async (path: string, content: string) => add(path, content, {}),
      createFolder: async () => undefined,
    },
    metadataCache: {
      getFileCache: (file: TFile) => ({ frontmatter: byFile(file).frontmatter }),
      getFirstLinkpathDest: (linkpath: string) =>
        [...notes.values()].find((note) => note.file.basename === linkpath)?.file ?? null,
      fileToLinktext: (file: TFile) => file.basename,
    },
    fileManager: {
      processFrontMatter: async (file: TFile, fn: (fm: Record<string, unknown>) => void) => {
        fn(byFile(file).frontmatter)
      },
      renameFile: jest.fn(async (file: TFile, path: string) => {
        const note = byFile(file)
        notes.delete(file.path)
        file.path = path
        file.basename = path.split('/').pop()!.replace(/\.md$/, '')
        notes.set(path, note)
      }),
    },
  } as unknown as App
  return { app, notes, file: (name: string) => notes.get(`Goals/${name}.md`)!.file }
}

const TREE = {
  講座ローンチ: null,
  教材を作る: '講座ローンチ',
  第1回: '教材を作る',
  集客する: '講座ローンチ',
  ブログ: null,
}

describe('GoalRepository', () => {
  afterEach(() => setGoalTitlePrefix(''))

  test('a new goal gets the file name prefix once, and its name is shown without it', async () => {
    setGoalTitlePrefix('Goal - ')
    const vault = createVault({ 'Goal - 講座ローンチ': null, ブログ: null })
    const repository = new GoalRepository(vault.app, 'Goals')
    const headings = { purpose: 'Purpose', successLine: 'Success line', notes: 'Notes' }
    const created = await repository.create({ name: '集客する', parent: null, due: null, headings })
    expect(created.path).toBe('Goals/Goal - 集客する.md')
    const again = await repository.create({ name: 'Goal - 教材', parent: null, due: null, headings })
    expect(again.path).toBe('Goals/Goal - 教材.md')
    // Shown without the prefix; a goal made before the prefix keeps its name.
    expect(repository.list().map((goal) => goal.name).sort()).toEqual(['ブログ', '教材', '講座ローンチ', '集客する'].sort())
  })

  test('a name that only looks like the prefix still gets the prefix', async () => {
    setGoalTitlePrefix('Goal - ')
    const vault = createVault({})
    const headings = { purpose: 'Purpose', successLine: 'Success line', notes: 'Notes' }
    const created = await new GoalRepository(vault.app, 'Goals').create({ name: 'Goal -Launch', parent: null, due: null, headings })
    expect(created.path).toBe('Goals/Goal - Goal -Launch.md')
  })

  test('a prefix the file name would change is matched as it is saved', async () => {
    setGoalTitlePrefix('Ｇｏａｌ - ')
    expect(goalName('Goal - Launch')).toBe('Launch')
    expect(goalFileName('Launch')).toBe('Goal - Launch')
    expect(goalFileName('Goal - Launch')).toBe('Goal - Launch')
    const vault = createVault({})
    const headings = { purpose: 'Purpose', successLine: 'Success line', notes: 'Notes' }
    const created = await new GoalRepository(vault.app, 'Goals').create({ name: 'Launch', parent: null, due: null, headings })
    expect(created.path).toBe('Goals/Goal - Launch.md')
  })

  test('a prefix keeps a dot at its end, and a typed name already prefixed is not prefixed again', async () => {
    setGoalTitlePrefix('Goal.')
    expect(goalFileName('Launch')).toBe('Goal.Launch')
    expect(goalName('Goal.Launch')).toBe('Launch')
    setGoalTitlePrefix('Ｇｏａｌ - ')
    const vault = createVault({})
    const headings = { purpose: 'Purpose', successLine: 'Success line', notes: 'Notes' }
    const created = await new GoalRepository(vault.app, 'Goals').create({ name: 'Ｇｏａｌ - Launch', parent: null, due: null, headings })
    expect(created.path).toBe('Goals/Goal - Launch.md')
  })

  test('with the prefix left empty, nothing is put in front', async () => {
    setGoalTitlePrefix('')
    const vault = createVault({})
    const headings = { purpose: 'Purpose', successLine: 'Success line', notes: 'Notes' }
    const created = await new GoalRepository(vault.app, 'Goals').create({ name: '集客する', parent: null, due: null, headings })
    expect(created.path).toBe('Goals/集客する.md')
  })

  test('lists the goals with their parents', () => {
    const vault = createVault(TREE)
    const goals = new GoalRepository(vault.app, 'Goals').list()
    const parentOf = Object.fromEntries(goals.map((goal) => [goal.name, goal.parent?.basename ?? null]))
    expect(parentOf).toEqual(TREE)
  })

  test('a goal cannot take itself or one below it as its parent', () => {
    const vault = createVault(TREE)
    const repository = new GoalRepository(vault.app, 'Goals')
    const names = repository.selectableParents(vault.file('教材を作る')).map((goal) => goal.name)
    expect(names.sort()).toEqual(['ブログ', '講座ローンチ', '集客する'].sort())
  })

  test('setParent refuses a descendant', async () => {
    const vault = createVault(TREE)
    const repository = new GoalRepository(vault.app, 'Goals')
    await expect(repository.setParent(vault.file('講座ローンチ'), vault.file('第1回'))).rejects.toThrow()
    await repository.setParent(vault.file('ブログ'), vault.file('集客する'))
    expect(vault.notes.get('Goals/ブログ.md')!.frontmatter.parent_goal).toBe('[[集客する]]')
    await repository.setParent(vault.file('ブログ'), null)
    expect(vault.notes.get('Goals/ブログ.md')!.frontmatter.parent_goal).toBeUndefined()
  })

  test('update saves the parent, status and due, and clears them', async () => {
    const vault = createVault(TREE)
    const repository = new GoalRepository(vault.app, 'Goals')
    const blog = vault.file('ブログ')
    await repository.update(blog, { parent: vault.file('集客する'), status: 'in-progress', due: '2026-12-20' })
    expect(vault.notes.get('Goals/ブログ.md')!.frontmatter).toMatchObject({
      parent_goal: '[[集客する]]',
      status: 'in-progress',
      due: '2026-12-20',
    })
    await repository.update(blog, { parent: null, status: 'done', due: null })
    const cleared = vault.notes.get('Goals/ブログ.md')!.frontmatter
    expect(cleared.parent_goal).toBeUndefined()
    expect(cleared.due).toBeUndefined()
    expect(cleared.status).toBe('done')
    await expect(
      repository.update(vault.file('講座ローンチ'), { parent: vault.file('第1回'), status: 'todo', due: null }),
    ).rejects.toThrow()
  })

  test('a loop written by hand does not hang, and a self link is no parent', () => {
    const vault = createVault({ A: 'B', B: 'A', C: 'C' })
    const repository = new GoalRepository(vault.app, 'Goals')
    expect(repository.descendantsOf(vault.file('A')).has(vault.file('B'))).toBe(true)
    expect(repository.list().find((goal) => goal.name === 'C')!.parent).toBeNull()
  })

  test('creates a goal note with the template, parent, status and due', async () => {
    const vault = createVault(TREE)
    const repository = new GoalRepository(vault.app, 'Goals')
    const file = await repository.create({
      name: '申込フォーム',
      parent: vault.file('集客する'),
      due: '2026-12-16',
      headings: { purpose: '目的', successLine: '達成ライン', notes: 'メモ' },
    })
    const note = vault.notes.get(file.path)!
    expect(file.path).toBe('Goals/申込フォーム.md')
    expect(note.content).toContain('## 目的')
    expect(note.content).toContain('## 達成ライン')
    expect(note.content).toContain('## メモ')
    expect(note.frontmatter).toEqual({ parent_goal: '[[集客する]]', status: 'todo', due: '2026-12-16' })
  })

  test('a template\'s own parent and due give way to no parent and no due', async () => {
    const vault = createVault(TREE)
    const create = vault.app.vault.create.bind(vault.app.vault)
    ;(vault.app.vault as unknown as { create: typeof create }).create = async (path, content) => {
      const file = await create(path, content)
      Object.assign(vault.notes.get(path)!.frontmatter, { parent_goal: '[[ブログ]]', due: '2027-01-01', tags: ['goal'] })
      return file
    }
    const file = await new GoalRepository(vault.app, 'Goals').create({
      name: '型から',
      parent: null,
      due: null,
      body: '---\nparent_goal: "[[ブログ]]"\ndue: 2027-01-01\ntags: [goal]\n---\n',
      headings: { purpose: 'P', successLine: 'S', notes: 'N' },
    })
    expect(vault.notes.get(file.path)!.frontmatter).toEqual({ status: 'todo', tags: ['goal'] })
  })

  test('a taken name gets " 2"', async () => {
    const vault = createVault(TREE)
    const file = await new GoalRepository(vault.app, 'Goals').create({
      name: 'ブログ',
      parent: null,
      due: null,
      headings: { purpose: 'P', successLine: 'S', notes: 'N' },
    })
    expect(file.path).toBe('Goals/ブログ 2.md')
    expect(vault.notes.get(file.path)!.frontmatter).toEqual({ status: 'todo' })
  })

  test('move puts a goal under a new parent and numbers the new siblings in order', async () => {
    const vault = createVault(TREE)
    const repository = new GoalRepository(vault.app, 'Goals')
    await repository.move(vault.file('ブログ'), vault.file('講座ローンチ'), [
      vault.file('集客する'),
      vault.file('ブログ'),
      vault.file('教材を作る'),
    ])
    const fm = (name: string) => vault.notes.get(`Goals/${name}.md`)!.frontmatter
    expect(fm('ブログ')).toEqual({ parent_goal: '[[講座ローンチ]]', order: 2 })
    expect(fm('集客する')['order']).toBe(1)
    expect(fm('教材を作る')['order']).toBe(3)
    const children = repository
      .list()
      .filter((goal) => goal.parent?.basename === '講座ローンチ')
      .map((goal) => goal.name)
    expect(children).toEqual(['集客する', 'ブログ', '教材を作る'])
  })

  test('move to the top level clears the parent', async () => {
    const vault = createVault(TREE)
    const repository = new GoalRepository(vault.app, 'Goals')
    await repository.move(vault.file('集客する'), null, [vault.file('集客する'), vault.file('ブログ'), vault.file('講座ローンチ')])
    expect(vault.notes.get('Goals/集客する.md')!.frontmatter).toEqual({ order: 1 })
  })

  test('move refuses a goal below the moved one as its parent', async () => {
    const vault = createVault(TREE)
    const repository = new GoalRepository(vault.app, 'Goals')
    await expect(repository.move(vault.file('講座ローンチ'), vault.file('第1回'), [vault.file('講座ローンチ')])).rejects.toThrow()
    expect(vault.notes.get('Goals/講座ローンチ.md')!.frontmatter).toEqual({})
  })

  describe('LEV-504: the goal screen renames and sets the due date', () => {
    test('a goal with the prefix keeps it, in the folder the goal is in', async () => {
      setGoalTitlePrefix('Goal - ')
      const vault = createVault({ 'Goal - 集客する': null })
      const repository = new GoalRepository(vault.app, 'Goals')
      const goal = vault.file('Goal - 集客する')
      await repository.rename(goal, '集客を広げる')
      expect(goal.path).toBe('Goals/Goal - 集客を広げる.md')
      expect(goalName(goal.basename)).toBe('集客を広げる')
    })

    test('a goal named without the prefix keeps its name without it', async () => {
      setGoalTitlePrefix('Goal - ')
      const vault = createVault({ 集客する: null })
      const goal = vault.file('集客する')
      await new GoalRepository(vault.app, 'Goals').rename(goal, '集客を広げる')
      expect(goal.path).toBe('Goals/集客を広げる.md')
    })

    test('the same name does nothing; an empty one and a taken one are refused', async () => {
      const vault = createVault({ 集客する: null, ブログ: null })
      const repository = new GoalRepository(vault.app, 'Goals')
      const goal = vault.file('集客する')
      await repository.rename(goal, '集客する')
      await expect(repository.rename(goal, '  ')).rejects.toThrow()
      await expect(repository.rename(goal, 'ブログ')).rejects.toBeInstanceOf(GoalNameTakenError)
      expect((vault.app.fileManager.renameFile as jest.Mock).mock.calls).toHaveLength(0)
      expect(goal.path).toBe('Goals/集客する.md')
    })

    test('sets and clears the due date', async () => {
      const vault = createVault({ 集客する: null })
      const repository = new GoalRepository(vault.app, 'Goals')
      const goal = vault.file('集客する')
      await repository.setDue(goal, '2027-01-31')
      expect(vault.notes.get('Goals/集客する.md')!.frontmatter.due).toBe('2027-01-31')
      await repository.setDue(goal, null)
      expect(vault.notes.get('Goals/集客する.md')!.frontmatter).not.toHaveProperty('due')
    })
  })
})

describe('a goal that changed elsewhere while its dialog was open', () => {
  const shown = { parent: null, status: 'todo', due: null } as const

  test('what was not edited stays as it is now', async () => {
    const { app, notes } = createVault({ Course: null, Launch: null })
    const goal = notes.get('Goals/Launch.md')!
    Object.assign(goal.frontmatter, { parent_goal: '[[Course]]', due: '2027-01-31' })
    await new GoalRepository(app, 'Goals').update(goal.file, { ...shown, status: 'done' }, shown)
    expect(goal.frontmatter).toMatchObject({ parent_goal: '[[Course]]', due: '2027-01-31', status: 'done' })
  })

  test('what was edited in both saves nothing', async () => {
    const { app, notes } = createVault({ Course: null, Book: null, Launch: null })
    const goal = notes.get('Goals/Launch.md')!
    const repository = new GoalRepository(app, 'Goals')
    goal.frontmatter.parent_goal = '[[Course]]'
    const book = notes.get('Goals/Book.md')!.file
    await expect(repository.update(goal.file, { ...shown, status: 'done', parent: book }, shown)).rejects.toBeInstanceOf(ChangedElsewhereError)
    await expect(repository.setParent(goal.file, book, shown)).rejects.toBeInstanceOf(ChangedElsewhereError)
    expect(goal.frontmatter).toEqual({ parent_goal: '[[Course]]' })
  })
})

describe('a goal that changed elsewhere while its dialog was open', () => {
  const shown = { parent: null, status: 'todo', due: null } as const

  test('what was not edited stays as it is now', async () => {
    const { app, notes } = createVault({ Course: null, Launch: null })
    const goal = notes.get('Goals/Launch.md')!
    Object.assign(goal.frontmatter, { parent_goal: '[[Course]]', due: '2027-01-31' })
    await new GoalRepository(app, 'Goals').update(goal.file, { ...shown, status: 'done' }, shown)
    expect(goal.frontmatter).toMatchObject({ parent_goal: '[[Course]]', due: '2027-01-31', status: 'done' })
  })

  test('what was edited in both saves nothing', async () => {
    const { app, notes, file } = createVault({ Course: null, Book: null, Launch: null })
    const goal = notes.get('Goals/Launch.md')!
    const repository = new GoalRepository(app, 'Goals')
    goal.frontmatter.parent_goal = '[[Course]]'
    await expect(repository.update(goal.file, { ...shown, status: 'done', parent: file('Book') }, shown)).rejects.toBeInstanceOf(ChangedElsewhereError)
    await expect(repository.setParent(goal.file, file('Book'), shown)).rejects.toBeInstanceOf(ChangedElsewhereError)
    expect(goal.frontmatter).toEqual({ parent_goal: '[[Course]]' })
  })
})
