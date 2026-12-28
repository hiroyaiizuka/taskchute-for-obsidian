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
  name: string
  /** Whether `name` should be written to the settings. */
  remember: boolean
}

/**
 * Plural when it exists, else singular when it exists, else plural (made later).
 * A remembered name sticks, so a device that syncs late doesn't split the
 * folder in two — unless the remembered one is empty and the other has files,
 * which is that split having already happened.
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
  if (pluralState.exists && (pluralState.filled || !singularState.filled)) {
    return { name: plural, remember: true }
  }
  if (singularState.exists) return { name: singular, remember: true }
  return { name: plural, remember: false }
}
