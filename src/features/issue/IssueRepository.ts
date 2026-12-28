import { normalizePath, stringifyYaml, type TFile } from 'obsidian'
import { compareOrder } from '@/features/goal/GoalConfig'
import { ChangedElsewhereError, settleEdit } from '@/utils/changedElsewhere'
import { parseFrontmatterFromContent } from '@/utils/taskFrontmatter'
import { isFileInFolder, listFilesInFolder } from '@/utils/vaultFiles'
import {
  HYPOTHESIS_STATUSES,
  ISSUE_AIM_KEY,
  ISSUE_DUE_KEY,
  ISSUE_GOAL_KEY,
  ISSUE_PARENT_KEY,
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
import {
  createNumbered,
  folderOf,
  isAlreadyThere,
  isNameTaken,
  linkTo,
  readFreshFields,
  resolveLink,
  type IssueApp,
} from './IssueNoteFiles'
import { hasSection, readSections, sectionsTemplate, writeSection, type SectionKey, type TypeAndHeadings } from './IssueNoteSections'
import { restoreIssues, trashIssues, type IssueRestoreResult, type IssueTrashBackup } from './IssueTrash'

/** A link as the note has it, and the note it leads to: null when it leads nowhere. */
export interface LinkedNote {
  link: string
  file: TFile | null
}

type Resolved<Fields> = Fields extends IssueFields
  ? Omit<Fields, 'parentLink' | 'target'> & {
      file: TFile
      title: string
      /** Whatever note the link leads to: also a hypothesis, one outside the folder, or the note itself. */
      parent: LinkedNote | null
      target: (LinkedNote & { kind: IssueTargetKind }) | null
    }
  : never

export type IssueNote = Resolved<IssueFields>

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
  /** The issue it goes under. A hypothesis needs one. */
  parent: TFile | null
  target?: IssueTarget | null
  fields?: IssueChanges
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

  /** Every note in the folder, also one whose links lead nowhere or to a wrong place. */
  list(): IssueNote[] {
    return listFilesInFolder(this.app, this.folder, { markdownOnly: true })
      .map((file) => this.read(file))
      .sort((left, right) => compareOrder(left.order, right.order) || left.title.localeCompare(right.title, 'ja'))
  }

  read(file: TFile, frontmatter: Record<string, unknown> | undefined = this.app.metadataCache.getFileCache(file)?.frontmatter): IssueNote {
    const { parentLink, target, ...fields } = readIssueFields(frontmatter)
    const linked = (link: string): LinkedNote => ({ link, file: resolveLink(this.app, link, file.path) })
    return {
      ...fields,
      file,
      title: issueTitle(file.basename),
      parent: parentLink ? linked(parentLink) : null,
      target: target ? { kind: target.kind, ...linked(target.link) } : null,
    }
  }

  isIssue(file: TFile): boolean {
    return isFileInFolder(file, this.folder, { markdownOnly: true })
  }

  /** Fields and headings go in with one write, so a failure leaves no half a note. */
  async create(input: CreateIssueInput): Promise<TFile> {
    const nameOf = (number?: number) => issueFileName(titlePrefix(input.type), input.title, number)
    const path = `${this.folder}/${nameOf()}`
    await this.checkParent(input.type, input.parent)
    const frontmatter: Record<string, unknown> = {
      [ISSUE_TYPE_KEY]: input.type,
      [ISSUE_STATUS_KEY]: input.type === 'question' ? QUESTION_STATUSES[0] : HYPOTHESIS_STATUSES[0],
    }
    if (input.parent) frontmatter[ISSUE_PARENT_KEY] = linkTo(this.app, input.parent, path)
    if (input.target) frontmatter[input.target.kind] = linkTo(this.app, input.target.file, path)
    applyChanges(frontmatter, input.fields ?? {})
    const content = `---\n${stringifyYaml(frontmatter).trimEnd()}\n---\n${sectionsTemplate(input)}`
    return createNumbered(this.app, this.folder, nameOf, content)
  }

  /** Gives a note another title, with the prefix it has (or without one). */
  async rename(file: TFile, title: string): Promise<void> {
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
   * nothing saved.
   */
  async update(file: TFile, changes: IssueChanges, shown?: IssueNote): Promise<void> {
    await this.app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
      applyChanges(frontmatter, changes, shown)
    })
  }

  /** Sets the goal or project the note is for, in place of the one it had; null for none. `shown` is as in {@link update}. */
  async link(file: TFile, target: IssueTarget | null, shown?: Pick<IssueNote, 'target'>): Promise<void> {
    await this.app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
      if (shown) {
        // Compared as notes: a goal renamed meanwhile is still the same one.
        const id = (of: IssueNote['target']) => of && `${of.kind} ${of.file?.path ?? of.link}`
        const entered = target && `${target.kind} ${target.file.path}`
        if (entered === id(shown.target)) return
        settleEdit({ shown: id(shown.target), entered, now: id(this.read(file, frontmatter).target) })
      }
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

  /** Writes one section; `heading` is for a note without it. `shown` is as in {@link update}. */
  async writeSection(file: TFile, key: SectionKey, value: string, heading: string, shown?: string): Promise<void> {
    await this.app.vault.process(file, (content) => {
      const type = typeOf(content)
      if (!hasSection(type, key)) throw new IssueFieldError(key)
      if (shown !== undefined) {
        const entered = value.trim()
        if (entered === shown) return content
        settleEdit({ shown, entered, now: readSections(content, type)[key] ?? '' })
      }
      return writeSection(content, key, value, heading)
    })
  }

  /** See {@link trashIssues}. */
  trash(files: readonly TFile[]): Promise<IssueTrashBackup> {
    return trashIssues(this.app, this.folder, files)
  }

  /** See {@link restoreIssues}. */
  restore(backup: IssueTrashBackup): Promise<IssueRestoreResult> {
    return restoreIssues(this.app, backup)
  }

  private async checkParent(type: IssueType, parent: TFile | null): Promise<void> {
    if (!parent && type === 'question') return
    if (!parent || !this.isIssue(parent) || (await readFreshFields(this.app, parent)).type !== 'question') {
      throw new IssueParentError()
    }
  }
}

function typeOf(content: string): IssueType {
  return readIssueFields(parseFrontmatterFromContent(content)).type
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
