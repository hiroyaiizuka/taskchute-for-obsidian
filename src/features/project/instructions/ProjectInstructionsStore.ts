import { TFile, normalizePath, type App } from 'obsidian'
import { waitForIndexed } from '@/features/goal/GoalLinks'
import { assertInstructionsFile, captureFileSnapshot, StaleTargetError, type FileSnapshot } from '@/features/goal/proposal/proposalDiff'
import {
  PROJECT_INSTRUCTIONS_LINK_KEY,
  isProjectInstructionsFrontmatter,
  pickFreeFolderPath,
  readProjectInstructionsLink,
  splitFrontmatter,
  stripFrontmatter,
} from './ProjectInstructionsConfig'
import { ensureFolderOnDisk, entryIn, findOnDisk, foldPath, parentPath, takeBack, type MadeFiles } from './roomFiles'
import {
  ROOM_INSTRUCTIONS_FILE,
  isRoomPath,
  linkPathOf,
  parseFrontmatterRecord,
  pickRoomFolder,
  readLinkOnDisk,
  rememberLinked,
  wasLinkedHere,
} from './roomFolder'
import {
  InstructionsChangedError,
  assertUnlinkedRoomUnchanged,
  findUnlinkedRoomInstructions,
  normalizeLineEndings,
  type UnlinkedRoomInstructions,
} from './roomAdoption'

export { InstructionsChangedError, type UnlinkedRoomInstructions }

type StoreApp = Pick<App, 'vault' | 'metadataCache' | 'fileManager'>

/** Where the AI rooms live when no PathService is at hand. */
export const DEFAULT_AI_ROOMS_ROOT = 'TaskChute/AI/Projects'
export const ROOM_CLAUDE_FILE = 'CLAUDE.md'
export const ROOM_MEMORY_FILE = 'MEMORY.md'
export const ROOM_SOURCES_FOLDER = 'sources'
/** CLAUDE.md only points Claude Code at AGENTS.md, so the rules live in one place. */
export const ROOM_CLAUDE_CONTENT = '@AGENTS.md\n'

/**
 * A project's "AI room":
 * `<rooms root>/<project name>/` with
 *
 * - `AGENTS.md` – the instructions a person writes for the project's AI;
 * - `CLAUDE.md` – `@AGENTS.md`, so Claude Code reads the same rules;
 * - `MEMORY.md` – what was learned while working, for reference;
 * - `sources/` – material the AI may read.
 *
 * The project note points at AGENTS.md with `ai_instructions`. Which room
 * belongs to which project is decided by that link, never by the folder name;
 * the name is only for people. A room is made the first time instructions
 * are saved or an AI session starts, and follows its project's renames.
 *
 * Before the rooms, the instructions lived in a note beside the project
 * ("<name> の指示", `taskchute_kind: project-instructions`). Such a note keeps
 * working until it is moved into a room (`migrate`).
 */
/**
 * Everything that makes, fills or moves a room runs one after the other, across
 * projects too: two projects of one name must each see what the other took.
 */
let queue: Promise<unknown> = Promise.resolve()

function inQueue<T>(work: () => Promise<T>): Promise<T> {
  const next = queue.then(work)
  queue = next.catch(() => undefined)
  return next
}

/** The instructions as the edit dialog showed them. `linksMoved`: it has renamed notes since, so Obsidian may have rewritten links in them. */
export interface ShownInstructions {
  text: string
  linksMoved: boolean
}

/** The project note as it was when its AI was picked. The store checks it before writing and reports its own writes. */
export interface PickedProject {
  revision: { readonly path: string; readonly version: number | undefined; wrote(version: number): void }
  current(): boolean
  /** From now on the project's instructions may also be `path`, as of `version`; null takes that back. */
  adopt(path: string | null, version?: number): void
}

class PickChangedError extends Error {}

/** Where a project's things are (vault paths, null when missing), and what `ensureRoom` did about it. */
export interface ProjectRoom {
  instructions: string | null
  memory: string | null
  sources: string | null
  /** The folder, when something was made in it or it was linked. */
  made: string | null
  failed: boolean
  /** The project changed since its AI was picked, so nothing more was written. */
  changed: boolean
}

