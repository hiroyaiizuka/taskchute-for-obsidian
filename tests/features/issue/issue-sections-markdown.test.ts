import { IssueRepository } from '@/features/issue/IssueRepository'
import { IssueVault } from './issueVault'

const ISSUE = 'Issues/Issue - a.md'
const FIELDS = '---\nstatus: open # why\nkept: 4\n---\n'
const REFUSED = { name: 'UnsettledSectionError' }

function open(body: string) {
  const vault = new IssueVault({ [ISSUE]: FIELDS + body })
  const issues = new IssueRepository(vault.app, 'Issues')
  const file = vault.file(ISSUE)
  return {
    body: () => {
      expect(vault.text(ISSUE).startsWith(FIELDS)).toBe(true)
      return vault.text(ISSUE).slice(FIELDS.length)
    },
    read: () => issues.readSections(file),
    write: (key: 'background' | 'answer', value: string) => issues.writeSection(file, key, value, key === 'answer' ? '答え' : '背景'),
  }
}

const bodyWith = (background: string, answer = '大事') => `## 背景\n\n${background}\n\n## 答え\n\n${answer}\n`

/** Each is code, or looks like it, and ends before the next section. */
const FORMS: [string, string][] = [
  ['L1 a list item that starts with a fence', '- ```\n  npm run dev\n  ```'],
  ['L2 with a language', '- ```sh\n  npm run dev\n  ```'],
  ['L3 *', '* ```\n  x\n  ```'],
  ['L4 + and tildes', '+ ~~~\n  x\n  ~~~'],
  ['L5 indented with tabs', '- ```\n\tx\n\t```'],
  ['L6 a tab after the mark', '-\t```\n\tx\n\t```'],
  ['L7 three spaces after the mark', '-   ```\n    x\n    ```'],
  ['L8 two items', '- ```\n  a\n  ```\n- ```\n  b\n  ```'],
  ['L9 three items', '- ```\n  a\n  ```\n- ```\n  b\n  ```\n- ```\n  c\n  ```'],
  ['L10 a check box', '- [ ] ```\n  x\n  ```'],
  ['L11 left open in the item', '- ```\n  x'],
  ['L12 a block after the list', '- ```\n  a\n  ```\n\n```\nb\n```'],
  ['L14 a space before the mark', ' - ```\n   x\n   ```'],
  ['N1 1.', '1. ```\n   x\n   ```'],
  ['N2 1)', '1) ```\n   x\n   ```'],
  ['N3 10.', '10. ```\n    x\n    ```'],
  ['N4 1. ended with a tab', '1. ```\n\tx\n\t```'],
  ['I1 in the second level', '- a\n  - ```\n    x\n    ```'],
  ['I2 in the second level, tabs', '- a\n\t- ```\n\t  x\n\t  ```'],
  ['I3 two marks in one line', '- - ```\n    x\n    ```'],
  ['I4 a list under a number', '1. a\n   - ```\n     x\n     ```'],
  ['I5 under the second level', '- a\n  - b\n    ```\n    x\n    ```'],
  ['X1 in the line after the item', '- a\n  ```\n  x\n  ```'],
  ['X2 after 1.', '1. a\n   ```\n   x\n   ```'],
  ['X3 after 10.', '10. a\n    ```\n    x\n    ```'],
  ['X4 after the item, tabs', '- a\n\t```\n\tx\n\t```'],
  ['X5 after a blank line', '- a\n\n  ```\n  x\n  ```'],
  ['X6 starts with spaces, ends with a tab', '- a\n  ```\n  x\n\t```'],
  ['X7 starts with a tab, ends with spaces', '- a\n\t```\n\tx\n  ```'],
  ['X8 ends further in', '- a\n  ```\n  x\n    ```'],
  ['X9 starts further in', '- a\n    ```\n    x\n  ```'],
  ['X10 left open under the item', '- a\n  ```\n  x'],
  ['X11 not indented', '- a\n```\nx\n```'],
  ['Q1 in a quote', '> ```\n> x\n> ```'],
  ['Q2 a heading in it', '> ```\n> ## x\n> ```'],
  ['Q3 in a callout', '> [!note] 題\n> ```js\n> x\n> ```'],
  ['Q4 a list in a quote', '> - ```\n>   x\n>   ```'],
  ['Q5 a quote in a list', '- > ```\n  > x\n  > ```'],
  ['Q6 left open in the quote', '> ```\n> x'],
  ['T1 code by its indent', '前\n\n\t```\n\tx\n\t```'],
  ['T2 one fence in such code', '前\n\n    ```'],
  ['T3 a block three spaces in', '   ```\n   x\n   ```'],
  ['O1 code in one line', '```npm run dev```'],
  ['O2 two in one line', '```a``` ```b```'],
  ['O3 in a list', '- ```npm run dev```'],
  ['O4 under an item', '- a\n  ```npm run dev```'],
  ['O5 a fence with a word inside', '```md\n```js\nx\n```'],
  ['O6 a plain block', '```js\n## x\n```'],
  ['O7 tildes', '~~~\n## x\n~~~'],
  ['O8 a shorter fence inside', '````\n```\n## x\n```\n````'],
  ['O9 in a footnote', '[^1]: 注\n    ```\n    x\n    ```'],
  ['O10 one fence in <pre>', '<pre>\n```\n</pre>'],
  ['O11 one fence in a comment', '<!--\n```\n-->'],
  ['O12 a block in <details>', '<details>\n\n```\nx\n```\n\n</details>'],
  ['O13 a list mark in a block', '```\n- ```\n```'],
]

