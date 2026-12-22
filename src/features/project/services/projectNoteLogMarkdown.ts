const LOG_SECTION_REGEX = /^#{1,2}\s+(ログ|log|Log|LOG)\s*$/im
const DATE_BLOCK_REGEX = /(?:^|\n)(- \[\[(\d{4}-\d{2}-\d{2})\]\][\s\S]*?)(?=\n- \[\[\d{4}-\d{2}-\d{2}\]\]|$)/g

export interface LogSectionLocation {
  exists: boolean
  position: number
}

export interface EnsureLogSectionResult extends LogSectionLocation {
  content: string
}

export interface SplitLogSectionResult {
  before: string
  body: string
  after: string
}

export interface LogMutationResult {
  body: string
  changed: boolean
}

export interface LogBodyOptions {
  hasAfter?: boolean
}

interface ParsedDateBlock {
  date: string
  text: string
}

interface ParsedLogBody {
  leadingWhitespace: string
  preamble: string
  blocks: ParsedDateBlock[]
}

export function findLogSection(content: string): LogSectionLocation {
  const match = content.match(LOG_SECTION_REGEX)
  if (match && typeof match.index === 'number') {
    return {
      exists: true,
      position: match.index + match[0].length,
    }
  }
  return { exists: false, position: -1 }
}

export function ensureLogSection(content: string, logHeading: string): EnsureLogSectionResult {
  const found = findLogSection(content)
  if (found.exists) {
    return { ...found, content }
  }
  const newContent = `${content.trimEnd()}\n\n${logHeading}\n`
  return {
    exists: false,
    position: newContent.length,
    content: newContent,
  }
}

export function splitLogSection(content: string, sectionPos: number): SplitLogSectionResult {
  const before = content.substring(0, sectionPos)
  const rest = content.substring(sectionPos)
  const nextHeadingMatch = rest.match(/^#{1,6}\s+/m)

  if (!nextHeadingMatch || typeof nextHeadingMatch.index !== 'number') {
    return { before, body: rest, after: '' }
  }

  const body = rest.substring(0, nextHeadingMatch.index)
  const after = rest.substring(nextHeadingMatch.index)
  return { before, body, after }
}

/** A comment's non-blank lines, the first as an entry and the rest as its children. */
function formatCommentEntry(raw: string, prefix: string): string[] {
  const lines = (typeof raw === 'string' ? raw : '')
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.trim().length > 0)
  return lines.map((line, index) =>
    index === 0 ? `        - ${prefix}${line}` : `            - ${line}`,
  )
}

export function formatExecutionCommentLines(raw: string): string[] {
  return formatCommentEntry(raw, '✓ ')
}

/** How a one-line post-execution comment was written before the ✓ mark. */
function formatLegacyExecutionCommentLines(raw: string): string[] {
  const lines = formatCommentEntry(raw, '')
  return lines.length === 1 ? lines : []
}

export function formatTimeHHMM(at: number): string {
  const date = new Date(at)
  const hours = String(date.getHours()).padStart(2, '0')
  const minutes = String(date.getMinutes()).padStart(2, '0')
  return `${hours}:${minutes}`
}

export function formatRunningCommentLines(at: number, raw: string): string[] {
  return formatCommentEntry(raw, `${formatTimeHHMM(at)} `)
}

function buildTaskLine(taskTitle: string): string {
  return `    - ${taskTitle}`
}

function isTaskLine(line: string): boolean {
  return /^(?:\t| {4})-\s+/.test(line)
}

function isCommentLine(line: string): boolean {
  return /^(?:\t{2}| {8})-\s+/.test(line)
}

function isTaskSubLine(line: string): boolean {
  return /^(?:\t{2,}| {8,})\S/.test(line)
}

/**
 * Where a task's lines end, from the line after the task: blank lines in
 * between still belong to it when more of its lines follow them.
 */
export function endOfTaskSubLines(lines: string[], start: number): number {
  let end = start
  for (let index = start; index < lines.length; index += 1) {
    if (isTaskSubLine(lines[index])) {
      end = index + 1
    } else if (lines[index].trim().length > 0) {
      break
    }
  }
  return end
}