export class ProjectInstructionsStore {
  private readonly roomsRoot: string
  private readonly projectsFolder: string | null

  constructor(
    private readonly app: StoreApp,
    roomsRoot: string = DEFAULT_AI_ROOMS_ROOT,
    projectsFolder?: string | null,
  ) {
    this.roomsRoot = normalizePath(roomsRoot)
    const trimmed = projectsFolder?.trim()
    this.projectsFolder = trimmed ? normalizePath(trimmed) : null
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
    const cache = this.app.metadataCache.getFileCache(note)
    // Not indexed yet: trust the link rather than hide instructions. A blank file is indexed without sections.
    if (!cache) return note.stat?.size !== 0
    return (cache.sections ?? []).some((section) => section.type !== 'yaml')
  }

  /** The project's memory note, beside its AGENTS.md; null when it has none (yet), or keeps its instructions elsewhere. */
  findMemoryNote(projectFile: TFile): TFile | null {
    const note = this.findNote(projectFile)
    if (!note?.parent || foldPath(note.name) !== foldPath(ROOM_INSTRUCTIONS_FILE)) return null
    const same = note.parent.children.filter(
      (child): child is TFile => child instanceof TFile && foldPath(child.name) === foldPath(ROOM_MEMORY_FILE),
    )
    return same.find(({ name }) => name === ROOM_MEMORY_FILE) ?? same[0] ?? null
  }

  /** Whether the project has a memory note, or would get one with its AI room: not beside a note of the person's own. */
  canHaveMemory(projectFile: TFile): boolean {
    const note = this.findNote(projectFile)
    return !note || this.isRoomNote(note) || this.isLegacyNote(note) || this.findMemoryNote(projectFile) !== null
  }

  /** The instructions as written, without any frontmatter; '' when none. */
  async read(projectFile: TFile): Promise<string> {
    const note = this.findNote(projectFile)
    if (!note) return ''
    return stripFrontmatter(await this.app.vault.cachedRead(note)).trim()
  }

  /** Session setup links the room first. Never infer a destination from a stale cached link. */
  async readProposalTarget(project: TFile): Promise<FileSnapshot> {
    const written = await readLinkOnDisk(this.app, project)
    if (!written) throw new StaleTargetError(project.path)
    const link = linkPathOf(written)
    if (link.split('/').some(part => part === '..' || part === '.')) throw new StaleTargetError(project.path)
    const resolved = this.app.metadataCache.getFirstLinkpathDest(written, project.path)
    const path = resolved?.path ?? link + '.md'
    assertInstructionsFile(path)
    if (path === project.path || (!resolved && !isRoomPath(this.roomsRoot, path))) throw new StaleTargetError(path)
    return captureFileSnapshot(this.app.vault, resolved ?? path)
  }

  /** Unlike an ordinary editor save, never migrate or pick a different room after confirmation. */
  saveApproved(project: TFile, text: string, expected: FileSnapshot, active: () => boolean): Promise<TFile> {
    const projectPath = project.path
    const current = () => active() && project.path === projectPath && this.vaultFile(projectPath) === project
    return inQueue(async () => {
      const snapshot = await this.readProposalTarget(project)
      const { path, raw } = expected
      if (!current() || snapshot.path !== path || snapshot.raw !== raw) throw new StaleTargetError(path)
      const { vault } = this.app
      if (raw === null) return vault.create(path, replaceBody('', text))
      const file = this.vaultFile(path)
      if (!file) throw new StaleTargetError(path)
      await vault.process(file, content => {
        if (!current() || file.path !== path || this.vaultFile(path) !== file || content !== raw) throw new StaleTargetError(path)
        return replaceBody(content, text)
      })
      return file
    })
  }

  /**
   * When the project has no linked instructions file yet, looks for an unlinked
   * room folder (broken link's folder or same-name folder) whose AGENTS.md
   * already holds text, so the edit dialog can display it before linking.
   */
  async findUnlinkedRoomInstructions(projectFile: TFile): Promise<UnlinkedRoomInstructions | null> {
    const { path, link } = await this.linkedPath(projectFile)
    if (path) return null
    return findUnlinkedRoomInstructions(this.app, projectFile, {
      root: this.roomsRoot,
      name: roomName(projectFile.basename),
      link,
      projectsFolder: this.projectsFolder,
    })
  }

