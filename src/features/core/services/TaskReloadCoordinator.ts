import 'obsidian'
import { calculateNextBoundary } from '@/utils/time'
import type { TaskChutePluginLike, TaskInstance } from '@/types'
import type { SectionConfigService } from '@/services/SectionConfigService'
import { LoadAbandonedError } from './DayListReading'

export type DayStateCacheClearMode = 'none' | 'current' | 'all'

interface TaskReloadCoordinatorHost {
  plugin?: Pick<TaskChutePluginLike, 'dayStateService'>
  boundaryCheckTimeout: ReturnType<Window['setTimeout']> | null
  boundaryCheckWindow: Window | null
  currentDate: Date
  taskInstances: TaskInstance[]
  loadTasks: (options?: { clearDayStateCache?: DayStateCacheClearMode }) => Promise<void>
  /** Resolves once the file holds what was changed on the list. Undefined when nothing was. */
  changesSaved?: () => Promise<void> | undefined
  restoreRunningTaskState: () => Promise<void>
  renderTaskList: () => void
  getTimeSlotKeys: () => string[]
  persistSlotAssignment: (inst: TaskInstance) => void
  sortTaskInstancesByTimeOrder: () => void
  saveTaskOrders: () => Promise<void>
  getCurrentDateString?: () => string
  getSectionConfig: () => SectionConfigService
  /** Whether the list holds every task of its day; see DayListReading. */
  isListWhole?: () => boolean
  /** Ends the load under way when it is no longer of the day to show, or has come to a standstill. */
  abandonOldLoad?: () => void
}

interface ReloadOptions {
  runBoundaryCheck?: boolean
  clearDayStateCache?: DayStateCacheClearMode
  queueIfInProgress?: boolean
}

export class TaskReloadCoordinator {
  private reloadPromise: Promise<void> | null = null
  private pendingOptions: ReloadOptions | null = null
  /** The rows read so far are on screen and stay, though the load goes on. */
  private rowsStand = false
  private waiters: Array<() => void> = []
  /** A boundary passed while the list missed tasks: they all move together once it is whole. */
  private boundaryPassed = false

  constructor(
    private readonly view: TaskReloadCoordinatorHost,
    private readonly active = () => true,
  ) {}

  async reloadTasksAndRestore(options: ReloadOptions = {}): Promise<void> {
    if (this.reloadPromise) {
      this.pendingOptions = this.mergeReloadOptions(this.pendingOptions, options)
      this.view.abandonOldLoad?.()
      if (options.queueIfInProgress) {
        await this.reloadPromise
        return
      }
      await this.reloadPromise
      return
    }
    let resolveCycle!: () => void
    let rejectCycle!: (error: unknown) => void
    const cyclePromise = new Promise<void>((resolve, reject) => {
      resolveCycle = resolve
      rejectCycle = reject
    })
    this.reloadPromise = cyclePromise
    void this.runReloadCycle(options).then(
      () => resolveCycle(),
      (error) => rejectCycle(error),
    )
    try {
      await cyclePromise
    } finally {
      if (this.reloadPromise === cyclePromise) {
        this.reloadPromise = null
      }
    }
  }

  /** Whether the rows on the list stay: no reload is under way, or only notes still to be read keep it. */
  get rowsStay(): boolean {
    return !this.reloadPromise || this.rowsStand
  }

  /** Resolves once they do. */
  async settled(): Promise<void> {
    while (this.reloadPromise && !this.rowsStand) {
      await Promise.race([
        this.reloadPromise.catch(() => undefined),
        new Promise<void>((resolve) => this.waiters.push(resolve)),
      ])
    }
  }

  /** The rows read so far are on screen with their timers. */
  letRowsStand(): void {
    this.rowsStand = true
    for (const resolve of this.waiters.splice(0)) resolve()
  }

  /** Whether another reload waits for the one under way. */
  get isAsked(): boolean {
    return this.pendingOptions !== null
  }

  private async runReloadCycle(options: ReloadOptions): Promise<void> {
    let current: ReloadOptions | null = options
    while (current) {
      try {
        const left = await this.executeReload(current)
        if (left && this.pendingOptions) this.pendingOptions = this.mergeReloadOptions(this.pendingOptions, left)
      } catch (error) {
        this.pendingOptions = null
        throw error
      }
      current = this.pendingOptions
      this.pendingOptions = null
    }
  }

  /**
   * Returns what is still to be done, such as moving the tasks of a past slot,
   * when the load was given up: the view closed, or another reload comes next.
   */
  private async executeReload(options: ReloadOptions): Promise<ReloadOptions | null> {
    this.rowsStand = false
    const saved = this.view.changesSaved?.()
    if (saved) await saved
    try {
      await this.view.loadTasks({ clearDayStateCache: options.clearDayStateCache })
      await this.view.restoreRunningTaskState()
    } catch (error) {
      // Not to be let go of again: what changed since may only be in memory yet.
      if (error instanceof LoadAbandonedError) return error.hasCleared ? { ...options, clearDayStateCache: 'none' } : options
      throw error
    }
    this.view.renderTaskList()
    if (options.runBoundaryCheck || this.boundaryPassed) {
      await this.checkBoundaryTasks()
    }
    this.scheduleBoundaryCheck()
    return null
  }

