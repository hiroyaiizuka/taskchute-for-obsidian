import type { App, WorkspaceLeaf } from 'obsidian'
import { revealView, showLeaf } from '@/utils/showLeaf'

/**
 * LEV-505: the ↑ / ↓ / [司令塔] buttons move between the three screens
 * (today → command center → tree) in the same tab, the way Orca swaps its
 * main area. A screen already open in another tab is shown there instead, so
 * no screen is ever open twice.
 */
export async function switchScreen(app: App, from: WorkspaceLeaf | null, viewType: string): Promise<WorkspaceLeaf> {
  const workspace = app.workspace
  const existing = workspace.getLeavesOfType(viewType)[0]
  if (existing) {
    await showLeaf(workspace, existing)
    return existing
  }
  if (from) {
    await from.setViewState({ type: viewType, active: true })
    await showLeaf(workspace, from)
    return from
  }
  return revealView(workspace, viewType)
}