  /**
   * Links an unlinked room folder that was previewed in the edit dialog,
   * completing its missing files and writing `text` only if the user changed it.
   * Throws {@link InstructionsChangedError} without overwriting if AGENTS.md
   * changed externally since it was loaded.
   */
  adoptRoomFromEditor(
    projectFile: TFile,
    candidate: UnlinkedRoomInstructions,
    text: string,
  ): Promise<TFile | null> {
    return inQueue(() => this.adoptRoomNow(projectFile, candidate, text))
  }

  private async adoptRoomNow(
    projectFile: TFile,
    candidate: UnlinkedRoomInstructions,
    text: string,
  ): Promise<TFile | null> {
    const { path, link } = await this.linkedPath(projectFile)
    if (path) throw new InstructionsChangedError(`Project already links to instructions: ${path}`)
    await assertUnlinkedRoomUnchanged(this.app, projectFile, this.roomsRoot, candidate, this.projectsFolder)
    const { vault } = this.app
    const made: MadeFiles = new Map()
    let wrote: { file: TFile; next: string } | null = null
    try {
      const { errors } = await this.fillRoom(candidate.folder, '', made)
      if (errors.length > 0) throw errors[0]
      const agents = vault.getAbstractFileByPath(candidate.agentsPath)
      const body = normalizeLineEndings(text).trim()
      if (body !== normalizeLineEndings(candidate.text).trim()) {
        if (!(agents instanceof TFile)) throw new Error(`Obsidian does not list it yet: ${candidate.agentsPath}`)
        let nextContent = ''
        await vault.process(agents, (content) => {
          if (content !== candidate.rawContent) {
            throw new InstructionsChangedError(`AGENTS.md changed externally: ${candidate.agentsPath}`)
          }
          nextContent = replaceBody(content, body)
          return nextContent
        })
        wrote = { file: agents, next: nextContent }
      }
      if (link !== linkPathOf(candidate.agentsPath)) {
        await this.link(projectFile, candidate.agentsPath)
      }
      return agents instanceof TFile ? agents : null
    } catch (error) {
      if (wrote) {
        const { file, next } = wrote
        await vault.process(file, (content) => (content === next ? candidate.rawContent : content)).catch(() => undefined)
      }
      await takeBack(this.app, made)
      throw error
    }
  }

  /**
   * Saves `text` as the project's instructions. Empty text with no room yet
   * makes nothing; empty text with a room empties AGENTS.md (the room and the
   * link stay, so the next save writes to the same place). An old
   * instructions note is moved into a room first.
   *
   * With `shown`, text that is still as shown is not written, and
   * {@link InstructionsChangedError} is thrown, with nothing saved, when the
   * instructions are no longer the ones that were shown.
   */
  save(projectFile: TFile, text: string, shown?: ShownInstructions): Promise<TFile | null> {
    return inQueue(() => this.saveNow(projectFile, text, shown))
  }

