import { ChangedElsewhereError } from '@/utils/changedElsewhere'
import {
  IssueFieldError,
  IssueNameTakenError,
  IssueParentError,
  IssueRepository,
  type CreateIssueInput,
} from '@/features/issue/IssueRepository'
import { IssueTitleError } from '@/features/issue/IssueFileName'
import { IssueVault } from './issueVault'

jest.mock('obsidian', () => ({
  ...jest.requireActual<Record<string, unknown>>('obsidian'),
  stringifyYaml: (value: unknown) => jest.requireActual<{ stringify: (value: unknown) => string }>('yaml').stringify(value),
}))

const ISSUE = 'Issues/Issue - 続かないのはなぜ.md'
const HYPOTHESIS = 'Issues/Hypothesis - 朝なら続く.md'

function open(notes: Record<string, string> = {}) {
  const vault = new IssueVault(notes)
  return { vault, issues: new IssueRepository(vault.app, 'Issues') }
}

const newIssue = (title: string, more: Partial<CreateIssueInput> = {}) =>
  ({ type: 'question', title, parent: null, headings: { background: '背景', answer: '答え' }, ...more }) as CreateIssueInput
const newHypothesis = (title: string, more: Partial<CreateIssueInput>) =>
  ({ type: 'hypothesis', title, headings: { reason: 'Why', plan: 'What', learning: 'Learnings' }, ...more }) as CreateIssueInput

const MARK = expect.stringMatching(/^[0-9a-f-]{36}$/) as unknown

/** Every kind of thing the plugin has no field of its own for, and must not lose. */
const HAND_WRITTEN = `---
issue_type: hypothesis
status: paused by hand
parent_issue: "[[Issue - 続かないのはなぜ]]"
aim: 30
measure: 続いた日数
unit: 日
better: up
result_on: 2026-12-20
kept: 4
shown: 9
reaction: よかった
kill_if: 3日で0件
focus: true
tags:
  - a
---
前書き

## なぜそう思うか

朝は静か

### 補足

表もある

## 知らない見出し

| a | b |

## 学び

`

describe('IssueRepository.list and read', () => {
  test('keeps every note, with each link as written and where it leads', () => {
    const { vault, issues } = open({
      [ISSUE]: '---\nnote_id: q\n---\n',
      [HYPOTHESIS]: '---\nissue_type: hypothesis\nnote_id: h\nparent_issue: "[[Issue - 続かないのはなぜ]]"\nparent_issue_id: q\n---\n',
      'Issues/Issue - broken.md': '---\nparent_issue: "[[どこにもない]]"\nparent_issue_id: x\nproject: "[[ない]]"\n---\n',
      'Issues/Issue - under a hypothesis.md': '---\nparent_issue: "[[Hypothesis - 朝なら続く]]"\nparent_issue_id: h\n---\n',
      'Issues/Issue - outside.md': '---\nparent_issue: "[[Memo]]"\nparent_issue_id: m\n---\n',
      'Issues/sub/手書き.md': '---\nnote_id: s\nparent_issue: Issues/sub/手書き.md\nparent_issue_id: s\n---\n',
      'Memo.md': '---\nnote_id: m\n---\n',
      'Issues/picture.png': '',
    })
    const parents = Object.fromEntries(
      issues.list().map(({ title, parent }) => [title, parent && [parent.link, parent.file?.path ?? null]]),
    )
    expect(parents).toEqual({
      続かないのはなぜ: null,
      朝なら続く: ['Issue - 続かないのはなぜ', ISSUE],
      broken: ['どこにもない', null],
      'under a hypothesis': ['Hypothesis - 朝なら続く', HYPOTHESIS],
      outside: ['Memo', null],
      手書き: ['Issues/sub/手書き.md', 'Issues/sub/手書き.md'],
    })
    expect(issues.read(vault.file('Issues/Issue - broken.md'))).toMatchObject({ project: { link: 'ない', file: null }, link: null })
    // Every one is in the tree too, with only the hypothesis under another note.
    const { roots, byPath } = issues.readTree()
    expect(byPath.size).toBe(6)
    expect(roots.flatMap(({ children }) => children.map(({ issue }) => issue.title))).toEqual(['朝なら続く'])
  })

  test.each([
    ['both are there', '[[A]]', '[[B]]', { kind: 'project', path: 'Projects/B.md' }],
    ['the project is gone', '[[A]]', '[[gone]]', { kind: 'goal', path: 'Goals/A.md' }],
    ['the project is an attachment', '[[A]]', '[[plan.pdf]]', { kind: 'goal', path: 'Goals/A.md' }],
    ['the project is an issue', '[[A]]', '[[Issue - other]]', { kind: 'goal', path: 'Goals/A.md' }],
    ['the project is no link', '[[A]]', '3', { kind: 'goal', path: 'Goals/A.md' }],
    ['neither is there', '[[gone]]', '[[gone too]]', null],
  ])('what a note is for when %s', (_name, goal, project, expected) => {
    const { vault, issues } = open({
      'Goals/A.md': '',
      'Projects/B.md': '',
      'Projects/plan.pdf': '',
      'Issues/Issue - other.md': '',
      [ISSUE]: `---\ngoal: "${goal}"\nproject: ${project === '3' ? 3 : `"${project}"`}\n---\n`,
    })
    const note = issues.read(vault.file(ISSUE))
    expect(note.link).toEqual(expected)
    // As written, so that a broken one can still be shown.
    expect(note.goal?.link).toBe(goal.slice(2, -2))
    expect(note.project?.link ?? null).toBe(project === '3' ? null : project.slice(2, -2))
  })

  test('saved places first, then by title', () => {
    const { issues } = open({
      'Issues/Issue - b.md': '',
      'Issues/Issue - a.md': '',
      'Issues/Issue - z.md': '---\norder: 1\n---\n',
    })
    expect(issues.list().map(({ title }) => title)).toEqual(['z', 'a', 'b'])
  })

  test('only the notes in its folder are issues', () => {
    const { vault, issues } = open({ [ISSUE]: '', 'Memo.md': '', 'Issues old/a.md': '', 'Issues/a.png': '' })
    const isIssue = (path: string) => issues.isIssue(vault.file(path))
    expect([ISSUE, 'Memo.md', 'Issues old/a.md', 'Issues/a.png'].map(isIssue)).toEqual([true, false, false, false])
  })
})

