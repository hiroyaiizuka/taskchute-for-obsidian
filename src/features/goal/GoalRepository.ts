import { TFile, normalizePath, type App } from 'obsidian'
import { listFilesInFolder } from '@/utils/vaultFiles'
import {
  GOAL_DUE_KEY,
  GOAL_ORDER_KEY,
  GOAL_PARENT_KEY,
  GOAL_STATUS_KEY,
  compareGoals,
  goalFileName,
  goalName,
  goalNoteTemplate,
  readGoalFields,
  type GoalStatus,
} from './GoalConfig'

type RepositoryApp = Pick<App, 'vault' | 'metadataCache' | 'fileManager'>

export interface GoalNote {
  file: TFile
  name: string
  /** The parent goal note, or null for a top-level goal (or a broken link). */
  parent: TFile | null
  status: GoalStatus
  due: string | null
  order: number | null
}

export interface CreateGoalInput {
  name: string
  parent: TFile | null
  due: string | null
  headings: { purpose: string; successLine: string; notes: string }
  /** The note's text to start from (a template); the usual sections when left out. */
  body?: string
}

/** The goal notes in the goal folder, and the links between them (LEV-420). */
export class GoalRepository {
  constructor(
    private readonly app: RepositoryApp,
    private readonly folder: string,
  ) {}

  list(): GoalNote[] {
    return listFilesInFolder(this.app, this.folder, { markdownOnly: true })
      .map((file) => this.read(file))
      .sort(compareGoals)
  }

  read(file: TFile): GoalNote {
    const fields = readGoalFields(this.app.metadataCache.getFileCache(file)?.frontmatter)
    const parent = fields.parentLink
      ? this.app.metadataCache.getFirstLinkpathDest(fields.parentLink, file.path)
      : null
    return {
      file,
      name: goalName(file.basename),
      // A link to itself or to a note outside the goal folder is no parent.
      parent: parent instanceof TFile && parent !== file && this.isGoal(parent) ? parent : null,
      status: fields.status,
      due: fields.due,
      order: fields.order,
    }
  }

  isGoal(file: TFile): boolean {
    return file.extension === 'md' && file.path.startsWith(`${this.folder}/`)
  }

  /**
   * Every goal below `goal`. Walks parent links upward from each goal, so a
   * loop someone wrote by hand ends the walk instead of hanging it.
   */
  descendantsOf(goal: TFile, goals: readonly GoalNote[] = this.list()): Set<TFile> {
    const parentOf = new Map(goals.map((note) => [note.file, note.parent]))
    const result = new Set<TFile>()
    for (const note of goals) {
      const seen = new Set<TFile>([note.file])
      let current = parentOf.get(note.file) ?? null
      while (current && !seen.has(current)) {
        if (current === goal) {
          result.add(note.file)
          break
        }
        seen.add(current)
        current = parentOf.get(current) ?? null
      }
    }
    return result
  }

  /** The goals `goal` may take as its parent: not itself, not one below it. */
  selectableParents(goal: TFile | null, goals: readonly GoalNote[] = this.list()): GoalNote[] {
    if (!goal) return [...goals]
    const below = this.descendantsOf(goal, goals)
    return goals.filter((note) => note.file !== goal && !below.has(note.file))
  }

