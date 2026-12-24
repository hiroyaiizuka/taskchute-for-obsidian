/** The one JSON object of an answer, with or without a fence and words around it; null when there is none. */
export function readJsonObject(answer: string): Record<string, unknown> | null {
  const fenced = [...answer.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/gu)].map((match) => match[1])
  const bare = answer.slice(answer.indexOf('{'), answer.lastIndexOf('}') + 1)
  for (const text of [...fenced.reverse(), bare]) {
    try {
      const value: unknown = JSON.parse(text)
      if (typeof value === 'object' && value !== null && !Array.isArray(value)) return value as Record<string, unknown>
    } catch {
      // The next one may be it.
    }
  }
  return null
}

/** One line of text no longer than `max`; null when there is none, or it is longer than a line is. */
export function textOf(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null
  const line = value.replace(/\s+/g, ' ').trim()
  return line !== '' && line.length <= max ? line : null
}

/** `text` between two tags, where nothing in it can close them. */
export function inTags(tag: string, text: string): string {
  return `<${tag}>\n${text.replace(new RegExp(`<\\s*/\\s*${tag}\\s*>`, 'giu'), `[/${tag}]`)}\n</${tag}>`
}

/** A text for comparing: width, letter case, spaces and punctuation aside. */
export function plain(title: string): string {
  return title.normalize('NFKC').toLowerCase().replace(/[\s「」『』"'。、.,!！?？]/g, '')
}
