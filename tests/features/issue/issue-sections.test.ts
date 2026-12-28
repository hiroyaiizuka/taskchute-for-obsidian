import { ChangedElsewhereError } from '@/utils/changedElsewhere'
import { IssueRepository } from '@/features/issue/IssueRepository'
import { IssueVault } from './issueVault'

const NOTE = 'Issues/Hypothesis - 朝なら続く.md'
const FIELDS = '---\nissue_type: hypothesis\nkept: 4\n---\n'
const AFTER = '## 何を試すか\n\n1週間\n\n### 学び\n\nこれは「何を試すか」の中\n\n## 学び\n\n夜はだめ\n'
const HEADING = 'なぜそう思うか'

function open(text: string) {
  const vault = new IssueVault({ [NOTE]: text })
  const issues = new IssueRepository(vault.app, 'Issues')
  const file = vault.file(NOTE)
  return {
    vault,
    text: () => vault.text(NOTE),
    read: () => issues.readSections(file),
    write: (value: string, shown?: string) => issues.writeSection(file, 'reason', value, HEADING, shown),
  }
}

/** A note with `text` as its first section, and two sections after it. */
const noteWith = (text: string) => `${FIELDS}## ${HEADING}\n\n${text}\n\n${AFTER}`

/** Repeatable: the same numbers in every run. */
function random(seed: number): (below: number) => number {
  let state = seed
  return (below) => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff
    return (state >> 8) % below
  }
}

/** The fence a CommonMark reader has open after `text`, or ''. */
function openFence(text: string): string {
  let open = ''
  for (const line of text.split('\n')) {
    const [, fence, rest] = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line) ?? []
    if (!fence) continue
    if (open) open = fence.startsWith(open) && rest.trim() === '' ? '' : open
    else if (fence.startsWith('~') || !rest.includes('`')) open = fence
  }
  return open
}