  private async saveNow(projectFile: TFile, text: string, shown?: ShownInstructions): Promise<TFile | null> {
    const { vault } = this.app
    const body = text.trim()
    const edited = !shown || body !== normalizeLineEndings(shown.text).trim()
    let note = this.findNote(projectFile)
    let linked: { path: string | null; link: string | null } | null = null
    let selfLinked = false
    if (!note && wasLinkedHere(projectFile)) {
      linked = await this.linkedPath(projectFile)
      if (linked.path && wasLinkedHere(projectFile, linked.path)) {
        selfLinked = true
        const found = vault.getAbstractFileByPath(linked.path)
        if (found instanceof TFile) note = found
      }
    }
    if (note && this.isLegacyNote(note)) {
      if (edited) replaceShown(await vault.read(note), body, shown)
      note = await this.migrateNow(projectFile, undefined, note)
    }
    if (note) {
      if (edited) await vault.process(note, (content) => replaceShown(content, body, shown))
      return note
    }
    if (!edited) return null
    if (selfLinked && linked?.path) {
      const current = await vault.adapter.read(linked.path)
      if (stripFrontmatter(normalizeLineEndings(current)).trim() === normalizeLineEndings(body)) return null
      throw new Error(`Obsidian does not list it yet: ${linked.path}`)
    }
    if (!body && !shown) return null
    const { path, link } = linked ?? (await this.linkedPath(projectFile))
    if (path) {
      // Linked, but Obsidian had not caught up (a sync that has just run), so
      // `text` was written without seeing this file: only one still as shown, or blank, is filled.
      const dest = vault.getAbstractFileByPath(path)
      if (!(dest instanceof TFile)) throw new Error(`Obsidian does not list it yet: ${path}`)
      await vault.process(dest, (content) => replaceShown(content, body, shown ?? { text: '', linksMoved: false }))
      return dest
    }
    if (shown?.text.trim()) throw new InstructionsChangedError(`The instructions are gone: ${projectFile.path}`)
    const { agents } = await this.createRoom(projectFile, link, `${body}\n`)
    return agents
  }

  /**
   * Moves an old instructions note into a new AI room: its text (and any
   * frontmatter of the person's own) goes to AGENTS.md, the project's link
   * is pointed there, and the old note goes to the trash. Returns the new
   * AGENTS.md, or the note as it is when there is nothing to move.
   */
  migrate(projectFile: TFile): Promise<TFile | null> {
    return inQueue(() => this.migrateNow(projectFile))
  }

  private async migrateNow(projectFile: TFile, picked?: PickedProject, knownOld?: TFile | null): Promise<TFile | null> {
    const { vault, fileManager } = this.app
    const old = knownOld ?? this.findNote(projectFile)
    if (!old || !this.isLegacyNote(old)) return old
    const content = await vault.read(old)
    const room = await this.createRoom(projectFile, null, legacyToAgents(content), picked)
    try {
      if ((await vault.read(old)) !== content) throw new Error(`Changed while it was moved: ${old.path}`)
      await fileManager.trashFile(old)
    } catch (error) {
      // Undo, so the old note stays the instructions and the move is tried
      // again next time, rather than leaving it behind unlinked.
      try {
        await this.unlink(projectFile, room.agents.path, old.path, picked)
        await room.undo()
      } catch (cleanup) {
        console.error('[ProjectInstructions] Could not undo the move of the old note', old.path, cleanup)
      }
      throw error
    }
    return room.agents
  }

  /**
   * Makes sure the project has a complete room before an AI session: finds or
   * makes its folder, links it, and adds what is missing. What is there is
   * never changed. A step that fails is reported, not thrown, and what was
   * made stays for the next start to complete.
   */
  ensureRoom(projectFile: TFile, known?: TFile | null, picked?: PickedProject): Promise<ProjectRoom> {
    return inQueue(() => this.ensureRoomNow(projectFile, known ?? null, picked))
  }

  private async ensureRoomNow(projectFile: TFile, known: TFile | null, picked?: PickedProject): Promise<ProjectRoom> {
    const note = known ?? this.findNote(projectFile)
    const room: ProjectRoom = { instructions: note?.path ?? null, memory: null, sources: null, made: null, failed: false, changed: false }
    const { adapter } = this.app.vault
    try {
      let { path, link } = await this.linkedPath(projectFile, note)
      const resolved = note ?? (path ? this.vaultFile(path) : null)
      const legacy = resolved !== null && this.isLegacyNote(resolved)
      if (path && !legacy && !isRoomPath(this.roomsRoot, path)) return { ...room, instructions: path, ...(await this.besideNote(path)) }
      if (picked && !(await this.unchanged(picked))) return { ...room, changed: true }
      if (legacy) {
        path = (await this.migrateNow(projectFile, picked, resolved))?.path ?? null
        room.made = path && parentPath(path)
        link = null
      }
      const folder = path ? parentPath(path) : await this.pickRoom(projectFile, link, false)
      const made: MadeFiles = new Map()
      const { at, found, errors } = await this.fillRoom(folder, '', made)
      const agents = found.get(ROOM_INSTRUCTIONS_FILE) ?? null
      Object.assign(room, {
        instructions: agents,
        memory: found.get(ROOM_MEMORY_FILE) ?? null,
        sources: found.get(ROOM_SOURCES_FOLDER) ?? null,
        failed: errors.length > 0,
      })
      if (made.size > 0) room.made = at
      for (const error of errors) console.error('[ProjectInstructions] Could not complete the AI room', error)
      if (!agents) return room
      if (!legacy && agents !== note?.path) picked?.adopt(agents, (await adapter.stat(agents))?.mtime)
      if (!path && link !== linkPathOf(agents)) {
        await this.link(projectFile, agents, picked)
        room.made = parentPath(agents)
      }
      return room
    } catch (error) {
      if (error instanceof PickChangedError) return { ...room, changed: true }
      console.error('[ProjectInstructions] Could not make the AI room', error)
      return { ...room, failed: true }
    }
  }

