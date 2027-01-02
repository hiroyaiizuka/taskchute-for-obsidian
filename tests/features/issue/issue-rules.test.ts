/**
 * The two rules issue notes stand on (LEV-756). A note is under another one
 * only when both the name in its link and the mark beside it say so. And a
 * section starts at a line that is nothing but its name, whatever is around it.
 */
import { asReadBack, fieldsProblem, readSections, writeSection } from '@/features/issue/IssueNoteSections'
import { IssueRepository } from '@/features/issue/IssueRepository'
import { planIssueMove } from '@/features/issue/IssueTreeMove'
import { IssueVault } from './issueVault'

jest.mock('obsidian', () => ({
  ...jest.requireActual<Record<string, unknown>>('obsidian'),
  stringifyYaml: (value: unknown) => jest.requireActual<{ stringify: (value: unknown) => string }>('yaml').stringify(value),
}))

const A = 'Issues/Issue - A.md'
const B = 'Issues/Issue - B.md'
const HEADINGS = { background: '背景', answer: '答え' }

function open(notes: Record<string, string>) {
  const vault = new IssueVault(notes)
  const issues = new IssueRepository(vault.app, 'Issues')
  return {
    vault,
    issues,
    parentOf: (path: string) => issues.readTree().byPath.get(path)?.parent?.issue.path ?? null,
    make: (title: string) => issues.create({ type: 'question', title, parent: null, headings: HEADINGS }),
    write: (path: string, key: 'background' | 'answer', text: string) => issues.writeSection(vault.file(path), key, text, HEADINGS[key]),
  }
}

describe('a new issue with the title of an old one does not get its notes', () => {
  test('when a plain path was left behind by a rename', async () => {
    const { vault, issues, parentOf, make } = open({ [A]: '', [B]: '---\nparent_issue: Issue - A\n---\n' })
    await issues.rename(vault.file(A), 'C')
    await make('A')
    expect(parentOf(B)).toBeNull()
  })

  test.each([
    ['one note of a loop was trashed', '---\nparent_issue: "[[Issue - B]]"\n---\n', A],
    ['the parent was a hypothesis, trashed since', '---\nissue_type: hypothesis\n---\n', A],
  ])('when %s', async (_name, parent, path) => {
    const { vault, issues, parentOf, make } = open({ [path]: parent, [B]: '---\nparent_issue: "[[Issue - A]]"\n---\n' })
    await issues.trash([vault.file(path)], 'Tasks')
    await make('A')
    expect(parentOf(B)).toBeNull()
  })
})