describe('IssueRepository.writeSection', () => {
  test('subheadings, tags and rules are written as they are', async () => {
    const text = '朝は静か\n\n### 補足\n\n#朝活\n\n前\n\n---\n\n後\n\n-'
    const note = open(noteWith(text))
    expect((await note.read()).reason).toBe(text)
    await note.write(text.replace('静か', '静かだ'), text)
    expect(note.text()).toBe(noteWith(text.replace('静か', '静かだ')))
  })

  test('what was typed can be saved again as what was shown', async () => {
    const typed = '  朝\n\n### 補足\n\n---\n\n## 上の段\n\n```\n閉じていない\n\n'
    const note = open(noteWith('もと'))
    await note.write(typed, 'もと')
    await note.write(`もう一度\n${typed}`, typed)
    expect((await note.read()).reason).toBe(`もう一度\n${typed.trimEnd()}\n\`\`\``)
  })

  test('only a line that would end the section is escaped, and reads back as it was typed', async () => {
    const typed = ['# 大', '## 中', '### 小', '\\## 手で逃がした', '\\\\# 二重', '\\### 小は別', '```', '## 囲みの中', '```', '##タグ', ' ## 字下げ'].join('\n')
    const note = open(noteWith('もと'))
    await note.write(typed)
    expect(note.text()).toBe(
      noteWith(
        ['\\# 大', '\\## 中', '### 小', '\\\\## 手で逃がした', '\\\\\\# 二重', '\\### 小は別', '```', '## 囲みの中', '```', '##タグ', ' \\## 字下げ'].join('\n'),
      ),
    )
    expect((await note.read()).reason).toBe(typed)
  })

  test('how much is escaped goes by the level of the heading in the note', async () => {
    const note = open(`${FIELDS}### ${HEADING}\n\nもと\n\n## 学び\n\n夜\n`)
    await note.write('### 同じ段\n#### 下の段')
    expect(note.text()).toBe(`${FIELDS}### ${HEADING}\n\n\\### 同じ段\n#### 下の段\n\n## 学び\n\n夜\n`)
    expect(await note.read()).toEqual({ reason: '### 同じ段\n#### 下の段', plan: '', learning: '夜' })
  })

  test('a fence left open is closed, so that the sections after it stay sections', async () => {
    const note = open(noteWith('もと'))
    await note.write('~~~~js\n## コード')
    expect(note.text()).toBe(noteWith('~~~~js\n## コード\n~~~~'))
    expect((await note.read()).learning).toBe('夜はだめ')
  })

  test('a comment in the fields is no heading: not a letter of them changes', async () => {
    const fields = `---\n# ${HEADING}\nissue_type: hypothesis\nstatus: idea\nkept: 4 # 日\n---\n`
    const note = open(`${fields}## ${HEADING}\n\nもと\n\n${AFTER}`)
    expect((await note.read()).reason).toBe('もと')
    await note.write('新しい')
    expect(note.text()).toBe(`${fields}## ${HEADING}\n\n新しい\n\n${AFTER}`)
    const without = open(`${fields}前書き\n`)
    expect((await without.read()).reason).toBe('')
    await without.write('新しい')
    expect(without.text()).toBe(`${fields}前書き\n\n## ${HEADING}\n\n新しい\n`)
  })

  test('a subheading with the name of another section belongs to the section it is in', async () => {
    const note = open(noteWith('もと'))
    await note.write('朝\n\n### 何を試すか\n\n中の文')
    expect(await note.read()).toEqual({
      reason: '朝\n\n### 何を試すか\n\n中の文',
      plan: '1週間\n\n### 学び\n\nこれは「何を試すか」の中',
      learning: '夜はだめ',
    })
  })

  test('a section added at the end is found again, after an open fence or a section of a higher level too', async () => {
    for (const before of ['前書き\n\n```\n閉じていない\n', '# 学び\n\n夜\n']) {
      const note = open(FIELDS + before)
      await note.write('朝')
      expect((await note.read()).reason).toBe('朝')
      expect(note.text().startsWith(FIELDS + before)).toBe(true)
    }
  })

  test('the line ends of the note stay', async () => {
    const windows = (text: string) => text.replace(/\n/g, '\r\n')
    const note = open(windows(noteWith('もと')))
    await note.write('朝\n\n### 補足')
    expect(note.text()).toBe(windows(noteWith('朝\n\n### 補足')))
    expect((await note.read()).reason).toBe('朝\n\n### 補足')
  })

  test('whatever is typed reads back, saves again without a change, and leaves the rest of the note', async () => {
    const next = random(756)
    const pieces = ['# a', '## 学び', '### b', '#tag', '\\# c', '\\\\## d', '```', '~~~~', '```js', '~~~js', '```npm run dev```', '---', '-', '===', '', '', '  x', '    ```', '## ', '##', '\\', '文', '%%', '> ## q', '- # l']
    for (let round = 0; round < 3000; round += 1) {
      const typed = Array.from({ length: 1 + next(7) }, () => pieces[next(pieces.length)]).join('\n')
      const note = open(noteWith('もと'))
      await note.write(typed)
      const saved = note.text()
      const read = await note.read()
      const plain = typed.replace(/^(?:[^\S\n]*\n)+/, '').trimEnd()
      expect(read.reason?.startsWith(plain)).toBe(true)
      // Only a fence that is really open gets a line that closes it.
      const added = read.reason?.slice(plain.length)
      expect(added).toMatch(openFence(plain) ? /^\n(`{3,}|~{3,})$/ : /^$/)
      expect(openFence(read.reason!)).toBe('')
      expect(saved.startsWith(`${FIELDS}## ${HEADING}\n`)).toBe(true)
      expect(saved.endsWith(`\n${AFTER}`)).toBe(true)
      expect(read.learning).toBe('夜はだめ')
      await note.write(read.reason!)
      expect(note.text()).toBe(saved)
      await note.write(`${typed}\n文`, typed)
    }
  })

  test('a section that really changed elsewhere is still told apart', async () => {
    const note = open(noteWith('### 補足\n\nよそで変えた'))
    await expect(note.write('### 補足\n\nここで変えた', '### 補足\n\nもと')).rejects.toBeInstanceOf(ChangedElsewhereError)
    await note.write('### 補足\n\nもと\n', '### 補足\n\nもと')
    expect(note.text()).toBe(noteWith('### 補足\n\nよそで変えた'))
  })
})

describe('code that starts like a fence and is none', () => {
  const ISSUE = 'Issues/Issue - a.md'
  const CODE = '```npm run dev```'
  /** Written by hand, with `background` as its first section. */
  const issueWith = (background: string, answer = '大事') => `---\nstatus: open\n---\n## 背景\n\n${background}\n\n## 答え\n\n${answer}\n`

  function openIssue(text: string) {
    const vault = new IssueVault({ [ISSUE]: text })
    const issues = new IssueRepository(vault.app, 'Issues')
    const file = vault.file(ISSUE)
    return {
      text: () => vault.text(ISSUE),
      read: () => issues.readSections(file),
      write: (key: 'background' | 'answer', value: string) => issues.writeSection(file, key, value, key === 'answer' ? '答え' : '背景'),
    }
  }

  describe.each([
    ['code in one line', CODE],
    ['code in one line, indented, with more backticks', '   ````a ` b````'],
    ['a fence with a word inside a block', '```md\n```js\nx\n```'],
    ['code in one line inside a block', '```\n```npm run dev```\n## x\n```'],
    ['a tilde fence with a word inside a block', '~~~\n~~~js\n## x\n~~~'],
  ])('%s', (_name, code) => {
    test('each section is read as its own', async () => {
      expect(await openIssue(issueWith(code)).read()).toEqual({ background: code, answer: '大事' })
    })

    test('saving the background keeps the answer', async () => {
      const note = openIssue(issueWith(code))
      await note.write('background', '朝')
      expect(note.text()).toBe(issueWith('朝'))
    })

    test('saving the answer replaces the one that is there', async () => {
      const note = openIssue(issueWith(code))
      await note.write('answer', '新しい')
      expect(note.text()).toBe(issueWith(code, '新しい'))
    })

    test('typed, it is written as it is', async () => {
      const note = openIssue(issueWith('もと'))
      await note.write('background', code)
      expect(note.text()).toBe(issueWith(code))
      expect(await note.read()).toEqual({ background: code, answer: '大事' })
    })
  })

  test('a heading after code in one line is escaped, and one inside the block is not', async () => {
    const note = openIssue(issueWith('もと'))
    const typed = `${CODE}\n## 外\n\`\`\`md\n\`\`\`js\n## 中\n\`\`\``
    await note.write('background', typed)
    expect(note.text()).toBe(issueWith(typed.replace('## 外', '\\## 外')))
    expect(await note.read()).toEqual({ background: typed, answer: '大事' })
  })

  test('a section added at the end, after code in one line, gets no fence before it', async () => {
    const before = `---\nstatus: open\n---\n## 背景\n\n${CODE}\n`
    const note = openIssue(before)
    await note.write('answer', '大事')
    expect(note.text()).toBe(`${before}\n## 答え\n\n大事\n`)
  })

  test.each([
    ['backticks', '```\n## x\n```', ''],
    ['tildes with a language', '~~~js\n## x\n~~~', ''],
    ['a language with spaces around it', '``` js \n## x\n```  \n文', ''],
    ['a longer end', '```\n## x\n`````', ''],
    ['a shorter fence inside', '````\n```\n## x\n```\n````', ''],
    ['the other kind inside', '~~~\n```\n## x\n~~~', ''],
    ['a backtick after tildes', '~~~ a`b\n## x\n~~~', ''],
    ['two blocks', '```\na\n```\n~~~\n## x\n~~~', ''],
    ['left open', '````js\n## x\n```', '\n````'],
  ])('a block is read as before: %s', async (_name, block, added) => {
    const note = openIssue(issueWith('もと'))
    await note.write('background', block)
    expect(note.text()).toBe(issueWith(block + added))
    expect(await note.read()).toEqual({ background: block + added, answer: '大事' })
  })
})