describe('IssueRepository.create', () => {
  test('makes the folder with the first note, and the whole note in one write', async () => {
    const { vault, issues } = open({ 'Goals/Goal - 講座.md': '' })
    expect(vault.has('Issues')).toBe(false)
    const file = await issues.create(newIssue('続かないのはなぜ？', { target: { kind: 'goal', file: vault.file('Goals/Goal - 講座.md') } }))
    expect(file.path).toBe('Issues/Issue - 続かないのはなぜ？.md')
    expect(vault.fields(file.path)).toMatchObject({ note_id: MARK })
    expect(vault.text(file.path).replace(/note_id: .*/, 'note_id: …')).toBe(
      '---\nissue_type: question\nstatus: open\nnote_id: …\ngoal: "[[Goal - 講座]]"\n---\n## 背景\n\n\n## 答え\n\n',
    )
  })

  test('a hypothesis starts as an idea under its issue, with the fields given', async () => {
    const { vault, issues } = open({ [ISSUE]: '本文\n' })
    const file = await issues.create(
      newHypothesis('朝なら続く', { parent: issues.read(vault.file(ISSUE)), fields: { aim: 30, due: '2026-12-31' } }),
    )
    expect(vault.fields(file.path)).toEqual({
      issue_type: 'hypothesis',
      status: 'idea',
      note_id: MARK,
      parent_issue: '[[Issue - 続かないのはなぜ]]',
      parent_issue_id: vault.fields(ISSUE)?.note_id,
      aim: 30,
      due: '2026-12-31',
    })
    // The issue had no mark, and got one; nothing else in it changed.
    expect(vault.fields(ISSUE)).toEqual({ note_id: MARK })
    expect(vault.text(ISSUE).endsWith('---\n本文\n')).toBe(true)
    expect(vault.text(file.path)).toContain('## Why\n\n\n## What\n\n\n## Learnings\n')
  })

  test('refuses a wrong parent before anything is written', async () => {
    const { vault, issues } = open({ [ISSUE]: '', [HYPOTHESIS]: '---\nissue_type: hypothesis\n---\n', 'Memo.md': '' })
    // Made a moment ago: the cache does not know yet that it is a hypothesis.
    vault.indexing = false
    const fresh = vault.add('Issues/Hypothesis - fresh.md', '---\nissue_type: hypothesis\n---\n')
    const before = vault.snapshot()
    for (const input of [
      newHypothesis('a', { parent: null }),
      newHypothesis('a', { parent: issues.read(vault.file(HYPOTHESIS)) }),
      newHypothesis('a', { parent: issues.read(vault.file('Memo.md')) }),
      newIssue('a', { parent: issues.read(vault.file(HYPOTHESIS)) }),
      newIssue('a', { parent: issues.read(fresh) }),
    ]) {
      await expect(issues.create(input)).rejects.toBeInstanceOf(IssueParentError)
    }
    expect(vault.snapshot()).toEqual(before)
  })

  test('refuses a title that does not fit, with not even the folder made', async () => {
    const { vault, issues } = open()
    await expect(issues.create(newIssue('あ'.repeat(76)))).rejects.toBeInstanceOf(IssueTitleError)
    await expect(issues.create(newIssue(' '))).rejects.toBeInstanceOf(IssueTitleError)
    await expect(issues.create(newIssue('a', { fields: { status: 'won' } }))).rejects.toBeInstanceOf(IssueFieldError)
    expect(vault.has('Issues')).toBe(false)
  })

  test('a name in use gets a number, also when only case or composed letters differ', async () => {
    const { vault, issues } = open({ 'Issues/Issue - A が.md': 'mine', 'Issues/issue - a か\u3099 2.md': 'mine too' })
    // Also where the disk would take them as different names: the vault may be synced to one that does not.
    vault.foldsNames = false
    const file = await issues.create(newIssue('a が'))
    expect(file.path).toBe('Issues/Issue - a が 3.md')
    expect(vault.text('Issues/Issue - A が.md')).toBe('mine')
    expect(vault.text('Issues/issue - a か\u3099 2.md')).toBe('mine too')
  })

  test('a note Obsidian has not seen yet is not written over', async () => {
    const { vault, issues } = open({ [ISSUE]: '' })
    vault.addUnseen('Issues/Issue - synced.md', 'from another device')
    const file = await issues.create(newIssue('synced'))
    expect(file.path).toBe('Issues/Issue - synced 2.md')
    expect(vault.text('Issues/Issue - synced.md')).toBe('from another device')
  })

  test('the same title twice at once makes two notes', async () => {
    const { vault, issues } = open()
    const files = await Promise.all([issues.create(newIssue('a')), new IssueRepository(vault.app, 'Issues').create(newIssue('a'))])
    expect(files.map(({ path }) => path).sort()).toEqual(['Issues/Issue - a 2.md', 'Issues/Issue - a.md'])
  })
})

