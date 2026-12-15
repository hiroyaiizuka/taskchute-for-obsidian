import { TFile, normalizePath, type App } from 'obsidian'
import {
  PROJECT_INSTRUCTIONS_LINK_KEY,
  isProjectInstructionsFrontmatter,
  pickFreeFolderPath,
  readProjectInstructionsLink,
  splitFrontmatter,
  stripFrontmatter,
} from './ProjectInstructionsConfig'

type CheckInstructions = (frontmatter?: Record<string, unknown>) => TFile | null

interface RoomRenameGuard {
  check(frontmatter?: Record<string, unknown>): void
  moved(path: string): void
  linked(path: string): void
}

type StoreApp = Pick<App, 'vault' | 'metadataCache' | 'fileManager'>

/** Where the AI rooms live when no PathService is at hand. */
export const DEFAULT_AI_ROOMS_ROOT = 'TaskChute/AI/Projects'
export const ROOM_INSTRUCTIONS_FILE = 'AGENTS.md'
export const ROOM_CLAUDE_FILE = 'CLAUDE.md'
export const ROOM_SOURCES_FOLDER = 'sources'
/** CLAUDE.md only points Claude Code at AGENTS.md, so the rules live in one place. */
export const ROOM_CLAUDE_CONTENT = '@AGENTS.md\n'

/**
 * A project's "AI room":
 * `<rooms root>/<project name>/` with
 *
 * - `AGENTS.md` – the instructions a person writes for the project's AI;
 * - `CLAUDE.md` – `@AGENTS.md`, so Claude Code reads the same rules;
 * - `sources/` – material the AI may read.
 *
 * The project note points at AGENTS.md with `ai_instructions`. Which room
 * belongs to which project is decided by that link, never by the folder name;
 * the name is only for people. A room is made the first time instructions
 * are saved, and follows its project's renames.
 *
 * Before the rooms, the instructions lived in a note beside the project
 * ("<name> の指示", `taskchute_kind: project-instructions`). Such a note keeps
 * working until it is moved into a room (`migrate`).
 */
/** Only one caller moves the room and writes its new link. */
const editorRenames = new WeakMap<TFile, string>()
const followingRooms = new WeakMap<TFile, Promise<void>>()
/** The folder already moved. Only the link to this exact note still needs saving. */
const pendingLinks = new WeakMap<TFile, { project: TFile; oldBasename: string; path: string }>()
/**
 * The save or move running for each project. The startup migration and an
 * edit can both reach one project's old note; run one after the other, so
 * the second sees the room the first made instead of making its own.
 */
const projectQueues = new Map<string, Promise<unknown>>()

function inProjectQueue<T>(projectPath: string, work: () => Promise<T>): Promise<T> {
  const previous = projectQueues.get(projectPath) ?? Promise.resolve()
  const next = previous.catch(() => undefined).then(work)
  const settled = next.catch(() => undefined)
  projectQueues.set(projectPath, settled)
  void settled.then(() => {
    if (projectQueues.get(projectPath) === settled) projectQueues.delete(projectPath)
  })
  return next
}

export class ProjectInstructionsStore {
  private readonly roomsRoot: string

  constructor(
    private readonly app: StoreApp,
    roomsRoot: string = DEFAULT_AI_ROOMS_ROOT,
  ) {
    this.roomsRoot = normalizePath(roomsRoot)
  }

  /** The note holding the project's instructions, or null when it has none (yet). */
  findNote(projectFile: TFile): TFile | null {
    const frontmatter = this.app.metadataCache.getFileCache(projectFile)?.frontmatter
    const linkpath = readProjectInstructionsLink(frontmatter)
    if (!linkpath) return null
    const dest = this.app.metadataCache.getFirstLinkpathDest(linkpath, projectFile.path)
    return dest instanceof TFile ? dest : null
  }

  /**
   * Whether the project has instructions that a run would get: a linked note
   * with something under its frontmatter. An emptied note keeps its link
   * (see save), so the link alone does not count. Read from the metadata
   * cache, so it can run while a list is drawn.
   */
  hasInstructions(projectFile: TFile): boolean {
    const note = this.findNote(projectFile)
    if (!note) return false
    const sections = this.app.metadataCache.getFileCache(note)?.sections
    // Not indexed yet: trust the link rather than hide instructions.
    if (!sections) return true
    return sections.some((section) => section.type !== 'yaml')
  }

