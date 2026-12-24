/**
 * A stand-in for Obsidian's layout: splits holding tab groups holding leaves,
 * with the calls the actions make on it. `shown()` prints what a person sees.
 */
type Direction = 'vertical' | 'horizontal'
interface ViewState {
  type: string
  state?: { url?: string }
  active?: boolean
}

abstract class Item {
  parent: Branch | null = null

  getRoot(): Item {
    return this.parent ? this.parent.getRoot() : this
  }

  getContainer(): Item | null {
    return this instanceof Split && this.isContainer ? this : (this.parent?.getContainer() ?? null)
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
    readonly isContainer = false,
  ) {
    super()
    children.forEach((child, index) => this.insert(index, child))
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
  constructor(
    private readonly workspace: FakeWorkspace,
    private current: ViewState = { type: 'empty' },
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
    this.current = { ...next, state: { url: this.workspace.redirects.get(url) ?? url } }
    if (next.active) this.workspace.activeLeaf = this
  }

  /** The page moves on by itself, as when the person follows a link in it. */
  goTo(url: string): void {
    this.current = { ...this.current, state: { url } }
  }

  detach(): void {
    this.parent?.remove(this)
  }

  get label(): string {
    return this.current.state?.url || this.current.type
  }
}

export class FakeWorkspace {
  readonly rootSplit = new Split('vertical', [], true)
  readonly leftSplit = new Split('horizontal')
  readonly rightSplit = new Split('horizontal')
  activeLeaf: FakeLeaf | null = null
  readonly redirects = new Map<string, string>()
  readonly failsToOpen = new Set<string>()
  readonly waitsFor = new Map<string, Promise<void>>()
  private readonly popouts: Split[] = []

  leaf(type: string, url?: string): FakeLeaf {
    return new FakeLeaf(this, { type, state: { url } })
  }

  popout(children: Item[]): Split {
    const popout = new Split('vertical', children, true)
    this.popouts.push(popout)
    return popout
  }

  private leaves(item: Item): FakeLeaf[] {
    if (item instanceof FakeLeaf) return [item]
    return item instanceof Branch ? item.children.flatMap((child) => this.leaves(child)) : []
  }

  getLeavesOfType(type: string): FakeLeaf[] {
    return [this.rootSplit, ...this.popouts, this.leftSplit, this.rightSplit]
      .flatMap((root) => this.leaves(root))
      .filter((leaf) => leaf.getViewState().type === type)
  }

  getMostRecentLeaf(root: Item = this.rootSplit): FakeLeaf | null {
    return this.leaves(root)[0] ?? null
  }

  createLeafInParent(parent: Branch, index: number): FakeLeaf {
    const leaf = new FakeLeaf(this)
    parent.insert(index, leaf)
    return leaf
  }

  createLeafBySplit(beside: FakeLeaf, direction: Direction = 'vertical'): FakeLeaf {
    const leaf = new FakeLeaf(this)
    const group = beside.parent as Tabs
    const split = group.parent as Split
    const index = split.children.indexOf(group)
    if (split.direction === direction) {
      split.insert(index + 1, new Tabs([leaf]))
    } else {
      split.children.splice(index, 1)
      split.insert(index, new Split(direction, [group, new Tabs([leaf])]))
    }
    return leaf
  }

  async revealLeaf(leaf: FakeLeaf): Promise<void> {
    await Promise.resolve()
    ;(leaf.parent as Tabs).front = leaf
  }

  setActiveLeaf(leaf: FakeLeaf): void {
    this.activeLeaf = leaf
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
