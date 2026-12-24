/**
 * A stand-in for Obsidian's layout: splits holding tab groups holding leaves,
 * with the calls the actions make on it. `shown()` prints what a person sees.
 *
 * What a real Obsidian (1.13.7) was measured to do, and this does too:
 * - a new leaf is the current one, and in front of its group, as it is made;
 * - a page in a new split starts to load a moment after setViewState is done,
 *   and not at all while another tab is in front of it. As a tab added to a
 *   group it starts at once;
 * - until a page loads, getViewState() still tells the URL from before it;
 * - a sidebar leaf's getContainer() is the main area.
 */
type Direction = 'vertical' | 'horizontal'
interface ViewState {
  type: string
  state?: { url?: string }
}

const SOON_MS = 5

abstract class Item {
  parent: Branch | null = null

  getRoot(): Item {
    return this.parent ? this.parent.getRoot() : this
  }

  getContainer(): Item | null {
    return this.parent?.getContainer() ?? null
  }
}

abstract class Branch extends Item {
  children: Item[] = []

  insert(index: number, item: Item): void {
    item.parent = this
    this.children.splice(index, 0, item)
  }

  remove(item: Item): void {
    this.children.splice(this.children.indexOf(item), 1)
    item.parent = null
    if (this.children.length === 0) this.parent?.remove(this)
  }
}

export class Split extends Branch {
  constructor(
    public direction: Direction,
    children: Item[] = [],
    /** What getContainer() answers here: 'self' for the main area and for a window of its own. */
    private readonly container: 'self' | Split | null = null,
  ) {
    super()
    children.forEach((child, index) => this.insert(index, child))
  }

  getContainer(): Item | null {
    return this.container === 'self' ? this : (this.container ?? super.getContainer())
  }
}

export class Tabs extends Branch {
  front: Item | null = null

  constructor(leaves: FakeLeaf[]) {
    super()
    leaves.forEach((leaf, index) => this.insert(index, leaf))
    this.front = leaves[0] ?? null
  }
}

export class FakeLeaf extends Item {
  /** The URL asked for that has not started to load. */
  private waiting: string | null = null

  constructor(
    private readonly workspace: FakeWorkspace,
    private current: ViewState = { type: 'empty' },
    private readonly inNewSplit = false,
  ) {
    super()
  }

  getViewState(): ViewState {
    return this.current
  }

  async setViewState(next: ViewState): Promise<void> {
    const url = next.state?.url ?? ''
    await this.workspace.waitsFor.get(url)
    if (this.workspace.failsToOpen.has(url)) throw new Error(`no view for ${url}`)
    this.current = { type: next.type, state: { url: this.current.state?.url ?? '' } }
    this.waiting = url
    if (this.inNewSplit) this.workspace.soon(() => this.loadIfInFront())
    else this.loadIfInFront()
  }

  loadIfInFront(): void {
    const url = this.waiting
    if (url === null || (this.parent as Tabs | null)?.front !== this) return
    this.waiting = null
    this.workspace.soon(() => {
      this.workspace.visits.push(url)
      this.goTo(this.workspace.redirects.get(url) ?? url)
    })
  }

  /** The page moves on by itself, as when the person follows a link in it. */
  goTo(url: string): void {
    this.current = { ...this.current, state: { url } }
  }

  detach(): void {
    const group = this.parent as Tabs | null
    group?.remove(this)
    if (group?.front === this) group.front = group.children[0] ?? null
    this.workspace.leftBehind(this)
  }

  get label(): string {
    return this.current.state?.url || this.current.type
  }
}

export class FakeWorkspace {
  readonly rootSplit = new Split('vertical', [], 'self')
  readonly leftSplit = new Split('horizontal', [], this.rootSplit)
  readonly rightSplit = new Split('horizontal', [], this.rootSplit)
  activeLeaf: FakeLeaf | null = null
  /** The URLs asked of a server, in order. */
  readonly visits: string[] = []
  readonly redirects = new Map<string, string>()
  readonly failsToOpen = new Set<string>()
  readonly waitsFor = new Map<string, Promise<void>>()
  private readonly popouts: Split[] = []
  private pending = 0

  leaf(type: string, url?: string): FakeLeaf {
    return new FakeLeaf(this, { type, state: { url } })
  }

  popout(children: Item[]): Split {
    const popout = new Split('vertical', children, 'self')
    this.popouts.push(popout)
    return popout
  }

  soon(work: () => void): void {
    this.pending += 1
    setTimeout(() => {
      this.pending -= 1
      work()
    }, SOON_MS)
  }

  /** Waits until every page that is going to load has. */
  async settled(): Promise<void> {
    while (this.pending > 0) await new Promise((resolve) => setTimeout(resolve, 1))
  }

  private leaves(item: Item): FakeLeaf[] {
    if (item instanceof FakeLeaf) return [item]
    return item instanceof Branch ? item.children.flatMap((child) => this.leaves(child)) : []
  }

  /** Obsidian makes some other leaf the current one when that one is closed. */
  leftBehind(closed: FakeLeaf): void {
    if (this.activeLeaf === closed) this.activeLeaf = this.leaves(this.rootSplit)[0] ?? null
  }

  getLeavesOfType(type: string): FakeLeaf[] {
    return [this.rootSplit, ...this.popouts, this.leftSplit, this.rightSplit]
      .flatMap((root) => this.leaves(root))
      .filter((leaf) => leaf.getViewState().type === type)
  }

  getMostRecentLeaf(root: Item = this.rootSplit): FakeLeaf | null {
    return this.leaves(root)[0] ?? null
  }

  createLeafInParent(parent: Tabs, index: number): FakeLeaf {
    const leaf = new FakeLeaf(this)
    parent.insert(index, leaf)
    parent.front = leaf
    this.activeLeaf = leaf
    return leaf
  }

  createLeafBySplit(beside: FakeLeaf, direction: Direction = 'vertical'): FakeLeaf {
    const leaf = new FakeLeaf(this, undefined, true)
    const group = beside.parent as Tabs
    const split = group.parent as Split
    const index = split.children.indexOf(group)
    if (split.direction === direction) {
      split.insert(index + 1, new Tabs([leaf]))
    } else {
      split.children.splice(index, 1)
      split.insert(index, new Split(direction, [group, new Tabs([leaf])]))
    }
    this.activeLeaf = leaf
    return leaf
  }

  async revealLeaf(leaf: FakeLeaf): Promise<void> {
    await Promise.resolve()
    ;(leaf.parent as Tabs).front = leaf
    this.soon(() => leaf.loadIfInFront())
  }

  getActiveViewOfType(): { leaf: FakeLeaf } | null {
    return this.activeLeaf && { leaf: this.activeLeaf }
  }

  /** Brings the leaf to the front too: TaskChuteViewController.createBackgroundView relies on that. */
  setActiveLeaf(leaf: FakeLeaf): void {
    this.activeLeaf = leaf
    ;(leaf.parent as Tabs).front = leaf
  }

  /** `a* b | c*`: two groups side by side, a star on the tab in front of each. `/` is one above the other. */
  shown(item: Item = this.rootSplit): string {
    if (item instanceof Tabs) {
      return item.children.map((leaf) => `${(leaf as FakeLeaf).label}${item.front === leaf ? '*' : ''}`).join(' ')
    }
    const { direction, children } = item as Split
    const parts = children.map((child) => (child instanceof Split ? `(${this.shown(child)})` : this.shown(child)))
    return parts.join(direction === 'vertical' ? ' | ' : ' / ')
  }
}
