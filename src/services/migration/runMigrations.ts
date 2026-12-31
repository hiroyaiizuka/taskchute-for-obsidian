import type { App, TFile } from 'obsidian'

/** Takes a file's content from the version before `to` to `to`, that number written in it. */
export interface MigrationStep {
  to: number
  /**
   * Must give the same result on every device and every time it runs. It may
   * make other files: the file's own content, with its new number, is written
   * only after it returns, so a run cut short starts again from here.
   */
  migrate(content: string, file: TFile): string | Promise<string>
}

/** One class of data, versioned on its own. */
export interface DataKind {
  name: string
  files(): TFile[]
  /** The version `content` is written in, or null when it can't be told. */
  versionOf(content: string): number | null
  /** One step per version, oldest first, without gaps. */
  steps: readonly MigrationStep[]
}

export interface MigrationReport {
  migrated: string[]
  /** Left as they were; the next start tries again. */
  failed: string[]
}

const MAX_ATTEMPTS = 3

/** Runs the steps a file lacks, in order. False when it needed none. */
async function migrateFile(app: App, kind: DataKind, file: TFile): Promise<boolean> {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const before = await app.vault.read(file)
    const version = kind.versionOf(before)
    if (version === null) return false
    let content = before
    for (const step of kind.steps) {
      if (step.to <= version) continue
      content = await step.migrate(content, file)
      if (kind.versionOf(content) !== step.to) {
        throw new Error(`The step to version ${step.to} of ${kind.name} did not write its number`)
      }
    }
    if (content === before) return false

    let written = false
    await app.vault.process(file, (current) => {
      written = current === before
      return written ? content : current
    })
    if (written) return true
  }
  throw new Error(`${file.path} kept changing while it was migrated`)
}

function assertSteps(kind: DataKind): void {
  kind.steps.forEach((step, index) => {
    if (index > 0 && step.to !== kind.steps[index - 1].to + 1) {
      throw new Error(`The migration steps of ${kind.name} are not in order`)
    }
  })
}

/**
 * Brings every file of every kind up to its newest version, one file at a
 * time. A file of a version newer than the last step is left alone.
 */
export async function runMigrations(
  app: App,
  kinds: readonly DataKind[],
  shouldStop: () => boolean = () => false,
): Promise<MigrationReport> {
  const report: MigrationReport = { migrated: [], failed: [] }
  for (const kind of kinds) {
    assertSteps(kind)
    if (kind.steps.length === 0) continue
    for (const file of kind.files()) {
      if (shouldStop()) return report
      try {
        if (await migrateFile(app, kind, file)) report.migrated.push(file.path)
      } catch (error) {
        console.error('[Migration] Could not migrate', file.path, error)
        report.failed.push(file.path)
      }
    }
  }
  return report
}