  private mergeReloadOptions(
    existing: ReloadOptions | null,
    incoming: ReloadOptions,
  ): ReloadOptions {
    if (!existing) {
      return {
        runBoundaryCheck: incoming.runBoundaryCheck,
        clearDayStateCache: incoming.clearDayStateCache,
      }
    }
    const priority: Record<string, number> = { none: 0, current: 1, all: 2 }
    const a = existing.clearDayStateCache ?? 'current'
    const b = incoming.clearDayStateCache ?? 'current'
    return {
      runBoundaryCheck: existing.runBoundaryCheck || incoming.runBoundaryCheck,
      clearDayStateCache: (priority[a] ?? 0) >= (priority[b] ?? 0) ? a : b,
    }
  }

  scheduleBoundaryCheck(): void {
    const { view } = this
    if (view.boundaryCheckTimeout) {
      const timeout = view.boundaryCheckTimeout
      const timeoutWindow = view.boundaryCheckWindow ?? activeWindow
      view.boundaryCheckTimeout = null
      view.boundaryCheckWindow = null
      timeoutWindow.clearTimeout(timeout)
    }
    if (!this.active()) return
    const now = new Date()
    const boundaries = this.view.getSectionConfig().getTimeBoundaries()

    const next = calculateNextBoundary(now, boundaries)
    const delay = Math.max(0, next.getTime() - now.getTime() + 1000)
    const timeoutWindow = activeWindow

    view.boundaryCheckWindow = timeoutWindow
    view.boundaryCheckTimeout = timeoutWindow.setTimeout(() => {
      this.checkBoundaryTasks().catch((error) => {
        console.error('[TaskReloadCoordinator] boundary check failed', error)
      })
      this.scheduleBoundaryCheck()
    }, delay)
  }

  async checkBoundaryTasks(): Promise<void> {
    const { view } = this
    try {
      // A reload can outlive the view or plugin. The next open recalculates
      // the move from the saved slots and orders.
      if (!this.active() || view.plugin?.dayStateService?.isFolderHeld?.()) return
      const todayKey = this.formatDateKey(new Date())
      const viewDateKey = view.getCurrentDateString
        ? view.getCurrentDateString()
        : this.formatDateKey(view.currentDate)
      if (viewDateKey !== todayKey) return
      this.boundaryPassed = view.isListWhole?.() === false
      if (this.boundaryPassed) return

      const currentSlot = this.view.getSectionConfig().getCurrentTimeSlot(new Date())
      const slots = view.getTimeSlotKeys()
      const currentIndex = slots.indexOf(currentSlot)
      if (currentIndex < 0) return

      const pastSlotIndex = (inst: TaskInstance): number => {
        if (inst.state !== 'idle') return -1
        const idx = slots.indexOf(inst.slotKey || 'none')
        return idx < currentIndex ? idx : -1
      }
      const carried = view.taskInstances.filter((inst) => pastSlotIndex(inst) >= 0)
      if (carried.length === 0) return

      // Orders are numbered per slot (100, 200, …), so carried tasks keep
      // numbers that collide with the current slot's own. Renumber them as one
      // block, in their earlier slot and order, above the current slot's idle
      // tasks: the day's order stays as it was planned (LEV-417).
      const orderOf = (inst: TaskInstance): number =>
        typeof inst.order === 'number' && Number.isFinite(inst.order) ? inst.order : Number.MAX_SAFE_INTEGER
      const block = carried
        .map((inst, position) => ({ inst, slot: pastSlotIndex(inst), position }))
        .sort((a, b) => a.slot - b.slot || orderOf(a.inst) - orderOf(b.inst) || a.position - b.position)
        .map(({ inst }) => inst)
      const peerOrders = view.taskInstances
        .filter((inst) => inst.state === 'idle' && (inst.slotKey || 'none') === currentSlot)
        .map(orderOf)
        .filter((order) => order !== Number.MAX_SAFE_INTEGER)
      const top = peerOrders.length > 0 ? Math.min(...peerOrders) : (block.length + 1) * 100
      block.forEach((inst, i) => {
        inst.slotKey = currentSlot
        inst.order = top - (block.length - i) * 100
        view.persistSlotAssignment(inst)
      })

      // Saved before sorting: the sort re-applies saved orders by task and
      // slot, and must find these rather than any older ones for this slot.
      await view.saveTaskOrders()
      view.sortTaskInstancesByTimeOrder()
      view.renderTaskList()
    } catch (error) {
      console.error('[TaskReloadCoordinator] boundary move failed', error)
    }
  }

  private formatDateKey(date: Date): string {
    const y = date.getFullYear()
    const m = String(date.getMonth() + 1).padStart(2, '0')
    const d = String(date.getDate()).padStart(2, '0')
    return `${y}-${m}-${d}`
  }
}
export default TaskReloadCoordinator
export type { TaskReloadCoordinatorHost }