function extractTaskTitle(line: string): string {
  const match = line.match(/^(?:\t| {4})-\s+(.*)$/)
  return match ? match[1] : line.trim()
}

function normalizeTaskTitle(title: string): string {
  return title.replace(/\s+/g, ' ').trim()
}

function normalizeSubLine(line: string): string {
  const trimmedEnd = line.trimEnd()
  const match = trimmedEnd.match(/^([ \t]*)(.*)$/)
  if (!match) return trimmedEnd
  const indent = match[1].replace(/\t/g, '    ')
  return `${indent}${match[2]}`
}

function parseCommentEntries(subLines: string[]): string[][] {
  const entries: string[][] = []
  for (const line of subLines) {
    if (isCommentLine(line) || entries.length === 0) {
      entries.push([line])
    } else {
      entries[entries.length - 1].push(line)
    }
  }
  return entries
}

function entriesMatch(a: string[], b: string[]): boolean {
  const left = a.filter((line) => line.trim().length > 0)
  const right = b.filter((line) => line.trim().length > 0)
  if (left.length !== right.length) return false
  return left.every((line, index) => normalizeSubLine(line) === normalizeSubLine(right[index]))
}

function flattenEntries(entries: string[][]): string[] {
  const result: string[] = []
  for (const entry of entries) {
    result.push(...entry)
  }
  return result
}

function appendTaskToLines(lines: string[], taskTitle: string, commentLines: string[]): string[] {
  const updatedLines = [...lines]
  let trailingBlankCount = 0
  for (let i = updatedLines.length - 1; i >= 0; i -= 1) {
    if (updatedLines[i].trim().length === 0) {
      trailingBlankCount += 1
    } else {
      break
    }
  }

  const trailingBlanks = trailingBlankCount > 0
    ? updatedLines.splice(updatedLines.length - trailingBlankCount, trailingBlankCount)
    : []

  updatedLines.push(buildTaskLine(taskTitle))
  updatedLines.push(...commentLines)
  updatedLines.push(...trailingBlanks)
  return updatedLines
}

function buildDateBlock(dateString: string, taskTitle: string, commentLines: string[]): string {
  return [`- [[${dateString}]]`, buildTaskLine(taskTitle), ...commentLines].join('\n')
}

export function parseLogBody(logBody: string): ParsedLogBody {
  const leadingWhitespaceMatch = logBody.match(/^\s*/)
  const leadingWhitespace = leadingWhitespaceMatch ? leadingWhitespaceMatch[0] : ''
  const core = logBody.slice(leadingWhitespace.length).trim()

  const blocks: ParsedDateBlock[] = []
  let preamble = ''

  if (core.length > 0) {
    DATE_BLOCK_REGEX.lastIndex = 0
    let match: RegExpExecArray | null
    let firstIndex: number | null = null
    while ((match = DATE_BLOCK_REGEX.exec(core)) !== null) {
      const blockStart = match.index + (match[0].startsWith('\n') ? 1 : 0)
      if (firstIndex === null) {
        firstIndex = blockStart
      }
      const [, text, date] = match
      blocks.push({ date, text: text.trimEnd() })
    }

    if (firstIndex === null) {
      preamble = core
    } else if (firstIndex > 0) {
      preamble = core.slice(0, firstIndex).trimEnd()
    }
  }

  return { leadingWhitespace, preamble, blocks }
}

export function serializeLogBody(parsed: ParsedLogBody, hasAfter: boolean): string {
  const parts: string[] = []
  if (parsed.preamble.length > 0) {
    parts.push(parsed.preamble.trimEnd())
  }
  for (const block of parsed.blocks) {
    parts.push(block.text.trimEnd())
  }

  if (parts.length === 0) {
    if (hasAfter) {
      return parsed.leadingWhitespace.includes('\n\n') ? parsed.leadingWhitespace : '\n\n'
    }
    return parsed.leadingWhitespace.includes('\n') ? parsed.leadingWhitespace : '\n'
  }

  const trailing = hasAfter ? '\n\n' : '\n'
  return `${parsed.leadingWhitespace}${parts.join('\n\n')}${trailing}`
}

