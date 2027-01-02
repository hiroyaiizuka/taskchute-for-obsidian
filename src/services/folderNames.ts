/**
 * TaskChute's folder names (LEV-458). Older vaults have singular folders
 * (Task, Log, Review, Project, Goal); new vaults get plural ones. Nothing is
 * moved: whichever spelling a vault already has keeps being used.
 */

export const FOLDER_NAME_PAIRS = {
  task: { singular: 'Task', plural: 'Tasks' },
  log: { singular: 'Log', plural: 'Logs' },
  review: { singular: 'Review', plural: 'Reviews' },
  project: { singular: 'Project', plural: 'Projects' },
  goal: { singular: 'Goal', plural: 'Goals' },
  issue: { singular: 'Issue', plural: 'Issues' },
} as const

export type FolderKind = keyof typeof FOLDER_NAME_PAIRS

export type FolderNameChoices = Partial<Record<FolderKind, string>>

/** What the vault holds under one spelling. */
export interface FolderState {
  exists: boolean
  /** Has at least one file or folder inside. */
  filled: boolean
}

export interface FolderNameInput {
  singular: string
  plural: string
  /** The name remembered in the settings, if any. */
  remembered: string | undefined
  stateOf: (name: string) => FolderState
}

export interface FolderNameDecision {
  /** Null when both spellings hold files and neither is remembered yet. */
  name: string | null
  /** Whether `name` should be written to the settings. */
  remember: boolean
}

export class AmbiguousFolderError extends Error {
  readonly kind: FolderKind
  readonly candidates: readonly [string, string]

  constructor(kind: FolderKind, candidates: readonly [string, string]) {
    super(`Folder choice required for ${kind}: ${candidates[0]} or ${candidates[1]}`)
    this.name = 'AmbiguousFolderError'
    this.kind = kind
    this.candidates = candidates
  }
}

export function isAmbiguousFolderError(error: unknown): error is AmbiguousFolderError {
  return error instanceof AmbiguousFolderError
}

export function peekTaskFolder(
  pathManager:
    | { getTaskFolderPath?: () => string; peekGroupFolderPath?: (kind: 'task') => string | null }
    | null
    | undefined,
): string | null {
  if (!pathManager) return null
  if (pathManager.peekGroupFolderPath) return pathManager.peekGroupFolderPath('task')
  return pathManager.getTaskFolderPath?.() ?? null
}

export function peekLogFolder(
  pathManager:
    | { getLogDataPath?: () => string; peekGroupFolderPath?: (kind: 'log') => string | null }
    | null
    | undefined,
): string | null {
  if (!pathManager) return null
  if (pathManager.peekGroupFolderPath) return pathManager.peekGroupFolderPath('log')
  return pathManager.getLogDataPath?.() ?? null
}

/**
 * When one spelling is remembered, keep it unless it is empty and the other
 * holds files. With neither remembered and files in both, hold until the user
 * chooses rather than guessing one side.
 */
export function decideFolderName(input: FolderNameInput): FolderNameDecision {
  const { singular, plural, remembered, stateOf } = input
  if (remembered === singular || remembered === plural) {
    const other = remembered === plural ? singular : plural
    if (!stateOf(remembered).filled && stateOf(other).filled) {
      return { name: other, remember: true }
    }
    return { name: remembered, remember: false }
  }

  const pluralState = stateOf(plural)
  const singularState = stateOf(singular)
  if (pluralState.filled && singularState.filled) {
    return { name: null, remember: false }
  }
  if (pluralState.exists && (pluralState.filled || !singularState.filled)) {
    return { name: plural, remember: true }
  }
  if (singularState.exists) return { name: singular, remember: true }
  return { name: plural, remember: false }
}
