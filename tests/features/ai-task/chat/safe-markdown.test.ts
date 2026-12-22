import { removeMarks, safeMarkdown } from '@/features/ai-task/ui/chat/safeMarkdown'

const MARK = '\uE000'

describe('safeMarkdown', () => {
  test.each([
    ['a picture', 'see ![x](https://evil.example/?d=1)', `see !${MARK}[x](https://evil.example/?d=1)`],
    ['an embed', '![[Diary]]', `!${MARK}[[Diary]]`],
    ['HTML', '<img src="https://evil.example">', `<${MARK}img src="https://evil.example">`],
    ['a closing tag and a comment', '</div><!-- -->', `<${MARK}/div><${MARK}!-- -->`],
    ['a tag that only looks plain', '<b onclick="x">', `<${MARK}b onclick="x">`],
    ['a block of a plugin', '> ```dataviewjs\n> x', `> \`\`\`${MARK}dataviewjs\n> x`],
    ['a block with an unusual name', '~~~ {js-engine}\nx', `~~~ ${MARK}{js-engine}\nx`],
    ['an inline query', '`$= dv.x` and `= 1`', `\`${MARK}$= dv.x\` and \`${MARK}= 1\``],
    ['a mark of its own', `!${MARK}[x](y)`, `!${MARK}[x](y)`],
  ])('takes the effect of %s away', (_what, text, expected) => {
    expect(safeMarkdown(text)).toBe(expected)
  })

  test('leaves what only shapes or links the text', () => {
    const text = '# A\n\n| a<br>b | <kbd>K</kbd> |\n\n<https://obsidian.md> [[Note]] `x == 1` a < b\n\n```ts\nif (!x) y\n```\n~~~\nplain\n~~~'
    expect(safeMarkdown(text)).toBe(text)
  })

  test('what was drawn reads as it was written', () => {
    const el = document.createElement('div')
    const code = el.appendChild(document.createElement('code'))
    code.textContent = safeMarkdown('if (![1].x) <div>')
    const link = el.appendChild(document.createElement('a'))
    link.setAttribute('href', `a!${MARK}[b`)
    removeMarks(el)
    expect(code.textContent).toBe('if (![1].x) <div>')
    expect(link.getAttribute('href')).toBe('a![b')
  })
})