export function insertDateBlock(blocks: ParsedDateBlock[], dateString: string, text: string): void {
  let insertIndex = blocks.findIndex((block) => dateString > block.date)
  if (insertIndex < 0) {
    insertIndex = blocks.length
  }
  blocks.splice(insertIndex, 0, { date: dateString, text })
}

function updateDateBlockAppend(original: string, taskTitle: string, commentLines: string[]): string {
  const lines = original.split('\n')
  const normalizedTarget = normalizeTaskTitle(taskTitle)
  const updatedLines: string[] = []
  let index = 0
  let replaced = false

  while (index < lines.length) {
    const line = lines[index]

    if (isTaskLine(line)) {
      const currentTitle = normalizeTaskTitle(extractTaskTitle(line))
      if (!replaced && currentTitle === normalizedTarget) {
        const end = endOfTaskSubLines(lines, index + 1)
        const existingComments = lines.slice(index + 1, end)
        index = end
        updatedLines.push(buildTaskLine(taskTitle))
        updatedLines.push(...existingComments, ...commentLines)
        replaced = true
        continue
      }
    }

    updatedLines.push(line)
    index += 1
  }

  const finalLines = replaced ? updatedLines : appendTaskToLines(updatedLines, taskTitle, commentLines)
  return finalLines.join('\n').trimEnd()
}

function updateDateBlockAddRunning(
  original: string,
  taskTitle: string,
  commentLines: string[],
): { text: string; changed: boolean } {
  const lines = original.split('\n')
  const normalizedTarget = normalizeTaskTitle(taskTitle)
  const updatedLines: string[] = []
  let index = 0
  let handled = false
  let changed = false

  while (index < lines.length) {
    const line = lines[index]

    if (isTaskLine(line)) {
      const currentTitle = normalizeTaskTitle(extractTaskTitle(line))
      if (!handled && currentTitle === normalizedTarget) {
        const end = endOfTaskSubLines(lines, index + 1)
        const subLines = lines.slice(index + 1, end)
        index = end
        const entries = parseCommentEntries(subLines)
        const alreadyExists = entries.some((entry) => entriesMatch(entry, commentLines))
        updatedLines.push(buildTaskLine(taskTitle))
        if (alreadyExists) {
          updatedLines.push(...subLines)
        } else {
          updatedLines.push(...subLines, ...commentLines)
          changed = true
        }
        handled = true
        continue
      }
    }

    updatedLines.push(line)
    index += 1
  }

  if (!handled) {
    const finalLines = appendTaskToLines(updatedLines, taskTitle, commentLines)
    return { text: finalLines.join('\n').trimEnd(), changed: true }
  }

  return {
    text: changed ? updatedLines.join('\n').trimEnd() : original.trimEnd(),
    changed,
  }
}

/** Replaces the entry `previousLines` under the task; unchanged when it is not there. */
function replaceInDateBlock(
  original: string,
  taskTitle: string,
  previousLines: string[],
  nextLines: string[],
): { text: string; changed: boolean } {
  const lines = original.split('\n')
  const normalizedTarget = normalizeTaskTitle(taskTitle)
  const updatedLines: string[] = []
  let index = 0
  let replaced = false

  while (index < lines.length) {
    const line = lines[index]

    if (!replaced && isTaskLine(line) && normalizeTaskTitle(extractTaskTitle(line)) === normalizedTarget) {
      const end = endOfTaskSubLines(lines, index + 1)
      const subLines = lines.slice(index + 1, end)
      index = end
      const entries = parseCommentEntries(subLines)
      const matchIdx = entries.findIndex((entry) => entriesMatch(entry, previousLines))
      if (matchIdx >= 0) {
        const trailingBlanks = entries[matchIdx].filter((entryLine) => entryLine.trim().length === 0)
        entries[matchIdx] = [...nextLines, ...trailingBlanks]
        updatedLines.push(buildTaskLine(taskTitle), ...flattenEntries(entries))
        replaced = true
      } else {
        updatedLines.push(line, ...subLines)
      }
      continue
    }

    updatedLines.push(line)
    index += 1
  }

  return replaced
    ? { text: updatedLines.join('\n').trimEnd(), changed: true }
    : { text: original.trimEnd(), changed: false }
}

