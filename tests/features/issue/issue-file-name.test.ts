import { IssueTitleError, issueFileName, issueTitle, titlePrefix } from '@/features/issue/IssueFileName'

const refusal = (run: () => unknown): unknown => {
  try {
    return run()
  } catch (error) {
    return error instanceof IssueTitleError ? error.reason : error
  }
}

describe('issueFileName', () => {
  test('puts the prefix of the type in front', () => {
    expect(issueFileName(titlePrefix('question'), '続かないのはなぜ')).toBe('Issue - 続かないのはなぜ.md')
    expect(issueFileName(titlePrefix('hypothesis'), '朝なら続く')).toBe('Hypothesis - 朝なら続く.md')
  })

  test('keeps what a file name or a link cannot hold, as its full-width form', () => {
    expect(issueFileName('', '\\ / : | < > ? * " # ^ [ ]')).toBe('＼ ／ ： ｜ ＜ ＞ ？ ＊ ＂ ＃ ＾ ［ ］.md')
  })

  test('leaves other characters alone, full-width ones too', () => {
    expect(issueFileName('', 'なぜ？ ①ＡＢＣ ㌔ 👨‍👩‍👧')).toBe('なぜ？ ①ＡＢＣ ㌔ 👨‍👩‍👧.md')
  })

  test('one space for any run of them, no control characters, composed letters', () => {
    expect(issueFileName('', '  a\n\tb\u3000 c\u0000\u0007d \u0001 e ')).toBe('a b cd e.md')
    expect(issueFileName('', 'か\u3099')).toBe('が.md')
  })

  test('a name does not start with a dot, which would hide the note', () => {
    expect(issueFileName('', '.env はなぜ要る')).toBe('．env はなぜ要る.md')
    expect(issueFileName('Issue - ', '.env はなぜ要る')).toBe('Issue - .env はなぜ要る.md')
  })

  test('refuses a title with nothing to see in it', () => {
    for (const title of ['', '  \n', '\u0000', '\u200b']) {
      expect(refusal(() => issueFileName('Issue - ', title))).toBe('empty')
    }
  })

  test('75 characters fit, 76 do not; a surrogate pair is one', () => {
    expect(issueFileName('', 'a'.repeat(75))).toHaveLength(75 + 3)
    expect(refusal(() => issueFileName('', 'a'.repeat(76)))).toBe('too-long')
    // 60 emoji: 120 UTF-16 units, 240 bytes.
    expect(issueFileName('', '😀'.repeat(60))).toBe(`${'😀'.repeat(60)}.md`)
  })

  test('255 bytes fit, 256 do not, with the prefix and the number counted', () => {
    // 'Issue - ' 8 + 61 * 4 + '.md' 3 = 255
    const title = '😀'.repeat(61)
    expect(new TextEncoder().encode(issueFileName('Issue - ', title))).toHaveLength(255)
    expect(refusal(() => issueFileName('Issue - ', `${title}a`))).toBe('too-long')
    expect(refusal(() => issueFileName('Issue - ', title, 2))).toBe('too-long')
  })
})

describe('issueTitle', () => {
  test('is the file name without the prefix', () => {
    expect(issueTitle('Issue - 続かないのはなぜ')).toBe('続かないのはなぜ')
    expect(issueTitle('Hypothesis - 朝なら続く 2')).toBe('朝なら続く 2')
  })

  test('is the whole file name of a note made by hand', () => {
    expect(issueTitle('続かない')).toBe('続かない')
    expect(issueTitle('Issue -続かない')).toBe('Issue -続かない')
    expect(issueTitle('Issue - ')).toBe('Issue - ')
  })
})
