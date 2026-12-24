/**
 * What an agent writes, made safe to render as Markdown. A note or a web page
 * can tell an agent what to answer, and drawing an answer must not load
 * anything or run anything: no pictures, embeds or HTML, and no code block or
 * inline query that a plugin acts on.
 *
 * Which part of a text is code is up to the renderer, and a guess that
 * differs from it would leave a gap. So a mark is put into everything that
 * could act, in code or not, and taken out of the text once it is drawn.
 */

/** Of the private use area: it means nothing to a renderer. */
const MARK = '\uE000'
const MARKS = new RegExp(MARK, 'gu')

/** Languages a code block keeps for its colours. Others may belong to a plugin. */
const LANGUAGES = new Set(
  (
    'text txt plaintext md markdown js javascript jsx mjs cjs ts typescript tsx json json5 jsonc yaml yml toml ini xml html css scss less ' +
    'sh bash zsh fish shell console powershell ps1 bat python py ruby rb go rust rs java kotlin kt swift c cpp h hpp cs csharp php perl lua r ' +
    'sql graphql diff patch dockerfile makefile regex latex tex vue svelte dart scala haskell elixir'
  ).split(' '),
)
/** Without attributes these only shape the text. */
const PLAIN_TAG = '\\/?(?:br|sub|sup|kbd|b|i|u|em|strong|mark|details|summary)\\s*\\/?>'

const PICTURE = /!(?=\[)/gu
const TAG = new RegExp(`<(?=[a-z/!?])(?!${PLAIN_TAG})(?!https?:\\/\\/)`, 'giu')
const FENCE = /(`{3,}|~{3,})([^\S\n]*)(?=([^\s`~]+))/gu
/** Dataview's inline queries, `= …` and `$= …`. */
const INLINE_QUERY = /(`\s*)(?=\$?=)/gu

export function safeMarkdown(text: string): string {
  return text
    .replace(MARKS, '')
    .replace(FENCE, (fence: string, _ticks: string, _space: string, language: string) => (LANGUAGES.has(language.toLowerCase()) ? fence : fence + MARK))
    .replace(PICTURE, `!${MARK}`)
    .replace(TAG, `<${MARK}`)
    .replace(INLINE_QUERY, `$1${MARK}`)
}

/** Takes the marks out of what was drawn, so that it reads and copies as it was written. */
export function removeMarks(el: HTMLElement): void {
  const texts = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  for (let node = texts.nextNode(); node; node = texts.nextNode()) {
    if (node.nodeValue?.includes(MARK)) node.nodeValue = node.nodeValue.replace(MARKS, '')
  }
  for (const link of Array.from(el.querySelectorAll('a'))) {
    for (const name of ['href', 'data-href', 'aria-label']) {
      const value = link.getAttribute(name)
      if (value?.includes(MARK)) link.setAttribute(name, value.replace(MARKS, ''))
    }
  }
}