function updateDateBlockReplaceRunning(
  original: string,
  taskTitle: string,
  previousLines: string[],
  nextLines: string[],
): { text: string; changed: boolean } {
  if (entriesMatch(previousLines, nextLines)) {
    return { text: original.trimEnd(), changed: false }
  }
  const replaced = replaceInDateBlock(original, taskTitle, previousLines, nextLines)
  if (replaced.changed) return replaced
  // The previous text was not in the note: add `nextLines` without duplicating.
  return updateDateBlockAddRunning(original, taskTitle, nextLines)
}

function updateDateBlockRemoveRunning(
  original: string,
  taskTitle: string,
  targetLines: string[],
): { text: string; changed: boolean; empty: boolean } {
  const lines = original.split('\n')
  const normalizedTarget = normalizeTaskTitle(taskTitle)
  const updatedLines: string[] = []
  let index = 0
  let removed = false

  while (index < lines.length) {
    const line = lines[index]

    if (isTaskLine(line)) {
      const currentTitle = normalizeTaskTitle(extractTaskTitle(line))
      if (!removed && currentTitle === normalizedTarget) {
        const end = endOfTaskSubLines(lines, index + 1)
        const subLines = lines.slice(index + 1, end)
        index = end
        const entries = parseCommentEntries(subLines)
        const matchIdx = entries.findIndex((entry) => entriesMatch(entry, targetLines))
        if (matchIdx >= 0) {
          entries.splice(matchIdx, 1)
          if (entries.some((entry) => entry.some((entryLine) => entryLine.trim().length > 0))) {
            updatedLines.push(line)
            updatedLines.push(...flattenEntries(entries))
          }
          removed = true
        } else {
          updatedLines.push(line)
          updatedLines.push(...subLines)
        }
        continue
      }
    }

    updatedLines.push(line)
    index += 1
  }

  if (!removed) {
    return { text: original.trimEnd(), changed: false, empty: false }
  }

  const hasRemainingContent = updatedLines.slice(1).some((line) => line.trim().length > 0)
  if (!hasRemainingContent) {
    return { text: '', changed: true, empty: true }
  }

  return { text: updatedLines.join('\n').trimEnd(), changed: true, empty: false }
}

export function upsertLogEntry(
  logBody: string,
  dateString: string,
  taskTitle: string,
  commentLines: string[],
  options: LogBodyOptions = {},
): string {
  const parsed = parseLogBody(logBody)

  if (parsed.blocks.length === 0) {
    const newBlock = buildDateBlock(dateString, taskTitle, commentLines)
    parsed.blocks.push({ date: dateString, text: newBlock })
    return serializeLogBody(parsed, Boolean(options.hasAfter))
  }

  const existingIndex = parsed.blocks.findIndex((block) => block.date === dateString)
  if (existingIndex >= 0) {
    parsed.blocks[existingIndex].text = updateDateBlockAppend(
      parsed.blocks[existingIndex].text,
      taskTitle,
      commentLines,
    )
  } else {
    insertDateBlock(parsed.blocks, dateString, buildDateBlock(dateString, taskTitle, commentLines))
  }

  return serializeLogBody(parsed, Boolean(options.hasAfter))
}

export function addRunningLogEntry(
  logBody: string,
  dateString: string,
  taskTitle: string,
  commentLines: string[],
  options: LogBodyOptions = {},
): LogMutationResult {
  if (commentLines.length === 0) {
    return { body: logBody, changed: false }
  }

  const parsed = parseLogBody(logBody)
  const existingIndex = parsed.blocks.findIndex((block) => block.date === dateString)

  if (existingIndex >= 0) {
    const result = updateDateBlockAddRunning(
      parsed.blocks[existingIndex].text,
      taskTitle,
      commentLines,
    )
    if (!result.changed) {
      return { body: logBody, changed: false }
    }
    parsed.blocks[existingIndex].text = result.text
  } else {
    insertDateBlock(parsed.blocks, dateString, buildDateBlock(dateString, taskTitle, commentLines))
  }

  return {
    body: serializeLogBody(parsed, Boolean(options.hasAfter)),
    changed: true,
  }
}