describe('a note that names a parent and is not under it says why', () => {
  const C = 'Issues/Issue - C.md'
  const MARKED = '---\nnote_id: a\n---\n'
  const childOf = (link: string, id: string | null = 'a') => `---\nparent_issue: ${link}\n${id === null ? '' : `parent_issue_id: ${id}\n`}---\n`
  const problemOf = ({ issues }: ReturnType<typeof open>, path = B) => issues.readTree().byPath.get(path)?.problem

  test('a parent renamed while Obsidian does not update links: its name of today', async () => {
    const opened = open({ [A]: MARKED, [B]: childOf('"[[Issue - A]]"') })
    const { vault, issues, parentOf } = opened
    vault.updatesLinks = false
    await issues.rename(vault.file(A), 'C')
    expect(vault.text(B)).toBe(childOf('"[[Issue - A]]"'))
    expect(parentOf(B)).toBeNull()
    expect(problemOf(opened)).toEqual({ reason: 'renamed', path: C })
    // The same with another note at its old name; and put under it once more, it is there again.
    await opened.make('A')
    expect(problemOf(opened)).toEqual({ reason: 'renamed', path: C })
    await issues.move(planIssueMove(issues.readTree(), B, C, 'inside')!)
    expect(parentOf(B)).toBe(C)
    expect(vault.fields(B)).toMatchObject({ parent_issue: '[[Issue - C]]', parent_issue_id: 'a' })
  })

  test('with that on, the note goes with it, and nothing is to be said', async () => {
    const opened = open({ [A]: MARKED, [B]: childOf('"[[Issue - A]]"') })
    await opened.issues.rename(opened.vault.file(A), 'C')
    expect(opened.parentOf(B)).toBe(C)
    expect(problemOf(opened)).toBeNull()
  })

  test.each([
    ['written by hand, with no mark', { [A]: MARKED, [B]: childOf('"[[Issue - A]]"', null) }, { reason: 'unconfirmed' }],
    ['a link without quotes, which is a list', { [A]: MARKED, [B]: childOf('[[Issue - A]]') }, { reason: 'unreadable' }],
    ['gone', { [B]: childOf('"[[Issue - A]]"') }, { reason: 'missing' }],
    ['another note of its name', { [A]: '---\nnote_id: other\n---\n', [B]: childOf('"[[Issue - A]]"') }, { reason: 'missing' }],
    ['there twice, with its name and mark', { [A]: MARKED, 'Issues/下/Issue - A.md': MARKED, [B]: childOf('"[[Issue - A]]"') }, { reason: 'ambiguous' }],
    ['a hypothesis', { [A]: '---\nissue_type: hypothesis\nnote_id: a\n---\n', [B]: childOf('"[[Issue - A]]"') }, { reason: 'hypothesis' }],
    ['the note itself', { [B]: '---\nnote_id: b\nparent_issue: "[[Issue - B]]"\nparent_issue_id: b\n---\n' }, { reason: 'loop' }],
    ['not named', { [A]: MARKED, [B]: 'parent_issue: "[[Issue - A]]"\n' }, null],
    ['an empty field', { [A]: MARKED, [B]: childOf('') }, null],
  ])('a parent that is %s', (_name, notes, problem) => {
    const opened = open(notes)
    expect(opened.parentOf(B)).toBeNull()
    expect(problemOf(opened)).toEqual(problem)
  })

  test.each([
    ['in another folder', { [A]: '', 'Issues/下/Issue - A.md': MARKED }, 'Issues/下/Issue - A.md', '"[[Issue - A]]"'],
    ['cut at a # as its link is', { 'Issues/Issue - C# か.md': MARKED }, 'Issues/Issue - C# か.md', '"[[Issue - C# か]]"'],
    ['in other letters', { [A]: MARKED }, A, '"[[issue - a]]"'],
    ['by a mark that is a number', { [A]: '---\nnote_id: 12\n---\n' }, A, '"[[Issue - A]]"', '"12"'],
  ])('the one note with both the name and the mark is the parent: %s', (_name, notes, parent, link, id = 'a') => {
    expect(open({ ...notes, [B]: childOf(link, id) }).parentOf(B)).toBe(parent)
  })
})

describe('putting a note under an issue gives both their fields, and takes nothing away', () => {
  const headings = { reason: '', plan: '', learning: '' }

  test.each([
    ['shared', { [A]: '---\nnote_id: a\n---\n', 'Issues/下/Issue - A.md': '---\nnote_id: a\n---\n' }],
    ['unreadable', { [A]: '---\nnote_id:\n  - mine\n---\n' }],
  ])('not under one whose mark is %s, with nothing written', async (reason, notes) => {
    const { vault, issues } = open({ ...notes, [B]: '', 'Tasks/t.md': '' })
    const before = vault.snapshot()
    const plan = planIssueMove(issues.readTree(), B, A, 'inside')!
    for (const press of [
      () => issues.create({ type: 'hypothesis', title: 'h', parent: issues.read(vault.file(A)), headings }),
      () => issues.move(plan),
      () => issues.linkTask(vault.file('Tasks/t.md'), issues.read(vault.file(A))),
    ]) {
      await expect(press()).rejects.toMatchObject({ name: 'IssueMarkError', path: A, reason })
    }
    expect(vault.snapshot()).toEqual(before)
  })

  test('a note that does not fit leaves the issue above it as it was', async () => {
    const { vault, issues } = open({ [A]: '本文\n' })
    const input = { type: 'hypothesis' as const, title: 'h', parent: issues.read(vault.file(A)), headings, fields: { due: 'soon' } }
    await expect(issues.create(input)).rejects.toMatchObject({ name: 'IssueFieldError' })
    expect(vault.snapshot()).toEqual({ [A]: '本文\n' })
  })

  test('confirming a link written by hand keeps its alias; one Obsidian would not update is written anew', async () => {
    const { vault, issues, parentOf } = open({ [A]: '', [B]: '---\nparent_issue: "[[Issue - A|上]]"\n---\n', 'Issues/Issue - D.md': '---\nparent_issue: Issue - A\n---\n' })
    for (const path of [B, 'Issues/Issue - D.md']) {
      await issues.move(planIssueMove(issues.readTree(), path, A, 'inside')!)
      expect(parentOf(path)).toBe(A)
    }
    expect(vault.fields(B)).toMatchObject({ parent_issue: '[[Issue - A|上]]' })
    expect(vault.fields('Issues/Issue - D.md')).toMatchObject({ parent_issue: '[[Issue - A]]' })
  })
})