describe('IssueRepository.rename', () => {
  test('keeps the prefix a note has, and adds none', async () => {
    const { vault, issues } = open({ [ISSUE]: '', 'Issues/sub/手書き.md': '' })
    const [made, byHand] = [vault.file(ISSUE), vault.file('Issues/sub/手書き.md')]
    await issues.rename(made, 'やめるのはいつ?')
    await issues.rename(byHand, '別名')
    expect(made.path).toBe('Issues/Issue - やめるのはいつ？.md')
    expect(byHand.path).toBe('Issues/sub/別名.md')
  })

  test('refuses a name another note has, and lets a note change its own case', async () => {
    const { vault, issues } = open({ 'Issues/Issue - abc.md': 'abc', 'Issues/Issue - Other.md': 'other' })
    vault.foldsNames = false
    vault.addUnseen('Issues/Issue - unseen.md', 'unseen')
    const file = vault.file('Issues/Issue - abc.md')
    await expect(issues.rename(file, 'other')).rejects.toBeInstanceOf(IssueNameTakenError)
    await expect(issues.rename(file, 'unseen')).rejects.toBeInstanceOf(IssueNameTakenError)
    await issues.rename(file, 'ABC')
    expect(vault.snapshot()).toEqual({
      'Issues/Issue - ABC.md': 'abc',
      'Issues/Issue - Other.md': 'other',
      'Issues/Issue - unseen.md': 'unseen',
    })
  })

  test.each([
    ['is too long with the number it was given', `Issues/Issue - ${'あ'.repeat(75)} 2.md`],
    ['is too long, made by hand', `Issues/${'あ'.repeat(80)}.md`],
    ['has what a new title would not keep', 'Issues/Issue - a  b #1.md'],
  ])('a title saved as it is leaves a name that %s', async (_name, path) => {
    const { vault, issues } = open({ [path]: '本文\n' })
    const file = vault.file(path)
    const { title } = issues.read(file)
    await issues.rename(file, title)
    await issues.rename(file, ` ${title}\n`)
    expect(file.path).toBe(path)
    expect(vault.snapshot()).toEqual({ [path]: '本文\n' })
  })

  test('a long title that was changed has to fit', async () => {
    const path = `Issues/${'あ'.repeat(80)}.md`
    const { vault, issues } = open({ [path]: '' })
    await expect(issues.rename(vault.file(path), 'い'.repeat(76))).rejects.toBeInstanceOf(IssueTitleError)
    await issues.rename(vault.file(path), 'い'.repeat(75))
    expect(vault.snapshot()).toEqual({ [`Issues/${'い'.repeat(75)}.md`]: '' })
  })
})

