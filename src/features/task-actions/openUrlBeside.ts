import { Platform, View, type App, type Workspace, type WorkspaceLeaf, type WorkspaceSplit } from 'obsidian'

/** The core plugin, and the type of the views it opens. */
const WEB_VIEWER = 'webviewer'

/** The fields of a split or a tab group that Obsidian's typings leave out. */
interface LayoutNode {
  parent: LayoutNode
  children: LayoutNode[]
  direction?: 'vertical' | 'horizontal'
}

/** The URL each tab was opened for: its page may redirect or move on. */
const openedFor = new WeakMap<WorkspaceLeaf, string>()

/** One at a time, so each finds the split and the tabs the one before it made. */
let lastOpened: Promise<unknown> = Promise.resolve()

export function isWebViewerOn(app: App): boolean {
  const { internalPlugins } = app as App & {
    internalPlugins?: { getPluginById(id: string): { enabled: boolean } | null }
  }
  return Platform.isDesktop && internalPlugins?.getPluginById(WEB_VIEWER)?.enabled === true
}

/**
 * Shows `url` in a Web viewer tab to the right of `beside`, and leaves the
 * person where they are. `shown` holds the tabs this start has shown so far;
 * the first of them in a tab group stays in front.
 */
export function openUrlBeside(
  workspace: Workspace,
  url: string,
  beside: WorkspaceLeaf,
  shown: Set<WorkspaceLeaf>,
): Promise<void> {
  const opened = lastOpened.then(async () => {
    const { href } = new URL(url)
    const groups = groupsToShowIn(workspace, beside)
    const from = currentLeaf(workspace)
    // Making a tab moves the person to it.
    const goBack = () => {
      const current = currentLeaf(workspace)
      if (from && current && shown.has(current)) workspace.setActiveLeaf(from, { focus: false })
    }
    const found = findTab(workspace, href, groups, shown)
    const leaf =
      found ??
      (groups[0]
        ? workspace.createLeafInParent(groups[0] as unknown as WorkspaceSplit, groups[0].children.length)
        : workspace.createLeafBySplit(beside, 'vertical'))
    shown.add(leaf)
    try {
      // Empty until the tab has loaded what it was asked for.
      const current = leaf.getViewState().state?.url
      if (!found || (current && current !== href)) {
        await leaf.setViewState({ type: WEB_VIEWER, state: { url: href, navigate: true } })
      }
      openedFor.set(leaf, href)
      // Every time: a new tab comes to the front, and a page hidden too early never loads.
      const front = [...shown].find((tab) => tab.parent === leaf.parent) ?? leaf
      await workspace.revealLeaf(front)
      // Going back to a tab of this very group would hide the page.
      if (from?.parent !== leaf.parent) goBack()
      else if ([from, ...shown].some((tab) => tab === currentLeaf(workspace))) workspace.setActiveLeaf(front, { focus: false })
    } catch (error) {
      goBack()
      shown.delete(leaf)
      if (!found) leaf.detach()
      throw error
    }
  })
  lastOpened = opened.catch(() => undefined)
  return opened
}

function currentLeaf(workspace: Workspace): WorkspaceLeaf | undefined {
  return workspace.getActiveViewOfType(View)?.leaf
}

/** The tab that shows `href` now, else the one opened for it. */
function findTab(
  workspace: Workspace,
  href: string,
  groups: LayoutNode[],
  shown: Set<WorkspaceLeaf>,
): WorkspaceLeaf | undefined {
  const tabs = workspace
    .getLeavesOfType(WEB_VIEWER)
    .filter((leaf) => groups.includes(leaf.parent as unknown as LayoutNode))
  return (
    // One this start has shown may be on its way to another URL.
    tabs.find((leaf) => !shown.has(leaf) && leaf.getViewState().state?.url === href) ??
    tabs.find((leaf) => openedFor.get(leaf) === href)
  )
}

/** The tab groups whose pages are used again. A new tab goes in the first, or in a split when there is none. */
function groupsToShowIn(workspace: Workspace, beside: WorkspaceLeaf): LayoutNode[] {
  const root = beside.getRoot()
  if (root !== workspace.leftSplit && root !== workspace.rightSplit) return groupsToTheRight(beside)
  const main = workspace.getMostRecentLeaf(workspace.rootSplit)
  if (!main) throw new Error('The main area has no tab to open beside')
  return [main.parent as unknown as LayoutNode, ...groupsIn(workspace.rootSplit as unknown as LayoutNode)]
}

/** Nearest first. */
function groupsToTheRight(leaf: WorkspaceLeaf): LayoutNode[] {
  const container = leaf.getContainer() as unknown as LayoutNode
  const groups: LayoutNode[] = []
  for (let node = leaf.parent as unknown as LayoutNode; node !== container; node = node.parent) {
    const { children, direction } = node.parent
    if (direction === 'vertical') groups.push(...children.slice(children.indexOf(node) + 1).flatMap(groupsIn))
  }
  return groups
}

/** Only a tab group's children have no children of their own. */
function groupsIn(node: LayoutNode): LayoutNode[] {
  return node.children[0]?.children ? node.children.flatMap(groupsIn) : [node]
}