  /** The instructions as written, without any frontmatter; '' when none. */
  async read(projectFile: TFile): Promise<string> {
    const note = this.findNote(projectFile)
    if (!note) return ''
    return stripFrontmatter(await this.app.vault.cachedRead(note)).trim()
  }

  /**
   * Saves `text` as the project's instructions. Empty text with no room yet
   * makes nothing; empty text with a room empties AGENTS.md (the room and the
   * link stay, so the next save writes to the same place). An old
   * instructions note is moved into a room first.
   */
  save(projectFile: TFile, text: string, check?: CheckInstructions): Promise<TFile | null> {
    return inProjectQueue(projectFile.path, () => this.saveNow(projectFile, text, check))
  }

  private async saveNow(projectFile: TFile, text: string, check?: CheckInstructions): Promise<TFile | null> {
    // Both the per-project queue and Vault.process may wait for other writers.
    // An editor supplies the exact note it read (including null). After a
    // room move the cache may still point at its old, now empty path.
    const body = text.trim()
    let note = check ? check() : this.findNote(projectFile)
    const migrating = note && this.isLegacyNote(note)
    if (migrating) note = await this.migrateNow(projectFile, check)
    if (note) {
      const path = note.path
      await this.app.vault.process(note, (content) => {
        if (!migrating) check?.()
        if (check && this.app.vault.getAbstractFileByPath(path) !== note) throw new Error('Instructions changed')
        return replaceBody(content, body)
      })
      return note
    }
    if (!body) return null
    return this.createRoom(projectFile, `${body}\n`, check)
  }

  /**
   * Moves an old instructions note into a new AI room: its text (and any
   * frontmatter of the person's own) goes to AGENTS.md, the project's link
   * is pointed there, and the old note goes to the trash. Returns the new
   * AGENTS.md, or the note as it is when there is nothing to move.
   */
  migrate(projectFile: TFile): Promise<TFile | null> {
    return inProjectQueue(projectFile.path, () => this.migrateNow(projectFile))
  }

  private async migrateNow(projectFile: TFile, check?: CheckInstructions): Promise<TFile | null> {
    const old = this.findNote(projectFile)
    if (!old || !this.isLegacyNote(old)) return old
    const content = await this.app.vault.read(old)
    check?.()
    const agents = await this.createRoom(projectFile, legacyToAgents(content), check)
    try {
      await this.app.fileManager.trashFile(old)
    } catch (error) {
      // Undo, so the old note stays the instructions and the move is tried
      // again next time, rather than leaving it behind unlinked.
      await this.app.fileManager.processFrontMatter(projectFile, (frontmatter: Record<string, unknown>) => {
        frontmatter[PROJECT_INSTRUCTIONS_LINK_KEY] = `[[${old.path.replace(/\.md$/, '')}]]`
      })
      if (agents.parent) {
        await this.app.fileManager.trashFile(agents.parent).catch((cleanup: unknown) => {
          console.warn('[ProjectInstructions] Could not remove the unused AI room', cleanup)
        })
      }
      throw error
    }
    return agents
  }

  /** Whether the project still keeps its instructions in an old note. */
  needsMigration(projectFile: TFile): boolean {
    const note = this.findNote(projectFile)
    return note !== null && this.isLegacyNote(note)
  }

  /** The editor will explicitly move the room with its draft checks. Don't
   * let the synchronous vault rename event race it with an unguarded move. */
  async renameFromEditor(project: TFile, work: () => Promise<void>): Promise<void> {
    if (editorRenames.has(project)) throw new Error('Project rename in progress')
    editorRenames.set(project, project.basename)
    try {
      await work()
    } finally {
      editorRenames.delete(project)
    }
  }

