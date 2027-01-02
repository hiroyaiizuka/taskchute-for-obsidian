import { IssueRepository } from '@/features/issue/IssueRepository'
import { IssueVault } from './issueVault'

const ISSUE = 'Issues/Issue - a.md'
const FIELDS = '---\nstatus: open # why\nkept: 4\n---\n'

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

test.each([
  ['H4 underlined with -', '答え\n---'],
  ['H5 underlined with =', '答え\n==='],
  ['H8 with more than the name', '## **答え**'],
  ['H12 with a block id', '## 答え ^id'],
])('%s, it is no name of a section: all of it shows in the background', async (_name, heading) => {
  const body = `## 背景\n\n夜\n\n${heading}\n\n大事\n`
  const note = open(body)
  expect(await note.read()).toEqual({ background: `夜\n\n${heading}\n\n大事`, answer: '' })
  await note.write('answer', '新しい')
  expect(note.body()).toBe(`${body}\n## 答え\n\n新しい\n`)
  await note.write('background', `朝\n\n${heading}\n\n大事`)
  expect(note.body()).toBe(`## 背景\n\n朝\n\n${heading}\n\n大事\n\n## 答え\n\n新しい\n`)
})

test('H11 with no blank lines, each section is saved on its own', async () => {
  const note = open('## 背景\n夜\n## 答え\n大事\n')
  await note.write('background', '朝')
  expect(note.body()).toBe('## 背景\n\n朝\n\n## 答え\n大事\n')
})

