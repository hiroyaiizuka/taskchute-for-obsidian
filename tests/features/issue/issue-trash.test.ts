import { IssueRepository } from '@/features/issue/IssueRepository'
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