describe('an issue that was seen, whose file has another one by the time it is written to', () => {
  const TASK = 'Tasks/t.md'
  /** Read after the issue: what happens there is too late for a look at the notes. */
  const LAST = 'Issues/Issue - Last.md'
  const headings = { reason: '', plan: '', learning: '' }
  const textOf = (id: string | null, text: string) => `${id === null ? '' : `---\nnote_id: ${id}\n---\n`}${text}\n`

  type Opened = ReturnType<typeof open>
  /** Looks at the notes, and gives the press that follows. Each says in its own way that it was refused. */
  const PRESSES: Record<string, { at: [when: string, path: string][]; look: (opened: Opened) => () => Promise<unknown>; refused: unknown }> = {
    move: {
      at: [['while the other notes are read', LAST]],
      look: ({ issues }) => {
        const plan = planIssueMove(issues.readTree(), B, A, 'inside')!
        return () => issues.move(plan)
      },
      refused: 'IssueMoveError',
    },
    place: {
      at: [['while the other notes are read', LAST]],
      look: ({ issues }) => {
        const placements = issues.listPlacements()
        return () => issues.place(placements)
      },
      refused: { placed: [], left: [{ placement: { path: B }, reason: 'changed' }] },
    },
    create: {
      at: [['before the press', ''], ['at the first read', A]],
      look: ({ vault, issues }) => {
        const parent = issues.read(vault.file(A))
        return () => issues.create({ type: 'hypothesis', title: 'h', parent, headings })
      },
      refused: 'IssueMarkError',
    },
    'link a task': {
      at: [['before the press', ''], ['at the first read', A]],
      look: ({ vault, issues }) => {
        const issue = issues.read(vault.file(A))
        return () => issues.linkTask(vault.file(TASK), issue)
      },
      refused: 'IssueMarkError',
    },
  }
  const openWith = (id: string | null) =>
    open({ [A]: textOf(id, 'the one'), [B]: '---\nparent_issue: "[[Issue - A]]"\n---\n', [LAST]: '', [TASK]: 'メモ\n' })
  const press = (work: () => Promise<unknown>) => work().catch((error: Error) => error.name)
  const cases = Object.entries(PRESSES).flatMap(([name, { at }]) => at.map(([when, path]) => [name, when, path] as const))

  describe.each(cases)('%s, %s', (name, _when, path) => {
    const { look, refused } = PRESSES[name]
    const replace = ({ vault }: Opened, text: string) => {
      if (path === '') vault.write(A, text)
      else vault.beforeOnce('read', path, () => vault.write(A, text))
    }

    test.each([['another mark', 'z'], ['no mark', null]])('one with %s: refused, and nothing is written, not in that one either', async (_mark, id) => {
      const opened = openWith('a')
      const work = look(opened)
      const before = opened.vault.snapshot()
      const another = textOf(id, 'another one')
      replace(opened, another)
      const result = await press(work)
      expect(opened.vault.snapshot()).toEqual({ ...before, [A]: another })
      if (typeof refused === 'string') expect(result).toBe(refused)
      else expect(result).toMatchObject(refused as object)
    })

    test.each([['a mark', 'a'], ['no mark', null]])('the same one with %s, and other text: it goes there', async (_mark, id) => {
      const opened = openWith(id)
      const work = look(opened)
      replace(opened, textOf(id, '同期'))
      await work()
      const { vault, issues, parentOf } = opened
      const under = name === 'link a task' ? issues.readTaskIssue(vault.file(TASK))?.file?.path : parentOf(name === 'create' ? 'Issues/Hypothesis - h.md' : B)
      expect(under).toBe(A)
      expect(vault.text(A)).toBe(textOf(vault.fields(A)?.note_id as string, '同期'))
    })
  })

  test('with no mark, it is told by its file: a task is not linked to another note at its path, and that one gets no mark', async () => {
    const opened = openWith(null)
    const work = PRESSES['link a task'].look(opened)
    opened.vault.remove(A)
    opened.vault.add(A, 'another one\n')
    const before = opened.vault.snapshot()
    expect(await press(work)).toBe('IssueMarkError')
    expect(opened.vault.snapshot()).toEqual(before)
  })

  test('the next one of those placed together is left too, when the first gave the mark', async () => {
    const C = 'Issues/Issue - C.md'
    const { vault, issues } = open({ [A]: 'the one\n', [B]: '---\nparent_issue: "[[Issue - A]]"\n---\n', [C]: '---\nparent_issue: "[[Issue - A]]"\n---\n', [LAST]: '' })
    const placements = issues.listPlacements()
    // Once b is there, and the notes are read again for c.
    vault.beforeOnce('processFrontMatter', B, () => vault.beforeOnce('read', LAST, () => vault.write(A, 'another one\n')))
    const before = vault.text(C)
    expect(await issues.place(placements)).toMatchObject({ placed: [{ path: B }], left: [{ placement: { path: C }, reason: 'changed' }] })
    expect([vault.text(A), vault.text(C)]).toEqual(['another one\n', before])
  })
})

