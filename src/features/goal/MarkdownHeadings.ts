/**
 * Markdown headings as goal notes have them: an ATX heading inside a fenced
 * code block is code, not a section.
 */

// Only backtick fences forbid backticks in the info string.
const FENCE = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/
const CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t\r]*$/
const LEGACY = /^ {0,3}(`{3,}|~{3,})/

const ITEM = /^( {0,3}(?:[-+*]|\d{1,9}[.)]))( +|(?=\r?$))/
const RULE = /^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,})\r?$/

/** Per line, whether it sits in a fenced code block (the fences included). */
export function fencedLines(lines: readonly string[], open = FENCE, close = CLOSE): boolean[] {
  return scanFences(lines, open, close).fenced
}

function scanFences(lines: readonly string[], open = FENCE, close = CLOSE, lists = open !== LEGACY, strict = false) {
  const fenced: boolean[] = []
  const indents = [0]
  let ambiguous = false
  let fence: string | null = null
  let closingLine = -1
  let flatOpener = false
  for (const [index, original] of lines.entries()) {
    let line = original
    if (lists && line.trim()) {
      if (line.includes('\t')) line = line.replace(/^[ \t]+/, ws =>
        ' '.repeat([...ws].reduce((col, c) => col + (c === '\t' ? 4 - col % 4 : 1), 0)))
      const indent = line.search(/[^ ]/)
      // A fence recognized without the list prefix can span blank lines in pasted code.
      if (!strict && fence && index > closingLine && indent < indents[indents.length - 1]) {
        for (let i = index; i < lines.length && (flatOpener || lines[i].trim()); i++) {
          if (!close.exec(lines[i].trimStart())?.[1].startsWith(fence)) continue
          closingLine = i
          break
        }
      }
      while (index > closingLine && indent < indents[indents.length - 1]) {
        indents.pop()
        fence = null
      }
      line = line.slice(Math.min(indent, indents[indents.length - 1]))
      while (!fence && !RULE.test(line)) {
        const item = ITEM.exec(line)
        if (!item) break
        const spaces = item[2].length
        const width = item[1].length + (spaces > 4 || !line.slice(item[0].length).trim() ? 1 : spaces)
        indents.push(indents[indents.length - 1] + width)
        line = line.slice(width)
      }
    }
    const marker: string | undefined = (fence ? close : open).exec(line)?.[1]
    if (fence) {
      fenced.push(true)
      if (marker && marker[0] === fence[0] && marker.length >= fence.length) fence = null
      else if (open.exec(line)?.[1].startsWith(fence)) ambiguous = true
      continue
    }
    if (marker) {
      fence = marker
      flatOpener = open.test(original)
    }
    fenced.push(marker !== undefined)
  }
  return { fenced, ambiguous, openAtEnd: fence !== null && indents.length === 1 }
}

/** The ATX headings of a note, by line, outside fenced code. */
export function headingLines(lines: readonly string[], mode: 'current' | 'flat' | 'legacy' | 'strict' | 'raw' = 'current'): { index: number; level: number; text: string }[] {
  const fenced = mode === 'raw' ? [] : scanFences(lines, FENCE, CLOSE, mode === 'current' || mode === 'strict', mode === 'strict').fenced
  const legacy = mode === 'legacy' ? fencedLines(lines, LEGACY, LEGACY) : null
  const found: { index: number; level: number; text: string }[] = []
  for (const [index, line] of lines.entries()) {
    if (fenced[index] && (!legacy || legacy[index])) continue
    const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line)
    if (heading) found.push({ index, level: heading[1].length, text: heading[2].trim() })
  }
  return found
}

/** Whether the last fenced block of `lines` is left open. */
export function endsInOpenFence(lines: readonly string[], includeAmbiguous = false): boolean {
  const { fenced, openAtEnd, ambiguous } = scanFences(lines)
  return openAtEnd || (includeAmbiguous && (ambiguous || headingLines(lines, 'flat').some(h => fenced[h.index])))
}