describe('IssueRepository.update', () => {
  test('writes only the fields given; null removes one; the rest of the note stays', async () => {
    const { vault, issues } = open({ [HYPOTHESIS]: HAND_WRITTEN })
    await issues.update(vault.file(HYPOTHESIS), { result: 12, aim: null, due: '2026-12-31' })
    expect(vault.text(HYPOTHESIS)).toBe(
      HAND_WRITTEN.replace('aim: 30\n', '').replace('  - a\n', '  - a\nresult: 12\ndue: 2026-12-31\n'),
    )
  })

  test('refuses what the type does not have, or would not read back, with nothing written', async () => {
    const { vault, issues } = open({ [ISSUE]: '---\nresult: 5\n---\n', [HYPOTHESIS]: HAND_WRITTEN })
    const before = vault.snapshot()
    const issue = vault.file(ISSUE)
    const hypothesis = vault.file(HYPOTHESIS)
    for (const [file, changes, field] of [
      [issue, { aim: 1, status: 'won' }, 'status'],
      [issue, { aim: 1, result: 3 }, 'result'],
      [issue, { result: null }, 'result'],
      [hypothesis, { status: 'answered' }, 'status'],
      [hypothesis, { due: '2026-02-31' }, 'due'],
      [hypothesis, { aim: Number.NaN }, 'aim'],
    ] as const) {
      await expect(issues.update(file, changes)).rejects.toMatchObject({ name: 'IssueFieldError', field })
    }
    expect(vault.snapshot()).toEqual(before)
  })

  test('an unknown status stays when the screen saves it as it showed it', async () => {
    const { vault, issues } = open({ [HYPOTHESIS]: HAND_WRITTEN })
    const shown = issues.read(vault.file(HYPOTHESIS))
    expect(shown.status).toBe('idea')
    await issues.update(shown.file, { status: 'idea', aim: 50 }, shown)
    expect(vault.fields(HYPOTHESIS)).toMatchObject({ status: 'paused by hand', aim: 50 })
    await issues.update(shown.file, { status: 'testing' }, issues.read(shown.file))
    expect(vault.fields(HYPOTHESIS)).toMatchObject({ status: 'testing' })
  })

  test('what changed elsewhere stays, unless it was edited here too', async () => {
    const { vault, issues } = open({ [HYPOTHESIS]: HAND_WRITTEN })
    const shown = issues.read(vault.file(HYPOTHESIS))
    vault.write(HYPOTHESIS, HAND_WRITTEN.replace('aim: 30', 'aim: 40'))
    await issues.update(shown.file, { aim: 30, result: 1 }, shown)
    expect(vault.fields(HYPOTHESIS)).toMatchObject({ aim: 40, result: 1 })

    const before = vault.snapshot()
    await expect(issues.update(shown.file, { aim: 50, due: '2026-12-31' }, shown)).rejects.toBeInstanceOf(ChangedElsewhereError)
    expect(vault.snapshot()).toEqual(before)
  })

  test('a note that became the other type meanwhile is not written to', async () => {
    const { vault, issues } = open({ [ISSUE]: '---\nstatus: open\n---\n' })
    const shown = issues.read(vault.file(ISSUE))
    vault.write(ISSUE, '---\nissue_type: hypothesis\n---\n')
    await expect(issues.update(shown.file, { aim: 1 }, shown)).rejects.toBeInstanceOf(ChangedElsewhereError)
  })
})

