import { getFrontMatterInfo, parseYaml, type App, type TFile } from 'obsidian'
import { resolveTaskProjectFile } from './ProjectInstructionsProvider'

export type TaskLinkKey = 'project' | 'parent_task'

export interface TaskLink {
  value: string
  destination: string
  rest: string
}

/**
 * Obsidian can rewrite a link after the editor has renamed its target.
 * Compare the whole task except the destination, and require that the link
 * resolves to the same file on both sides of the move.
 */
export async function readTaskLink(
  app: App, task: TFile, target: TFile, key: TaskLinkKey,
): Promise<TaskLink | null> {
  try {
    const source = await app.vault.read(task)
    const { frontmatter } = getFrontMatterInfo(source)
    const line = frontmatter.split('\n').find(row => row.startsWith(key + ':'))
    if (!line) return null
    const match = /^(?:project|parent_task):[ \t]*(["']?)(\[\[([^\]#|\r\n]+)(?:[|#][^\]\r\n]*)?\]\])\1[ \t]*\r?$/.exec(line)
    if (!match) return null
    const fields = parseYaml(frontmatter) as Record<string, unknown>
    const [, , value, destination] = match
    if (fields[key] !== value || app.metadataCache.getFirstLinkpathDest(destination, task.path) !== target) return null
    if (key === 'project' && resolveTaskProjectFile(app, task.path, fields) !== target) return null
    const start = source.indexOf(frontmatter) + frontmatter.indexOf(line) + line.indexOf('[[') + 2
    return { value, destination, rest: source.slice(0, start) + source.slice(start + destination.length) }
  } catch {
    return null
  }
}