  /** The things beside a note of the person's own: the project's beside an AGENTS.md, anyone's beside another note. */
  private async besideNote(path: string): Promise<Pick<ProjectRoom, 'memory' | 'sources'>> {
    const folder = parentPath(path)
    if (foldPath(path.slice(folder ? folder.length + 1 : 0)) !== foldPath(ROOM_INSTRUCTIONS_FILE)) return { memory: null, sources: null }
    const beside = async (name: string, isFolder: boolean) => {
      const found = await entryIn(this.app, folder || '/', name)
      return found?.folder === isFolder ? found.path : null
    }
    return { memory: await beside(ROOM_MEMORY_FILE, false), sources: await beside(ROOM_SOURCES_FOLDER, true) }
  }

  /** Whether the project still keeps its instructions in an old note. */
  needsMigration(projectFile: TFile): boolean {
    const note = this.findNote(projectFile)
    return note !== null && this.isLegacyNote(note)
  }

  /**
   * After a project note was renamed, gives its room the matching name
   * (with " 2", … when that name is taken). Obsidian updates the links.
   * A room the person renamed by hand keeps the name they chose.
   */
  followProjectRename(projectFile: TFile, oldBasename: string, knownNote?: TFile | null): Promise<void> {
    return inQueue(() => this.followNow(projectFile, oldBasename, knownNote))
  }

  private async followNow(projectFile: TFile, oldBasename: string, knownNote?: TFile | null): Promise<void> {
    // `knownNote`: the room's AGENTS.md when the caller has just written it
    // and the project's link to it may not be indexed yet.
    const { path } = await this.linkedPath(projectFile, knownNote)
    const note = path && this.app.vault.getAbstractFileByPath(path)
    if (!(note instanceof TFile) || !this.isRoomNote(note)) return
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
    // Renamed without Obsidian's "Update links?" question (the person has
    // just answered it for the project); the one link is rewritten here.
    await this.app.vault.rename(room, target)
    await this.link(projectFile, `${target}/${ROOM_INSTRUCTIONS_FILE}`)
  }

  /** Whether `file` is an old instructions note (to leave it out of project lists). */
  isInstructionsNote(file: TFile): boolean {
    return this.isLegacyNote(file)
  }

  /** Whether `file` is the AGENTS.md of a room under the rooms root. */
  isRoomNote(file: TFile): boolean {
    return isRoomPath(this.roomsRoot, file.path)
  }

  private vaultFile(path: string): TFile | null {
    const found = this.app.vault.getAbstractFileByPath(path)
    return found instanceof TFile ? found : null
  }

  private isLegacyNote(file: TFile): boolean {
    return isProjectInstructionsFrontmatter(this.app.metadataCache.getFileCache(file)?.frontmatter)
  }

  private pickRoom(projectFile: TFile, link: string | null, blank: boolean): Promise<string> {
    return pickRoomFolder(this.app, projectFile, {
      root: this.roomsRoot,
      name: roomName(projectFile.basename),
      link,
      blank,
      projectsFolder: this.projectsFolder,
    })
  }

