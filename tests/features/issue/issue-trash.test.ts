import { IssueParentError, IssueRepository } from '@/features/issue/IssueRepository'
import { IssueHasChildrenError, IssueTrashError, type IssueTrashBackup } from '@/features/issue/IssueTrash'
import { IssueVault } from './issueVault'

jest.mock('obsidian', () => ({
  ...jest.requireActual<Record<string, unknown>>('obsidian'),
  stringifyYaml: (value: unknown) => jest.requireActual<{ stringify: (value: unknown) => string }>('yaml').stringify(value),
}))

const TOP = 'Issues/Issue - top.md'
const MIDDLE = 'Issues/Issue - middle.md'
const LOW = 'Issues/deep/Hypothesis - low.md'
const OTHER = 'Issues/Issue - other.md'

/** top > middle > low, with a task for two of them; and an issue and tasks that are not involved. */
const NOTES = {
  [TOP]: '---\nstatus: paused by hand # why\n---\n## 背景\n\nもと\n',
  [MIDDLE]: '---\nparent_issue: "[[Issue - top]]"\n---\n',
  [LOW]: '---\nissue_type: hypothesis\nparent_issue: "[[Issue - middle|上]]"\nmeasure: 日数\n---\n本文\n',
  [OTHER]: '---\nstatus: open\n---\n',
  'Tasks/for top.md': '---\nissue: Issues/Issue - top.md\nestimate: 5\n---\nメモ\n',
  'Tasks/for low.md': '---\nissue: "[[Hypothesis - low]]"\n---\n',
  'Tasks/for other.md': '---\nissue: "[[Issue - other]]"\n---\n',
  'Tasks/plain.md': 'no fields\n',
}

function open(notes: Record<string, string> = NOTES) {
  const vault = new IssueVault(notes)
  const issues = new IssueRepository(vault.app, 'Issues')
  return { vault, issues, trash: (...paths: string[]) => issues.trash(paths.map((path) => vault.file(path)), 'Tasks') }
}

async function stopped(trashing: Promise<IssueTrashBackup>): Promise<IssueTrashBackup> {
  const error: unknown = await trashing.then(() => null, (reason: unknown) => reason)
  expect(error).toBeInstanceOf(IssueTrashError)
  return (error as IssueTrashError).backup
}