/** The heading of the answer, written in another way. */
const HEADS: [string, string][] = [
  ['H1 as the plugin does', '## 答え'],
  ['H2 a space before it', ' ## 答え'],
  ['H3 three spaces before it', '   ## 答え'],
  ['H4 underlined with -', '答え\n---'],
  ['H5 underlined with =', '答え\n==='],
  ['H6 closed', '## 答え ##'],
  ['H7 a tab after the marks', '##\t答え'],
  ['H9 of a higher level', '# 答え'],
]

describe.each(FORMS)('%s', (_name, block) => {
  test('saving the background keeps the answer', async () => {
    const note = open(bodyWith(block))
    expect(await note.read()).toEqual({ background: block, answer: '大事' })
    await note.write('background', '朝')
    expect(note.body()).toBe(bodyWith('朝'))
  })

  test('saving the answer makes no second heading', async () => {
    const note = open(bodyWith(block))
    await note.write('answer', '新しい')
    expect(note.body()).toBe(bodyWith(block, '新しい'))
  })

  test('typed, it is written with no line more', async () => {
    const note = open(bodyWith('もと'))
    await note.write('background', block)
    expect(note.body()).toBe(bodyWith(block))
    expect(await note.read()).toEqual({ background: block, answer: '大事' })
  })
})

describe.each(HEADS)('%s', (_name, heading) => {
  const bodyOf = (background: string, answer: string) => `## 背景\n\n${background}\n\n${heading}\n\n${answer}\n`

  test('each section is saved on its own', async () => {
    const note = open(bodyOf('夜', '大事'))
    expect(await note.read()).toEqual({ background: '夜', answer: '大事' })
    await note.write('background', '朝')
    expect(note.body()).toBe(bodyOf('朝', '大事'))
    await note.write('answer', '新しい')
    expect(note.body()).toBe(bodyOf('朝', '新しい'))
  })
})

test('H11 with no blank lines, each section is saved on its own', async () => {
  const note = open('## 背景\n夜\n## 答え\n大事\n')
  await note.write('background', '朝')
  expect(note.body()).toBe('## 背景\n\n朝\n\n## 答え\n大事\n')
})

test.each([
  ['H8', '## **答え**'],
  ['H12', '## 答え ^id'],
])('%s a heading with more than the name still ends the background', async (_name, heading) => {
  const note = open(`## 背景\n\n夜\n\n${heading}\n\n大事\n`)
  await note.write('background', '朝')
  expect(note.body()).toBe(`## 背景\n\n朝\n\n${heading}\n\n大事\n`)
})

describe('typed in a section', () => {
  test.each([
    ['a heading with spaces before it', '前\n\n   ## 外\n\n後', '前\n\n   \\## 外\n\n後'],
    ['one that has a backslash after the spaces already', ' \\## 字下げ', ' \\\\## 字下げ'],
    ['an underlined name of a section', '前\n\n答え\n---\n\n後', '前\n\n答え\n\\---\n\n後'],
    ['one that has a backslash already', '答え\n\\===', '答え\n\\\\==='],
    ['another underlined line', '前\n---\n後', '前\n---\n後'],
    ['a rule', '答え\n\n---\n\n後', '答え\n\n---\n\n後'],
    ['headings in a list and a quote', '- ## 答え\n\n> ## 答え', '- ## 答え\n\n> ## 答え'],
  ])('%s reads back as it was typed', async (_name, typed, written) => {
    const note = open(bodyWith('もと'))
    await note.write('background', typed)
    expect(note.body()).toBe(bodyWith(written))
    expect(await note.read()).toEqual({ background: typed, answer: '大事' })
  })
})

