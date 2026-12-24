import { VIEW_TYPE_PROJECT, type TaskChutePluginLike } from '@/types'
import { showLeaf } from '@/utils/showLeaf'

/** Opens a project's screen (LEV-424): the tab already showing it, or a new one. */
export async function openProjectScreen(plugin: Pick<TaskChutePluginLike, 'app'>, projectPath: string): Promise<void> {
  const { workspace } = plugin.app
  // Read from the state: a tab restored but not yet looked at has no view of ours.
  let leaf = workspace.getLeavesOfType(VIEW_TYPE_PROJECT).find((open) => open.getViewState().state?.path === projectPath)
  if (!leaf) {
    leaf = workspace.getLeaf('tab')
    await leaf.setViewState({ type: VIEW_TYPE_PROJECT, active: true, state: { path: projectPath } })
  }
  await showLeaf(workspace, leaf)
}
