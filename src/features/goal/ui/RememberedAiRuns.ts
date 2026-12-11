import type { App } from 'obsidian'

interface RunManager {
  getRun(id: string): { viewClosed?: boolean } | undefined
  getRuns(): readonly { id: string; parentRunId?: string | null; viewClosed?: boolean }[]
}

/**
 * The AI sessions a view showed under itself (the tree, the goal screen),
 * kept on the device so closing the view or restarting Obsidian does not take
 * them away. The manager decides which are still there: one leaves the list
 * once the manager no longer has it (its tab's × closed it and nothing opened
 * beside it is left), so no open session is ever dropped.
 */
export class RememberedAiRuns {
  constructor(
    private readonly app: () => App,
    private readonly storageKey: string,
    private readonly manager: () => RunManager | null | undefined,
  ) {}

  remember(runId: string): void {
    const remembered = this.live()
    if (remembered[remembered.length - 1] === runId) return
    this.store([...remembered.filter((id) => id !== runId), runId])
  }

  /**
   * The newest remembered session with something to show: the session
   * itself, or, when its own tab was closed, a terminal opened beside it
   * (+, split, history). Forgets the ones the manager no longer has.
   */
  toShow(): string | null {
    const kept = this.live()
    this.store(kept)
    for (const id of [...kept].reverse()) {
      const shown = this.shownRunFor(id)
      if (shown) return shown
    }
    return null
  }

  private live(): string[] {
    const manager = this.manager()
    if (!manager) return this.stored()
    return this.stored().filter((id) => manager.getRun(id) !== undefined)
  }

  private shownRunFor(id: string): string | null {
    const manager = this.manager()
    const record = manager?.getRun(id)
    if (!manager || !record) return null
    if (record.viewClosed !== true) return id
    const child = manager.getRuns().find((run) => run.parentRunId === id && run.viewClosed !== true)
    return child?.id ?? null
  }

  private stored(): string[] {
    const app = this.app() as unknown as { loadLocalStorage?: (key: string) => unknown }
    const value = app.loadLocalStorage?.(this.storageKey)
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : []
  }

  private store(ids: string[]): void {
    const app = this.app() as unknown as { saveLocalStorage?: (key: string, data: unknown) => void }
    app.saveLocalStorage?.(this.storageKey, ids)
  }
}