describe('where a section ends is not certain', () => {
  test.each([
    ['a fence left open', '## 背景\n\n```\nx\n\n## 答え\n\n大事\n'],
    ['L13 a list item whose fence ends outside of it', '## 背景\n\n- ```\nx\n```\n\n## 答え\n\n大事\n'],
    ['tildes left open', '## 背景\n\n~~~js\n## 答え\n\n大事\n'],
    ['a comment left open', '## 背景\n\n<!-- メモ\n\n## 答え\n\n大事\n'],
    ['<pre> left open', '## 背景\n\n<pre>\n\n## 答え\n\n大事\n'],
    ['an underlined heading after an open fence', '## 背景\n\n```\nx\n\n答え\n---\n\n大事\n'],
    ['an open fence in a list with the heading in it', '## 背景\n\n- ```\n  x\n\n  ## 答え\n\n  大事\n'],
    ['Windows line ends', '## 背景\n\n```\nx\n\n## 答え\n\n大事\n'.replace(/\n/g, '\r\n')],
  ])('%s: nothing is written', async (_name, body) => {
    for (const key of ['background', 'answer'] as const) {
      const note = open(body)
      await expect(note.write(key, '朝')).rejects.toMatchObject(REFUSED)
      expect(note.body()).toBe(body)
    }
  })

  test.each([
    ['a heading in a list item', '## 背景\n\n- a\n\n  ## 答え\n\n  大事\n'],
    ['a heading in HTML', '## 背景\n\n<div>\n## 答え\n大事\n</div>\n'],
    ['a fence left open that code in the answer closes', '## 背景\n\n```\nx\n\n## 答え\n\n大事\n\n```\ny\n```\n'],
    ['a fence left open that one in the answer closes', '## 背景\n\n```\nx\n\n## 答え\n\n大事\n\n```\n'],
    ['a comment left open that one in the answer closes', '## 背景\n\n<!-- メモ\n\n## 答え\n\n大事\n\n<!-- y -->\n'],
  ])('%s, and no other answer: neither is written', async (_name, body) => {
    for (const key of ['background', 'answer'] as const) {
      const note = open(body)
      await expect(note.write(key, '朝')).rejects.toMatchObject(REFUSED)
      expect(note.body()).toBe(body)
    }
  })

  test.each([
    ['a comment left open', '前\n\n<!-- メモ'],
    ['<pre> left open', '<pre>\nx'],
  ])('typed, %s would take in the answer: nothing is written', async (_name, typed) => {
    const note = open(bodyWith('もと'))
    await expect(note.write('background', typed)).rejects.toMatchObject(REFUSED)
    expect(note.body()).toBe(bodyWith('もと'))
  })

  test('an open fence with no such heading in it does not stop a save', async () => {
    const note = open('## 背景\n\n夜\n\n## 答え\n\n```\nx\n')
    await note.write('background', '朝')
    expect(note.body()).toBe('## 背景\n\n朝\n\n## 答え\n\n```\nx\n')
  })
})

/** Repeatable: the same numbers in every run. */
function random(seed: number): (below: number) => number {
  let state = seed
  return (below) => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff
    return (state >> 8) % below
  }
}

/**
 * What must stay is known from how each note is put together, not from a
 * parser: the same one would be wrong in the same places.
 */