  /**
   * After a project note was renamed, gives its room the matching name
   * (with " 2", … when that name is taken). Obsidian updates the links.
   * A room the person renamed by hand keeps the name they chose.
   */
  async followProjectRename(
    projectFile: TFile, oldBasename: string, knownNote?: TFile | null,
    guard?: RoomRenameGuard,
  ): Promise<void> {
    if (knownNote === undefined && editorRenames.get(projectFile) === oldBasename) return
    // `knownNote`: the room's AGENTS.md when the caller has just written it
    // and the project's link to it may not be indexed yet.
    const note = knownNote === undefined ? this.findNote(projectFile) : knownNote
    if (!note || !this.isRoomNote(note)) return
    const running = followingRooms.get(note)
    if (running) return running
    const work = this.moveAndLinkRoom(projectFile, oldBasename, note, guard)
    followingRooms.set(note, work)
    try {
      await work
    } finally {
      followingRooms.delete(note)
    }
  }

  private async moveAndLinkRoom(projectFile: TFile, oldBasename: string, note: TFile, guard?: RoomRenameGuard): Promise<void> {
    const pending = pendingLinks.get(note)
    if (pending?.project === projectFile && pending.oldBasename === oldBasename) {
      return this.linkMovedRoom(projectFile, note, pending.path, guard)
    }
    const room = note.parent
    if (!room) return
    const name = room.path.split('/').pop() ?? ''
    const oldName = roomName(oldBasename)
    if (!isGeneratedName(name, oldName)) return
    const target = pickFreeFolderPath(this.roomsRoot, roomName(projectFile.basename), (path) => {
      const found = this.app.vault.getAbstractFileByPath(path)
      return found !== null && found !== room
    })
    if (target === room.path) return
    // vault.rename does not rewrite the project's link to the room.
    guard?.check()
    await this.app.vault.rename(room, target)
    const path = `${target}/${ROOM_INSTRUCTIONS_FILE}`
    pendingLinks.set(note, { project: projectFile, oldBasename, path })
    guard?.moved(path)
    await this.linkMovedRoom(projectFile, note, path, guard)
  }

  private async linkMovedRoom(projectFile: TFile, note: TFile, path: string, guard?: RoomRenameGuard): Promise<void> {
    if (note.path !== path || this.app.vault.getAbstractFileByPath(path) !== note) throw new Error('Instructions changed')
    await this.app.fileManager.processFrontMatter(projectFile, (frontmatter: Record<string, unknown>) => {
      guard?.check(frontmatter)
      frontmatter[PROJECT_INSTRUCTIONS_LINK_KEY] = `[[${path.replace(/\.md$/, '')}]]`
    })
    guard?.linked(path)
    pendingLinks.delete(note)
  }

  /** Whether `file` is an old instructions note (to leave it out of project lists). */
  isInstructionsNote(file: TFile): boolean {
    return this.isLegacyNote(file)
  }

  /** Whether `file` is the AGENTS.md of a room under the rooms root. */
  isRoomNote(file: TFile): boolean {
    return file.path.startsWith(`${this.roomsRoot}/`) && file.path.endsWith(`/${ROOM_INSTRUCTIONS_FILE}`)
  }

  private isLegacyNote(file: TFile): boolean {
    return isProjectInstructionsFrontmatter(this.app.metadataCache.getFileCache(file)?.frontmatter)
  }

