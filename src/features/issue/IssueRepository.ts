import { normalizePath, stringifyYaml, type TFile, type Vault } from 'obsidian'
import { ChangedElsewhereError, settleEdit } from '@/utils/changedElsewhere'
import { parseFrontmatterFromContent } from '@/utils/taskFrontmatter'
import { isFileInFolder } from '@/utils/vaultFiles'
import {
  HYPOTHESIS_STATUSES,
  ISSUE_AIM_KEY,
  ISSUE_DUE_KEY,
  ISSUE_GOAL_KEY,
  ISSUE_ID_KEY,
  ISSUE_PROJECT_KEY,
  ISSUE_RESULT_KEY,
  QUESTION_STATUSES,
  ISSUE_STATUS_KEY,
  ISSUE_TYPE_KEY,
  readIssueFields,
  type HypothesisStatus,
  type IssueFields,
  type QuestionStatus,
  type IssueTargetKind,
  type IssueType,
  type IssueValue,
} from './IssueConfig'
import { issueFileName, issueTitle, splitIssueName, titlePrefix } from './IssueFileName'
import { isGoalOfOwnProject, pickOwnLink, type GoalOfProject, type OwnLink } from './IssueLinks'
import { IssueMoveError, moveIssue } from './IssueMove'
import { findMoved, isGone } from './IssueMovedNote'
import {
  createNumbered,
  fileAt,
  folderOf,
  inTurn,
  isAlreadyThere,
  isNameTaken,
  linkTo,
  listIssueFiles,
  readFreshFrontmatter,
  type IssueApp,
} from './IssueNoteFiles'
import { readIssueNote, type IssueNote } from './IssueNoteReader'
import {
  asReadBack,
  fieldsProblem,
  hasSection,
  readSections,
  sectionsTemplate,
  writeSection,
  type FieldsProblem,
  type SectionKey,
  type TypeAndHeadings,
} from './IssueNoteSections'
import { listPlacements, placeIssues, type IssuePlacement, type IssuePlacementResult } from './IssuePlacement'
import { cachedIds, clearRef, newId, newRef, PARENT_REF, readId, writeRef, type SeenIssue } from './IssueRefs'
import { linkTask, readTaskIssue, type TaskIssue } from './IssueTasks'
import { restoreIssues, trashIssues, type IssueRestoreResult, type IssueTrashBackup } from './IssueTrash'
import { buildIssueTree, compareIssues, type IssueTree } from './IssueTreeModel'
import type { IssueMovePlan } from './IssueTreeMove'

/** The goal or project an issue is for. */
export interface IssueTarget {
  kind: IssueTargetKind
  file: TFile
}

/** The fields to write; null removes one, and one left out stays as it is. */
export interface IssueChanges {
  status?: QuestionStatus | HypothesisStatus | null
  aim?: IssueValue | null
  /** Hypotheses only. */
  result?: IssueValue | null
  /** YYYY-MM-DD */
  due?: string | null
}

export type CreateIssueInput = TypeAndHeadings & {
  title: string
  /** The issue it goes under, as the screen shows it. A hypothesis needs one. */
  parent: SeenIssue | null
  target?: IssueTarget | null
  fields?: IssueChanges
}

/** One note, all from one read: what a card shows, and what a save from it is compared with. */
export interface ShownCard {
  note: IssueNote
  sections: Partial<Record<SectionKey, string>>
  /** Why nothing of the note can be saved, or null. */
  problem: FieldsProblem | null
}

/** Another note already has the name. */
export class IssueNameTakenError extends Error {
  readonly name = 'IssueNameTakenError'

  constructor(readonly title: string) {
    super(`A note named "${title}" already exists`)
  }
}

/** The note cannot go there: only an issue has notes under it, and a hypothesis is always under one. */
export class IssueParentError extends Error {
  readonly name = 'IssueParentError'

  constructor() {
    super('A hypothesis goes under an issue, and an issue under another one or none')
  }
}

/** The note's type does not have this, or not with this value. */
export class IssueFieldError extends Error {
  readonly name = 'IssueFieldError'

  constructor(readonly field: keyof IssueChanges | SectionKey) {
    super(`"${field}" cannot be written to this note`)
  }
}