test('random notes: a save changes its section only, or nothing at all', async () => {
  const SEED = 7560
  const ROUNDS = 6000
  const next = random(SEED)
  const pick = <Item>(items: readonly Item[]): Item => items[next(items.length)]
  const marks = ['- ', '* ', '1. ', '10. ', '-\t', '-   ', ' - ', '- - ', '> ', '> - ', '- > ', '- [ ] ', '- a\n  ', '- a\n\t', '1. a\n   ', '- a\n  - ', '', '   ']
  const fences = ['```', '```sh', '~~~', '````', '~~~~js']
  const more = (mark: string) => {
    const last = mark.slice(mark.lastIndexOf('\n') + 1)
    return last.replace(/\[ \]/, '').replace(/[-*]|\d+\./g, (each) => ' '.repeat(each.length))
  }
  /** Ends by itself, or with the next line that is not indented. */
  const closed: (() => string)[] = [
    () => pick(['文', '#tag', '二行\nの文', '文\n---', '***', '    字下げ', '```npm run dev```', '%% メモ %%', '| a | b |\n|---|---|\n| 1 | 2 |', '\\## x']),
    () => pick(['### 下の段', '#### 答え', '   ### 下', '下\n---']),
    () => {
      const [mark, fence] = [pick(marks), pick(fences)]
      const rest = more(mark)
      const inside = pick(['x', '## 中', '```js', '- y', '<!--', 'z'])
      const safe = inside === '```js' && fence.startsWith('~') ? 'x' : inside
      return `${mark}${fence}\n${rest}${safe}\n${rest}${fence.replace(/[a-z]+$/, '')}`
    },
    () => `${pick(['- ', '1. ', '> ', '- > '])}${pick(['a', '## 中', '**太**', '答え'])}`,
    () => pick(['<!-- 一行 -->', '<!--\n```\n-->', '<pre>\n```\n</pre>', '<div>\nx\n</div>', '<details>\n\n```\nx\n```\n\n</details>', '<!--\n## 中\n-->']),
  ]
  /** Goes on until something ends it, into the sections below. */
  const unclosed = ['```', '~~~js\nx', '- ```\nx\n```', '<!-- メモ', '<pre>\nx', '<script>', '   ```\nx']
  const text = (blocks: number) => Array.from({ length: blocks }, () => pick(closed)()).join('\n\n')
  const values = () => (next(8) === 0 ? pick(unclosed) : next(6) === 0 ? pick(['## 上の段', '答え\n---', '   # 上', '\\## x', '背景\n===']) : text(1 + next(2)))
  const count = { saved: 0, refused: 0, plain: 0, plainRefused: 0 }

  for (let round = 0; round < ROUNDS; round += 1) {
    const isOpen = next(5) === 0
    const heading = next(4) === 0 ? pick([' ## 答え', '   ## 答え', '答え\n---', '答え\n===', '# 答え', '##\t答え', '## 答え ##']) : '## 答え'
    const parts = {
      before: pick(['', '前書き\n\n', '- a\n\n# 上\n\n']) + pick(['## 背景\n', '## 背景\n', '  ## 背景\n', '背景\n---\n']),
      background: isOpen ? `${text(1)}\n\n${pick(unclosed)}` : text(1 + next(3)),
      own: next(3) === 0 ? '# 自分の見出し\n\n自分の文\n\n' : '',
      answer: `${heading}\n\n${isOpen ? '大事' : text(1 + next(2))}\n${next(3) === 0 ? '\n# 終わり\n\n残す文\n' : ''}`,
    }
    const eol = next(6) === 0 ? '\r\n' : '\n'
    const lines = (each: string) => each.replace(/\n/g, eol)
    const start = lines(parts.before)
    const end = lines(parts.own + parts.answer)
    const body = `${start}${eol}${lines(parts.background)}${eol}${eol}${end}`
    const value = values()
    const note = open(body)
    const shown = await note.read()
    const plain = !isOpen && heading === '## 答え' && !unclosed.includes(value)
    if (plain) count.plain += 1
    const refused = await note.write('background', value).then(() => false, (error: Error) => {
      expect(error).toMatchObject(REFUSED)
      return true
    }).catch((error: Error) => Promise.reject(new Error(`seed ${SEED}, round ${round}: ${error.message}\n${JSON.stringify({ body, value })}`)))
    try {
      if (refused) {
        count.refused += 1
        if (plain) count.plainRefused += 1
        expect(note.body()).toBe(body)
        continue
      }
      count.saved += 1
      const saved = note.body()
      expect(saved.startsWith(start + eol)).toBe(true)
      expect(saved.endsWith(eol + eol + end)).toBe(true)
      const read = await note.read()
      expect(read.answer).toBe(shown.answer)
      const asTyped = value.trimEnd()
      expect(read.background?.startsWith(asTyped)).toBe(true)
      expect(read.background?.slice(asTyped.length)).toMatch(unclosed.includes(value) ? /^\n(`{3,}|~{3,})$/ : /^$/)
      await note.write('background', read.background!)
      expect(note.body()).toBe(saved)
      await note.write('answer', '新しい')
      expect(note.body().startsWith(saved.slice(0, saved.length - end.length))).toBe(true)
      expect(await note.read()).toEqual({ background: read.background, answer: '新しい' })
      expect(note.body().includes('自分の文')).toBe(end.includes('自分の文'))
      expect(note.body().includes('残す文')).toBe(end.includes('残す文'))
    } catch (error) {
      throw new Error(`seed ${SEED}, round ${round}: ${(error as Error).message}\n${JSON.stringify({ body, value })}`)
    }
  }
  // Most notes are saved, and a refusal is for something left open, or for a heading that is written in another way.
  expect(count.plainRefused).toBe(0)
  expect(count.plain).toBeGreaterThan(ROUNDS / 3)
  expect(count.saved).toBeGreaterThan(ROUNDS / 2)
  expect(count.refused).toBeGreaterThan(ROUNDS / 20)
})
