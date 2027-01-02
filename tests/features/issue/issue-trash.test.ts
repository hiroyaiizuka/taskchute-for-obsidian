import { getFrontMatterInfo } from 'obsidian'
import { IssueParentError, IssueRepository } from '@/features/issue/IssueRepository'
import { planIssueMove } from '@/features/issue/IssueTreeMove'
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

/** The mark of each is a word of its title, to read easily. top > middle > low, with a task for two of them; and an issue and tasks that are not involved. */
const NOTES = {
  [TOP]: '---\nstatus: paused by hand # why\nnote_id: top\n---\n## 背景\n\nもと\n',
  [MIDDLE]: '---\nnote_id: middle\nparent_issue: "[[Issue - top]]"\nparent_issue_id: top\n---\n',
  [LOW]: '---\nissue_type: hypothesis\nnote_id: low\nparent_issue: "[[Issue - middle|上]]"\nparent_issue_id: middle\nmeasure: 日数\n---\n本文\n',
  [OTHER]: '---\nstatus: open\nnote_id: other\n---\n',
  'Tasks/for top.md': '---\nissue: Issues/Issue - top.md\nissue_id: top\nestimate: 5\n---\nメモ\n',
  'Tasks/for low.md': '---\nissue: "[[Hypothesis - low]]"\nissue_id: low\n---\n',
  'Tasks/for other.md': '---\nissue: "[[Issue - other]]"\nissue_id: other\n---\n',
  'Tasks/plain.md': 'no fields\n',
}

function open(notes: Record<string, string> = NOTES) {
  const vault = new IssueVault(notes)
  const issues = new IssueRepository(vault.app, 'Issues')
  return {
    vault,
    issues,
    trash: (...paths: string[]) => issues.trash(paths.map((path) => vault.file(path)), 'Tasks'),
    /** The issue a task is for, or why there is none. */
    taskOf: (path: string) => {
      const found = issues.readTaskIssue(vault.file(path))
      return found && (found.problem?.reason ?? found.file?.path)
    },
    /** The issue a note is under, or why there is none. */
    under: (path: string) => {
      const node = issues.readTree().byPath.get(path)
      return node?.parent?.issue.path ?? node?.problem?.reason ?? null
    },
  }
}

async function stopped(trashing: Promise<IssueTrashBackup>): Promise<IssueTrashBackup> {
  const error: unknown = await trashing.then(() => null, (reason: unknown) => reason)
  expect(error).toBeInstanceOf(IssueTrashError)
  return (error as IssueTrashError).backup
}