  /** Makes `<root>/<name>/` with AGENTS.md, CLAUDE.md and sources/, and links it. */
  private async createRoom(projectFile: TFile, agentsContent: string, check?: CheckInstructions): Promise<TFile> {
    const vault = this.app.vault
    const folder = pickFreeFolderPath(
      this.roomsRoot,
      roomName(projectFile.basename),
      (path) => vault.getAbstractFileByPath(path) !== null,
    )
    await this.ensureFolder(folder)
    const made = vault.getAbstractFileByPath(folder)
    const path = `${folder}/${ROOM_INSTRUCTIONS_FILE}`
    const created: { file: TFile; path: string; version: number; content: string }[] = []
    const create = async (key: string, content: string) => {
      const file = await vault.create(key, content)
      created.push({ file, path: key, version: file.stat?.mtime, content })
      return file
    }
    try {
      check?.()
      const agents = await create(path, agentsContent)
      const version = agents.stat?.mtime
      const ownsRoom = () => vault.getAbstractFileByPath(path) === agents && agents.path === path && agents.stat?.mtime === version
      if (!vault.getAbstractFileByPath(`${folder}/${ROOM_CLAUDE_FILE}`)) {
        await create(`${folder}/${ROOM_CLAUDE_FILE}`, ROOM_CLAUDE_CONTENT)
      }
      await this.ensureFolder(`${folder}/${ROOM_SOURCES_FOLDER}`)
      await this.app.fileManager.processFrontMatter(
        projectFile,
        (frontmatter: Record<string, unknown>) => {
          if (check && !ownsRoom()) throw new Error('New instructions changed')
          check?.(frontmatter)
          frontmatter[PROJECT_INSTRUCTIONS_LINK_KEY] = `[[${agents.path.replace(/\.md$/, '')}]]`
        },
      )
      return agents
    } catch (error) {
      // An editor can lose the room to a sync while waiting to write its
      // link. Only clean up files that still belong to this attempt.
      if (check) {
        // Sync can add files even to a newly made sources/ folder. Never
        // trash a directory or a note we cannot verify after the read.
        for (const { file, path: key, version, content } of created) {
          const unchanged = () => file.path === key && vault.getAbstractFileByPath(key) === file
            && Number.isFinite(version) && file.stat?.mtime === version
          try {
            if (unchanged() && await vault.read(file) === content && unchanged()) {
              await this.app.fileManager.trashFile(file)
            }
          } catch (cleanup) {
            console.warn('[ProjectInstructions] Could not clean up an unused instructions file', cleanup)
          }
        }
      } else if (made && vault.getAbstractFileByPath(folder) === made) {
        await this.app.fileManager.trashFile(made).catch((cleanup: unknown) => {
          console.warn('[ProjectInstructions] Could not remove the half-made AI room', cleanup)
        })
      }
      throw error
    }
  }

  private async ensureFolder(path: string): Promise<void> {
    const parts = path.split('/')
    for (let i = 1; i <= parts.length; i += 1) {
      const current = parts.slice(0, i).join('/')
      const found = this.app.vault.getAbstractFileByPath(current)
      if (found instanceof TFile) throw new Error(`Not a folder: ${current}`)
      if (found) continue
      await this.app.vault.createFolder(current)
    }
  }
}

/** A folder name made from a project name: the characters folders can't hold become spaces. */
export function roomName(projectBasename: string): string {
  const cleaned = projectBasename.replace(/[\\/:*?"<>|#^[\]]/g, ' ').replace(/\s+/g, ' ').trim()
  return cleaned || 'Project'
}

/**
 * The AGENTS.md an old instructions note becomes: its text, and its
 * frontmatter less the two keys TaskChute wrote (dropped when nothing is left).
 */
export function legacyToAgents(content: string): string {
  const { frontmatter, body } = splitFrontmatter(content)
  const kept = frontmatter
    .split(/\r?\n/)
    .filter((line) => !/^(taskchute_kind|project)\s*:/.test(line))
    .filter((line, index, lines) => line.trim() || lines.slice(0, index).some((l) => l.trim()))
  const head = kept.some((line) => line.trim()) ? `---\n${kept.join('\n').trimEnd()}\n---\n\n` : ''
  const text = body.trim()
  return `${head}${text}${text ? '\n' : ''}`
}

/** Keeps the note's frontmatter and replaces everything after it. */
export function replaceBody(content: string, body: string): string {
  const match = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(content)
  const head = match ? match[0].replace(/\r?\n?$/, '\n') : ''
  return `${head}${head ? '\n' : ''}${body}${body ? '\n' : ''}`
}

/** The rooms root of this vault, from the PathService when it has one. */
export function aiRoomsRoot(pathManager: { getAiProjectsPath?: () => string } | null | undefined): string {
  return pathManager?.getAiProjectsPath?.() ?? DEFAULT_AI_ROOMS_ROOT
}

/** The generated name, or it with " 2", " 3", … added when it was taken. */
function isGeneratedName(name: string, generated: string): boolean {
  if (name === generated) return true
  if (!name.startsWith(`${generated} `)) return false
  return /^[1-9]\d*$/.test(name.slice(generated.length + 1))
}
