/**
 * Markdown headings as goal notes have them: an ATX heading inside a fenced
 * code block is code, not a section.
 */

// Only backtick fences forbid backticks in the info string.
const FENCE = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/

/** Per line, whether it sits in a fenced code block (the fences included); an unclosed fence runs to the end. */
export function fencedLines(lines: readonly string[]): boolean[] {
  const fenced: boolean[] = []
  let fence: string | null = null
  for (const line of lines) {
    const marker = FENCE.exec(line)?.[1]
    if (fence) {
      fenced.push(true)
      if (marker && marker[0] === fence[0] && marker.length >= fence.length) fence = null
      continue
    }
    if (marker) fence = marker
    fenced.push(marker !== undefined)
  }
  return fenced
}

/** The ATX headings of a note, by line, outside fenced code. */
export function headingLines(lines: readonly string[]): { index: number; level: number; text: string }[] {
  const fenced = fencedLines(lines)
  const found: { index: number; level: number; text: string }[] = []
  for (const [index, line] of lines.entries()) {
    if (fenced[index]) continue
    const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line)
    if (heading) found.push({ index, level: heading[1].length, text: heading[2].trim() })
  }
  return found
}

/** Whether the last fenced block of `lines` is left open. */
export function endsInOpenFence(lines: readonly string[]): boolean {
  let fence: string | null = null
  for (const line of lines) {
    const marker = FENCE.exec(line)?.[1]
    if (!marker) continue
    if (!fence) fence = marker
    else if (marker[0] === fence[0] && marker.length >= fence.length) fence = null
  }
  return fence !== null
}
