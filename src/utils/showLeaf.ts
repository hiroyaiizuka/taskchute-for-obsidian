import type { WorkspaceLeaf } from 'obsidian'

/** The two workspace calls showLeaf needs; test hosts may lack either. */
export interface ShowLeafWorkspace {
  revealLeaf?: (leaf: WorkspaceLeaf) => Promise<void> | void
  setActiveLeaf?: (leaf: WorkspaceLeaf, params?: { focus?: boolean }) => void
}

/**
 * Switches the user to a leaf, the way clicking its tab does.
 *
 * Opening a tab decides two separate things: which tab is in front of its
 * group (`revealLeaf`), and which leaf is the current one — the one commands,
 * ribbon actions and the next opened note act on (`setActiveLeaf`).
 * `revealLeaf` does only the first. Calling it alone leaves the current leaf
 * on a tab now hidden behind this one, so the next note the user opens goes
 * into that hidden tab and nothing seems to happen (LEV-410).
 */
export async function showLeaf(
  workspace: ShowLeafWorkspace,
  leaf: WorkspaceLeaf,
  options: { focus?: boolean } = {},
): Promise<void> {
  if (typeof workspace.revealLeaf === 'function') {
    await workspace.revealLeaf(leaf)
  }
  if (typeof workspace.setActiveLeaf === 'function') {
    workspace.setActiveLeaf(leaf, { focus: options.focus ?? true })
  }
}

/**
 * Opens a view in `leaf`, in place of what it holds, and shows the tab at once.
 *
 * With `active: true` Obsidian brings the tab to the front again when its view
 * has loaded, over whatever the user has gone to by then (LEV-757). So it is
 * shown here, with no wait in between, and left alone after that.
 */
export async function openInLeaf(workspace: ShowLeafWorkspace, leaf: WorkspaceLeaf, type: string): Promise<void> {
  const opening = leaf.setViewState({ type, active: false })
  const revealing = workspace.revealLeaf?.(leaf)
  workspace.setActiveLeaf?.(leaf, { focus: true })
  await Promise.all([opening, revealing])
}

/** The workspace calls revealView needs. */
export interface RevealViewWorkspace extends ShowLeafWorkspace {
  getLeavesOfType: (viewType: string) => WorkspaceLeaf[]
  getLeaf: (newLeaf: 'tab') => WorkspaceLeaf
}

/** Shows the first leaf of `viewType`, opening one in a new tab when there is none. */
export async function revealView(workspace: RevealViewWorkspace, viewType: string): Promise<WorkspaceLeaf> {
  const open = workspace.getLeavesOfType(viewType)[0]
  const leaf = open ?? workspace.getLeaf('tab')
  await (open ? showLeaf(workspace, leaf) : openInLeaf(workspace, leaf, viewType))
  return leaf
}
