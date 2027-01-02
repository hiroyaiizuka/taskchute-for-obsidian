export const TASK_ID_FRONTMATTER_KEY = 'taskId'
const LEGACY_TASK_ID_KEYS = ['taskchuteId'] as const

function readTaskIdValue(frontmatter: Record<string, unknown>, key: string): string | undefined {
  const raw = frontmatter[key]
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

export function syncTaskIdFrontmatter(frontmatter: Record<string, unknown>, taskId: string): void {
  frontmatter[TASK_ID_FRONTMATTER_KEY] = taskId
  for (const legacyKey of LEGACY_TASK_ID_KEYS) {
    // Remove legacy keys (always different from current key by design)
    delete frontmatter[legacyKey]
  }
}

export function extractTaskIdFromFrontmatter(frontmatter?: Record<string, unknown>): string | undefined {
  if (!frontmatter) return undefined
  const primary = readTaskIdValue(frontmatter, TASK_ID_FRONTMATTER_KEY)
  if (primary) {
    return primary
  }
  for (const legacyKey of LEGACY_TASK_ID_KEYS) {
    const legacy = readTaskIdValue(frontmatter, legacyKey)
    if (legacy) {
      return legacy
    }
  }
  return undefined
}
