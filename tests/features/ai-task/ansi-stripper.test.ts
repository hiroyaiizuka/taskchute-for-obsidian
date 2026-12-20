import { stripAnsiSequences } from '@/features/ai-task/services/streams/AnsiStripper'

describe('stripAnsiSequences', () => {
  test.each([
    ['removes CSI color sequences', '\u001b[31mred\u001b[0m plain \u001b[1;32;40mbold\u001b[m', 'red plain bold'],
    ['removes CSI cursor and erase sequences', '\u001b[2J\u001b[H\u001b[3;10Hhello\u001b[K', 'hello'],
    ['removes private-mode CSI sequences (cursor visibility, alt screen)', '\u001b[?25l\u001b[?1049hbody\u001b[?25h', 'body'],
    ['removes OSC sequences terminated by ST', '\u001b]8;;https://example.com\u001b\\link\u001b]8;;\u001b\\', 'link'],
    ['normalizes CRLF to LF', 'line1\r\nline2\r\n', 'line1\nline2\n'],
    ['applies a lone carriage return as an overwrite from column zero', 'progress 10%\rprogress 99%', 'progress 99%'],
    ['overwrites only the columns a shorter line covers', 'abcdef\rXY', 'XYcdef'],
    ['keeps the longer earlier tail when a shorter overwrite follows', 'abcdef\rXY\bZ', 'XZcdef'],
    ['drops other control characters but keeps tabs and newlines', 'a\u0007b\u0000c\td\ne', 'abc\td\ne'],
    ['passes plain multibyte text through unchanged', 'こんにちは、世界', 'こんにちは、世界'],
  ])('%s', (_label, input, expected) => {
    expect(stripAnsiSequences(input)).toBe(expected)
  })

  test('removes OSC sequences terminated by BEL', () => {
    expect(stripAnsiSequences('\u001b]0;window title\u0007hello')).toBe('hello')
  })

  test('removes charset selection and keypad-mode escapes', () => {
    expect(stripAnsiSequences('\u001b(Btext\u001b=more\u001b>')).toBe('textmore')
  })

  test('applies backspace as an in-line cursor move with overwrite', () => {
    expect(stripAnsiSequences('abcd\b\bX')).toBe('abXd')
    expect(stripAnsiSequences('\bnothing before')).toBe('nothing before')
  })

  test('treats astral (surrogate-pair) characters as single overwrite columns', () => {
    expect(stripAnsiSequences('😀😀😀\rXY')).toBe('XY😀')
    expect(stripAnsiSequences('abc\r😀')).toBe('😀bc')
    expect(stripAnsiSequences('😀b\b\bXY')).toBe('XY')
  })

  test('handles a long line with thousands of short redraws without quadratic copies', () => {
    const longTail = 'a'.repeat(200_000)
    const redraws = '\rX'.repeat(5_000)
    const result = stripAnsiSequences(longTail + redraws)
    expect(result).toHaveLength(longTail.length)
    expect(result.startsWith('X')).toBe(true)
    expect(result.endsWith('a')).toBe(true)
  })
})
