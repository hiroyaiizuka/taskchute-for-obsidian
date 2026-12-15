import { TFile, normalizePath, type App } from 'obsidian'
import { readWikilinkPath } from '@/utils/wikilink'
import { stripFrontmatter } from '../instructions/ProjectInstructionsConfig'
import { ProjectInstructionsStore, roomName } from '../instructions/ProjectInstructionsStore'

type StoreApp = Pick<App, 'vault' | 'metadataCache' | 'fileManager'>

/**
 * LEV-422: a project's memory — `MEMORY.md` in its AI room, linked from the
 * project note with `ai_memory`. People write in it freely. Each AI of the
 * project gets it as "reference memory" after the instructions; after an AI
 * task, the AI may propose a few lines, which TaskChute appends under its own
 * heading. TaskChute only ever adds lines there: it never changes or removes
 * a line a person wrote.
 */
export const MEMORY_FILE = 'MEMORY.md'
export const MEMORY_LINK_KEY = 'ai_memory'

/** The heading TaskChute writes the AI's lines under, in every language it writes. */
export const AI_MEMORY_HEADINGS = ['AI が書き足したこと', 'Added by AI']

export class ProjectMemoryStore {
  private readonly instructions: ProjectInstructionsStore

  constructor(
    private readonly app: StoreApp,
    private readonly roomsRoot: string,
  ) {
    this.instructions = new ProjectInstructionsStore(app, roomsRoot)
  }

  /** The project's memory note, or null when it has none yet. */
  findNote(project: TFile): TFile | null {
    const linkpath = readWikilinkPath(this.app.metadataCache.getFileCache(project)?.frontmatter?.[MEMORY_LINK_KEY])
    if (linkpath) {
      const dest = this.app.metadataCache.getFirstLinkpathDest(linkpath, project.path)
      if (dest instanceof TFile) return dest
    }
    const found = this.app.vault.getAbstractFileByPath(this.defaultPath(project))
    return found instanceof TFile ? found : null
  }

  /** Where a new memory goes: beside the instructions when the project has a room. */
  private defaultPath(project: TFile): string {
    const agents = this.instructions.findNote(project)
    const folder = agents?.parent?.path ?? `${this.roomsRoot}/${roomName(project.basename)}`
    return normalizePath(`${folder}/${MEMORY_FILE}`)
  }

  /** The memory as written, without frontmatter; '' when none. */
  async read(project: TFile): Promise<string> {
    const note = this.findNote(project)
    if (!note) return ''
    return stripFrontmatter(await this.app.vault.cachedRead(note)).trim()
  }

  /** The memory note, made (and linked) when there is none. */
  async ensure(project: TFile, title: string): Promise<TFile> {
    const existing = this.findNote(project)
    const note = existing ?? (await this.create(project, title))
    const linked = readWikilinkPath(this.app.metadataCache.getFileCache(project)?.frontmatter?.[MEMORY_LINK_KEY])
    if (!linked) {
      await this.app.fileManager.processFrontMatter(project, (frontmatter: Record<string, unknown>) => {
        frontmatter[MEMORY_LINK_KEY] = `[[${note.path.replace(/\.md$/u, '')}]]`
      })
    }
    return note
  }

  private async create(project: TFile, title: string): Promise<TFile> {
    const path = this.defaultPath(project)
    const folder = path.slice(0, path.lastIndexOf('/'))
    const parts = folder.split('/')
    for (let i = 1; i <= parts.length; i += 1) {
      const current = parts.slice(0, i).join('/')
      if (!this.app.vault.getAbstractFileByPath(current)) await this.app.vault.createFolder(current)
    }
    return this.app.vault.create(path, `# ${title}\n\n`)
  }

  /** Appends the AI's lines (those not there yet); returns how many were added. */
  async appendAiLines(project: TFile, lines: readonly string[], options: { title: string; heading: string; date: string }): Promise<number> {
    const note = await this.ensure(project, options.title)
    let added = 0
    await this.app.vault.process(note, (content) => {
      const next = appendToAiSection(content, lines, options.heading, options.date)
      added = next.added
      return next.content
    })
    return added
  }
}

/**
 * The note with `lines` added at the end of the AI section (made at the end
 * of the note when missing), each as "- line (date)". Lines already in the
 * note anywhere are skipped. Nothing else in the note changes.
 */
export function appendToAiSection(
  content: string,
  lines: readonly string[],
  heading: string,
  date: string,
): { content: string; added: number } {
  const fresh = lines
    .map((line) => line.replace(/\s+/gu, ' ').trim())
    .filter((line, index, all) => line && all.indexOf(line) === index)
    .filter((line) => !content.includes(line))
  if (fresh.length === 0) return { content, added: 0 }
  const bullets = fresh.map((line) => `- ${line} (${date})`).join('\n')
  const rows = content.split('\n')
  const start = rows.findIndex((row) => {
    const match = /^##\s+(.+?)\s*$/u.exec(row)
    return match?.[1] !== undefined && AI_MEMORY_HEADINGS.includes(match[1])
  })
  if (start < 0) {
    const body = content.replace(/\s*$/u, '')
    return { content: `${body}${body ? '\n\n' : ''}## ${heading}\n\n${bullets}\n`, added: fresh.length }
  }
  let end = rows.length
  for (let i = start + 1; i < rows.length; i += 1) {
    if (/^#{1,2}\s/u.test(rows[i] ?? '')) {
      end = i
      break
    }
  }
  let insertAt = end
  while (insertAt > start + 1 && (rows[insertAt - 1] ?? '').trim() === '') insertAt -= 1
  const before = rows.slice(0, insertAt)
  const after = rows.slice(insertAt)
  const needsGap = insertAt === start + 1
  const merged = [...before, ...(needsGap ? [''] : []), bullets, ...(after.length > 0 && after[0]?.trim() !== '' ? [''] : []), ...after]
  let out = merged.join('\n')
  if (!out.endsWith('\n')) out += '\n'
  return { content: out, added: fresh.length }
}

export interface MemoryProposal {
  lines: string[]
}

/** Checks the AI's proposal: up to 5 short single lines of text; anything else is refused. */
export function validateMemoryProposal(value: unknown): MemoryProposal {
  const lines = (value as { lines?: unknown } | null)?.lines
  if (!Array.isArray(lines)) throw new Error('The proposal has no lines')
  if (lines.length > 5) throw new Error('Too many lines')
  const clean: string[] = []
  for (const line of lines) {
    if (typeof line !== 'string') throw new Error('A line is not text')
    const text = line.replace(/\s+/gu, ' ').trim()
    if (text.length > 200) throw new Error('A line is too long')
    if (/^#|^---/u.test(text)) throw new Error('A line looks like markup')
    if (text) clean.push(text)
  }
  return { lines: clean }
}

export const MEMORY_PROPOSAL_SCHEMA = {
  type: 'object',
  properties: {
    lines: { type: 'array', maxItems: 5, items: { type: 'string', maxLength: 200 } },
  },
  required: ['lines'],
} as const
