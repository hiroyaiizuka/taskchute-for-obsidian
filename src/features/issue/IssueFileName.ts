/**
 * An issue's title is its file name: `Issue - <title>.md`, or
 * `Hypothesis - <title>.md`. No frontmatter field repeats it.
 */
import type { IssueType } from './IssueConfig'

const PREFIXES: Record<IssueType, string> = { question: 'Issue - ', hypothesis: 'Hypothesis - ' }

export const ISSUE_TITLE_MAX_CHARACTERS = 75
/** What the common file systems take for one name, in UTF-8. */
const FILE_NAME_MAX_BYTES = 255

/** The title cannot be a file name. It is never cut short to make it one. */
export class IssueTitleError extends Error {
  readonly name = 'IssueTitleError'

  constructor(readonly reason: 'empty' | 'too-long') {
    super(reason === 'empty' ? 'A title is needed' : 'The title is too long for a file name')
  }
}

/** The prefix a new note of this type gets. */
export function titlePrefix(type: IssueType): string {
  return PREFIXES[type]
}

/** The prefix a file name has ('' for a note made by hand without one), and the title after it. */
export function splitIssueName(basename: string): { prefix: string; title: string } {
  const prefix = Object.values(PREFIXES).find((each) => basename.startsWith(each) && basename.length > each.length) ?? ''
  return { prefix, title: basename.slice(prefix.length) }
}

export function issueTitle(basename: string): string {
  return splitIssueName(basename).title
}

/**
 * The file name for `title`, with ` 2`, ` 3` … when `number` is given. What a
 * file name or a link cannot hold becomes its full-width form, so a question
 * mark is still there to read. Throws {@link IssueTitleError}.
 */
export function issueFileName(prefix: string, title: string, number?: number): string {
  const clean = cleanTitle(title)
  if (/^[\s\p{C}]*$/u.test(clean)) throw new IssueTitleError('empty')
  const name = `${`${prefix}${clean}`.replace(/^\./, fullWidth)}${number === undefined ? '' : ` ${number}`}.md`
  if ([...clean].length > ISSUE_TITLE_MAX_CHARACTERS || new TextEncoder().encode(name).length > FILE_NAME_MAX_BYTES) {
    throw new IssueTitleError('too-long')
  }
  return name
}

/** Not NFKC, which would also turn `？` and `①` into other characters. */
function cleanTitle(title: string): string {
  return title
    .normalize('NFC')
    // Control characters, and halves of a surrogate pair, which UTF-8 cannot write.
    .replace(/[\s\p{Cc}\p{Cs}]+/gu, (run) => (/\s/.test(run) ? ' ' : ''))
    .replace(/[\\/:|<>?*"#^[\]]/g, fullWidth)
    .trim()
}

function fullWidth(character: string): string {
  return String.fromCharCode(character.charCodeAt(0) + 0xfee0)
}