const CHANGE_KEYS: Record<keyof IssueChanges, string> = {
  status: ISSUE_STATUS_KEY,
  aim: ISSUE_AIM_KEY,
  result: ISSUE_RESULT_KEY,
  due: ISSUE_DUE_KEY,
}

/** The issue and hypothesis notes in their folder (LEV-756). Nothing else writes to them. */
export class IssueRepository {
  constructor(
    private readonly app: IssueApp,
    private readonly folder: string,
  ) {}

  get vault(): Vault {
    return this.app.vault
  }

  /** Its file is not there any more: deleted, or renamed by another app. */
  isGone(file: TFile): boolean {
    return isGone(this.app, file)
  }

  /** See {@link findMoved}. */
  findMoved(seen: SeenIssue): TFile | null {
    return findMoved(this.app, this.folder, seen)
  }

  /** Every note in the folder, also one whose links lead nowhere or to a wrong place. */
  list(): IssueNote[] {
    const ids = cachedIds(this.app, this.folder)
    return listIssueFiles(this.app, this.folder)
      .map((file) => this.read(file, undefined, ids))
      .sort(compareIssues)
  }

  /** The same notes, nested. */
  readTree(): IssueTree {
    return buildIssueTree(this.list())
  }

  read(
    file: TFile,
    frontmatter: Record<string, unknown> | undefined = this.app.metadataCache.getFileCache(file)?.frontmatter,
    ids = cachedIds(this.app, this.folder),
  ): IssueNote {
    return readIssueNote(this.app, this.folder, file, frontmatter, ids)
  }

  isIssue(file: TFile): boolean {
    return isFileInFolder(file, this.folder, { markdownOnly: true })
  }

  /**
   * Fields and headings go in with one write, so a failure leaves no half a
   * note. The issue it goes under gets a mark first when it has none; with
   * another issue in its file by then, nothing is made. Waits for a trash that
   * is under way: its parent may be in it.
   */
  async create(input: CreateIssueInput): Promise<TFile> {
    const nameOf = (number?: number) => issueFileName(titlePrefix(input.type), input.title, number)
    const path = `${this.folder}/${nameOf()}`
    return inTurn(this.app, async () => {
      await this.checkParent(input.type, input.parent?.file ?? null)
      const frontmatter: Record<string, unknown> = {
        [ISSUE_TYPE_KEY]: input.type,
        [ISSUE_STATUS_KEY]: input.type === 'question' ? QUESTION_STATUSES[0] : HYPOTHESIS_STATUSES[0],
        [ISSUE_ID_KEY]: newId(),
      }
      if (input.target) frontmatter[input.target.kind] = linkTo(this.app, input.target.file, path)
      applyChanges(frontmatter, input.fields ?? {})
      if (input.parent) writeRef(this.app, frontmatter, PARENT_REF, await newRef(this.app, this.folder, input.parent), path)
      const content = `---\n${stringifyYaml(frontmatter).trimEnd()}\n---\n${sectionsTemplate(input)}`
      return createNumbered(this.app, this.folder, nameOf, content)
    })
  }

  /**
   * Gives a note another title, with the prefix it has (or without one). The
   * title it has already is no change, even one that a new note could not get.
   * `shown` is as in {@link update}.
   */
  async rename(file: TFile, title: string, shown?: IssueNote): Promise<void> {
    if (shown) {
      this.checkSeen(shown, await readFreshFrontmatter(this.app, file))
      settleEdit({ shown: shown.title, entered: title, now: issueTitle(file.basename) })
    }
    if (title.trim() === issueTitle(file.basename).trim()) return
    const name = issueFileName(splitIssueName(file.basename).prefix, title)
    const path = normalizePath(`${folderOf(file.path)}/${name}`)
    if (path === file.path.normalize('NFC')) return
    if (isNameTaken(this.app, path, file)) throw new IssueNameTakenError(title)
    try {
      await this.app.fileManager.renameFile(file, path)
    } catch (error) {
      throw isAlreadyThere(error) ? new IssueNameTakenError(title) : error
    }
  }

