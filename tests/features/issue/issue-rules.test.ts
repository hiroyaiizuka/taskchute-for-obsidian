/**
 * The two rules issue notes stand on (LEV-756). A note is under another one
 * only when both the name in its link and the mark beside it say so. And a
 * section starts at a line that is nothing but its name, whatever is around it.
 */
import { asReadBack, fieldsProblem, readSections, writeSection } from '@/features/issue/IssueNoteSections'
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