describe('IssueRepository.link', () => {
  const PLACES = { 'Goals/A.md': '', 'Projects/B.md': '', 'Goals/C.md': '' }
  /** The project B is for the goal A. */
  const goalOf = (project: string) => (project === 'Projects/B.md' ? 'Goals/A.md' : null)

  test('one of the two at a time', async () => {
    const { vault, issues } = open({ ...PLACES, [ISSUE]: '---\ngoal: "[[A]]"\nstatus: open\n---\n' })
    const file = vault.file(ISSUE)
    await issues.link(file, { kind: 'project', file: vault.file('Projects/B.md') }, goalOf)
    expect(vault.fields(ISSUE)).toEqual({ status: 'open', project: '[[B]]' })
    await issues.link(file, { kind: 'goal', file: vault.file('Goals/C.md') }, goalOf)
    expect(vault.fields(ISSUE)).toEqual({ status: 'open', goal: '[[C]]' })
    vault.write(ISSUE, '---\ngoal: "[[A]]"\nproject: "[[B]]"\nstatus: open\n---\n')
    await issues.link(file, null, goalOf)
    expect(vault.fields(ISSUE)).toEqual({ status: 'open' })
  })

  test('a link that changed elsewhere stays, unless it was edited here too', async () => {
    const { vault, issues } = open({ ...PLACES, [ISSUE]: '---\ngoal: "[[A]]"\n---\n' })
    const shown = issues.read(vault.file(ISSUE))
    vault.write(ISSUE, '---\nproject: "[[B]]"\n---\n')
    await issues.link(shown.file, { kind: 'goal', file: vault.file('Goals/A.md') }, goalOf, shown)
    expect(vault.fields(ISSUE)).toEqual({ project: '[[B]]' })
    await expect(
      issues.link(shown.file, { kind: 'goal', file: vault.file('Goals/C.md') }, goalOf, shown),
    ).rejects.toBeInstanceOf(ChangedElsewhereError)
    expect(vault.fields(ISSUE)).toEqual({ project: '[[B]]' })
  })
})

describe('IssueRepository.link with the goal of the project', () => {
  const NOTES = { 'Goals/A.md': '', 'Projects/B.md': '', [ISSUE]: '---\nproject: "[[B|仕事]]"\n---\n' }
  const goalOf = () => 'Goals/A.md'

  test('is no change, with and without what the screen showed', async () => {
    const { vault, issues } = open(NOTES)
    const file = vault.file(ISSUE)
    const goal = { kind: 'goal' as const, file: vault.file('Goals/A.md') }
    await issues.link(file, goal, goalOf)
    await issues.link(file, goal, goalOf, issues.read(file))
    expect(vault.snapshot()).toEqual(NOTES)
  })

  test('none takes a broken link out too', async () => {
    const { vault, issues } = open({ [ISSUE]: '---\nstatus: open\nproject: "[[gone]]"\n---\n' })
    const file = vault.file(ISSUE)
    await issues.link(file, null, goalOf, issues.read(file))
    expect(vault.fields(ISSUE)).toEqual({ status: 'open' })
  })
})

describe('IssueRepository sections', () => {
  test('writes one section and nothing else in the note', async () => {
    const { vault, issues } = open({ [HYPOTHESIS]: HAND_WRITTEN })
    const file = vault.file(HYPOTHESIS)
    expect(await issues.readSections(file)).toEqual({
      reason: '朝は静か\n\n### 補足\n\n表もある\n\n## 知らない見出し\n\n| a | b |',
      plan: '',
      learning: '',
    })
    await issues.writeSection(file, 'learning', '夜はだめ', '学び')
    await issues.writeSection(file, 'plan', '1週間試す', '何を試すか')
    expect(vault.text(HYPOTHESIS)).toBe(
      `${HAND_WRITTEN.slice(0, HAND_WRITTEN.indexOf('## 学び'))}## 学び\n\n夜はだめ\n\n## 何を試すか\n\n1週間試す\n`,
    )
  })

  test('reads English headings, and refuses a section of the other type', async () => {
    const { vault, issues } = open({ [ISSUE]: '## Background\n\nfew stay\n\n## ANSWER\n\nmornings\n' })
    const file = vault.file(ISSUE)
    expect(await issues.readSections(file)).toEqual({ background: 'few stay', answer: 'mornings' })
    await expect(issues.writeSection(file, 'plan', 'x', 'Plan')).rejects.toBeInstanceOf(IssueFieldError)
  })

  test('a section that changed elsewhere stays, unless it was edited here too', async () => {
    const { vault, issues } = open({ [ISSUE]: '## 背景\n\nもと\n' })
    const file = vault.file(ISSUE)
    vault.write(ISSUE, '## 背景\n\nよそで変えた\n')
    await issues.writeSection(file, 'background', 'もと', '背景', 'もと')
    await expect(issues.writeSection(file, 'background', 'ここで変えた', '背景', 'もと')).rejects.toBeInstanceOf(ChangedElsewhereError)
    expect(vault.text(ISSUE)).toBe('## 背景\n\nよそで変えた\n')
  })
})