describe('IssueRepository.trash', () => {
  test('trashes the notes given, and takes the link out of their tasks', async () => {
    const { vault, trash } = open()
    await trash(TOP, LOW, MIDDLE)
    expect(vault.snapshot()).toEqual({
      [OTHER]: NOTES[OTHER],
      'Tasks/for other.md': NOTES['Tasks/for other.md'],
      'Tasks/plain.md': NOTES['Tasks/plain.md'],
      'Tasks/for top.md': '---\nestimate: 5\n---\nメモ\n',
      'Tasks/for low.md': '',
    })
  })

  test('refuses, with nothing written, while a note not given is under an issue', async () => {
    const { vault, trash } = open()
    // Moved under it a moment ago: the cache does not know yet.
    vault.indexing = false
    vault.write(OTHER, '---\nparent_issue: "[[Issue - top]]"\n---\n')
    const before = vault.snapshot()
    await expect(trash(TOP, MIDDLE, LOW)).rejects.toMatchObject({ childPaths: [OTHER] })
    await expect(trash(MIDDLE)).rejects.toBeInstanceOf(IssueHasChildrenError)
    expect(vault.snapshot()).toEqual(before)
  })

  test('refuses a note that is no issue, with nothing written', async () => {
    const { vault, trash } = open()
    await expect(trash(LOW, 'Tasks/plain.md')).rejects.toThrow('Tasks/plain.md')
    expect(vault.snapshot()).toEqual(NOTES)
  })

  test('a task linked to another note at the last moment keeps that link', async () => {
    const { vault, trash } = open()
    const relinked = '---\nissue: "[[Issue - other]]"\n---\n'
    vault.beforeOnce('processFrontMatter', 'Tasks/for low.md', () => vault.write('Tasks/for low.md', relinked))
    const backup = await trash(LOW)
    expect(vault.text('Tasks/for low.md')).toBe(relinked)
    expect(backup.tasks).toEqual([])
  })

  test('keeps the text as it is at the last moment', async () => {
    const { vault, issues, trash } = open()
    vault.beforeOnce('processFrontMatter', 'Tasks/for low.md', () => vault.write(LOW, 'edited meanwhile'))
    await issues.restore(await trash(LOW))
    expect(vault.text(LOW)).toBe('edited meanwhile')
  })

  test('stops where it fails, the lower notes gone and the upper ones not, with a backup that restores all', async () => {
    const { vault, issues, trash } = open()
    vault.failOnce('trash', MIDDLE)
    const backup = await stopped(trash(TOP, MIDDLE, LOW))
    expect([TOP, MIDDLE, LOW].map((path) => vault.has(path))).toEqual([true, true, false])
    expect(vault.text('Tasks/for top.md')).toBe(NOTES['Tasks/for top.md'])
    await issues.restore(backup)
    expect(vault.snapshot()).toEqual(NOTES)
  })

  test('a task unlinked before its note failed to go gets its link back', async () => {
    const { vault, issues, trash } = open()
    vault.failOnce('trash', LOW)
    const backup = await stopped(trash(LOW))
    expect(vault.text('Tasks/for low.md')).toBe('')
    await issues.restore(backup)
    expect(vault.snapshot()).toEqual(NOTES)
  })

  test('a note that went although trashing it reported a failure is in the backup', async () => {
    const { vault, issues, trash } = open()
    vault.failOnce('trash', LOW, true)
    const backup = await stopped(trash(LOW))
    expect(vault.has(LOW)).toBe(false)
    await issues.restore(backup)
    expect(vault.snapshot()).toEqual(NOTES)
  })

  test('a task is found in its folder by a plain path, and elsewhere by a link; found both ways, it is written once', async () => {
    const notes = {
      [LOW]: NOTES[LOW],
      'Tasks/plain path.md': '---\nissue: Issues/deep/Hypothesis - low.md\n---\n',
      'Tasks/link.md': '---\nissue: "[[Hypothesis - low]]"\n---\n',
      'Elsewhere/link.md': '---\nissue: "[[Hypothesis - low|仮説]]"\n---\n',
    }
    const { vault, issues, trash } = open(notes)
    const backup = await trash(LOW)
    expect(backup.tasks.map(({ file }) => file.path).sort()).toEqual(['Elsewhere/link.md', 'Tasks/link.md', 'Tasks/plain path.md'])
    expect(vault.snapshot()).toEqual({ 'Tasks/plain path.md': '', 'Tasks/link.md': '', 'Elsewhere/link.md': '' })
    await issues.restore(backup)
    expect(vault.snapshot()).toEqual(notes)
  })

  test('a plain path outside the task folder is not found: the note stays as it is', async () => {
    const outside = '---\nissue: Issues/deep/Hypothesis - low.md\n---\n'
    const { vault, trash } = open({ [LOW]: NOTES[LOW], 'Elsewhere/plain path.md': outside })
    expect((await trash(LOW)).tasks).toEqual([])
    expect(vault.snapshot()).toEqual({ 'Elsewhere/plain path.md': outside })
  })

  test('a task the cache does not have yet is read from its text', async () => {
    const { vault, trash } = open()
    vault.indexing = false
    vault.add('Tasks/new.md', '---\nissue: "[[Hypothesis - low]]"\n---\n')
    await trash(LOW)
    expect(vault.text('Tasks/new.md')).toBe('')
  })

  test.each([
    ['a moment ago', 0],
    ['just under a minute ago', 59_000],
    ['by a clock that is ahead', -3_600_000],
  ])('a task linked %s is found though the cache has it without the link', async (_name, ago) => {
    const { vault, issues, trash } = open()
    const linked = '---\nestimate: 5\nissue: "[[Hypothesis - low]]"\n---\n'
    vault.indexing = false
    vault.write('Tasks/plain.md', linked)
    vault.writtenAgo('Tasks/plain.md', ago)
    const backup = await trash(LOW)
    expect(vault.text('Tasks/plain.md')).toBe('---\nestimate: 5\n---\n')
    await issues.restore(backup)
    expect(vault.text('Tasks/plain.md')).toBe(linked)
  })

  test('tasks written longer ago are not read again: there can be thousands', async () => {
    const { vault, trash } = open()
    for (const path of Object.keys(NOTES).filter((each) => each.startsWith('Tasks/'))) vault.writtenAgo(path, 61_000)
    const read = jest.spyOn(vault.app.vault, 'read')
    await trash(LOW)
    expect(read.mock.calls.map(([file]) => file.path).filter((path) => path.startsWith('Tasks/'))).toEqual([])
    expect(vault.text('Tasks/for low.md')).toBe('')
  })

  test('an issue is not made under one that is being trashed', async () => {
    const { vault, issues, trash } = open({ [OTHER]: NOTES[OTHER], 'Tasks/for other.md': NOTES['Tasks/for other.md'] })
    let creating: Promise<unknown> = Promise.resolve()
    vault.beforeOnce('processFrontMatter', 'Tasks/for other.md', () => {
      const headings = { reason: 'Why', plan: 'What', learning: 'Learnings' }
      creating = issues.create({ type: 'hypothesis', title: 'new', parent: vault.file(OTHER), headings }).then(() => 'made', (error: unknown) => error)
    })
    await trash(OTHER)
    expect(await creating).toBeInstanceOf(IssueParentError)
    expect(Object.keys(vault.snapshot())).toEqual(['Tasks/for other.md'])
  })

  test('one note of a loop can go alone, and so can both, but not one with a note under it', async () => {
    const loop = {
      'Issues/Issue - a.md': '---\nparent_issue: "[[Issue - b]]"\n---\n',
      'Issues/Issue - b.md': '---\nparent_issue: "[[Issue - a]]"\n---\n',
    }
    const alone = open(loop)
    await alone.trash('Issues/Issue - a.md')
    expect(Object.keys(alone.vault.snapshot())).toEqual(['Issues/Issue - b.md'])
    const both = open(loop)
    await both.trash('Issues/Issue - a.md', 'Issues/Issue - b.md')
    expect(both.vault.snapshot()).toEqual({})
    const hanging = open({ ...loop, [LOW]: '---\nissue_type: hypothesis\nparent_issue: "[[Issue - a]]"\n---\n' })
    await expect(hanging.trash('Issues/Issue - a.md')).rejects.toMatchObject({ childPaths: [LOW] })
  })

  test('a hypothesis can go though a note names it as its parent, for nothing is under it in the tree', async () => {
    const { vault, trash } = open({ [LOW]: NOTES[LOW], [OTHER]: '---\nparent_issue: "[[Hypothesis - low]]"\n---\n' })
    await trash(LOW)
    expect(Object.keys(vault.snapshot())).toEqual([OTHER])
  })
})