  /**
   * Writes the fields given. With `shown` (the note as the screen opened it),
   * one that is still as shown is not written, so an unknown status stays;
   * one that was edited here and elsewhere throws ChangedElsewhereError, with
   * nothing saved. So does another issue that is in the file by now.
   */
  async update(file: TFile, changes: IssueChanges, shown?: IssueNote): Promise<void> {
    await this.app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
      if (shown) this.checkSeen(shown, frontmatter)
      applyChanges(frontmatter, changes, shown)
    })
  }

  /**
   * Sets the goal or project the note is for, in place of the one it had;
   * null for none. The goal its own project is for already changes nothing:
   * the project stays. `shown` is as in {@link update}.
   */
  async link(file: TFile, target: IssueTarget | null, goalOf: GoalOfProject, shown?: IssueNote): Promise<void> {
    const chosen: OwnLink | null = target && { kind: target.kind, path: target.file.path }
    await this.app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
      const now = this.read(file, frontmatter)
      if (shown) {
        const entered = chosen && linkId(chosen)
        if (entered === shownLinkId(shown) || isGoalOfOwnProject(ownLink(shown), chosen, goalOf)) return
        settleEdit({ shown: shownLinkId(shown), entered, now: shownLinkId(now) })
      }
      if (isGoalOfOwnProject(ownLink(now), chosen, goalOf)) return
      delete frontmatter[ISSUE_GOAL_KEY]
      delete frontmatter[ISSUE_PROJECT_KEY]
      if (target) frontmatter[target.kind] = linkTo(this.app, target.file, file.path)
    })
  }

  /** The text of each section the note's type has. */
  async readSections(file: TFile): Promise<Partial<Record<SectionKey, string>>> {
    const content = await this.app.vault.read(file)
    return readSections(content, typeOf(content))
  }

  /** One note as its file has it now: the metadata cache learns of a write only a moment later. */
  async readCard(file: TFile): Promise<ShownCard> {
    const content = await this.app.vault.read(file)
    return {
      note: this.read(file, parseFrontmatterFromContent(content)),
      sections: readSections(content, typeOf(content)),
      problem: fieldsProblem(content),
    }
  }

  /** Why no section can be saved, to say so before anything is typed; null when each of them can. */
  async readFieldsProblem(file: TFile): Promise<FieldsProblem | null> {
    return fieldsProblem(await this.app.vault.read(file))
  }

  /** Writes one section; `heading` is for a note without it. `shown` and `seen`, the note it is of, are as in {@link update}. */
  async writeSection(file: TFile, key: SectionKey, value: string, heading: string, shown?: string, seen?: SeenIssue): Promise<void> {
    await this.app.vault.process(file, (content) => {
      if (seen && !fieldsProblem(content)) this.checkSeen(seen, parseFrontmatterFromContent(content))
      const type = typeOf(content)
      if (!hasSection(type, key)) throw new IssueFieldError(key)
      if (shown !== undefined) {
        const [before, entered, now] = [shown, value, readSections(content, type)[key] ?? ''].map(asReadBack)
        if (entered === before) return content
        settleEdit({ shown: before, entered, now })
      }
      return writeSection(content, type, key, value, heading)
    })
  }

  /** See {@link moveIssue}. */
  move(plan: IssueMovePlan): Promise<void> {
    return moveIssue(this.app, this.folder, plan)
  }

  /**
   * Puts an issue at the top for good that is there only because the parent
   * it names is no parent: both lines that name it go. {@link move} is for
   * one that is under another issue.
   */
  clearParent(shown: IssueNote): Promise<void> {
    const { file } = shown
    return inTurn(this.app, () =>
      this.app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
        this.checkSeen(shown, frontmatter)
        const now = this.read(file, frontmatter)
        const isAsShown =
          now.type === 'question' &&
          now.parent?.link === shown.parent?.link &&
          now.parentPath === shown.parentPath &&
          now.parentProblem?.reason === shown.parentProblem?.reason
        if (!isAsShown) throw new IssueMoveError()
        clearRef(frontmatter, PARENT_REF)
      }),
    )
  }

  /** See {@link listPlacements}. */
  listPlacements(): IssuePlacement[] {
    return listPlacements(this.app, this.list())
  }

  /** See {@link placeIssues}. */
  place(placements: readonly IssuePlacement[]): Promise<IssuePlacementResult> {
    return placeIssues(this.app, this.folder, placements)
  }

  /** See {@link readTaskIssue}. */
  readTaskIssue(task: TFile, frontmatter: Record<string, unknown> | undefined = this.app.metadataCache.getFileCache(task)?.frontmatter): TaskIssue | null {
    return readTaskIssue(this.app, this.folder, frontmatter)
  }

  /** See {@link linkTask}. */
  linkTask(task: TFile, issue: SeenIssue | null): Promise<void> {
    return linkTask(this.app, this.folder, task, issue)
  }

  /** See {@link trashIssues}. `taskFolder` is where a restore looks for the tasks of a note that gets another name. */
  trash(files: readonly TFile[], taskFolder: string, isStillWanted?: (note: IssueNote) => boolean): Promise<IssueTrashBackup> {
    return trashIssues(this.app, { issues: this.folder, tasks: taskFolder }, files, isStillWanted)
  }

  /** See {@link restoreIssues}. */
  restore(backup: IssueTrashBackup): Promise<IssueRestoreResult> {
    return restoreIssues(this.app, backup)
  }

  /** By its mark, or by its file while it had none: it may have got one since. */
  private checkSeen({ file, id }: SeenIssue, frontmatter: Record<string, unknown> | undefined): void {
    const isSeen = id === null ? fileAt(this.app, file.path) === file : readId(frontmatter?.[ISSUE_ID_KEY]) === id
    if (!isSeen) throw new ChangedElsewhereError()
  }

  private async checkParent(type: IssueType, parent: TFile | null): Promise<void> {
    if (!parent && type === 'question') return
    const there = parent && this.app.vault.getAbstractFileByPath(parent.path) === parent
    if (!there || !this.isIssue(parent) || readIssueFields(await readFreshFrontmatter(this.app, parent)).type !== 'question') {
      throw new IssueParentError()
    }
  }
}

