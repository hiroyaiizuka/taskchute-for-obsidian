import { getFrontMatterInfo, parseYaml, type App, type TFile } from 'obsidian'
import { resolveTaskProjectFile } from './ProjectInstructionsProvider'

export interface TaskProjectLink {
  destination: string
  rest: string
}

/**
 * A failed project rename can be followed by Obsidian updating a task's
 * project link. Keep every byte except that link's destination for comparison.
 * An ambiguous link, unreadable task or different project is not evidence.
 */
export async function taskProjectLink(app: App, task: TFile, project: TFile): Promise<TaskProjectLink | null> {
  try {
    const source = await app.vault.read(task)
    const { frontmatter } = getFrontMatterInfo(source)
    const match = /^project:[ \t]*(["']?)(\[\[([^\]#|\r\n]+)(?:[|#][^\]\r\n]*)?\]\])\1[ \t]*\r?$/m.exec(frontmatter)
    if (!match) return null
    const fields = parseYaml(frontmatter) as Record<string, unknown>
    const [, , link, destination] = match
    if (fields.project !== link || resolveTaskProjectFile(app, task.path, fields) !== project
      || app.metadataCache.getFirstLinkpathDest(destination, task.path) !== project) return null
    const start = source.indexOf(frontmatter) + match.index + match[0].indexOf('[[') + 2
    return { destination, rest: source.slice(0, start) + source.slice(start + destination.length) }
  } catch {
    return null
  }
}