describe('IssueRepository.restore', () => {
  test('puts everything back as it was, the folder too', async () => {
    const { vault, issues, trash } = open()
    const backup = await trash(TOP, MIDDLE, LOW)
    vault.removeFolder('Issues')
    const { files, missingTasks } = await issues.restore(backup)
    expect(files.map(({ path }) => path)).toEqual([TOP, MIDDLE, LOW])
    expect(missingTasks).toEqual([])
    expect(vault.snapshot()).toEqual({
      ...NOTES,
      [OTHER]: undefined,
      'Tasks/for top.md': '---\nestimate: 5\nissue: Issues/Issue - top.md\n---\nメモ\n',
    })
  })

  test('a note made in its place stays; the restored one gets a number, and its notes and tasks follow it', async () => {
    const { vault, issues, trash } = open()
    const backup = await trash(TOP, MIDDLE, LOW)
    vault.add(TOP, 'a new one')
    vault.add('Issues/deep/hypothesis - LOW.md', 'another')
    await issues.restore(backup)
    expect(vault.text(TOP)).toBe('a new one')
    expect(vault.text('Issues/deep/hypothesis - LOW.md')).toBe('another')
    expect(vault.text('Issues/Issue - top 2.md')).toBe(NOTES[TOP])
    expect(vault.text(MIDDLE)).toBe('---\nparent_issue: "[[Issue - top 2]]"\n---\n')
    // Its own issue is where it was: not a letter of the note changes.
    expect(vault.text('Issues/deep/Hypothesis - low 2.md')).toBe(NOTES[LOW])
    expect(vault.fields('Tasks/for top.md')).toEqual({ estimate: 5, issue: '[[Issue - top 2]]' })
    expect(vault.fields('Tasks/for low.md')).toEqual({ issue: '[[Hypothesis - low 2]]' })
  })

  test('a link that would now lead to a note of the same name elsewhere is written out', async () => {
    const { vault, issues, trash } = open()
    const backup = await trash(TOP, MIDDLE, LOW)
    vault.add('Archive/Issue - top.md', '')
    await issues.restore(backup)
    expect(issues.read(vault.file(MIDDLE)).parent?.file?.path).toBe(TOP)
  })

  test('a task linked by hand since keeps that link; one that is gone is reported', async () => {
    const { vault, issues, trash } = open()
    const backup = await trash(TOP, MIDDLE, LOW)
    vault.write('Tasks/for top.md', '---\nissue: "[[Issue - other]]"\n---\n')
    vault.remove('Tasks/for low.md')
    const { missingTasks } = await issues.restore(backup)
    expect(vault.fields('Tasks/for top.md')).toEqual({ issue: '[[Issue - other]]' })
    expect(missingTasks).toEqual(['Tasks/for low.md'])
    expect(vault.has('Tasks/for low.md')).toBe(false)
  })

  test('a task whose link was only emptied gets it back', async () => {
    const { vault, issues, trash } = open()
    const backup = await trash(LOW)
    vault.write('Tasks/for low.md', '---\nissue:\n---\n')
    await issues.restore(backup)
    expect(vault.fields('Tasks/for low.md')).toEqual({ issue: '[[Hypothesis - low]]' })
  })

  test('after a failure the same backup restores the rest, each note once', async () => {
    const { vault, issues, trash } = open()
    const backup = await trash(TOP, MIDDLE, LOW)
    vault.failOnce('create', MIDDLE)
    await expect(issues.restore(backup)).rejects.toThrow('create failed')
    expect(vault.text(TOP)).toBe(NOTES[TOP])
    vault.write(TOP, 'edited since')
    vault.failOnce('processFrontMatter', 'Tasks/for top.md')
    await expect(issues.restore(backup)).rejects.toThrow('processFrontMatter failed')
    // The other task does not wait for the one that failed.
    expect(vault.text('Tasks/for low.md')).toBe(NOTES['Tasks/for low.md'])
    await issues.restore(backup)
    expect(vault.snapshot()).toEqual({
      ...NOTES,
      [TOP]: 'edited since',
      'Tasks/for top.md': '---\nestimate: 5\nissue: Issues/Issue - top.md\n---\nメモ\n',
    })
  })

  test('a note that was made although making it reported a failure is not made twice', async () => {
    const { vault, issues, trash } = open()
    const backup = await trash(LOW)
    vault.failOnce('create', LOW, true)
    await expect(issues.restore(backup)).rejects.toThrow('create failed')
    await issues.restore(backup)
    expect(vault.snapshot()).toEqual(NOTES)
  })

  test('what a note is linked to is found by its new name when it was renamed meanwhile', async () => {
    const notes = {
      'Goals/g.md': '',
      'Projects/p.md': '',
      [MIDDLE]: '',
      [LOW]: '---\nissue_type: hypothesis\nparent_issue: "[[Issue - middle]]"\ngoal: "[[g]]"\nproject: Projects/p.md\nmeasure: 日数\n---\n本文\n',
    }
    const { vault, issues, trash } = open(notes)
    const backup = await trash(LOW)
    await issues.rename(vault.file(MIDDLE), 'center')
    await vault.app.fileManager.renameFile(vault.file('Goals/g.md'), 'Goals/g new.md')
    await vault.app.fileManager.renameFile(vault.file('Projects/p.md'), 'Projects/p new.md')
    await issues.restore(backup)
    expect(vault.text(LOW)).toBe(
      '---\nissue_type: hypothesis\nparent_issue: "[[Issue - center]]"\ngoal: "[[g new]]"\nproject: "[[p new]]"\nmeasure: 日数\n---\n本文\n',
    )
  })

  test('a parent trashed on its own and back under a number has its note under it again, not an issue made in its place', async () => {
    const { vault, issues, trash } = open({ [MIDDLE]: 'the first', [LOW]: NOTES[LOW] })
    const low = await trash(LOW)
    const middle = await trash(MIDDLE)
    vault.add(MIDDLE, 'another issue')
    await issues.restore(middle)
    await issues.restore(low)
    expect(vault.text('Issues/Issue - middle 2.md')).toBe('the first')
    expect(issues.read(vault.file(LOW)).parent?.file?.path).toBe('Issues/Issue - middle 2.md')
  })

  test('a parent trashed and restored twice is still followed', async () => {
    const { vault, issues, trash } = open({ [MIDDLE]: 'the first', [LOW]: NOTES[LOW] })
    const low = await trash(LOW)
    await issues.restore(await trash(MIDDLE))
    await issues.rename(vault.file(MIDDLE), 'center')
    await issues.restore(await trash('Issues/Issue - center.md'))
    await issues.restore(low)
    expect(issues.read(vault.file(LOW)).parent?.file?.path).toBe('Issues/Issue - center.md')
  })

  test('a note whose parent is still in the trash comes back as it was written', async () => {
    const { vault, issues, trash } = open({ [MIDDLE]: '', [LOW]: NOTES[LOW] })
    const low = await trash(LOW)
    await trash(MIDDLE)
    await issues.restore(low)
    expect(vault.snapshot()).toEqual({ [LOW]: NOTES[LOW] })
  })

  test('a task of a note that did not go and was renamed is linked to its new name', async () => {
    const { vault, issues, trash } = open()
    vault.failOnce('trash', LOW)
    const backup = await stopped(trash(LOW))
    await issues.rename(vault.file(LOW), 'lower')
    await issues.restore(backup)
    expect(vault.fields('Tasks/for low.md')).toEqual({ issue: '[[Hypothesis - lower]]' })
  })

  test('a note made under a number although making it reported a failure is not made twice', async () => {
    const { vault, issues, trash } = open({ [TOP]: '', [MIDDLE]: NOTES[MIDDLE] })
    const backup = await trash(TOP, MIDDLE)
    vault.add(TOP, 'a new one')
    vault.add(MIDDLE, 'another')
    vault.failOnce('create', 'Issues/Issue - top 2.md', true)
    await expect(issues.restore(backup)).rejects.toThrow('create failed')
    vault.failOnce('create', 'Issues/Issue - middle 2.md', true)
    await expect(issues.restore(backup)).rejects.toThrow('create failed')
    // Its first name is free by now, and it is back all the same.
    vault.remove(TOP)
    await issues.restore(backup)
    expect(vault.snapshot()).toEqual({
      [MIDDLE]: 'another',
      'Issues/Issue - top 2.md': '',
      'Issues/Issue - middle 2.md': '---\nparent_issue: "[[Issue - top 2]]"\n---\n',
    })
  })

  test('two notes with the same text both come back, together or one by one, and one like them that stayed is neither', async () => {
    const same = { 'Issues/Issue - a.md': '同じ\n', 'Issues/Issue - a 2.md': '同じ\n' }
    const { vault, issues, trash } = open(same)
    await issues.restore(await trash('Issues/Issue - a.md', 'Issues/Issue - a 2.md'))
    expect(vault.snapshot()).toEqual(same)

    const first = await trash('Issues/Issue - a.md')
    vault.add('Issues/Issue - a.md', 'a new one')
    await issues.restore(first)
    expect(vault.snapshot()).toEqual({ ...same, 'Issues/Issue - a.md': 'a new one', 'Issues/Issue - a 3.md': '同じ\n' })

    const one = await trash('Issues/Issue - a 2.md')
    vault.add('Issues/Issue - a 2.md', '同じ\n')
    const other = await trash('Issues/Issue - a 2.md')
    await issues.restore(other)
    await issues.restore(one)
    expect(Object.values(vault.snapshot()).filter((text) => text === '同じ\n')).toHaveLength(3)
  })

  test('a note trashed again after it came back is not made once more, but reported, and its task gets no link', async () => {
    const { vault, issues, trash } = open()
    const backup = await trash(TOP, MIDDLE, LOW)
    vault.failOnce('processFrontMatter', 'Tasks/for low.md')
    await expect(issues.restore(backup)).rejects.toThrow('processFrontMatter failed')
    vault.remove(LOW)
    const before = vault.snapshot()
    const { files, missingIssues, missingTasks } = await issues.restore(backup)
    expect(vault.snapshot()).toEqual(before)
    expect(files.map(({ path }) => path)).toEqual([TOP, MIDDLE])
    expect({ missingIssues, missingTasks }).toEqual({ missingIssues: [LOW], missingTasks: [] })
  })

  test('its task is linked by the same backup once another one has brought the note back', async () => {
    const { vault, issues, trash } = open()
    const first = await trash(LOW)
    vault.failOnce('processFrontMatter', 'Tasks/for low.md')
    await expect(issues.restore(first)).rejects.toThrow('processFrontMatter failed')
    const second = await trash(LOW)
    await issues.restore(first)
    await issues.restore(second)
    expect(vault.text('Tasks/for low.md')).toBe('')
    const { files, missingIssues } = await issues.restore(first)
    expect(vault.snapshot()).toEqual(NOTES)
    expect(files.map(({ path }) => path)).toEqual([LOW])
    expect(missingIssues).toEqual([])
  })

  describe('of a backup with tasks only, for trashing their note failed', () => {
    const LINKED = '---\nissue: "[[Issue - top]]"\n---\n'
    const WAITING = { 'Tasks/one.md': '', 'Tasks/two.md': '' }

    async function openStopped() {
      const opened = open({ [TOP]: 'もと\n', 'Tasks/one.md': LINKED, 'Tasks/two.md': LINKED })
      opened.vault.failOnce('trash', TOP)
      const first = await stopped(opened.trash(TOP))
      expect(first).toMatchObject({ issues: [], tasks: [{}, {}] })
      return { ...opened, first }
    }

    test('while the note is in the trash, its tasks get no link, and it is reported once', async () => {
      const { vault, issues, trash, first } = await openStopped()
      const second = await trash(TOP)
      const result = await issues.restore(first)
      expect(vault.snapshot()).toEqual(WAITING)
      expect(result).toEqual({ files: [], missingIssues: [TOP], missingTasks: [], unsureIssues: [] })
      await issues.restore(second)
      expect(await issues.restore(first)).toMatchObject({ missingIssues: [] })
      expect(vault.snapshot()).toEqual({ [TOP]: 'もと\n', 'Tasks/one.md': LINKED, 'Tasks/two.md': LINKED })
    })

    test('its tasks are not linked to a new note of the same title, but to their own once that is back under a number', async () => {
      const { vault, issues, trash, first } = await openStopped()
      const second = await trash(TOP)
      vault.add(TOP, 'a new one')
      const result = await issues.restore(first)
      expect(vault.snapshot()).toEqual({ [TOP]: 'a new one', ...WAITING })
      expect(result).toEqual({ files: [], missingIssues: [TOP], missingTasks: [], unsureIssues: [] })
      await issues.restore(second)
      expect(await issues.restore(first)).toMatchObject({ missingIssues: [] })
      expect(vault.text('Issues/Issue - top 2.md')).toBe('もと\n')
      expect(vault.fields('Tasks/one.md')).toEqual({ issue: '[[Issue - top 2]]' })
      expect(vault.fields('Tasks/two.md')).toEqual({ issue: '[[Issue - top 2]]' })
    })

    test('when the note came back first, under a number, its tasks are linked to it', async () => {
      const { vault, issues, trash, first } = await openStopped()
      const second = await trash(TOP)
      vault.add(TOP, 'a new one')
      await issues.restore(second)
      await issues.restore(first)
      expect(vault.fields('Tasks/one.md')).toEqual({ issue: '[[Issue - top 2]]' })
      expect(vault.fields('Tasks/two.md')).toEqual({ issue: '[[Issue - top 2]]' })
    })

    test('when the note was deleted by hand since, its tasks get no link', async () => {
      const { vault, issues, first } = await openStopped()
      vault.remove(TOP)
      const result = await issues.restore(first)
      expect(vault.snapshot()).toEqual(WAITING)
      expect(result).toEqual({ files: [], missingIssues: [TOP], missingTasks: [], unsureIssues: [] })
    })
  })

  describe('while another note has the name of the one a link was for', () => {
    const CHILD = 'Issues/Issue - child.md'
    /** Comments and quotes that a rewrite of all the fields would lose. */
    const childOf = (parent: string) => `---\nstatus: 'open' # why\nparent_issue: ${parent}\n# mine\norder: 3\n---\n## 背景\n\n朝\n`
    const WRITTEN = childOf('"[[Issue - top]]"')
    const LEFT_OUT = WRITTEN.replace('parent_issue: "[[Issue - top]]"\n', '')
    const FOUND = childOf('"[[Issue - top 2]]"')
    const TOP_2 = 'Issues/Issue - top 2.md'

    /** The child and its parent in a backup each, and a new note with the name of the parent. */
    async function openApart(child = WRITTEN) {
      const opened = open({ [TOP]: 'old top', [CHILD]: child, [OTHER]: '' })
      const low = await opened.trash(CHILD)
      const top = await opened.trash(TOP)
      opened.vault.add(TOP, 'new top')
      return { ...opened, low, top }
    }

    test('a note taken out of the trash by hand is put under its own issue, and only that line changes', async () => {
      const { vault, issues, trash } = open({ [TOP]: 'old top', [CHILD]: WRITTEN })
      const backup = await trash(TOP, CHILD)
      vault.add(TOP, 'new top')
      vault.add(CHILD, WRITTEN)
      const result = await issues.restore(backup)
      expect(vault.snapshot()).toEqual({ [TOP]: 'new top', [TOP_2]: 'old top', [CHILD]: FOUND })
      expect(result.files.map(({ path }) => path)).toEqual([TOP_2, CHILD])
      expect(result).toMatchObject({ missingIssues: [], unsureIssues: [] })
      await issues.restore(backup)
      expect(vault.text(CHILD)).toBe(FOUND)
    })

    test('so it is with Windows line ends, a value over two lines and a title with $&', async () => {
      const parent = 'Issues/Issue - $& $1.md'
      const windows = (link: string) => `---\nstatus: 'open' # why\nparent_issue: ${link}\norder: 3\n---\n本文\n`.replace(/\n/g, '\r\n')
      const written = windows('>-\n  [[Issue - $& $1]]')
      const { vault, issues, trash } = open({ [parent]: 'old', [CHILD]: written })
      const backup = await trash(parent, CHILD)
      vault.add(parent, 'new')
      vault.add(CHILD, written)
      expect(await issues.restore(backup)).toMatchObject({ unsureIssues: [] })
      expect(vault.text(CHILD)).toBe(windows('"[[Issue - $& $1 2]]"'))
    })

    test('changed just before that write, it stays as it is, and is reported each time', async () => {
      const { vault, issues, trash } = open({ [TOP]: 'old top', [CHILD]: WRITTEN })
      const backup = await trash(TOP, CHILD)
      vault.add(TOP, 'new top')
      vault.add(CHILD, WRITTEN)
      vault.beforeOnce('process', CHILD, () => vault.write(CHILD, `${WRITTEN}書き足し\n`))
      for (let press = 0; press < 2; press += 1) {
        expect(await issues.restore(backup)).toMatchObject({ files: [{ path: TOP_2 }, { path: CHILD }], unsureIssues: [CHILD] })
        expect(vault.text(CHILD)).toBe(`${WRITTEN}書き足し\n`)
      }
    })

    test('changed by hand before that, it stays, and the one of the backup comes back beside it', async () => {
      const { vault, issues, trash } = open({ [TOP]: 'old top', [CHILD]: WRITTEN })
      const backup = await trash(TOP, CHILD)
      vault.add(TOP, 'new top')
      vault.add(CHILD, `${WRITTEN}書き足し\n`)
      expect(await issues.restore(backup)).toMatchObject({ unsureIssues: [] })
      expect(vault.text(CHILD)).toBe(`${WRITTEN}書き足し\n`)
      expect(vault.text('Issues/Issue - child 2.md')).toBe(FOUND)
    })

    test('a note made again while its parent is gone gets no link, is reported, and gets it once the parent is back', async () => {
      const { vault, issues, low, top } = await openApart()
      for (let press = 0; press < 2; press += 1) {
        const result = await issues.restore(low)
        expect(vault.text(CHILD)).toBe(LEFT_OUT)
        expect(result).toMatchObject({ files: [{ path: CHILD }], missingIssues: [], unsureIssues: [CHILD] })
      }
      await issues.restore(top)
      vault.write(CHILD, `${LEFT_OUT}書き足し\n`)
      expect(await issues.restore(low)).toMatchObject({ unsureIssues: [] })
      expect(vault.fields(CHILD)).toEqual({ status: 'open', order: 3, parent_issue: '[[Issue - top 2]]' })
      expect(vault.text(CHILD).endsWith('---\n## 背景\n\n朝\n書き足し\n')).toBe(true)
    })

    test('a link made by hand meanwhile stays', async () => {
      const { vault, issues, low, top } = await openApart()
      await issues.restore(low)
      const byHand = childOf('"[[Issue - other]]"')
      vault.write(CHILD, byHand)
      expect(await issues.restore(low)).toMatchObject({ unsureIssues: [] })
      await issues.restore(top)
      expect(await issues.restore(low)).toMatchObject({ unsureIssues: [] })
      expect(vault.text(CHILD)).toBe(byHand)
    })

    test('a note with no other field gets its link back too', async () => {
      const { vault, issues, low, top } = await openApart('---\nparent_issue: "[[Issue - top]]"\n---\n本文\n')
      await issues.restore(low)
      expect(vault.text(CHILD)).toBe('本文\n')
      await issues.restore(top)
      await issues.restore(low)
      expect(vault.text(CHILD)).toBe('---\nparent_issue: "[[Issue - top 2]]"\n---\n本文\n')
    })

    test('fields written as JSON are kept', async () => {
      const { vault, issues, low, top } = await openApart('---\n{\n  "status": "open",\n  "parent_issue": "[[Issue - top]]"\n}\n---\n本文\n')
      await issues.restore(low)
      expect(vault.fields(CHILD)).toEqual({ status: 'open' })
      await issues.restore(top)
      await issues.restore(low)
      expect(vault.fields(CHILD)).toEqual({ status: 'open', parent_issue: '[[Issue - top 2]]' })
      expect(vault.text(CHILD).endsWith('---\n本文\n')).toBe(true)
    })

    describe.each([
      ['a line each, not indented', (link: string) => `{\n"parent_issue": ${link},\n"status": "open"\n}`],
      ['not indented, the link last', (link: string) => `{\n"status": "open",\n"parent_issue": ${link}\n}`],
      ['indented', (link: string) => `{\n  "status" : "open",\n  "parent_issue" : ${link} ,\n  "tags": ["a",  "b"]\n}`],
      ['in one line', (link: string) => `{"status": "open", "parent_issue": ${link}, "order": 3}`],
      ['with the same words elsewhere', (link: string) => `{\n"note": "\\"parent_issue\\": \\"[[Issue - top]]\\",",\n"old": {"parent_issue": "[[Issue - top]]"},\n"parent_issue": ${link}\n}`],
    ])('fields as JSON, %s', (_name, fields) => {
      const jsonOf = (link: string) => `---\n${fields(JSON.stringify(link))}\n---\n本文\n`
      const written = jsonOf('[[Issue - top]]')

      test('only the value of the link changes, in a note made again and in one put back by hand', async () => {
        for (const byHand of [false, true]) {
          const { vault, issues, trash } = open({ [TOP]: 'old top', [CHILD]: written })
          const backup = await trash(TOP, CHILD)
          vault.add(TOP, 'new top')
          if (byHand) vault.add(CHILD, written)
          expect(await issues.restore(backup)).toMatchObject({ unsureIssues: [] })
          expect(vault.text(CHILD)).toBe(jsonOf('[[Issue - top 2]]'))
        }
      })

      test('left out, the other fields are as they were', async () => {
        const { vault, issues, low } = await openApart(written)
        const others = JSON.parse(fields('""')) as Record<string, unknown>
        delete others.parent_issue
        expect(await issues.restore(low)).toMatchObject({ unsureIssues: [CHILD] })
        expect(vault.fields(CHILD)).toEqual(others)
        expect(vault.text(CHILD).endsWith('\n---\n本文\n')).toBe(true)
        for (const [key, value] of Object.entries(others)) {
          if (typeof value === 'string') expect(vault.text(CHILD)).toContain(`"${key}"`)
          if (typeof value === 'string') expect(vault.text(CHILD)).toContain(JSON.stringify(value))
        }
      })
    })

    test('fields between braces that are not JSON: only the value of the link changes', async () => {
      const fields = (link: string) => `---\n{\nparent_issue: ${link},\nstatus: open\n}\n---\n本文\n`
      const { vault, issues, trash } = open({ [TOP]: 'old top', [CHILD]: fields('"[[Issue - top]]"') })
      const backup = await trash(TOP, CHILD)
      vault.add(TOP, 'new top')
      expect(await issues.restore(backup)).toMatchObject({ unsureIssues: [] })
      expect(vault.text(CHILD)).toBe(fields('"[[Issue - top 2]]"'))
    })

    test.each([
      ['between braces, in one line', '---\n{ parent_issue: "[[Issue - top]]", status: open }\n---\n本文\n'],
      ['with the link used again below', '---\nparent_issue: &top "[[Issue - top]]"\nold: *top\n---\n本文\n'],
    ])('fields where only the link cannot be changed are not written, and the note is reported: %s', async (_name, written) => {
      const { vault, issues, trash } = open({ [TOP]: 'old top', [CHILD]: written })
      const backup = await trash(TOP, CHILD)
      vault.add(TOP, 'new top')
      expect(await issues.restore(backup)).toMatchObject({ unsureIssues: [CHILD] })
      expect(vault.text(CHILD)).toBe(written)
    })

    test('a comment in the line of the link stays', async () => {
      const withComment = (link: string) => `---\nparent_issue: ${link}  # 上の問い\nstatus: open\n---\n`
      for (const written of ['"[[Issue - top]]"', "'[[Issue - top]]'", 'Issues/Issue - top.md']) {
        const { vault, issues, trash } = open({ [TOP]: 'old top', [CHILD]: withComment(written) })
        const backup = await trash(TOP, CHILD)
        vault.add(TOP, 'new top')
        await issues.restore(backup)
        expect(vault.text(CHILD)).toBe(withComment('"[[Issue - top 2]]"'))
      }
    })

    test('random fields, as JSON and as YAML: nothing but the link changes', async () => {
      const SEED = 7561
      const ROUNDS = 1500
      let state = SEED
      const next = (below: number) => {
        state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff
        return (state >> 8) % below
      }
      const pick = <Item>(items: readonly Item[]): Item => items[next(items.length)]
      const LINK = '\u0000'
      const shuffled = (items: string[]) => items.map((item) => [next(1000), item] as const).sort(([a], [b]) => a - b).map(([, item]) => item)
      const json = () => {
        const colon = pick([':', ': ', ' : '])
        const members = shuffled([
          `"parent_issue"${colon}${LINK}`,
          ...['"status": "open"', '"note": "a, \\"parent_issue\\": \\"x\\" } {"', '"old": {"parent_issue": "[[Issue - top]]", "n": [1, 2]}', '"tags": [\n"a",\n"b"\n]', '"order": 3.50', '"done": true', '"本": "\\u3042"'].filter(() => next(2) === 0),
        ])
        return pick([
          () => `{\n${members.join(',\n')}\n}`,
          () => `{\n  ${members.join(',\n  ')}\n}`,
          () => `{\n\t${members.join('\n\t, ')} }`,
          () => `{${members.join(', ').replace(/\n/g, '')}}`,
        ])()
      }
      const yaml = () =>
        shuffled([
          `${pick(['parent_issue', '"parent_issue"'])}:${pick([' ', '   '])}${LINK}${pick(['', '', ' # 上'])}`,
          ...["status: 'open' # why", '# parent_issue: "[[x]]"', 'note: |\n  parent_issue: x\n\n  y', 'old:\n  parent_issue: "[[Issue - top]]"', 'tags:\n- a\n- "b"', 'tags2: [a,   b]', 'order: 3.50', 'parent_issue_note: "[[Issue - top]]"', 'due: 2027-01-15', '本: "\\u3042"'].filter(() => next(2) === 0),
        ]).join('\n')
      for (let round = 0; round < ROUNDS; round += 1) {
        const isJson = next(2) === 0
        const eol = next(5) === 0 ? '\r\n' : '\n'
        const template = `---\n${isJson ? json() : yaml()}\n---\n${pick(['本文\n', '', '---\nx\n---\n', '{"parent_issue": "[[Issue - top]]"}\n'])}`.replace(/\n/g, eol)
        const noteWith = (link: string) => template.replace(LINK, () => link)
        const written = noteWith(isJson ? '"[[Issue - top]]"' : pick(['"[[Issue - top]]"', "'[[Issue - top]]'", '"[[Issue - top|上, }]]"', 'Issues/Issue - top.md']))
        try {
          const { vault, issues, trash } = open({ [TOP]: 'old top', [CHILD]: written })
          const backup = await trash(TOP, CHILD)
          vault.add(TOP, 'new top')
          if (next(2) === 0) vault.add(CHILD, written)
          expect(await issues.restore(backup)).toMatchObject({ unsureIssues: [] })
          expect(vault.text(CHILD)).toBe(noteWith('"[[Issue - top 2]]"'))
        } catch (error) {
          throw new Error(`seed ${SEED}, round ${round}: ${(error as Error).message}\n${JSON.stringify(written)}`)
        }
      }
    })

    test('fields that can no longer be read are left alone, and the note is reported', async () => {
      const { vault, issues, low, top } = await openApart()
      await issues.restore(low)
      await issues.restore(top)
      const broken = '---\nstatus: "open\n---\n本文\n'
      vault.indexing = false
      vault.write(CHILD, broken)
      expect(await issues.restore(low)).toMatchObject({ unsureIssues: [CHILD] })
      expect(vault.text(CHILD)).toBe(broken)
    })

    test('a note taken out of the trash by hand while its parent is gone is not touched until the parent is back', async () => {
      const { vault, issues, low, top } = await openApart()
      vault.add(CHILD, WRITTEN)
      expect(await issues.restore(low)).toMatchObject({ files: [{ path: CHILD }], unsureIssues: [CHILD] })
      expect(vault.text(CHILD)).toBe(WRITTEN)
      await issues.restore(top)
      expect(await issues.restore(low)).toMatchObject({ unsureIssues: [] })
      expect(vault.text(CHILD)).toBe(FOUND)
    })

    test('a link that led nowhere when its note came back is still followed', async () => {
      const { vault, issues, trash } = open({ [TOP]: 'old top', [CHILD]: WRITTEN })
      const low = await trash(CHILD)
      const top = await trash(TOP)
      expect(await issues.restore(low)).toMatchObject({ unsureIssues: [] })
      expect(vault.text(CHILD)).toBe(WRITTEN)
      vault.add(TOP, 'new top')
      expect(await issues.restore(low)).toMatchObject({ unsureIssues: [CHILD] })
      expect(vault.text(CHILD)).toBe(WRITTEN)
      await issues.restore(top)
      expect(await issues.restore(low)).toMatchObject({ unsureIssues: [] })
      expect(vault.text(CHILD)).toBe(FOUND)
    })

    test('in a loop, the parent that was trashed before its note is not known: that note is reported', async () => {
      const [a, b] = ['Issues/Issue - a.md', 'Issues/Issue - b.md']
      const { vault, issues, trash } = open({ [a]: '---\nparent_issue: "[[Issue - b]]"\n---\nA', [b]: '---\nparent_issue: "[[Issue - a]]"\n---\nB' })
      const backup = await trash(a, b)
      vault.add(a, 'new a')
      vault.add(b, 'new b')
      expect(await issues.restore(backup)).toMatchObject({ unsureIssues: ['Issues/Issue - b 2.md'] })
      expect(vault.fields('Issues/Issue - a 2.md')).toEqual({ parent_issue: '[[Issue - b 2]]' })
      expect(vault.fields('Issues/Issue - b 2.md')).toEqual({ parent_issue: '[[Issue - a]]' })
    })

    test('made without its link although making it reported a failure, it is not made twice, and gets the link later', async () => {
      const { vault, issues, low, top } = await openApart()
      vault.failOnce('create', CHILD, true)
      await expect(issues.restore(low)).rejects.toThrow('create failed')
      expect(await issues.restore(low)).toMatchObject({ files: [{ path: CHILD }], unsureIssues: [CHILD] })
      await issues.restore(top)
      await issues.restore(low)
      expect(vault.fields(CHILD)).toMatchObject({ parent_issue: '[[Issue - top 2]]' })
      expect(Object.keys(vault.snapshot())).toEqual([CHILD, OTHER, TOP_2, TOP].sort())
    })

    test('a link that could not be written does not keep the tasks waiting, and is written the next time', async () => {
      const task = '---\nissue: "[[Issue - child]]"\n---\n'
      const { vault, issues, trash } = open({ [TOP]: 'old top', [CHILD]: WRITTEN, 'Tasks/t.md': task })
      const backup = await trash(TOP, CHILD)
      vault.add(TOP, 'new top')
      vault.add(CHILD, WRITTEN)
      vault.failOnce('process', CHILD)
      await expect(issues.restore(backup)).rejects.toThrow('process failed')
      expect(vault.text('Tasks/t.md')).toBe(task)
      expect(await issues.restore(backup)).toMatchObject({ unsureIssues: [] })
      expect(vault.text(CHILD)).toBe(FOUND)
    })

    test('a goal or project of the same name is not taken for the one that was linked; the note is reported once', async () => {
      const text = '---\nstatus: open\ngoal: "[[g]]"\nproject: Projects/p.md\n---\n'
      const { vault, issues, trash } = open({ 'Goals/g.md': 'G', 'Projects/p.md': 'P', [CHILD]: text })
      const backup = await trash(CHILD)
      // Deleted by hand and put back by hand, a note is another file to Obsidian, even with the same text.
      for (const [path, same] of [['Goals/g.md', 'G'], ['Projects/p.md', 'P']]) {
        vault.remove(path)
        vault.add(path, same)
      }
      const result = await issues.restore(backup)
      expect(vault.text(CHILD)).toBe('---\nstatus: open\n---\n')
      expect(result).toMatchObject({ unsureIssues: [CHILD] })
    })

    test('the goal of a note taken out of the trash by hand is followed to its new name', async () => {
      const text = (goal: string) => `---\ngoal: "[[${goal}]]"\nstatus: 'open'\n---\n`
      const { vault, issues, trash } = open({ 'Goals/g.md': 'G', [CHILD]: text('g') })
      const backup = await trash(CHILD)
      await vault.app.fileManager.renameFile(vault.file('Goals/g.md'), 'Goals/g new.md')
      vault.add('Goals/g.md', 'another')
      vault.add(CHILD, text('g'))
      expect(await issues.restore(backup)).toMatchObject({ unsureIssues: [] })
      expect(vault.text(CHILD)).toBe(text('g new'))
    })

    test('a link that led nowhere when its note was trashed comes back as written, and is reported while it leads somewhere', async () => {
      const { vault, issues, trash } = open({ [CHILD]: WRITTEN })
      const backup = await trash(CHILD)
      expect(await issues.restore(backup)).toMatchObject({ unsureIssues: [] })
      vault.add(TOP, 'new top')
      expect(await issues.restore(backup)).toMatchObject({ unsureIssues: [CHILD] })
      expect(vault.text(CHILD)).toBe(WRITTEN)

      vault.remove(TOP)
      const again = await trash(CHILD)
      vault.add(TOP, 'new top')
      expect(await issues.restore(again)).toMatchObject({ unsureIssues: [CHILD] })
      expect(vault.text(CHILD)).toBe(WRITTEN)
      // Chosen by hand: nothing to confirm.
      vault.write(CHILD, childOf('"[[Issue - top|上]]"'))
      expect(await issues.restore(again)).toMatchObject({ unsureIssues: [] })
    })
  })

  test('a note that another backup brought back under a number is given as it is today', async () => {
    const { vault, issues, trash } = open()
    const first = await trash(LOW)
    await issues.restore(first)
    const second = await trash(LOW)
    vault.add(LOW, 'a new one')
    await issues.restore(second)
    const { files, missingIssues } = await issues.restore(first)
    expect(files.map(({ path }) => path)).toEqual(['Issues/deep/Hypothesis - low 2.md'])
    expect(missingIssues).toEqual([])
    expect(vault.text(LOW)).toBe('a new one')
  })

  test('pressed twice, at once and later, it restores once', async () => {
    const { vault, issues, trash } = open()
    const backup = await trash(TOP, MIDDLE, LOW)
    const results = await Promise.all([issues.restore(backup), new IssueRepository(vault.app, 'Issues').restore(backup)])
    expect(results[0].files).toEqual(results[1].files)
    const restored = vault.snapshot()
    expect(Object.keys(restored)).toEqual(Object.keys(NOTES).sort())
    // Changed by hand after that: a late press leaves it.
    vault.write(TOP, 'edited since')
    vault.write('Tasks/for low.md', '')
    await issues.restore(backup)
    expect(vault.snapshot()).toEqual({ ...restored, [TOP]: 'edited since', 'Tasks/for low.md': '' })
  })
})
