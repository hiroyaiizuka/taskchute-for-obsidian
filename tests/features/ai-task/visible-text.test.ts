/** Names with characters that are seen only as part of others: a command with one must reach the same file. */
import { visibleText } from '@/features/ai-task/ui/visibleText'

const NAMES = {
  'a gear': '\u2699\uFE0F',
  'a heart': '\u2764\uFE0F',
  'a folder': '\u{1F5C2}\uFE0F',
  'the digit 1 on a key': '1\uFE0F\u20E3',
  'a person at a computer': '\u{1F468}\u200D\u{1F4BB}',
  'a heart on fire': '\u2764\uFE0F\u200D\u{1F525}',
  'an eye in a bubble': '\u{1F441}\uFE0F\u200D\u{1F5E8}\uFE0F',
  'a rainbow flag': '\u{1F3F3}\uFE0F\u200D\u{1F308}',
  'a couple': '\u{1F469}\u200D\u2764\uFE0F\u200D\u{1F468}',
  'a person at a computer, with a skin color': '\u{1F469}\u{1F3FD}\u200D\u{1F4BB}',
  'the flag of Japan': '\u{1F1EF}\u{1F1F5}',
  'a rare form of a Japanese character': '\u845B\u{E0100}',
  'a copyright sign': '\u00A9\uFE0F',
  Persian: '\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645',
  Sinhala: '\u0DC1\u0DCA\u200D\u0DBB',
}
/** What becomes of these was accepted: keeping them would keep hidden text too. */
const CHANGED = {
  Mongolian: ['\u1820\u180B\u1828', '\u1820\u1828'],
  'the flag of England': ['\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}', '\u{1F3F4}'],
}
const AFTER = { 'a space': ' x', 'a dot': '.md', 'a quote': '"', nothing: '', Japanese: '本', 'a slash': '/a' }

const inFrontOf = <T>(names: Record<string, T>): [string, string, T, string][] =>
  Object.entries(names).flatMap(([name, value]) =>
    Object.entries(AFTER).map(([where, after]): [string, string, T, string] => [name, where, value, after]),
  )

test.each(inFrontOf(NAMES))('%s in front of %s stays as it is', (_name, _where, value, after) => {
  expect(visibleText(`cat "${value}${after}`)).toBe(`cat "${value}${after}`)
})

test.each(inFrontOf(CHANGED))('%s in front of %s loses its form', (_name, _where, [value, left], after) => {
  expect(visibleText(`cat "${value}${after}`)).toBe(`cat "${left}${after}`)
})

test.each([
  ['a space without a width', '日\u200B本', '日本'],
  ['a soft hyphen', '日\u00AD本', '日本'],
  ['tags', '日\u{E0072}\u{E006D}本', '日本'],
  ['Escape', 'a\u001Bb', 'ab'],
  ['a change of direction', 'a\u202Eb', 'ab'],
  ['a line separator', '日\u2028本', '日本'],
])('%s is taken away', (_what, text, left) => {
  expect(visibleText(text)).toBe(left)
})