  async create(input: CreateGoalInput): Promise<TFile> {
    const base = sanitizeFileName(goalFileName(input.name)) || 'Goal'
    let path = normalizePath(`${this.folder}/${base}.md`)
    for (let n = 2; this.app.vault.getAbstractFileByPath(path); n += 1) {
      path = normalizePath(`${this.folder}/${base} ${n}.md`)
    }
    if (!this.app.vault.getAbstractFileByPath(normalizePath(this.folder))) {
      await this.app.vault.createFolder(normalizePath(this.folder))
    }
    const file = await this.app.vault.create(path, input.body ?? goalNoteTemplate(input.headings))
    await this.app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
      // A template's own parent or due must not stand in for the person's choice.
      if (input.parent) frontmatter[GOAL_PARENT_KEY] = this.linkTo(input.parent, file)
      else delete frontmatter[GOAL_PARENT_KEY]
      frontmatter[GOAL_STATUS_KEY] = 'todo'
      if (input.due) frontmatter[GOAL_DUE_KEY] = input.due
      else delete frontmatter[GOAL_DUE_KEY]
    })
    return file
  }

  /** Sets (or, with null, clears) `goal`'s parent. Refuses itself and its descendants. */
  async setParent(goal: TFile, parent: TFile | null): Promise<void> {
    if (parent && !this.selectableParents(goal).some((note) => note.file === parent)) {
      throw new Error('A goal cannot sit under itself or a goal below it')
    }
    await this.app.fileManager.processFrontMatter(goal, (frontmatter: Record<string, unknown>) => {
      if (parent) {
        frontmatter[GOAL_PARENT_KEY] = this.linkTo(parent, goal)
      } else {
        delete frontmatter[GOAL_PARENT_KEY]
      }
    })
  }

  /**
   * Saves what the goal's "Edit" dialog changes (LEV-426): its parent (null
   * for a top-level goal), status and due date (null clears it). Refuses a
   * parent that is the goal itself or one below it.
   */
  async update(
    goal: TFile,
    value: { parent: TFile | null; status: GoalStatus; due: string | null },
  ): Promise<void> {
    if (value.parent && !this.selectableParents(goal).some((note) => note.file === value.parent)) {
      throw new Error('A goal cannot sit under itself or a goal below it')
    }
    await this.app.fileManager.processFrontMatter(goal, (frontmatter: Record<string, unknown>) => {
      if (value.parent) {
        frontmatter[GOAL_PARENT_KEY] = this.linkTo(value.parent, goal)
      } else {
        delete frontmatter[GOAL_PARENT_KEY]
      }
      frontmatter[GOAL_STATUS_KEY] = value.status
      if (value.due) {
        frontmatter[GOAL_DUE_KEY] = value.due
      } else {
        delete frontmatter[GOAL_DUE_KEY]
      }
    })
  }

  /**
   * Moves `goal` by drag and drop (LEV-426): under `parent` (null for the top
   * level), at the place it has in `siblings` — the new parent's children in
   * their new order, `goal` included. Each sibling's `order` is rewritten only
   * where it changes. Refuses a parent that is the goal itself or one below it.
   */
  async move(goal: TFile, parent: TFile | null, siblings: readonly TFile[]): Promise<void> {
    const goals = this.list()
    if (parent && !this.selectableParents(goal, goals).some((note) => note.file === parent)) {
      throw new Error('A goal cannot sit under itself or a goal below it')
    }
    const orderOf = new Map(goals.map((note) => [note.file, note.order]))
    const currentParent = goals.find((note) => note.file === goal)?.parent ?? null
    for (const [index, sibling] of siblings.entries()) {
      const order = index + 1
      const moveHere = sibling === goal && currentParent !== parent
      if (orderOf.get(sibling) === order && !moveHere) continue
      await this.app.fileManager.processFrontMatter(sibling, (frontmatter: Record<string, unknown>) => {
        if (sibling === goal) {
          if (parent) frontmatter[GOAL_PARENT_KEY] = this.linkTo(parent, goal)
          else delete frontmatter[GOAL_PARENT_KEY]
        }
        frontmatter[GOAL_ORDER_KEY] = order
      })
    }
  }

  /** A wikilink Obsidian keeps up to date when the parent is renamed. */
  private linkTo(target: TFile, from: TFile): string {
    const linktext = this.app.metadataCache.fileToLinktext(target, from.path, true)
    return `[[${linktext}]]`
  }
}

function sanitizeFileName(name: string): string {
  return name
    .normalize('NFKC')
    .replace(/\p{C}+/gu, '')
    .replace(/[\\/:|<>?*"#^[\]]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^\.+/, '')
    .replace(/\.+$/, '')
    .trim()
}
