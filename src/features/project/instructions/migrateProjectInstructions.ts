import { Notice } from 'obsidian'
import { t } from '@/i18n'
import type { TaskChutePluginLike } from '@/types'
import { listFilesInFolder } from '@/utils/vaultFiles'
import { ProjectInstructionsStore, aiRoomsRoot, projectsFolderOf } from './ProjectInstructionsStore'

type MigrationPlugin = Pick<TaskChutePluginLike, 'app' | 'pathManager'>

export interface MigrationResult {
  moved: string[]
  failed: string[]
}

/**
 * Moves every old instructions note ("<name> の指示" beside its project) into
 * the project's AI room. A project that can't be moved keeps its old note,
 * which goes on working as before; the next start, or saving the project's
 * instructions from its edit dialog, tries again.
 */
export async function migrateProjectInstructions(plugin: MigrationPlugin): Promise<MigrationResult> {
  const result: MigrationResult = { moved: [], failed: [] }
  const folder = plugin.pathManager.getProjectFolderPath()
  if (!folder) return result
  const store = new ProjectInstructionsStore(plugin.app, aiRoomsRoot(plugin.pathManager), projectsFolderOf(plugin.pathManager))
  for (const project of listFilesInFolder(plugin.app, folder, { markdownOnly: true })) {
    if (store.isInstructionsNote(project) || !store.needsMigration(project)) continue
    try {
      await store.migrate(project)
      result.moved.push(project.basename)
    } catch (error) {
      console.error('[ProjectInstructions] Could not move the instructions into the AI room', project.path, error)
      result.failed.push(project.basename)
    }
  }
  return result
}

/** Says what was moved, and which projects kept their old note. */
export function noticeMigration(result: MigrationResult): void {
  if (result.moved.length > 0) {
    new Notice(
      t('projectInstructions.migrated', 'Moved the AI instructions of {count} project(s) into their AI rooms (AGENTS.md).', {
        count: result.moved.length,
      }),
    )
  }
  if (result.failed.length > 0) {
    new Notice(
      t(
        'projectInstructions.migrateFailed',
        'Could not move the AI instructions of {names}. Their old notes still work; saving the instructions from the project’s edit dialog moves them.',
        { names: result.failed.join(', ') },
      ),
      0,
    )
  }
}

/** Runs the move once the vault's files and links are known. */
export function registerProjectInstructionsMigration(plugin: MigrationPlugin): void {
  plugin.app.workspace.onLayoutReady(() => {
    const run = () => {
      void migrateProjectInstructions(plugin)
        .then(noticeMigration)
        .catch((error) => console.error('[ProjectInstructions] Migration failed', error))
    }
    const cache = plugin.app.metadataCache as unknown as { resolved?: boolean }
    if (cache.resolved === false) {
      const ref = plugin.app.metadataCache.on('resolved', () => {
        plugin.app.metadataCache.offref(ref)
        run()
      })
    } else {
      run()
    }
  })
}
