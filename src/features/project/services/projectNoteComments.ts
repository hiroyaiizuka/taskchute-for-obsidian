import {
  endOfTaskSubLines,
  findLogSection,
  insertDateBlock,
  parseLogBody,
  serializeLogBody,
  splitLogSection,
  type LogBodyOptions,
  type LogMutationResult,
} from './projectNoteLogMarkdown'

/**
 * A comment on the project itself, in its note's log beside its tasks' (LEV-424):
 *
 *     - [[2026-12-18]]
 *         - 💬 11:02 Three fields at most
 *             - and a second line
 */
export interface ProjectComment {
  /** `YYYY-MM-DD` */
  date: string
  /** `HH:MM` */
  time: string
  text: string
}

const COMMENT_LINE = /^(?:\t| {4})- 💬 (\d{2}:\d{2}) (.*)$/u

function formatComment({ time, text }: ProjectComment): string[] {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  return lines.map((line, index) => (index === 0 ? `    - 💬 ${time} ${line}` : `        - ${line}`))
}

interface FoundComment extends ProjectComment {
  start: number
  end: number
}

function commentsIn(date: string, lines: string[]): FoundComment[] {
  return lines.flatMap((line, start) => {
    const match = COMMENT_LINE.exec(line)
    if (!match) return []
    const end = endOfTaskSubLines(lines, start + 1)
    const more = lines.slice(start + 1, end).map((sub) => sub.trim().replace(/^- /, '')).filter(Boolean)
    return [{ date, time: match[1], text: [match[2].trim(), ...more].join('\n'), start, end }]
  })
}

/** The project's own comments in its note, oldest first. */
export function readProjectComments(content: string): ProjectComment[] {
  const section = findLogSection(content)
  if (!section.exists) return []
  return parseLogBody(splitLogSection(content, section.position).body)
    .blocks.flatMap(({ date, text }) => commentsIn(date, text.split('\n')))
    .map(({ date, time, text }) => ({ date, time, text }))
    .sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`))
}

export function addProjectComment(logBody: string, comment: ProjectComment, options: LogBodyOptions = {}): LogMutationResult {
  const lines = formatComment(comment)
  if (lines.length === 0) return { body: logBody, changed: false }
  const parsed = parseLogBody(logBody)
  const block = parsed.blocks.find(({ date }) => date === comment.date)
  if (block) block.text = [block.text.trimEnd(), ...lines].join('\n')
  else insertDateBlock(parsed.blocks, comment.date, [`- [[${comment.date}]]`, ...lines].join('\n'))
  return { body: serializeLogBody(parsed, Boolean(options.hasAfter)), changed: true }
}

/** Takes the comment out, and its day with it when nothing else is on it. */
export function removeProjectComment(logBody: string, comment: ProjectComment, options: LogBodyOptions = {}): LogMutationResult {
  const parsed = parseLogBody(logBody)
  for (const block of parsed.blocks) {
    if (block.date !== comment.date) continue
    const lines = block.text.split('\n')
    const found = commentsIn(block.date, lines).find(({ time, text }) => time === comment.time && text === comment.text)
    if (!found) continue
    lines.splice(found.start, found.end - found.start)
    block.text = lines.join('\n').trimEnd()
    if (!lines.slice(1).some((line) => line.trim())) parsed.blocks.splice(parsed.blocks.indexOf(block), 1)
    return { body: serializeLogBody(parsed, Boolean(options.hasAfter)), changed: true }
  }
  return { body: logBody, changed: false }
}
