/**
 * The two rules issue notes stand on (LEV-756). A note is under another one
 * only when both the name in its link and the mark beside it say so. And a
 * section starts at a line that is nothing but its name, whatever is around it.
 */
import { IssueRepository } from '@/features/issue/IssueRepository'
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
})
