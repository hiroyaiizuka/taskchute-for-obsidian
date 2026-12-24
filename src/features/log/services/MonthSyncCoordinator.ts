/**
 * Lock order is rename/restore, monthly snapshot, then inbox. Never re-enter a lock.
 * Reconciliation waits only on snapshots. Appends wait only on the inbox.
 */
export class MonthSyncCoordinator {
  private static lockChains = new Map<string, Promise<void>>()
  private static restores = new Set<{ monthKey: string; lines: Set<string> }>()

  static withMonthLock<T>(monthKey: string, fn: () => Promise<T>): Promise<T> {
    return this.enqueue(`snapshot:${monthKey}`, fn)
  }

  static withInboxLock<T>(monthKey: string, fn: () => Promise<T>): Promise<T> {
    return this.enqueue(`inbox:${monthKey}`, fn)
  }

  static withRenameLock<T>(fn: () => Promise<T>): Promise<T> {
    return this.enqueue('rename', fn)
  }

  static async withRestore<T>(monthKey: string, fn: (lines: ReadonlySet<string>) => Promise<T>): Promise<T> {
    // Start tracking before the first await, including any wait for a busy snapshot.
    const restore = { monthKey, lines: new Set<string>() }
    this.restores.add(restore)
    try {
      return await this.withRenameLock(() => this.withMonthLock(monthKey, () => fn(restore.lines)))
    } finally {
      this.restores.delete(restore)
    }
  }

  static recordAppend(
    monthKey: string,
    line: string,
    belongs: (saved: ReadonlySet<string>) => boolean = () => true,
  ): void {
    for (const restore of this.restores) {
      if (restore.monthKey === monthKey && belongs(restore.lines)) restore.lines.add(line)
    }
  }

  private static enqueue<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const currentChain = this.lockChains.get(key) ?? Promise.resolve()

    let resolveResult!: (value: T) => void
    let rejectResult!: (reason: unknown) => void
    const resultPromise = new Promise<T>((resolve, reject) => {
      resolveResult = resolve
      rejectResult = reject
    })

    const newChain = currentChain
      .catch(() => {}) // 先行失敗で後続を詰まらせない
      .then(() => fn())
      .then(
        (result) => { resolveResult(result) },
        (error) => { rejectResult(error) },
      )
      .finally(() => {
        if (this.lockChains.get(key) === newChain) {
          this.lockChains.delete(key)
        }
      })

    this.lockChains.set(key, newChain)
    return resultPromise
  }

  /**
   * テスト用。ロック状態を明示的に初期化する。
   */
  static _testReset(): void {
    this.lockChains.clear()
    this.restores.clear()
  }
}