function typeOf(content: string): IssueType {
  return readIssueFields(parseFrontmatterFromContent(content)).type
}

/** Read from the notes, so a goal renamed since it was shown is still the same one. */
function ownLink({ project, goal }: IssueNote): OwnLink | null {
  return pickOwnLink(project?.file?.path ?? null, goal?.file?.path ?? null)
}

function linkId({ kind, path }: OwnLink): string {
  return `${kind} ${path}`
}

/** A broken link is not the same as none: choosing none takes it out. */
function shownLinkId(note: IssueNote): string | null {
  const own = ownLink(note)
  if (own) return linkId(own)
  const broken = note.project ?? note.goal
  return broken && `broken ${broken.link}`
}

function applyChanges(frontmatter: Record<string, unknown>, changes: IssueChanges, shown?: IssueNote): void {
  const now = readIssueFields(frontmatter)
  if (shown && shown.type !== now.type) throw new ChangedElsewhereError()
  for (const field of Object.keys(CHANGE_KEYS) as (keyof IssueChanges)[]) {
    const entered = changes[field]
    if (entered === undefined) continue
    if (!isWritable(now.type, field, entered)) throw new IssueFieldError(field)
    if (shown) {
      const before = valueOf(shown, field)
      if (entered === before) continue
      settleEdit({ shown: before, entered, now: valueOf(now, field) })
    }
    if (entered === null) delete frontmatter[CHANGE_KEYS[field]]
    else frontmatter[CHANGE_KEYS[field]] = entered
  }
}

/** Whether a note of this type has the field, and would read back what is written. */
function isWritable(type: IssueType, field: keyof IssueChanges, value: IssueValue | null): boolean {
  const readBack = readIssueFields({ [ISSUE_TYPE_KEY]: type, [CHANGE_KEYS[field]]: value })
  return field in readBack && (value === null || valueOf(readBack, field) === value)
}

function valueOf(fields: IssueFields | IssueNote, field: keyof IssueChanges): IssueValue | null {
  return (fields as Partial<Record<keyof IssueChanges, IssueValue | null>>)[field] ?? null
}
