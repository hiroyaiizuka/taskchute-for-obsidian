import { getFrontMatterInfo, parseYaml, type App, type TFile } from 'obsidian'
import type { RoutineFrontmatter } from '@/types'

/**
 * A rewrite can leave the metadata cache empty or still holding the previous project.
 * A note without YAML, or with an empty block, holds no fields: `{}` tells a removed
 * project apart from a block that cannot be parsed (`undefined`).
 */
export function parseFrontmatterFromContent(content: string): RoutineFrontmatter | undefined {
  const info = getFrontMatterInfo(content)
  if (!info.exists || info.frontmatter.trim() === '') return {} as RoutineFrontmatter
  try {
    const parsed: unknown = parseYaml(info.frontmatter)
    if (parsed === null || parsed === undefined) return {} as RoutineFrontmatter
    if (typeof parsed !== 'object' || Array.isArray(parsed)) return undefined
    return parsed as RoutineFrontmatter
  } catch {
    return undefined
  }
}

/** Only timers and comment saves need an up-to-date read outside the normal list load. */
export async function readTaskFrontmatter(
  app: Pick<App, 'vault' | 'metadataCache'>,
  file: TFile,
): Promise<RoutineFrontmatter | undefined> {
  try {
    const content = await app.vault.read?.(file)
    if (typeof content === 'string') return parseFrontmatterFromContent(content)
    return app.metadataCache.getFileCache(file)?.frontmatter as RoutineFrontmatter | undefined
  } catch {
    // A deleted or unreadable note must not redirect a comment to a stale project.
    return undefined
  }
}
