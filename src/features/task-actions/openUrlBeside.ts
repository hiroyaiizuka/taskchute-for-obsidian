import { Platform, type App, type Workspace, type WorkspaceLeaf, type WorkspaceSplit } from 'obsidian'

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
 * Shows `url` in a Web viewer tab to the right of `beside`, without taking the
 * focus. `fronted` holds the tab groups this start has already brought a tab
 * to the front of; a later URL stays behind that one.
 */
export function openUrlBeside(
  workspace: Workspace,
  url: string,
  beside: WorkspaceLeaf,
  fronted: Set<unknown>,
): Promise<void> {
  const opened = lastOpened.then(async () => {
    const { href } = new URL(url)
    const leaf = findTab(workspace, href, beside) ?? (await openTab(workspace, href, beside))
    if (fronted.has(leaf.parent)) return
    await workspace.revealLeaf(leaf)
    fronted.add(leaf.parent)
  })
  lastOpened = opened.catch(() => undefined)
  return opened
}

function findTab(workspace: Workspace, href: string, beside: WorkspaceLeaf): WorkspaceLeaf | undefined {
  const tabs = workspace
    .getLeavesOfType(WEB_VIEWER)
    .filter((leaf) => leaf.parent !== beside.parent)
    .filter((leaf) => openedFor.get(leaf) === href || leaf.getViewState().state?.url === href)
  return tabs.find((leaf) => leaf.getContainer() === beside.getContainer()) ?? tabs[0]
}

async function openTab(workspace: Workspace, href: string, beside: WorkspaceLeaf): Promise<WorkspaceLeaf> {
  const group = groupToOpenIn(workspace, beside)
  const leaf = group
    ? workspace.createLeafInParent(group as unknown as WorkspaceSplit, group.children.length)
    : workspace.createLeafBySplit(beside, 'vertical')
  try {
    await leaf.setViewState({ type: WEB_VIEWER, state: { url: href, navigate: true } })
  } catch (error) {
    leaf.detach()
    throw error
  }
  openedFor.set(leaf, href)
  return leaf
}

/** The tab group to open in, or null to split `beside`. */
function groupToOpenIn(workspace: Workspace, beside: WorkspaceLeaf): LayoutNode | null {
  const root = beside.getRoot()
  if (root !== workspace.leftSplit && root !== workspace.rightSplit) return groupToTheRight(beside)
  const main = workspace.getMostRecentLeaf(workspace.rootSplit)
  if (!main) throw new Error('The main area has no tab to open beside')
  return main.parent as unknown as LayoutNode
}

function groupToTheRight(leaf: WorkspaceLeaf): LayoutNode | null {
  const container = leaf.getContainer() as unknown as LayoutNode
  for (let node = leaf.parent as unknown as LayoutNode; node !== container; node = node.parent) {
    const { children, direction } = node.parent
    let next = direction === 'vertical' ? children[children.indexOf(node) + 1] : undefined
    if (!next) continue
    // A split there may hold more splits; only a tab group's children have none of their own.
    while (next.children[0]?.children) next = next.children[0]
    return next
  }
  return null
}
