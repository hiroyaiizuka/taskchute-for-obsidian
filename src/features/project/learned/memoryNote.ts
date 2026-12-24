import { plain, readJsonObject, textOf } from '@/utils/aiAnswer'

/** How many lines are added at once, and how long one may be. */
export const MAX_NEW_LINES = 3
export const MAX_LINE = 200
/** Asked for is about half. */
const LEAST_KEPT = 0.2

/** The headings the AI's lines are under, in each language of the plugin: a vault can be used in both. */
const HEADINGS = { en: '## Added by AI', ja: '## AI が書き足したこと' }

/** The new lines of an answer that `memory` does not say already; null when it is not such an answer. */
export function readNewLines(answer: string, memory: string): string[] | null {
  const lines = readLines(answer)
  return lines && withoutKnown(lines, memory.split('\n')).slice(0, MAX_NEW_LINES)
}

/**
 * The shorter list for `mine`, lines of the AI; null when the answer is not
 * one, is no shorter, or leaves out so much that something went wrong.
 */
export function readTidiedLines(answer: string, mine: readonly string[], memory: string): string[] | null {
  const lines = readLines(answer)
  // A line that is too long holds several of the old ones: without it they would be lost.
  if (!lines || lines.length < countOfLines(answer)) return null
  const isMine = new Set(mine)
  const others = memory.split('\n').filter((line) => !isMine.has(textOfItem(line)))
  const next = withoutKnown(lines, others)
  return sizeOf(next) < sizeOf(mine) && sizeOf(next) >= sizeOf(mine) * LEAST_KEPT ? next : null
}

/** The lines of the note that the AI wrote and nobody changed since, in order. `known` are those it ever wrote. */
export function linesOfAi(content: string, known: readonly string[]): string[] {
  const isKnown = new Set(known)
  return content.split('\n').map(textOfItem).filter((line) => isKnown.has(line))
}

/** Those of them that may be put together with others: nothing is written under them. */
export function linesToTidy(content: string, known: readonly string[]): string[] {
  const isKnown = new Set(known)
  const all = content.split('\n')
  return all.flatMap((line, index) => (isKnown.has(textOfItem(line)) && endOfItem(all, index) === index ? [textOfItem(line)] : []))
}

/** Whether the note has its newest entries first: the dates that its headings and list items start with go back. */
function isNewestFirst(all: readonly string[]): boolean {
  const dates = all.flatMap((line) => dateOf(line) ?? [])
  return dates.length > 1 && dates[0] > dates[dates.length - 1]
}

function dateOf(line: string): string | undefined {
  const [, year, month, day] = /^(?:#{1,6}|[-*+])\s+\W{0,3}(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/u.exec(line) ?? []
  return year && `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`
}

/**
 * Puts `lines` after what the AI wrote before, or under a heading of their
 * own at the end. In a note that has its newest entries first, they go before
 * those. Nothing else changes.
 */
export function addLines(content: string, lines: readonly string[], known: readonly string[], locale: 'en' | 'ja'): string {
  if (lines.length === 0) return content
  const isKnown = new Set(known)
  const items = lines.map((line) => `- ${line}`)
  const all = content.split('\n')
  const headings = Object.values(HEADINGS)
  const isOwnHeading = (line: string): boolean => headings.includes(line.trimEnd().replace(/^#+/u, '##'))
  const at = all.reduce((found, line, index) => (isKnown.has(textOfItem(line)) || isOwnHeading(line) ? index : found), -1)
  const eol = content.includes('\r\n') ? '\r\n' : '\n'
  if (at < 0 && isNewestFirst(all)) {
    const first = all.findIndex((line) => dateOf(line) !== undefined)
    const level = /^#*/u.exec(all[first])?.[0] ?? ''
    // Entries of a list are joined by more of them; a heading would take the list over.
    const own = level ? [HEADINGS[locale].replace(/^#+/u, level), '', ...items, ''] : items
    const ends = eol === '\n' ? '' : '\r'
    return [...all.slice(0, first), ...own.map((line) => line + ends), ...all.slice(first)].join('\n')
  }
  if (at < 0) {
    const before = content.trimEnd()
    return `${before}${before ? eol + eol : ''}${[HEADINGS[locale], '', ...items].join(eol)}${eol}`
  }
  const isHeading = isOwnHeading(all[at])
  const last = isHeading ? at : endOfItem(all, at)
  const before = all.slice(0, last + 1).join('\n').replace(/\r$/u, '')
  const after = all.slice(last + 1).join('\n')
  const head = `${before}${eol}${isHeading ? eol : ''}${items.join(eol)}${eol}`
  // Right after a heading there is an empty line already.
  return head + (isHeading ? after.replace(/^\r?\n/u, '') : after)
}

/** Puts `next` where the lines in `mine` are. Null when the note no longer has just those of the AI. */
export function replaceLines(content: string, mine: readonly string[], next: readonly string[]): string | null {
  const isMine = new Set(mine)
  if (linesToTidy(content, mine).join('\n') !== mine.join('\n')) return null
  const eol = content.includes('\r\n') ? '\r' : ''
  let isIn = false
  return content
    .split('\n')
    .flatMap((line) => {
      if (!isMine.has(textOfItem(line))) return [line]
      if (isIn) return []
      isIn = true
      return next.map((text) => `- ${text}${eol}`)
    })
    .join('\n')
}

export function sizeOf(lines: readonly string[]): number {
  return lines.reduce((size, line) => size + line.length, 0)
}

/** Where the item at `index` ends: the lines under it that are set in are part of it. */
function endOfItem(all: readonly string[], index: number): number {
  let end = index
  for (let next = index + 1; next < all.length && (all[next].trim() === '' || /^\s/u.test(all[next])); next += 1) {
    if (all[next].trim() !== '') end = next
  }
  return end
}

/** What a list item says, when it is written as the plugin writes one; else nothing. */
function textOfItem(line: string): string {
  return line.startsWith('- ') ? line.slice(2).replace(/\r$/u, '') : ''
}

function countOfLines(answer: string): number {
  const lines = readJsonObject(answer)?.['lines']
  return Array.isArray(lines) ? lines.length : 0
}

/** `lines` of the answer, each as one line of text; what is no such line is left out. */
function readLines(answer: string): string[] | null {
  const lines = readJsonObject(answer)?.['lines']
  if (!Array.isArray(lines)) return null
  return lines.flatMap((line) => textOf(typeof line === 'string' ? line.replace(/^\s*(?:[-*+]|#+)\s+/u, '') : null, MAX_LINE) ?? [])
}

/** For comparing two lines: 1.5 and 15 are not the same. */
function wordsOf(line: string): string {
  return plain(line.normalize('NFKC').replace(/(\d)([.,])(?=\d)/gu, (_, digit: string, mark: string) => `${digit}${mark === '.' ? '·' : ''}`))
}

/** Without what `others` or an earlier one of `lines` says in the same words. */
function withoutKnown(lines: readonly string[], others: readonly string[]): string[] {
  const said = new Set(others.map((line) => wordsOf(line.replace(/^\s*[-*+]\s+/u, ''))))
  return lines.filter((line) => {
    const words = wordsOf(line)
    if (words === '' || said.has(words)) return false
    said.add(words)
    return true
  })
}
