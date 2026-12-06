import type { Command, EventRef, Menu, TAbstractFile } from 'obsidian'
import { TFile } from 'obsidian'
import { t } from '@/i18n'
import type { TaskChutePluginLike } from '@/types'
import {
  openProjectInstructionsEditor,
  resolveProjectForInstructions,
} from './openProjectInstructionsEditor'

export const EDIT_PROJECT_INSTRUCTIONS_COMMAND_ID = 'edit-project-ai-instructions'

type CommandPlugin = Pick<TaskChutePluginLike, 'app' | 'pathManager' | 'settings' | 'manifest'> & {
  addCommand(command: Command): Command
  registerEvent(ref: EventRef): void
}

/**
 * Edit a project's AI instructions from its note (LEV-419), whichever way the
 * projects are shown. The Bases kanban's cards are drawn by Obsidian and have
 * no pencil, so this is the way in there:
 *
 * - the command "Edit project AI instructions", offered while a project note
 *   (or its instructions note) is the active file;
 * - the same item in the note's "…" menu (and the file explorer's).
 */
export function registerProjectInstructionsCommand(plugin: CommandPlugin): void {
  const label = () => t('projectInstructions.editCommand', 'Edit project AI instructions')

  plugin.addCommand({
    id: EDIT_PROJECT_INSTRUCTIONS_COMMAND_ID,
    name: label(),
    checkCallback: (checking) => {
      const project = resolveProjectForInstructions(plugin, plugin.app.workspace.getActiveFile())
      if (!project) return false
      if (!checking) void openProjectInstructionsEditor(plugin, project)
      return true
    },
  })

  plugin.registerEvent(
    plugin.app.workspace.on('file-menu', (menu: Menu, file: TAbstractFile) => {
      if (!(file instanceof TFile)) return
      const project = resolveProjectForInstructions(plugin, file)
      if (!project) return
      menu.addItem((item) =>
        item
          .setTitle(label())
          .setIcon('scroll-text')
          .onClick(() => {
            void openProjectInstructionsEditor(plugin, project)
          }),
      )
    }),
  )
}