describe('typed in a section', () => {
  test.each([
    ['a name with spaces before it', '前\n\n   ## 答え\n\n後', '前\n\n   \\## 答え\n\n後'],
    ['one that has a backslash after the spaces already', ' \\## 答え', ' \\\\## 答え'],
    ['a name in code', '```\n## 答え\n```', '```\n\\## 答え\n```'],
    ['its own name, closed and of the higher level', '# 背景 #', '\\# 背景 #'],
    ['a heading that is no name', '前\n\n   ## 外\n\n後', '前\n\n   ## 外\n\n後'],
    ['one with a backslash', ' \\## 字下げ', ' \\## 字下げ'],
    ['an underlined name of a section', '前\n\n答え\n---\n\n後', '前\n\n答え\n---\n\n後'],
    ['one with a backslash under it', '答え\n\\===', '答え\n\\==='],
    ['a name of the third level', '### 答え', '### 答え'],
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

describe('where Markdown itself is not sure what is a heading', () => {
  const ANSWER = '## 答え\n\n大事'
  test.each([
    ['a fence left open', '```\nx', ANSWER],
    ['L13 a list item whose fence ends outside of it', '- ```\nx\n```', ANSWER],
    ['tildes left open', '~~~js', ANSWER],
    ['a comment left open', '<!-- メモ', ANSWER],
    ['<pre> left open', '<pre>', ANSWER],
    ['an open fence in a list with the heading in it', '- ```\n  x', '  ## 答え\n\n  大事'],
    ['a heading in a list item', '- a', '  ## 答え\n\n  大事'],
    ['a heading in HTML', '<div>', '## 答え\n大事\n</div>'],
    ['a fence left open that code in the answer closes', '```\nx', `${ANSWER}\n\n\`\`\`\ny\n\`\`\``],
    ['a fence left open that one in the answer closes', '```\nx', `${ANSWER}\n\n\`\`\``],
    ['a comment left open that one in the answer closes', '<!-- メモ', `${ANSWER}\n\n<!-- y -->`],
  ])('%s: the line with the name decides, and each section is saved on its own', async (_name, background, answer) => {
    // Windows line ends are kept, and change nothing else.
    for (const eol of ['\n', '\r\n']) {
      const lines = (text: string) => text.replace(/\n/g, eol)
      const shown = { background, answer: answer.replace(/^ *## 答え\n+/, '') }
      const note = open(lines(`## 背景\n\n${background}\n\n${answer}\n`))
      expect(await note.read()).toEqual(shown)
      await note.write('background', '朝')
      expect(note.body()).toBe(lines(`## 背景\n\n朝\n\n${answer}\n`))
      await note.write('background', background)
      expect(await note.read()).toEqual(shown)
      await note.write('answer', '新しい')
      expect(note.body()).toBe(lines(`## 背景\n\n${background}\n\n${answer.split('\n')[0]}\n\n新しい\n`))
      await note.write('background', '昼')
      expect(await note.read()).toEqual({ background: '昼', answer: '新しい' })
    }
  })

  test('an underlined heading after an open fence is a part of the background', async () => {
    const body = '## 背景\n\n```\nx\n\n答え\n---\n\n大事\n'
    const note = open(body)
    expect(await note.read()).toEqual({ background: '```\nx\n\n答え\n---\n\n大事', answer: '' })
    await note.write('answer', '新しい')
    expect(note.body()).toBe(`${body}\n## 答え\n\n新しい\n`)
  })

  test.each([
    ['a comment left open', '前\n\n<!-- メモ'],
    ['<pre> left open', '<pre>\nx'],
  ])('typed, %s takes nothing of the answer', async (_name, typed) => {
    const note = open(bodyWith('もと'))
    await note.write('background', typed)
    expect(note.body()).toBe(bodyWith(typed))
    expect(await note.read()).toEqual({ background: typed, answer: '大事' })
  })

  test('an open fence with no such heading in it does not stop a save', async () => {
    const note = open('## 背景\n\n夜\n\n## 答え\n\n```\nx\n')
    await note.write('background', '朝')
    expect(note.body()).toBe('## 背景\n\n朝\n\n## 答え\n\n```\nx\n')
  })
})

describe('the fields alone say whether a section can be saved', () => {
  function openText(text: string) {
    const vault = new IssueVault()
    const file = vault.addUnread(ISSUE, text)
    return { vault, file, issues: new IssueRepository(vault.app, 'Issues') }
  }

  test.each([
    ['nothing ends them', '---\nstatus: open\n\n## 背景\n\n夜\n', 'unclosed'],
    ['there is nothing but their first line', '---', 'unclosed'],
    ['they cannot be read', '---\nstatus: "open\n---\n## 背景\n\n夜\n', 'unreadable'],
    ['they are a list', '---\n- open\n---\n## 背景\n\n夜\n', 'unreadable'],
  ])('%s: it is said before anything is typed, and no section is saved', async (_name, text, reason) => {
    const { vault, file, issues } = openText(text)
    expect(await issues.readFieldsProblem(file)).toBe(reason)
    for (const key of ['background', 'answer'] as const) {
      await expect(issues.writeSection(file, key, '朝', '背景')).rejects.toMatchObject({ name: 'IssueFieldsBrokenError', reason })
    }
    expect(vault.text(ISSUE)).toBe(text)
  })

  test.each([
    ['no fields', '夜\n'],
    ['nothing at all', ''],
    ['empty fields', '---\n---\n'],
    ['a rule below its fields', '---\nstatus: open\n---\n\n---\n'],
  ])('a note with %s is fine, and stays fine', async (_name, text) => {
    const { file, issues } = openText(text)
    expect(await issues.readFieldsProblem(file)).toBeNull()
    await issues.writeSection(file, 'background', '---\n朝\n---', '背景')
    expect(await issues.readFieldsProblem(file)).toBeNull()
    expect(await issues.readSections(file)).toEqual({ background: '---\n朝\n---', answer: '' })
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
test('random notes: a save changes its section only, and is never refused', async () => {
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
  /** To Markdown, it goes on until something ends it, into the sections below. */
  const unclosed = ['```', '~~~js\nx', '- ```\nx\n```', '<!-- メモ', '<pre>\nx', '<script>', '   ```\nx']
  const text = (blocks: number) => Array.from({ length: blocks }, () => pick(closed)()).join('\n\n')
  const values = () => (next(8) === 0 ? pick(unclosed) : next(6) === 0 ? pick(['## 上の段', '答え\n---', '   # 上', '\\## x', '背景\n===']) : text(1 + next(2)))
  for (let round = 0; round < ROUNDS; round += 1) {
    const isOpen = next(5) === 0
    const heading = next(4) === 0 ? pick([' ## 答え', '   ## 答え', '答え\n---', '答え\n===', '# 答え', '##\t答え', '## 答え ##']) : '## 答え'
    const parts = {
      before: pick(['', '前書き\n\n', '- a\n\n# 上\n\n']) + pick(['## 背景\n', '## 背景\n', '  ## 背景\n', '# 背景 #\n']),
      background: isOpen ? `${text(1)}\n\n${pick(unclosed)}` : text(1 + next(3)),
      own: next(3) === 0 ? '\n\n# 自分の見出し\n\n自分の文' : '',
      answer: `${isOpen ? '大事' : text(1 + next(2))}${next(3) === 0 ? '\n\n# 終わり\n\n残す文' : ''}`,
    }
    const eol = next(6) === 0 ? '\r\n' : '\n'
    const lines = (each: string) => each.replace(/\n/g, eol)
    const isUnderlined = heading.includes('\n')
    // All that a person has below the name of a section is in it, and shows.
    const shown = {
      background: `${parts.background}${parts.own}${isUnderlined ? `\n\n${heading}\n\n${parts.answer}` : ''}`.trimEnd(),
      answer: isUnderlined ? '' : parts.answer.trimEnd(),
    }
    const start = lines(`${parts.before}\n`)
    const end = isUnderlined ? '' : lines(`\n${heading}\n\n${parts.answer}\n`)
    const body = `${start}${lines(`${shown.background}\n`)}${end}`
    const value = values()
    const note = open(body)
    try {
      expect(await note.read()).toEqual(shown)
      await note.write('background', value)
      const saved = note.body()
      expect(saved.startsWith(start)).toBe(true)
      expect(saved.endsWith(end)).toBe(true)
      expect(await note.read()).toEqual({ background: value.trimEnd(), answer: shown.answer })
      await note.write('background', value)
      expect(note.body()).toBe(saved)
      await note.write('answer', '新しい')
      expect(note.body().startsWith(saved.slice(0, saved.length - end.length))).toBe(true)
      expect(await note.read()).toEqual({ background: value.trimEnd(), answer: '新しい' })
      await note.write('background', shown.background)
      expect(await note.read()).toEqual({ background: shown.background, answer: '新しい' })
    } catch (error) {
      throw new Error(`seed ${SEED}, round ${round}: ${(error as Error).message}\n${JSON.stringify({ body, value })}`)
    }
  }
})