describe('IssueRepository.trash', () => {
  test('trashes the notes given; not a letter of their tasks changes, and those say that it is gone', async () => {
    const { vault, trash, taskOf } = open()
    await trash(TOP, LOW, MIDDLE)
    expect(vault.snapshot()).toEqual({ ...NOTES, [TOP]: undefined, [MIDDLE]: undefined, [LOW]: undefined })
    expect(['for top', 'for low', 'for other', 'plain'].map((name) => taskOf(`Tasks/${name}.md`))).toEqual(['missing', 'missing', OTHER, null])
  })

  test('refuses, with nothing written, while a note not given is under an issue', async () => {
    const { vault, trash } = open()
    // Moved under it a moment ago: the cache does not know yet.
    vault.indexing = false
    vault.write(OTHER, '---\nparent_issue: "[[Issue - top]]"\nparent_issue_id: top\n---\n')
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
    const { vault, issues, trash, taskOf } = open()
    const relinked = '---\nissue: "[[Issue - other]]"\nissue_id: other\n---\n'
    vault.beforeOnce('trash', LOW, () => vault.write('Tasks/for low.md', relinked))
    const backup = await trash(LOW)
    expect(vault.text('Tasks/for low.md')).toBe(relinked)
    await issues.restore(backup)
    expect(vault.text('Tasks/for low.md')).toBe(relinked)
    expect(taskOf('Tasks/for low.md')).toBe(OTHER)
  })

  test('keeps the text as it is at the last moment', async () => {
    const { vault, issues, trash } = open()
    vault.beforeOnce('trash', LOW, () => vault.write(MIDDLE, 'edited meanwhile'))
    await issues.restore(await trash(MIDDLE, LOW))
    expect(vault.text(MIDDLE)).toBe('edited meanwhile')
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

  test('a task of a note that failed to go is as it was all along', async () => {
    const { vault, issues, trash } = open()
    vault.failOnce('trash', LOW)
    const backup = await stopped(trash(LOW))
    expect(vault.snapshot()).toEqual(NOTES)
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

  test('a task is for the note again once that is back, by a plain path or a link, in the task folder or elsewhere', async () => {
    const notes = {
      [LOW]: NOTES[LOW],
      'Tasks/plain path.md': '---\nissue: Issues/deep/Hypothesis - low.md\nissue_id: low\n---\n',
      'Tasks/link.md': '---\nissue: "[[Hypothesis - low]]"\nissue_id: low\n---\n',
      'Elsewhere/link.md': '---\nissue: "[[Hypothesis - low|仮説]]"\nissue_id: low\n---\n',
    }
    const { vault, issues, trash, taskOf } = open(notes)
    const tasks = Object.keys(notes).slice(1)
    const backup = await trash(LOW)
    expect(vault.snapshot()).toEqual({ ...notes, [LOW]: undefined })
    expect(tasks.map(taskOf)).toEqual(['missing', 'missing', 'missing'])
    await issues.restore(backup)
    expect(vault.snapshot()).toEqual(notes)
    expect(tasks.map(taskOf)).toEqual([LOW, LOW, LOW])
  })

  test('a plain path outside the task folder stays as it is', async () => {
    const outside = '---\nissue: Issues/deep/Hypothesis - low.md\nissue_id: low\n---\n'
    const { vault, trash } = open({ [LOW]: NOTES[LOW], 'Elsewhere/plain path.md': outside })
    await trash(LOW)
    expect(vault.snapshot()).toEqual({ 'Elsewhere/plain path.md': outside })
  })

  test('a task the cache does not have yet stays as it is', async () => {
    const { vault, trash } = open()
    vault.indexing = false
    const text = '---\nissue: "[[Hypothesis - low]]"\nissue_id: low\n---\n'
    vault.add('Tasks/new.md', text)
    await trash(LOW)
    expect(vault.text('Tasks/new.md')).toBe(text)
  })

  test.each([
    ['a moment ago', 0],
    ['just under a minute ago', 59_000],
    ['by a clock that is ahead', -3_600_000],
  ])('a task linked %s is for the note again though the cache has it without the link', async (_name, ago) => {
    const { vault, issues, trash } = open()
    const linked = '---\nestimate: 5\nissue: "[[Hypothesis - low]]"\nissue_id: low\n---\n'
    vault.indexing = false
    vault.write('Tasks/plain.md', linked)
    vault.writtenAgo('Tasks/plain.md', ago)
    const backup = await trash(LOW)
    expect(vault.text('Tasks/plain.md')).toBe(linked)
    vault.indexing = true
    await issues.restore(backup)
    expect(vault.text('Tasks/plain.md')).toBe(linked)
    expect(issues.readTaskIssue(vault.file('Tasks/plain.md'), vault.fields('Tasks/plain.md'))?.file?.path).toBe(LOW)
  })

  test('no task is read, just written or longer ago: there can be thousands', async () => {
    const { vault, trash } = open()
    vault.writtenAgo('Tasks/for top.md', 61_000)
    const read = jest.spyOn(vault.app.vault, 'read')
    await trash(LOW)
    expect(read.mock.calls.map(([file]) => file.path).filter((path) => path.startsWith('Tasks/'))).toEqual([])
    expect(vault.text('Tasks/for low.md')).toBe(NOTES['Tasks/for low.md'])
  })

  test('an issue is not made under one that is being trashed', async () => {
    const { vault, issues, trash } = open({ [OTHER]: NOTES[OTHER], 'Tasks/for other.md': NOTES['Tasks/for other.md'] })
    let creating: Promise<unknown> = Promise.resolve()
    vault.beforeOnce('trash', OTHER, () => {
      const headings = { reason: 'Why', plan: 'What', learning: 'Learnings' }
      creating = issues.create({ type: 'hypothesis', title: 'new', parent: issues.read(vault.file(OTHER)), headings }).then(() => 'made', (error: unknown) => error)
    })
    await trash(OTHER)
    expect(await creating).toBeInstanceOf(IssueParentError)
    expect(Object.keys(vault.snapshot())).toEqual(['Tasks/for other.md'])
  })

  test('one note of a loop can go alone, and so can both, but not one with a note under it', async () => {
    const loop = {
      'Issues/Issue - a.md': '---\nnote_id: a\nparent_issue: "[[Issue - b]]"\nparent_issue_id: b\n---\n',
      'Issues/Issue - b.md': '---\nnote_id: b\nparent_issue: "[[Issue - a]]"\nparent_issue_id: a\n---\n',
    }
    const alone = open(loop)
    await alone.trash('Issues/Issue - a.md')
    expect(Object.keys(alone.vault.snapshot())).toEqual(['Issues/Issue - b.md'])
    const both = open(loop)
    await both.trash('Issues/Issue - a.md', 'Issues/Issue - b.md')
    expect(both.vault.snapshot()).toEqual({})
    const hanging = open({ ...loop, [LOW]: '---\nissue_type: hypothesis\nparent_issue: "[[Issue - a]]"\nparent_issue_id: a\n---\n' })
    await expect(hanging.trash('Issues/Issue - a.md')).rejects.toMatchObject({ childPaths: [LOW] })
  })

  test('a hypothesis can go though a note names it as its parent, for nothing is under it in the tree', async () => {
    const { vault, trash } = open({ [LOW]: NOTES[LOW], [OTHER]: '---\nparent_issue: "[[Hypothesis - low]]"\nparent_issue_id: low\n---\n' })
    await trash(LOW)
    expect(Object.keys(vault.snapshot())).toEqual([OTHER])
  })
})

describe('IssueRepository.restore', () => {
  test('puts everything back as it was, the folder too', async () => {
    const { vault, issues, trash, taskOf } = open()
    const backup = await trash(TOP, MIDDLE, LOW)
    vault.removeFolder('Issues')
    const result = await issues.restore(backup)
    expect(result.files.map(({ path }) => path)).toEqual([TOP, MIDDLE, LOW])
    expect(result).toMatchObject({ missingIssues: [], unsureIssues: [] })
    expect(vault.snapshot()).toEqual({ ...NOTES, [OTHER]: undefined })
    expect([taskOf('Tasks/for top.md'), taskOf('Tasks/for low.md')]).toEqual([TOP, LOW])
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
    expect(vault.text(MIDDLE)).toBe('---\nnote_id: middle\nparent_issue: "[[Issue - top 2]]"\nparent_issue_id: top\n---\n')
    // Its own issue is where it was: not a letter of the note changes.
    expect(vault.text('Issues/deep/Hypothesis - low 2.md')).toBe(NOTES[LOW])
    expect(vault.fields('Tasks/for top.md')).toEqual({ estimate: 5, issue: '[[Issue - top 2]]', issue_id: 'top' })
    expect(vault.fields('Tasks/for low.md')).toEqual({ issue: '[[Hypothesis - low 2]]', issue_id: 'low' })
  })

  test('a link that would now lead to a note of the same name elsewhere is written out', async () => {
    const { vault, issues, trash } = open()
    const backup = await trash(TOP, MIDDLE, LOW)
    // Before its own, so that Obsidian would go there.
    vault.removeFolder('Issues')
    vault.add('Archive/Issue - top.md', '')
    await issues.restore(backup)
    const link = issues.read(vault.file(MIDDLE)).parent
    expect(link?.file?.path).toBe(TOP)
    expect(vault.app.metadataCache.getFirstLinkpathDest(link?.link ?? '', MIDDLE)?.path).toBe(TOP)
  })

  test('a task linked by hand since keeps that link; one that is gone stays gone', async () => {
    const { vault, issues, trash } = open()
    const backup = await trash(TOP, MIDDLE, LOW)
    const byHand = '---\nissue: "[[Issue - other]]"\n---\n'
    vault.write('Tasks/for top.md', byHand)
    vault.remove('Tasks/for low.md')
    vault.add(TOP, 'a new one')
    vault.add(LOW, 'another')
    await issues.restore(backup)
    expect(vault.text('Tasks/for top.md')).toBe(byHand)
    expect(vault.has('Tasks/for low.md')).toBe(false)
  })

  test('a task whose link was emptied stays without it', async () => {
    const { vault, issues, trash } = open()
    const backup = await trash(LOW)
    const emptied = '---\nissue:\nissue_id: low\n---\n'
    vault.write('Tasks/for low.md', emptied)
    vault.add(LOW, 'a new one')
    await issues.restore(backup)
    expect(vault.text('Tasks/for low.md')).toBe(emptied)
  })

  test('after a failure the same backup restores the rest, each note once', async () => {
    const more = { 'Tasks/more for low.md': NOTES['Tasks/for low.md'] }
    const { vault, issues, trash } = open({ ...NOTES, ...more })
    const backup = await trash(TOP, MIDDLE, LOW)
    vault.add(LOW, 'a new one')
    vault.failOnce('create', MIDDLE)
    await expect(issues.restore(backup)).rejects.toThrow('create failed')
    expect(vault.text(TOP)).toBe(NOTES[TOP])
    const edited = `${NOTES[TOP]}edited since`
    vault.write(TOP, edited)
    vault.failOnce('processFrontMatter', 'Tasks/for low.md')
    await expect(issues.restore(backup)).rejects.toThrow('processFrontMatter failed')
    // The other task does not wait for the one that failed.
    const found = NOTES['Tasks/for low.md'].replace('- low', '- low 2')
    expect(vault.text('Tasks/for low.md')).toBe(NOTES['Tasks/for low.md'])
    expect(vault.text('Tasks/more for low.md')).toBe(found)
    await issues.restore(backup)
    expect(vault.snapshot()).toEqual({
      ...NOTES,
      [TOP]: edited,
      [LOW]: 'a new one',
      [LOW.replace('.md', ' 2.md')]: NOTES[LOW],
      'Tasks/for low.md': found,
      'Tasks/more for low.md': found,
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
      [MIDDLE]: '---\nnote_id: middle\n---\n',
      [LOW]: '---\nissue_type: hypothesis\nparent_issue: "[[Issue - middle]]"\nparent_issue_id: middle\ngoal: "[[g]]"\nproject: Projects/p.md\nmeasure: 日数\n---\n本文\n',
    }
    const { vault, issues, trash } = open(notes)
    const backup = await trash(LOW)
    await issues.rename(vault.file(MIDDLE), 'center')
    await vault.app.fileManager.renameFile(vault.file('Goals/g.md'), 'Goals/g new.md')
    await vault.app.fileManager.renameFile(vault.file('Projects/p.md'), 'Projects/p new.md')
    await issues.restore(backup)
    expect(vault.text(LOW)).toBe(
      '---\nissue_type: hypothesis\nparent_issue: "[[Issue - center]]"\nparent_issue_id: middle\ngoal: "[[g new]]"\nproject: "[[p new]]"\nmeasure: 日数\n---\n本文\n',
    )
  })

  test('a parent trashed on its own and back under a number has its note under it again, not an issue made in its place', async () => {
    const { vault, issues, trash } = open({ [MIDDLE]: '---\nnote_id: middle\n---\nthe first', [LOW]: NOTES[LOW] })
    const low = await trash(LOW)
    const middle = await trash(MIDDLE)
    vault.add(MIDDLE, 'another issue')
    await issues.restore(middle)
    await issues.restore(low)
    expect(vault.text('Issues/Issue - middle 2.md')).toContain('the first')
    expect(issues.read(vault.file(LOW)).parent?.file?.path).toBe('Issues/Issue - middle 2.md')
  })

  test('a parent trashed and restored twice is still followed', async () => {
    const { vault, issues, trash } = open({ [MIDDLE]: '---\nnote_id: middle\n---\nthe first', [LOW]: NOTES[LOW] })
    const low = await trash(LOW)
    await issues.restore(await trash(MIDDLE))
    await issues.rename(vault.file(MIDDLE), 'center')
    await issues.restore(await trash('Issues/Issue - center.md'))
    await issues.restore(low)
    expect(issues.read(vault.file(LOW)).parent?.file?.path).toBe('Issues/Issue - center.md')
  })

  test('a note whose parent is still in the trash comes back as it was written', async () => {
    const { vault, issues, trash } = open({ [MIDDLE]: '---\nnote_id: middle\n---\n', [LOW]: NOTES[LOW] })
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
    expect(vault.fields('Tasks/for low.md')).toEqual({ issue: '[[Hypothesis - lower]]', issue_id: 'low' })
  })

  test('a note made under a number although making it reported a failure is not made twice', async () => {
    const { vault, issues, trash } = open({ [TOP]: '---\nnote_id: top\n---\n', [MIDDLE]: NOTES[MIDDLE] })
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
      'Issues/Issue - top 2.md': '---\nnote_id: top\n---\n',
      'Issues/Issue - middle 2.md': '---\nnote_id: middle\nparent_issue: "[[Issue - top 2]]"\nparent_issue_id: top\n---\n',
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

  test('a note trashed again after it came back is not made once more, but reported, and its task says that it is gone', async () => {
    const { vault, issues, trash, taskOf } = open()
    const backup = await trash(TOP, MIDDLE, LOW)
    vault.add(LOW, 'a new one')
    vault.failOnce('processFrontMatter', 'Tasks/for low.md')
    await expect(issues.restore(backup)).rejects.toThrow('processFrontMatter failed')
    vault.remove(LOW.replace('.md', ' 2.md'))
    const before = vault.snapshot()
    const { files, missingIssues } = await issues.restore(backup)
    expect(vault.snapshot()).toEqual(before)
    expect(files.map(({ path }) => path)).toEqual([TOP, MIDDLE])
    expect(missingIssues).toEqual([LOW])
    expect(taskOf('Tasks/for low.md')).toBe('missing')
  })

  test('its task is for it again as soon as another backup has brought the note back', async () => {
    const { vault, issues, trash, taskOf } = open()
    const first = await trash(LOW)
    await issues.restore(first)
    const second = await trash(LOW)
    expect(await issues.restore(first)).toMatchObject({ files: [], missingIssues: [LOW] })
    expect(taskOf('Tasks/for low.md')).toBe('missing')
    await issues.restore(second)
    expect(taskOf('Tasks/for low.md')).toBe(LOW)
    const { files, missingIssues } = await issues.restore(first)
    expect(vault.snapshot()).toEqual(NOTES)
    expect(files.map(({ path }) => path)).toEqual([LOW])
    expect(missingIssues).toEqual([])
  })

  describe('of a backup with nothing in it, for trashing the note failed', () => {
    const LINKED = '---\nissue: "[[Issue - top]]"\nissue_id: top\n---\n'
    const WAITING = { 'Tasks/one.md': LINKED, 'Tasks/two.md': LINKED }
    const TOP_TEXT = '---\nnote_id: top\n---\nもと\n'
    const NOTHING = { files: [], missingIssues: [], unsureIssues: [] }

    async function openStopped() {
      const opened = open({ [TOP]: TOP_TEXT, ...WAITING })
      opened.vault.failOnce('trash', TOP)
      const first = await stopped(opened.trash(TOP))
      expect(first.issues).toEqual([])
      expect(opened.vault.snapshot()).toEqual({ [TOP]: TOP_TEXT, ...WAITING })
      return { ...opened, first, tasks: () => [opened.taskOf('Tasks/one.md'), opened.taskOf('Tasks/two.md')] }
    }

    test('while the note is in the trash, its tasks say that it is gone', async () => {
      const { vault, issues, trash, first, tasks } = await openStopped()
      const second = await trash(TOP)
      expect(await issues.restore(first)).toEqual(NOTHING)
      expect(vault.snapshot()).toEqual(WAITING)
      expect(tasks()).toEqual(['missing', 'missing'])
      await issues.restore(second)
      expect(vault.snapshot()).toEqual({ [TOP]: TOP_TEXT, ...WAITING })
      expect(tasks()).toEqual([TOP, TOP])
    })

    test('its tasks are not for a new note of the same title, but for their own once that is back under a number', async () => {
      const { vault, issues, trash, first, tasks } = await openStopped()
      const second = await trash(TOP)
      vault.add(TOP, 'a new one')
      expect(await issues.restore(first)).toEqual(NOTHING)
      expect(vault.snapshot()).toEqual({ [TOP]: 'a new one', ...WAITING })
      expect(tasks()).toEqual(['missing', 'missing'])
      await issues.restore(second)
      expect(vault.text('Issues/Issue - top 2.md')).toBe(TOP_TEXT)
      expect(vault.fields('Tasks/one.md')).toEqual({ issue: '[[Issue - top 2]]', issue_id: 'top' })
      expect(vault.fields('Tasks/two.md')).toEqual({ issue: '[[Issue - top 2]]', issue_id: 'top' })
    })

    test('when the note came back first, under a number, its tasks are for it', async () => {
      const { vault, issues, trash, first, tasks } = await openStopped()
      const second = await trash(TOP)
      vault.add(TOP, 'a new one')
      await issues.restore(second)
      await issues.restore(first)
      expect(tasks()).toEqual(['Issues/Issue - top 2.md', 'Issues/Issue - top 2.md'])
    })

    test('when the note was deleted by hand since, its tasks say that it is gone', async () => {
      const { vault, issues, first, tasks } = await openStopped()
      vault.remove(TOP)
      expect(await issues.restore(first)).toEqual(NOTHING)
      expect(vault.snapshot()).toEqual(WAITING)
      expect(tasks()).toEqual(['missing', 'missing'])
    })
  })

  describe('while another note has the name of the one a link was for', () => {
    const CHILD = 'Issues/Issue - child.md'
    const OLD = '---\nnote_id: top\n---\nold top'
    const childOf = (parent: string) =>
      `---\nstatus: 'open' # why\nnote_id: child\nparent_issue: ${parent}\nparent_issue_id: top\n# mine\norder: 3\n---\n## 背景\n\n朝\n`
    const WRITTEN = childOf('"[[Issue - top]]"')
    /** Obsidian writes all the fields anew, without comments and with its own quotes. */
    const FOUND = '---\nstatus: open\nnote_id: child\nparent_issue: "[[Issue - top 2]]"\nparent_issue_id: top\norder: 3\n---\n## 背景\n\n朝\n'
    const TOP_2 = 'Issues/Issue - top 2.md'

    /** The child and its parent in a backup each, and a new note with the name of the parent. */
    async function openApart(child = WRITTEN) {
      const opened = open({ [TOP]: OLD, [CHILD]: child, [OTHER]: '' })
      const low = await opened.trash(CHILD)
      const top = await opened.trash(TOP)
      opened.vault.add(TOP, 'new top')
      return { ...opened, low, top }
    }

    test('a note taken out of the trash by hand is put under its own issue, and only that value changes', async () => {
      const { vault, issues, trash } = open({ [TOP]: OLD, [CHILD]: WRITTEN })
      const backup = await trash(TOP, CHILD)
      vault.add(TOP, 'new top')
      vault.add(CHILD, WRITTEN)
      const result = await issues.restore(backup)
      expect(vault.snapshot()).toEqual({ [TOP]: 'new top', [TOP_2]: OLD, [CHILD]: FOUND })
      expect(result.files.map(({ path }) => path)).toEqual([TOP_2, CHILD])
      expect(result).toMatchObject({ missingIssues: [], unsureIssues: [] })
      await issues.restore(backup)
      expect(vault.text(CHILD)).toBe(FOUND)
    })

    test('so it is with Windows line ends, a value over two lines and a title with $&', async () => {
      const parent = 'Issues/Issue - $& $1.md'
      const written = `---\nstatus: 'open' # why\nparent_issue: >-\n  [[Issue - $& $1]]\nparent_issue_id: money\norder: 3\n---\n本文\n`.replace(/\n/g, '\r\n')
      const { vault, issues, trash } = open({ [parent]: '---\nnote_id: money\n---\nold', [CHILD]: written })
      const backup = await trash(parent, CHILD)
      vault.add(parent, 'new')
      vault.add(CHILD, written)
      expect(await issues.restore(backup)).toMatchObject({ unsureIssues: [] })
      expect(vault.fields(CHILD)).toEqual({ status: 'open', parent_issue: '[[Issue - $& $1 2]]', parent_issue_id: 'money', order: 3 })
      expect(vault.text(CHILD).endsWith('---\n本文\r\n')).toBe(true)
    })

    test('changed just before that write, it keeps the change, and is put under its own issue', async () => {
      const { vault, issues, trash } = open({ [TOP]: OLD, [CHILD]: WRITTEN })
      const backup = await trash(TOP, CHILD)
      vault.add(TOP, 'new top')
      vault.add(CHILD, WRITTEN)
      vault.beforeOnce('processFrontMatter', CHILD, () => vault.write(CHILD, `${WRITTEN}書き足し\n`))
      for (let press = 0; press < 2; press += 1) {
        expect(await issues.restore(backup)).toMatchObject({ files: [{ path: TOP_2 }, { path: CHILD }], unsureIssues: [] })
        expect(vault.text(CHILD)).toBe(`${FOUND}書き足し\n`)
      }
    })

    test('changed by hand before that, its text stays, the one of the backup comes back beside it, and both are under their own issue', async () => {
      const { vault, issues, trash, under } = open({ [TOP]: OLD, [CHILD]: WRITTEN })
      const backup = await trash(TOP, CHILD)
      vault.add(TOP, 'new top')
      vault.add(CHILD, `${WRITTEN}書き足し\n`)
      expect(await issues.restore(backup)).toMatchObject({ unsureIssues: [] })
      expect(vault.text(CHILD)).toBe(`${FOUND}書き足し\n`)
      expect(vault.text('Issues/Issue - child 2.md')).toBe(FOUND)
      expect([CHILD, 'Issues/Issue - child 2.md'].map(under)).toEqual([TOP_2, TOP_2])
    })

    test('a note made again while its parent is gone says so, and is under it once the parent is back', async () => {
      const { vault, issues, low, top, under } = await openApart()
      for (let press = 0; press < 2; press += 1) {
        const result = await issues.restore(low)
        expect(vault.text(CHILD)).toBe(WRITTEN)
        expect(result).toMatchObject({ files: [{ path: CHILD }], missingIssues: [], unsureIssues: [] })
        expect(under(CHILD)).toBe('missing')
      }
      vault.write(CHILD, `${WRITTEN}書き足し\n`)
      await issues.restore(top)
      expect(under(CHILD)).toBe(TOP_2)
      expect(vault.text(CHILD)).toBe(`${FOUND}書き足し\n`)
      const before = vault.snapshot()
      await issues.restore(low)
      expect(vault.snapshot()).toEqual(before)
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

    test('so it is with a note that has no other field', async () => {
      const text = (title: string) => `---\nparent_issue: "[[${title}]]"\nparent_issue_id: top\n---\n本文\n`
      const { vault, issues, low, top } = await openApart(text('Issue - top'))
      await issues.restore(low)
      expect(vault.text(CHILD)).toBe(text('Issue - top'))
      await issues.restore(top)
      expect(vault.text(CHILD)).toBe(text('Issue - top 2'))
    })

    test('so it is with fields written as JSON', async () => {
      const written = '---\n{\n  "status": "open",\n  "parent_issue": "[[Issue - top]]",\n  "parent_issue_id": "top"\n}\n---\n本文\n'
      const { vault, issues, low, top } = await openApart(written)
      await issues.restore(low)
      expect(vault.text(CHILD)).toBe(written)
      await issues.restore(top)
      expect(vault.fields(CHILD)).toEqual({ status: 'open', parent_issue: '[[Issue - top 2]]', parent_issue_id: 'top' })
      expect(vault.text(CHILD).endsWith('---\n本文\n')).toBe(true)
    })

    describe.each([
      ['a line each, not indented', (link: string) => `{\n"parent_issue": ${link}, "parent_issue_id": "top",\n"status": "open"\n}`],
      ['not indented, the link last', (link: string) => `{\n"parent_issue_id": "top",\n"status": "open",\n"parent_issue": ${link}\n}`],
      ['indented', (link: string) => `{\n  "status" : "open",\n  "parent_issue" : ${link}, "parent_issue_id": "top" ,\n  "tags": ["a",  "b"]\n}`],
      ['in one line', (link: string) => `{"status": "open", "parent_issue": ${link}, "parent_issue_id": "top", "order": 3}`],
      ['with the same words elsewhere', (link: string) => `{\n"note": "\\"parent_issue\\": \\"[[Issue - top]]\\",",\n"old": {"parent_issue": "[[Issue - top]]"},\n"parent_issue_id": "top",\n"parent_issue": ${link}\n}`],
    ])('fields as JSON, %s', (_name, fields) => {
      const jsonOf = (link: string) => `---\n${fields(JSON.stringify(link))}\n---\n本文\n`
      const written = jsonOf('[[Issue - top]]')

      test('only the value of the link changes, in a note made again and in one put back by hand', async () => {
        for (const byHand of [false, true]) {
          const { vault, issues, trash } = open({ [TOP]: OLD, [CHILD]: written })
          const backup = await trash(TOP, CHILD)
          vault.add(TOP, 'new top')
          if (byHand) vault.add(CHILD, written)
          expect(await issues.restore(backup)).toMatchObject({ unsureIssues: [] })
          expect(vault.fields(CHILD)).toEqual(JSON.parse(fields('"[[Issue - top 2]]"')))
          expect(vault.text(CHILD).endsWith('\n---\n本文\n')).toBe(true)
        }
      })

      test('while the parent is gone, the note comes back as it was written', async () => {
        const { vault, issues, low } = await openApart(written)
        expect(await issues.restore(low)).toMatchObject({ unsureIssues: [] })
        expect(vault.text(CHILD)).toBe(written)
      })
    })

    test('fields between braces that are not JSON: only the value of the link changes', async () => {
      const written = '---\n{\nparent_issue: "[[Issue - top]]",\nparent_issue_id: top,\nstatus: open\n}\n---\n本文\n'
      const { vault, issues, trash } = open({ [TOP]: OLD, [CHILD]: written })
      const backup = await trash(TOP, CHILD)
      vault.add(TOP, 'new top')
      expect(await issues.restore(backup)).toMatchObject({ unsureIssues: [] })
      expect(vault.fields(CHILD)).toEqual({ parent_issue: '[[Issue - top 2]]', parent_issue_id: 'top', status: 'open' })
      expect(vault.text(CHILD).endsWith('\n---\n本文\n')).toBe(true)
    })

    test.each([
      ['between braces, in one line', '---\n{ parent_issue: "[[Issue - top]]", parent_issue_id: top, status: open }\n---\n本文\n', { status: 'open' }],
      ['with the link used again below', '---\nparent_issue: &top "[[Issue - top]]"\nparent_issue_id: top\nold: *top\n---\n本文\n', { old: '[[Issue - top]]' }],
    ])('only the value of the link changes in fields %s', async (_name, written, others) => {
      const { vault, issues, trash } = open({ [TOP]: OLD, [CHILD]: written })
      const backup = await trash(TOP, CHILD)
      vault.add(TOP, 'new top')
      expect(await issues.restore(backup)).toMatchObject({ unsureIssues: [] })
      expect(vault.fields(CHILD)).toEqual({ parent_issue: '[[Issue - top 2]]', parent_issue_id: 'top', ...others })
      expect(vault.text(CHILD).endsWith('\n---\n本文\n')).toBe(true)
    })

    test('a link with a comment in its line, in any quotes or none, is pointed at its note', async () => {
      const withComment = (link: string) => `---\nparent_issue: ${link}  # 上の問い\nparent_issue_id: top\nstatus: open\n---\n`
      for (const written of ['"[[Issue - top]]"', "'[[Issue - top]]'", 'Issues/Issue - top.md']) {
        const { vault, issues, trash } = open({ [TOP]: OLD, [CHILD]: withComment(written) })
        const backup = await trash(TOP, CHILD)
        vault.add(TOP, 'new top')
        await issues.restore(backup)
        expect(vault.fields(CHILD)).toEqual({ parent_issue: '[[Issue - top 2]]', parent_issue_id: 'top', status: 'open' })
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
          `"parent_issue_id"${colon}"top"`,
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
          'parent_issue_id: top',
          ...["status: 'open' # why", '# parent_issue: "[[x]]"', 'note: |\n  parent_issue: x\n\n  y', 'old:\n  parent_issue: "[[Issue - top]]"', 'tags:\n- a\n- "b"', 'tags2: [a,   b]', 'order: 3.50', 'parent_issue_note: "[[Issue - top]]"', 'due: 2027-01-15', '本: "\\u3042"'].filter(() => next(2) === 0),
        ]).join('\n')
      for (let round = 0; round < ROUNDS; round += 1) {
        const isJson = next(2) === 0
        const eol = next(5) === 0 ? '\r\n' : '\n'
        const template = `---\n${isJson ? json() : yaml()}\n---\n${pick(['本文\n', '', '---\nx\n---\n', '{"parent_issue": "[[Issue - top]]"}\n'])}`.replace(/\n/g, eol)
        const noteWith = (link: string) => template.replace(LINK, () => link)
        const written = noteWith(isJson ? '"[[Issue - top]]"' : pick(['"[[Issue - top]]"', "'[[Issue - top]]'", '"[[Issue - top|上, }]]"', 'Issues/Issue - top.md']))
        try {
          const { vault, issues, trash } = open({ [TOP]: OLD, [CHILD]: written })
          const backup = await trash(TOP, CHILD)
          vault.add(TOP, 'new top')
          if (next(2) === 0) vault.add(CHILD, written)
          expect(await issues.restore(backup)).toMatchObject({ unsureIssues: [] })
          const wanted = new IssueVault({ [CHILD]: noteWith('"[[Issue - top 2]]"') })
          const bodyOf = (text: string) => text.slice(getFrontMatterInfo(text).contentStart)
          expect(vault.fields(CHILD)).toEqual(wanted.fields(CHILD))
          expect(bodyOf(vault.text(CHILD))).toBe(bodyOf(written))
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
      const { vault, issues, low, top, under } = await openApart()
      vault.add(CHILD, WRITTEN)
      expect(await issues.restore(low)).toMatchObject({ files: [{ path: CHILD }], unsureIssues: [] })
      expect(vault.text(CHILD)).toBe(WRITTEN)
      expect(under(CHILD)).toBe('missing')
      await issues.restore(top)
      expect(vault.text(CHILD)).toBe(FOUND)
      expect(under(CHILD)).toBe(TOP_2)
    })

    test('a link that led nowhere when its note came back is still followed', async () => {
      const { vault, issues, trash, under } = open({ [TOP]: OLD, [CHILD]: WRITTEN })
      const low = await trash(CHILD)
      const top = await trash(TOP)
      await issues.restore(low)
      vault.add(TOP, 'new top')
      expect(await issues.restore(low)).toMatchObject({ unsureIssues: [] })
      expect(vault.text(CHILD)).toBe(WRITTEN)
      expect(under(CHILD)).toBe('missing')
      await issues.restore(top)
      expect(vault.text(CHILD)).toBe(FOUND)
    })

    test('in a loop, both notes are followed to the other one', async () => {
      const [a, b] = ['Issues/Issue - a.md', 'Issues/Issue - b.md']
      const noteOf = (id: string, parent: string) => `---\nnote_id: ${id}\nparent_issue: "[[Issue - ${parent}]]"\nparent_issue_id: ${parent}\n---\n`
      const { vault, issues, trash, under } = open({ [a]: noteOf('a', 'b'), [b]: noteOf('b', 'a') })
      const backup = await trash(a, b)
      vault.add(a, 'new a')
      vault.add(b, 'new b')
      expect(await issues.restore(backup)).toMatchObject({ unsureIssues: [] })
      expect(vault.fields('Issues/Issue - a 2.md')).toMatchObject({ parent_issue: '[[Issue - b 2]]' })
      expect(vault.fields('Issues/Issue - b 2.md')).toMatchObject({ parent_issue: '[[Issue - a 2]]' })
      expect([under('Issues/Issue - a 2.md'), under('Issues/Issue - b 2.md')]).toEqual(['loop', 'loop'])
    })

    test('made although making it reported a failure, it is not made twice, and is under its parent later', async () => {
      const { vault, issues, low, top } = await openApart()
      vault.failOnce('create', CHILD, true)
      await expect(issues.restore(low)).rejects.toThrow('create failed')
      expect(await issues.restore(low)).toMatchObject({ files: [{ path: CHILD }], unsureIssues: [] })
      await issues.restore(top)
      expect(vault.fields(CHILD)).toMatchObject({ parent_issue: '[[Issue - top 2]]' })
      expect(Object.keys(vault.snapshot())).toEqual([CHILD, OTHER, TOP_2, TOP].sort())
    })

    test('a link that could not be written does not keep the tasks waiting, and is written the next time', async () => {
      const CHILD_2 = 'Issues/Issue - child 2.md'
      const { vault, issues, trash } = open({ [TOP]: OLD, [CHILD]: WRITTEN, 'Tasks/t.md': '---\nissue: "[[Issue - child]]"\nissue_id: child\n---\n' })
      const backup = await trash(TOP, CHILD)
      vault.add(TOP, 'new top')
      vault.add(CHILD, 'new child')
      vault.failOnce('processFrontMatter', CHILD_2)
      vault.failOnce('processFrontMatter', CHILD_2)
      await expect(issues.restore(backup)).rejects.toThrow('processFrontMatter failed')
      expect(vault.fields('Tasks/t.md')).toEqual({ issue: '[[Issue - child 2]]', issue_id: 'child' })
      expect(vault.text(CHILD_2)).toBe(WRITTEN)
      expect(await issues.restore(backup)).toMatchObject({ unsureIssues: [] })
      expect(vault.text(CHILD_2)).toBe(FOUND)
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
      const text = (goal: string) => `---\ngoal: "[[${goal}]]"\nstatus: open\n---\n`
      const { vault, issues, trash } = open({ 'Goals/g.md': 'G', [CHILD]: text('g') })
      const backup = await trash(CHILD)
      await vault.app.fileManager.renameFile(vault.file('Goals/g.md'), 'Goals/g new.md')
      vault.add('Goals/g.md', 'another')
      vault.add(CHILD, text('g'))
      expect(await issues.restore(backup)).toMatchObject({ unsureIssues: [] })
      expect(vault.text(CHILD)).toBe(text('g new'))
    })

    test('a link that led nowhere when its note was trashed comes back as written, and does not lead to a later note of that name', async () => {
      const { vault, issues, trash, under } = open({ [CHILD]: WRITTEN })
      const backup = await trash(CHILD)
      expect(await issues.restore(backup)).toMatchObject({ unsureIssues: [] })
      vault.add(TOP, 'new top')
      expect(await issues.restore(backup)).toMatchObject({ unsureIssues: [] })
      expect(vault.text(CHILD)).toBe(WRITTEN)
      expect(under(CHILD)).toBe('missing')

      const again = await trash(CHILD)
      expect(await issues.restore(again)).toMatchObject({ unsureIssues: [] })
      expect(vault.text(CHILD)).toBe(WRITTEN)
      expect(under(CHILD)).toBe('missing')
    })

    test('a goal that was not there when its note was trashed is reported while a note of that name is', async () => {
      const text = '---\ngoal: "[[g]]"\n---\n'
      const { vault, issues, trash } = open({ [CHILD]: text })
      const backup = await trash(CHILD)
      vault.add('Goals/g.md', '')
      expect(await issues.restore(backup)).toMatchObject({ unsureIssues: [CHILD] })
      expect(vault.text(CHILD)).toBe(text)
    })
  })

  describe('pressed again, it tells what it wrote itself from what a person did', () => {
    const X = 'Issues/Issue - x.md'
    const X_2 = 'Issues/Issue - x 2.md'
    const Y = 'Issues/Issue - y.md'
    const G = 'Goals/g.md'
    const H = 'Goals/h.md'
    const TASK = 'Tasks/t.md'

    /** x is for g, y is under x, and a task is for x. Each press gives the notes it reports, or why it failed. */
    function openLinked(key: string) {
      const opened = open({
        [G]: 'the one',
        [X]: `---\nnote_id: x\n${key}: "[[g]]"\nstatus: open\n---\n本文\n`,
        [Y]: '---\nnote_id: y\nparent_issue: "[[Issue - x]]"\nparent_issue_id: x\n---\n',
        [TASK]: '---\nissue: "[[Issue - x]]"\nissue_id: x\n---\n',
      })
      const press = (backup: IssueTrashBackup) =>
        opened.issues.restore(backup).then(({ unsureIssues }) => unsureIssues, (error: Error) => error.message)
      /** The same name, and another note. */
      const replace = (path: string) => {
        opened.vault.remove(path)
        opened.vault.add(path, 'another one')
      }
      return { ...opened, press, replace }
    }

    describe.each(['goal', 'project'])('a %s', (key) => {
      test.each<[string, (vault: IssueVault) => unknown, string | string[], string]>([
        ['nothing failed', () => undefined, [X], X],
        ['the next note could not be made', (vault) => vault.failOnce('create', Y), 'create failed', X],
        ['a task could not be written', (vault) => {
          vault.add(X, 'taken')
          vault.failOnce('processFrontMatter', TASK)
        }, 'processFrontMatter failed', X_2],
        ['the note could not be written', (vault) => vault.failOnce('processFrontMatter', X), 'processFrontMatter failed', X],
        ['the note was written, and that reported a failure', (vault) => vault.failOnce('processFrontMatter', X, true), 'processFrontMatter failed', X],
      ])('that was left out is reported each time, when at first %s', async (_name, prepare, first, path) => {
        const { vault, trash, press, replace } = openLinked(key)
        const backup = await trash(X, Y)
        replace(G)
        prepare(vault)
        expect(await press(backup)).toEqual(first)
        for (let again = 0; again < 3; again += 1) expect(await press(backup)).toEqual([path])
        expect(vault.fields(path)).toEqual({ note_id: 'x', status: 'open' })
      })

      test.each([
        ['nothing failed', false],
        ['its write reported a failure', true],
      ])('that was followed to its new name, and then replaced, is reported each time, and the line stays: %s', async (_name, fails) => {
        const { vault, trash, press, replace } = openLinked(key)
        const backup = await trash(X, Y)
        await vault.app.fileManager.renameFile(vault.file(G), H)
        if (fails) vault.failOnce('processFrontMatter', X, true)
        expect(await press(backup)).toEqual(fails ? 'processFrontMatter failed' : [])
        replace(H)
        for (let again = 0; again < 3; again += 1) expect(await press(backup)).toEqual([X])
        expect(vault.fields(X)).toMatchObject({ [key]: '[[h]]' })
      })

      test('that led to its own at first, and was replaced since, is reported, and the line stays', async () => {
        const { vault, trash, press, replace } = openLinked(key)
        const backup = await trash(X, Y)
        expect(await press(backup)).toEqual([])
        const text = vault.text(X)
        replace(G)
        for (let again = 0; again < 3; again += 1) expect(await press(backup)).toEqual([X])
        expect(vault.text(X)).toBe(text)
      })

      test('that was renamed outside of Obsidian since, with another one in its place, is reported, and the line stays', async () => {
        const { vault, trash, press } = openLinked(key)
        const backup = await trash(X, Y)
        expect(await press(backup)).toEqual([])
        const text = vault.text(X)
        vault.updatesLinks = false
        await vault.app.fileManager.renameFile(vault.file(G), H)
        vault.add(G, 'another one')
        for (let again = 0; again < 3; again += 1) expect(await press(backup)).toEqual([X])
        expect(vault.text(X)).toBe(text)
      })

      test('that was left out is reported each time, when the write reported a failure and the other field is no link', async () => {
        const other = key === 'goal' ? 'project' : 'goal'
        const { vault, trash, press, replace } = openLinked(key)
        vault.write(X, vault.text(X).replace('status: open', `${other}: [[z]]\nstatus: open`))
        const backup = await trash(X, Y)
        replace(G)
        vault.failOnce('processFrontMatter', X, true)
        expect(await press(backup)).toBe('processFrontMatter failed')
        for (let again = 0; again < 3; again += 1) expect(await press(backup)).toEqual([X])
        expect(vault.fields(X)).toEqual({ note_id: 'x', [other]: [['z']], status: 'open' })
      })

      test('that could not be left out is at the next press, also when the note could not be read after the failure', async () => {
        const { vault, trash, press, replace } = openLinked(key)
        const backup = await trash(X, Y)
        replace(G)
        vault.beforeOnce('processFrontMatter', X, () => vault.failOnce('read', X))
        vault.failOnce('processFrontMatter', X)
        expect(await press(backup)).toBe('processFrontMatter failed')
        for (let again = 0; again < 3; again += 1) expect(await press(backup)).toEqual([X])
        expect(vault.fields(X)).toEqual({ note_id: 'x', status: 'open' })
      })

      test.each([
        ['left out', (replace: (path: string) => void) => replace(G), undefined],
        ['followed to its new name', (_replace: (path: string) => void, vault: IssueVault) => vault.app.fileManager.renameFile(vault.file(G), H), '[[h]]'],
      ])('chosen by hand after it was %s stays, and is not reported', async (_name, change, written) => {
        const { vault, trash, press, replace } = openLinked(key)
        vault.add('Goals/z.md', '')
        const backup = await trash(X, Y)
        await change(replace, vault)
        await press(backup)
        expect(vault.fields(X)?.[key]).toBe(written)
        const byHand = vault.text(X).replace(new RegExp(`\\n${key}: .*`), '').replace('---\n', `---\n${key}: "[[z]]"\n`)
        vault.write(X, byHand)
        for (let again = 0; again < 3; again += 1) expect(await press(backup)).toEqual([])
        expect(vault.text(X)).toBe(byHand)
      })
    })

    test.each([
      ['its parent was renamed', true],
      ['its parent was renamed, and the links to it were not', false],
    ])('a note that was put under another issue by hand stays there: %s', async (_name, updatesLinks) => {
      const [A, B, C, D] = ['a', 'b', 'c', 'd'].map((name) => `Issues/Issue - ${name}.md`)
      for (const [failing, reports] of [[null, []], [TASK, 'processFrontMatter failed']] as const) {
        const { vault, issues, trash, under } = open({
          [A]: '---\nnote_id: a\n---\n',
          [B]: '---\nnote_id: b\nparent_issue: "[[Issue - a]]"\nparent_issue_id: a\n---\n',
          [TASK]: '---\nissue: "[[Issue - b]]"\nissue_id: b\n---\n',
        })
        const backup = await trash(B)
        await vault.app.fileManager.renameFile(vault.file(A), C)
        vault.add(B, 'taken')
        const b = 'Issues/Issue - b 2.md'
        if (failing) vault.failOnce('processFrontMatter', failing)
        const first = await issues.restore(backup).then(({ unsureIssues }) => unsureIssues, (error: Error) => error.message)
        expect(first).toEqual(reports)
        expect(under(b)).toBe(C)

        // To one with the name its parent had: when it was trashed, or when it was put back.
        vault.updatesLinks = updatesLinks
        const name = updatesLinks ? A : C
        if (!updatesLinks) await vault.app.fileManager.renameFile(vault.file(C), D)
        vault.add(name, '---\nnote_id: n\n---\n')
        await issues.move(planIssueMove(issues.readTree(), b, name, 'inside')!)
        expect(under(b)).toBe(name)
        const moved = vault.text(b)
        for (let again = 0; again < 3; again += 1) {
          expect(await issues.restore(backup)).toMatchObject({ unsureIssues: [] })
          expect(vault.text(b)).toBe(moved)
          expect(under(b)).toBe(name)
        }
      }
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