describe('the issue a task is for', () => {
  test('is written with its mark, follows a rename, says when it is gone, and can be taken out', async () => {
    const task = 'Tasks/t.md'
    const { vault, issues, make } = open({ [A]: '', [task]: '---\nestimate: 5\n---\nメモ\n' })
    const read = () => {
      const found = issues.readTaskIssue(vault.file(task))
      return found && { link: found.link, path: found.file?.path ?? null, problem: found.problem }
    }
    expect(read()).toBeNull()
    await issues.linkTask(vault.file(task), issues.read(vault.file(A)))
    expect(vault.fields(task)).toEqual({ estimate: 5, issue: '[[Issue - A]]', issue_id: vault.fields(A)?.note_id })
    await issues.rename(vault.file(A), 'C')
    expect(read()).toEqual({ link: 'Issue - C', path: 'Issues/Issue - C.md', problem: null })

    const linked = vault.text(task)
    await issues.trash([vault.file('Issues/Issue - C.md')], 'Tasks')
    await make('C')
    expect(vault.text(task)).toBe(linked)
    expect(read()).toEqual({ link: 'Issue - C', path: null, problem: { reason: 'missing' } })
    await issues.linkTask(vault.file(task), null)
    expect(vault.text(task)).toBe('---\nestimate: 5\n---\nメモ\n')
  })

  test('is not one that only has the name in a link written by hand', () => {
    const { vault, issues } = open({ [A]: '---\nnote_id: a\n---\n', 'Tasks/t.md': '---\nissue: "[[Issue - A]]"\n---\n' })
    expect(issues.readTaskIssue(vault.file('Tasks/t.md'))).toEqual({ link: 'Issue - A', file: null, problem: { reason: 'unconfirmed' } })
  })
})