export function updateRunningLogEntry(
  logBody: string,
  dateString: string,
  taskTitle: string,
  previousLines: string[],
  nextLines: string[],
  options: LogBodyOptions = {},
): LogMutationResult {
  if (nextLines.length === 0) {
    return removeRunningLogEntry(logBody, dateString, taskTitle, previousLines, options)
  }
  if (entriesMatch(previousLines, nextLines)) {
    return { body: logBody, changed: false }
  }

  const parsed = parseLogBody(logBody)
  const existingIndex = parsed.blocks.findIndex((block) => block.date === dateString)

  if (existingIndex >= 0) {
    const result = updateDateBlockReplaceRunning(
      parsed.blocks[existingIndex].text,
      taskTitle,
      previousLines,
      nextLines,
    )
    if (!result.changed) {
      return { body: logBody, changed: false }
    }
    parsed.blocks[existingIndex].text = result.text
  } else {
    insertDateBlock(parsed.blocks, dateString, buildDateBlock(dateString, taskTitle, nextLines))
  }

  return {
    body: serializeLogBody(parsed, Boolean(options.hasAfter)),
    changed: true,
  }
}

export function removeRunningLogEntry(
  logBody: string,
  dateString: string,
  taskTitle: string,
  targetLines: string[],
  options: LogBodyOptions = {},
): LogMutationResult {
  if (targetLines.length === 0) {
    return { body: logBody, changed: false }
  }

  const parsed = parseLogBody(logBody)
  const existingIndex = parsed.blocks.findIndex((block) => block.date === dateString)
  if (existingIndex < 0) {
    return { body: logBody, changed: false }
  }

  const result = updateDateBlockRemoveRunning(
    parsed.blocks[existingIndex].text,
    taskTitle,
    targetLines,
  )
  if (!result.changed) {
    return { body: logBody, changed: false }
  }

  if (result.empty) {
    parsed.blocks.splice(existingIndex, 1)
  } else {
    parsed.blocks[existingIndex].text = result.text
  }

  return {
    body: serializeLogBody(parsed, Boolean(options.hasAfter)),
    changed: true,
  }
}

/**
 * A post-execution comment written or rewritten (LEV-462): the earlier one,
 * with or without the ✓ it got later, is replaced in place; with none to
 * replace the new one is added; an emptied one is removed.
 */
export function setExecutionCommentEntry(
  logBody: string,
  dateString: string,
  taskTitle: string,
  previousText: string | undefined,
  nextText: string,
  options: LogBodyOptions = {},
): LogMutationResult {
  const nextLines = formatExecutionCommentLines(nextText)
  const previousCandidates = previousText
    ? [formatExecutionCommentLines(previousText), formatLegacyExecutionCommentLines(previousText)]
        .filter((lines) => lines.length > 0)
    : []

  if (nextLines.length === 0) {
    for (const previousLines of previousCandidates) {
      const removed = removeRunningLogEntry(logBody, dateString, taskTitle, previousLines, options)
      if (removed.changed) return removed
    }
    return { body: logBody, changed: false }
  }

  if (previousCandidates.some((previousLines) => entriesMatch(previousLines, nextLines))) {
    return { body: logBody, changed: false }
  }

  const parsed = parseLogBody(logBody)
  const block = parsed.blocks.find((candidate) => candidate.date === dateString)
  if (block) {
    for (const previousLines of previousCandidates) {
      const replaced = replaceInDateBlock(block.text, taskTitle, previousLines, nextLines)
      if (replaced.changed) {
        block.text = replaced.text
        return { body: serializeLogBody(parsed, Boolean(options.hasAfter)), changed: true }
      }
    }
  }

  return {
    body: upsertLogEntry(logBody, dateString, taskTitle, nextLines, options),
    changed: true,
  }
}
