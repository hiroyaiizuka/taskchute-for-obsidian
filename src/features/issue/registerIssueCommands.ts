import type { Plugin } from 'obsidian'
import { t } from '@/i18n'
import { VIEW_TYPE_ISSUES, type TaskChutePluginLike } from '@/types'
import { revealView } from '@/utils/showLeaf'
import { openCreateIssue } from './createIssue'
import { isIssueFeatureEnabled } from './IssueConfig'

type IssuePlugin = Pick<TaskChutePluginLike, 'app' | 'settings'> & Pick<Plugin, 'addCommand'>

/** Only in the palette while issues are on. The ids are stable once released. */
export function registerIssueCommands(plugin: IssuePlugin): void {
  const add = (id: string, name: string, run: () => void) =>
    plugin.addCommand({
      id,
      name,
      checkCallback: (checking) => {
        if (!isIssueFeatureEnabled(plugin.settings)) return false
        if (!checking) run()
        return true
      },
    })
  add('open-issues', t('issues.command.open', 'Open issues'), () => void openIssueScreen(plugin))
  add('create-issue', t('issues.command.create', 'Create issue'), () =>
    openCreateIssue(plugin, ({ path }) => void openIssueScreen(plugin, path)),
  )
}

/** Opens the issue screen, or brings it forward, at the card of the note at `path` when given. */
export async function openIssueScreen(
  { app, settings }: Pick<TaskChutePluginLike, 'app' | 'settings'>,
  path?: string,
): Promise<void> {
  if (!isIssueFeatureEnabled(settings)) return
  const { view } = await revealView(app.workspace, VIEW_TYPE_ISSUES)
  if (path) (view as { showIssue?: (path: string) => void }).showIssue?.(path)
}
