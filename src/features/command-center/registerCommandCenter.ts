import { t } from '@/i18n'
import { VIEW_TYPE_COMMAND_CENTER, type TaskChutePluginLike } from '@/types'
import { revealView } from '@/utils/showLeaf'
import { registerCenterSlots } from './centerSlots'
import { renderProjectWorkspace } from './ProjectWorkspace'

type CommandPlugin = Pick<TaskChutePluginLike, 'app'> & {
  addCommand: (command: { id: string; name: string; callback: () => void }) => unknown
}

/** LEV-505: the command that opens the command center. */
export function registerCommandCenter(plugin: CommandPlugin): void {
  // LEV-424: a project opens as its workspace.
  registerCenterSlots({ project: renderProjectWorkspace })
  plugin.addCommand({
    id: 'open-command-center',
    name: t('commands.openCommandCenter', 'Open command center'),
    callback: () => {
      void revealView(plugin.app.workspace, VIEW_TYPE_COMMAND_CENTER)
    },
  })
}
