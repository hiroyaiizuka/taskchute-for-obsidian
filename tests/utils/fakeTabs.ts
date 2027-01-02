import type { WorkspaceLeaf } from 'obsidian'

/**
 * Tabs that come to the front as Obsidian's do (measured, LEV-757): a tab
 * opened with `active: true` is made current once more when its view has
 * loaded, whatever the user has gone to in the meantime.
 */
export class FakeTabs {
  front: unknown = null
  current: unknown = null
  private finish = (): void => undefined
  private readonly loaded = new Promise<void>((resolve) => (this.finish = resolve))

  /** The tab `getLeaf` makes. Its view loads until {@link finishLoading}. */
  readonly newTab = {
    setViewState: jest.fn(async ({ active }: { type: string; active?: boolean }): Promise<void> => {
      await this.loaded
      if (active) this.goTo(this.newTab)
    }),
  }

  readonly workspace = {
    getLeavesOfType: () => [],
    getLeaf: () => this.newTab as unknown as WorkspaceLeaf,
    revealLeaf: jest.fn(async (leaf: unknown) => {
      this.front = leaf
      await Promise.resolve()
    }),
    setActiveLeaf: jest.fn((leaf: unknown) => this.goTo(leaf)),
  }

  /** As a click on its tab does. */
  goTo(tab: unknown): void {
    this.front = this.current = tab
  }

  finishLoading(): void {
    this.finish()
  }
}