  /**
   * A room with `text` in its AGENTS.md, linked from the project. When a step
   * fails it is undone, as `undo` does later: what this made goes to the
   * trash, what was there stays as it was.
   */
  private async createRoom(
    projectFile: TFile, link: string | null, text: string, picked?: PickedProject,
  ): Promise<{ agents: TFile; undo: () => Promise<void> }> {
    const { vault } = this.app
    const made: MadeFiles = new Map()
    let filled: { file: TFile; was: string } | null = null
    const undo = async () => {
      picked?.adopt(null)
      if (filled) {
        const { file, was } = filled
        await vault.process(file, (content) => (content === text ? was : content))
      }
      await takeBack(this.app, made)
    }
    try {
      const { found, errors } = await this.fillRoom(await this.pickRoom(projectFile, link, true), text, made)
      if (errors.length > 0) throw errors[0]
      const agents = vault.getAbstractFileByPath(found.get(ROOM_INSTRUCTIONS_FILE) ?? '')
      if (!(agents instanceof TFile)) throw new Error('The AI room has no AGENTS.md')
      if (!made.has(agents.path)) {
        const was = await vault.read(agents)
        await vault.process(agents, (content) => fillBlank(content, text))
        filled = { file: agents, was }
      }
      picked?.adopt(agents.path, agents.stat?.mtime)
      await this.link(projectFile, agents.path, picked)
      return { agents, undo }
    } catch (error) {
      await undo()
      throw error
    }
  }

  /** Adds what `folder` lacks of a room. One that fails does not stop the others. */
  private async fillRoom(
    folder: string, agentsText: string, made: MadeFiles,
  ): Promise<{ at: string; found: Map<string, string>; errors: unknown[] }> {
    const { vault } = this.app
    const isNew = !(await findOnDisk(this.app, folder))
    const at = await ensureFolderOnDisk(this.app, folder)
    if (isNew) made.set(at, null)
    const found = new Map<string, string>()
    const errors: unknown[] = []
    const items: [string, string | null][] = [
      [ROOM_INSTRUCTIONS_FILE, agentsText], [ROOM_CLAUDE_FILE, ROOM_CLAUDE_CONTENT], [ROOM_MEMORY_FILE, ''], [ROOM_SOURCES_FOLDER, null],
    ]
    for (const [name, text] of items) {
      try {
        const there = await entryIn(this.app, at, name)
        const path = there?.path ?? `${at}/${name}`
        // Something of another kind under the name is the person's: left alone, and not given to the AI.
        if (there && there.folder !== (text === null)) continue
        if (!there) {
          await (text === null ? vault.createFolder(path) : vault.create(path, text))
          made.set(path, text)
        }
        found.set(name, path)
      } catch (error) {
        errors.push(error)
      }
    }
    return { at, found, errors }
  }

  /** The file the project's link leads to, even before Obsidian has indexed either, and the link when it leads nowhere. */
  private async linkedPath(projectFile: TFile, known?: TFile | null): Promise<{ path: string | null; link: string | null }> {
    const note = known ?? this.findNote(projectFile)
    if (note) return { path: note.path, link: null }
    const written = await readLinkOnDisk(this.app, projectFile)
    if (!written) return { path: null, link: null }
    const link = linkPathOf(written)
    if (!link) return { path: null, link: null }
    const dest = this.app.metadataCache.getFirstLinkpathDest(written, projectFile.path)
    if (dest) return { path: dest.path, link }
    let entry = await findOnDisk(this.app, `${link}.md`)
    if ((!entry || entry.folder) && !link.includes('/')) {
      const folder = parentPath(projectFile.path)
      if (folder) entry = await findOnDisk(this.app, `${folder}/${link}.md`)
    }
    return { path: entry && !entry.folder ? entry.path : null, link }
  }

  /** Points the project at `path`; a picked project only while it is as picked. */
  private async link(projectFile: TFile, path: string, picked?: PickedProject): Promise<void> {
    await this.editLink(projectFile, () => path, picked, true)
  }

  /** Points the project back from `path` at `old`, unless its link was changed since. */
  private async unlink(projectFile: TFile, path: string, old: string, picked?: PickedProject): Promise<void> {
    await this.editLink(projectFile, (now) => (now === linkPathOf(path) ? old : null), picked, false)
  }

