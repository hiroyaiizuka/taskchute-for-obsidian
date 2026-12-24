export interface DiffLine {
  kind: 'added' | 'removed' | 'same'
  text: string
}

/** Above this many cells the table would take too long: the texts are then shown one after the other. */
const MAX_CELLS = 250_000

/** What changed between two texts, line by line (longest common subsequence). */
export function lineDiff(before: string, after: string): DiffLine[] {
  const old = before === '' ? [] : before.split('\n')
  const now = after === '' ? [] : after.split('\n')
  const removed = (text: string): DiffLine => ({ kind: 'removed', text })
  const added = (text: string): DiffLine => ({ kind: 'added', text })
  if (old.length * now.length > MAX_CELLS) return [...old.map(removed), ...now.map(added)]

  // common[i][j]: how many lines old[i…] and now[j…] have in common.
  const common = Array.from({ length: old.length + 1 }, () => new Array<number>(now.length + 1).fill(0))
  for (let i = old.length - 1; i >= 0; i -= 1) {
    for (let j = now.length - 1; j >= 0; j -= 1) {
      common[i][j] = old[i] === now[j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1])
    }
  }
  const lines: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < old.length && j < now.length) {
    if (old[i] === now[j]) {
      lines.push({ kind: 'same', text: old[i] })
      i += 1
      j += 1
    } else if (common[i + 1][j] >= common[i][j + 1]) {
      lines.push(removed(old[i]))
      i += 1
    } else {
      lines.push(added(now[j]))
      j += 1
    }
  }
  return [...lines, ...old.slice(i).map(removed), ...now.slice(j).map(added)]
}
