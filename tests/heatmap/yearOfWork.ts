import { TFile, TFolder } from 'obsidian'
import { TaskExecutionService, calculateCrossDayDuration, type TaskExecutionHost } from '@/features/core/services/TaskExecutionService'
import { ExecutionLogService } from '@/features/log/services/ExecutionLogService'
import { LogView } from '@/features/log/views/LogView'
import { DEVICE_ID_STORAGE_KEY } from '@/services/DeviceIdentityService'
import { SectionConfigService } from '@/services/SectionConfigService'
import type { HeatmapYearData, TaskInstance } from '@/types'
import { createPluginStub, seedVaultFile } from '@tests/execution/logTestUtils'

export const yearFile = (year: number) => `LOGS/heatmap/${year}/yearly-heatmap.json`

/** One vault, worked in with the plugin's own services. Needs fake timers. */
export function createVault() {
  const { plugin, store, abstractStore, deltaStore } = createPluginStub()
  const { vault } = plugin.app
  const writes: string[] = []
  const reads: string[] = []

  plugin.pathManager.getLogYearPath = (year) => `LOGS/${year}`
  const writeInbox = vault.adapter.write
  vault.adapter.write = async (path, data) => {
    await writeInbox(path, data)
    if (path.endsWith('.jsonl') || path.endsWith('-tasks.json')) seedVaultFile(store, abstractStore, path, data)
  }
  vault.adapter.exists = async (path) => deltaStore.has(path)
  vault.create = async (path, data) => {
    writes.push(path)
    seedVaultFile(store, abstractStore, path, data)
    return abstractStore.get(path) as TFile
  }
  vault.modify = async (file, data) => {
    writes.push(file.path)
    store.set(file.path, data)
  }
  vault.read = async (file) => {
    reads.push(file.path)
    return store.get(file.path) ?? ''
  }
  const trash = (path: string) => {
    const file = abstractStore.get(path)
    if (file?.parent instanceof TFolder) file.parent.children = file.parent.children.filter((child) => child !== file)
    abstractStore.delete(path)
    store.delete(path)
  }
  Object.assign(plugin.app, { fileManager: { trashFile: async (file: TFile) => trash(file.path) } })

  /** `elsewhere`: another device, whose runs reach this vault only as log records. */
  function device(id: string, elsewhere = false) {
    const log = new ExecutionLogService(plugin)
    const asThisDevice = () => window.localStorage.setItem(DEVICE_ID_STORAGE_KEY, id)
    const host: TaskExecutionHost = {
      plugin, app: plugin.app, executionLogService: log, calculateCrossDayDuration,
      getViewDate: () => new Date(), getCurrentDateString: () => '',
      getSectionConfig: () => new SectionConfigService(), getInstanceDisplayTitle: (inst) => inst.task.name,
      getCurrentInstance: () => null, setCurrentInstance: () => {}, hasRunningInstances: () => false,
      startGlobalTimer: () => {}, restartTimerService: () => {}, stopTimers: () => {},
      renderTaskList: () => {}, sortTaskInstancesByTimeOrder: () => {}, saveTaskOrders: async () => {},
      saveRunningTasksState: async () => {}, removeRunningTaskRecord: async () => {},
      tv: (_, fallback) => fallback,
    }
    const execution = new TaskExecutionService(host)
    return {
      log,
      /** Shows a day with `rows` tasks and finishes `done` of them, the way a day of work does. */
      async work(day: Date, rows: number, done: number): Promise<TaskInstance[]> {
        asThisDevice()
        const key = [day.getFullYear(), day.getMonth() + 1, day.getDate()].map((n) => String(n).padStart(2, '0')).join('-')
        const finished: TaskInstance[] = []
        jest.setSystemTime(new Date(day.getFullYear(), day.getMonth(), day.getDate(), 9, 0))
        await log.updateDailySummaryTotals(key, rows)
        await log.ensureReconciled()
        for (let n = 0; n < done; n += 1) {
          jest.setSystemTime(new Date(day.getFullYear(), day.getMonth(), day.getDate(), 9 + n, 1))
          const inst: TaskInstance = {
            instanceId: `${id}-${key}-${n}`, state: 'idle', slotKey: 'none', date: key,
            task: { path: `TASKS/Sample ${n}.md`, name: `Sample ${n}`, taskId: `tc-task-sample-${n}`, file: null, frontmatter: {} },
          }
          if (!elsewhere) await execution.startInstance(inst)
          else Object.assign(inst, { state: 'done', startTime: new Date(), stopTime: new Date(Date.now() + 1800000) })
          jest.setSystemTime(new Date(day.getFullYear(), day.getMonth(), day.getDate(), 9 + n, 31))
          if (elsewhere) await log.saveTaskLog(inst, 1800)
          else if (!(await execution.stopInstance(inst))) throw new Error(`could not finish ${inst.instanceId}`)
          await log.ensureReconciled()
          finished.push(inst)
        }
        return finished
      },
    }
  }

  /** Opens the log, and picks `year` when it is not the one it opens on. */
  async function openLog(year = new Date().getFullYear()) {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const view = new LogView(plugin, container)
    await view.render()
    const choose = (other: number) => {
      const select = container.querySelector<HTMLSelectElement>('.year-selector')!
      select.value = String(other)
      select.dispatchEvent(new Event('change'))
    }
    const pick = async (other: number) => {
      choose(other)
      while (container.querySelector('.heatmap-loading')) await Promise.resolve()
    }
    if (year !== new Date().getFullYear()) await pick(year)
    const level = (day: string) => container.querySelector<HTMLElement>(`[data-date="${day}"]`)?.dataset.level
    return { container, choose, pick, level, close: () => container.remove() }
  }

  const savedYear = (year: number) => {
    const text = store.get(yearFile(year))
    return text === undefined ? null : (JSON.parse(text) as HeatmapYearData)
  }
  const months = () => Object.fromEntries([...store].filter(([path]) => path.endsWith('-tasks.json')))
  const seed = (path: string, data: string) => seedVaultFile(store, abstractStore, path, data)

  return { plugin, store, writes, reads, device, openLog, savedYear, months, seed, trash }
}