describe('a note that took one save takes the next', () => {
  test('with fields only, and no line break after them', async () => {
    const fields = '---\nissue_type: question\nkept: 4\n---'
    const { vault, write } = open({ [A]: fields })
    await write(A, 'background', '朝')
    await write(A, 'answer', '夜')
    await write(A, 'background', '昼')
    expect(vault.text(A)).toBe(`${fields}\n\n## 背景\n\n昼\n\n## 答え\n\n夜\n`)
  })

  test('with the heading of a section it does not have in code', async () => {
    const { vault, issues, write } = open({ [A]: '## 背景\n\nもと\n' })
    const code = '```\n## 答え\n```'
    await write(A, 'background', code)
    expect(await issues.readSections(vault.file(A))).toEqual({ background: code, answer: '' })
    await write(A, 'answer', '夜')
    await write(A, 'background', '朝')
    expect(vault.text(A)).toBe('## 背景\n\n朝\n\n## 答え\n\n夜\n')
  })

  test('with the name of a section twice: only the first starts one, and the second is a part of the text before it', async () => {
    const { vault, issues, write } = open({ [A]: '## 背景\n\n一\n\n## 答え\n\n二\n\n## 背景\n\n三\n' })
    expect(await issues.readSections(vault.file(A))).toEqual({ background: '一', answer: '二\n\n## 背景\n\n三' })
    await write(A, 'background', '朝')
    expect(vault.text(A)).toBe('## 背景\n\n朝\n\n## 答え\n\n二\n\n## 背景\n\n三\n')
    await write(A, 'answer', '夜')
    expect(vault.text(A)).toBe('## 背景\n\n朝\n\n## 答え\n\n夜\n')
  })

  test('whatever two lines are in the note and in what is typed: only broken fields refuse a save, and they do so at once', () => {
    const lines = ['文', '## 答え', '## 背景', '# 答え', '\\## 答え', '### 答え', '## メモ', '答え', '---', '```', '- ```', '<!--', '-->', '']
    const fields = ['', '---\na: 1\n---', '---\na: 1\n---\n', '---\r\na: 1\r\n---\r\n', '---\na: 1\n', '---\na: [\n---\n', '---']
    const pairs = lines.flatMap((first) => lines.map((second) => `${first}\n${second}`))
    const bodies = ['', ...pairs.flatMap((pair) => [pair, `## 背景\n\n${pair}`])]
    const keys = ['background', 'answer'] as const
    const save = (content: string, key: (typeof keys)[number], value: string) => writeSection(content, 'question', key, value, HEADINGS[key])
    const count = { saved: 0, refused: 0 }
    for (const head of fields) {
      for (const [index, body] of bodies.entries()) {
        const content = `${head}${body && head.endsWith('---') ? '\n' : ''}${body}`
        const isFine = fieldsProblem(content) === null
        const before = readSections(content, 'question')
        for (let at = index % 16; at < pairs.length; at += 16) {
          for (const key of keys) {
            const where = JSON.stringify({ content, key, value: pairs[at] })
            if (!isFine) {
              if (at < 16) expect(() => save(content, key, pairs[at])).toThrow('The fields of the note are')
              count.refused += 1
              continue
            }
            const saved = save(content, key, pairs[at])
            const wanted = { ...before, [key]: asReadBack(pairs[at]) }
            const after = readSections(saved, 'question')
            // Not one expect() for each: they are what takes the time here.
            if (after.background !== wanted.background || after.answer !== wanted.answer) throw new Error(`reads ${JSON.stringify(after)}: ${where}`)
            if (!saved.startsWith(head)) throw new Error(`other fields: ${where}`)
            if (fieldsProblem(saved) !== null) throw new Error(`takes no second save: ${where}`)
            if (readSections(save(saved, 'answer', '夜'), 'question').background !== wanted.background) throw new Error(`the next save: ${where}`)
            count.saved += 1
          }
        }
      }
    }
    // Both happen, and often.
    expect(count.saved).toBeGreaterThan(30_000)
    expect(count.refused).toBeGreaterThan(20_000)
  })
})