  /** Of a picked project, only this write becomes the version it may have: not one that came before it or with it. */
  private async editLink(
    projectFile: TFile, edit: (now: string | null) => string | null, picked: PickedProject | undefined, onlyUnchanged: boolean,
  ): Promise<void> {
    const { vault, fileManager } = this.app
    const before = picked ? await vault.read(projectFile).catch(() => null) : null
    const unchanged = !picked || (await this.unchanged(picked))
    if (onlyUnchanged && !unchanged) throw new PickChangedError()
    let indexed: Promise<void> | undefined
    await fileManager.processFrontMatter(projectFile, (frontmatter: Record<string, unknown>) => {
      const path = edit(readProjectInstructionsLink(frontmatter))
      if (path !== null) {
        rememberLinked(projectFile, path)
        frontmatter[PROJECT_INSTRUCTIONS_LINK_KEY] = `[[${linkPathOf(path)}]]`
        // Until Obsidian reads the note back it has no cache for it, and the picked start reads the project's goal there next.
        if (picked) {
          const written = linkPathOf(path)
          // Only the read-back of this write: a `changed` for an earlier one can come first.
          indexed = waitForIndexed(this.app, projectFile.path, undefined, () =>
            readProjectInstructionsLink(this.app.metadataCache.getFileCache(projectFile)?.frontmatter) === written)
        }
      }
    })
    if (picked && unchanged && before !== null) {
      const version = projectFile.stat.mtime
      const after = await vault.read(projectFile).catch(() => null)
      if (after !== null && withoutLink(before) === withoutLink(after)) picked.revision.wrote(version)
    }
    await indexed
  }

  /** Asks the disk too: Obsidian can be behind on another program's write. */
  private async unchanged(picked: PickedProject): Promise<boolean> {
    const stat = await this.app.vault.adapter.stat(picked.revision.path)
    // Not `===`: a platform may round one of the two.
    return stat !== null && Math.abs(stat.mtime - (picked.revision.version ?? stat.mtime)) <= 1 && picked.current()
  }
}

/** Everything in a note but its instructions link, for comparing. */
function withoutLink(content: string): string {
  const { exists, contentStart, frontmatter } = parseFrontmatterRecord(content)
  if (!frontmatter) return JSON.stringify([null, content])
  const rest = { ...frontmatter }
  delete rest[PROJECT_INSTRUCTIONS_LINK_KEY]
  return JSON.stringify([rest, exists ? content.slice(contentStart) : content])
}

/** `replaceBody`, if the text in `content` is still the one `shown`; its properties and line endings do not count. Throws when it is not. */
function replaceShown(content: string, body: string, shown: ShownInstructions | undefined): string {
  const comparable = (value: string) => {
    const text = normalizeLineEndings(value).trim()
    // Obsidian can write a moved link in too many ways to compare, so each line is cut where its links are.
    return shown?.linksMoved ? text.replace(/\[.*[\])]/g, '') : text
  }
  // No properties: a `---` block that the shown text starts with only looks like them.
  if (shown && comparable(content) === comparable(shown.text)) return replaceBody('', body)
  if (shown && comparable(stripFrontmatter(content)) !== comparable(shown.text)) {
    throw new InstructionsChangedError('AGENTS.md has text now that was not shown')
  }
  return replaceBody(content, body)
}

/** `text` for an AGENTS.md that was blank a moment ago; throws when it no longer is. */
function fillBlank(content: string, text: string): string {
  if (content.trim()) throw new Error('AGENTS.md has text now')
  return text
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

/** The configured projects folder of this vault, or null when unset. */
export function projectsFolderOf(
  pathManager: { getProjectFolderPath?: () => string | null } | null | undefined,
): string | null {
  return pathManager?.getProjectFolderPath?.() ?? null
}

/** The generated name, or it with " 2", " 3", … added when it was taken. */
function isGeneratedName(name: string, generated: string): boolean {
  if (name === generated) return true
  if (!name.startsWith(`${generated} `)) return false
  return /^[1-9]\d*$/.test(name.slice(generated.length + 1))
}
