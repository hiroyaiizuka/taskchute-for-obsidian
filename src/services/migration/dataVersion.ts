/**
 * The version number a data file carries: 0 when it has none (written before
 * numbering), null when what is there is not a version. "1.0", as the day
 * state has always been marked, is 1.
 */
export function dataVersionOf(value: unknown): number | null {
  if (value === undefined || value === null) return 0
  if (typeof value === 'number') return Number.isInteger(value) && value >= 0 ? value : null
  if (typeof value !== 'string') return null
  const match = /^(\d+)(?:\.\d+)*$/u.exec(value.trim())
  return match ? Number(match[1]) : null
}
