/**
 * A vault, its AI tasks and the TaskChute views on it, for tests that rename a
 * note while its AI is at work (LEV-572).
 *
 * Real: the views with their task loading, timers and logs, the AI manager and
 * all aiRunTurnsHarness runs for real. Fake: the vault (a map of files that
 * says "rename" as Obsidian does) and the spawn. Nothing is drawn.
 */

import { getFrontMatterInfo, parseYaml, TFile, TFolder, WorkspaceLeaf, type App } from 'obsidian'
import { TaskChuteView } from '@/features/core/views/TaskChuteView'
import type { RunningTaskRecord } from '@/features/core/services/RunningTasksService'
import { DayStatePersistenceService } from '@/services/DayStatePersistenceService'
import type { AiRunMode } from '@/features/ai-task/types'
import type { TaskChutePluginLike, TaskInstance } from '@/types'
import type {
  AiTerminalDispatcher,
  TerminalRunCallbacks,
  TerminalRunHandle,
  TerminalRunRequest,
} from '@/features/ai-task/services/dispatchers/TerminalDispatcher'
import { resetAiTaskObsidianLinkRuntimeOwnershipForTests } from '@/features/ai-task/services/AiTaskObsidianLinkCoordinator'
import type { FakeAcpClient } from './chat/fakeAcpClient'
import { Child, Device, flush, type Window } from './aiRunTurnsHarness'

export const TASKS = 'TaskChute/Task'
const LOG_DATA = 'TaskChute/Log'
const DATE_ONLY = { doNotFake: [
  'hrtime', 'nextTick', 'performance', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame',
  'requestIdleCallback', 'cancelIdleCallback', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval',
  'setTimeout', 'clearTimeout',
] as const }

type RenameListener = (file: TFile | TFolder, oldPath: string) => unknown
/** What Obsidian may say, and in which order, when a whole folder is renamed. */
export type FolderNews = 'folder, notes' | 'notes, folder' | 'folder' | 'notes'

export class Vault {
  readonly files = new Map<string, { file: TFile; text: string }>()
  /** Notes Obsidian has not read yet. */
  readonly unread = new Set<string>()
  private readonly renameListeners = new Set<RenameListener>()
  /** The views hear of a rename before the AI manager does. */
  lastListenerFirst = false
  onWrite: () => void = () => undefined

  readonly adapter = {
    exists: async (path: string) => this.files.has(path) || this.folder(path) !== null,
    read: async (path: string) => {
      const found = this.files.get(path)
      if (!found) throw new Error(`ENOENT: ${path}`)
      return found.text
    },
    write: async (path: string, text: string) => {
      this.onWrite()
      this.put(path, text)
    },
    remove: async (path: string) => void this.files.delete(path),
    mkdir: async () => undefined,
    list: async (path: string) => {
      const inside = [...this.files.keys()].filter((name) => name.startsWith(`${path}/`))
      const depth = path.split('/').length
      const folders = inside.filter((name) => name.split('/').length > depth + 1)
      return {
        files: inside.filter((name) => name.split('/').length === depth + 1),
        folders: [...new Set(folders.map((name) => name.split('/').slice(0, depth + 1).join('/')))],
      }
    },
    stat: async () => ({ ctime: 1, mtime: 1, size: 1 }),
    getBasePath: () => '/vault',
  }

  readonly app = {
    vault: {
      adapter: this.adapter,
      getAbstractFileByPath: (path: string) => this.files.get(path)?.file ?? this.folder(path),
      getMarkdownFiles: () => [...this.files.values()].map(({ file }) => file).filter((file) => file.extension === 'md'),
      getFiles: () => [...this.files.values()].map(({ file }) => file),
      read: async (file: TFile) => this.adapter.read(file.path),
      cachedRead: async (file: TFile) => this.adapter.read(file.path),
      modify: async (file: TFile, text: string) => this.put(file.path, text),
      create: async (path: string, text: string) => this.put(path, text),
      createFolder: async () => undefined,
      on: (name: string, listener: RenameListener) => {
        if (name === 'rename') this.renameListeners.add(listener)
        return { listener }
      },
      offref: ({ listener }: { listener: RenameListener }) => void this.renameListeners.delete(listener),
    },
    metadataCache: {
      getFileCache: (file: TFile) =>
        this.unread.has(file.path) ? null : { frontmatter: this.frontmatter(file.path) },
      on: () => ({}),
    },
    fileManager: {
      trashFile: async (file: TFile) => void this.files.delete(file.path),
      processFrontMatter: async (file: TFile, change: (frontmatter: Record<string, unknown>) => void) => {
        const frontmatter = this.frontmatter(file.path)
        change(frontmatter)
        this.note(file.path, frontmatter)
      },
    },
    workspace: { getLeavesOfType: () => [], getRightLeaf: () => null, on: () => ({}) },
  } as unknown as App

  get listening(): number {
    return this.renameListeners.size
  }

  put(path: string, text: string): TFile {
    const found = this.files.get(path)
    if (found) {
      found.text = text
      return found.file
    }
    const file = Object.assign(new TFile(), { path, stat: { ctime: 1, mtime: 1, size: 1 } })
    nameFile(file)
    this.files.set(path, { file, text })
    return file
  }

  note(path: string, frontmatter: Record<string, unknown>): TFile {
    const fields = Object.entries(frontmatter).map(([key, value]) => `${key}: ${JSON.stringify(value)}`)
    return this.put(path, ['---', ...fields, '---', '## Prompt', '', 'Do the thing', ''].join('\n'))
  }

  onRename(listener: RenameListener): void {
    this.renameListeners.add(listener)
  }

  /** In Obsidian: the same file object, and everyone who asked hears about it. */
  async rename(from: string, to: string): Promise<void> {
    const entry = this.files.get(from)
    if (!entry) throw new Error(`No ${from}`)
    this.files.delete(from)
    this.files.set(to, entry)
    entry.file.path = to
    nameFile(entry.file)
    await this.tell([[entry.file, from]])
  }

  async renameFolder(from: string, to: string, news: FolderNews): Promise<void> {
    const notes: Array<[TFile, string]> = []
    for (const [path, entry] of [...this.files]) {
      if (!path.startsWith(`${from}/`)) continue
      this.files.delete(path)
      entry.file.path = to + path.slice(from.length)
      this.files.set(entry.file.path, entry)
      notes.push([entry.file, path])
    }
    const folder: [TFolder, string] = [Object.assign(new TFolder(), { path: to }), from]
    const said = { 'folder, notes': [folder, ...notes], 'notes, folder': [...notes, folder], folder: [folder], notes }
    await this.tell(said[news])
  }

  private async tell(renames: Array<[TFile | TFolder, string]>): Promise<void> {
    const listeners = [...this.renameListeners]
    if (this.lastListenerFirst) listeners.reverse()
    await Promise.all(renames.flatMap(([file, oldPath]) => listeners.map((listener) => listener(file, oldPath))))
    await flush()
  }

  /** The window that listened is gone; or only its AI manager, the first to ask, does not listen. */
  silence(who: 'all' | 'manager' = 'all'): void {
    const gone = who === 'all' ? [...this.renameListeners] : [...this.renameListeners].slice(0, 1)
    gone.forEach((listener) => this.renameListeners.delete(listener))
  }

  /** Outside Obsidian: one file is gone, another one appeared. */
  renameOutside(from: string, to: string): void {
    const entry = this.files.get(from)
    if (!entry) throw new Error(`No ${from}`)
    this.files.delete(from)
    this.put(to, entry.text)
  }

  frontmatter(path: string): Record<string, unknown> {
    const info = getFrontMatterInfo(this.files.get(path)?.text ?? '')
    return info.exists ? (parseYaml(info.frontmatter) as Record<string, unknown>) : {}
  }

  /** Obsidian keeps one object for a folder and updates its children. */
  private readonly folders = new Map<string, TFolder>()

  private folder(path: string): TFolder | null {
    const inside = [...this.files.keys()].filter((name) => name.startsWith(`${path}/`))
    // The plugin makes the log folder as it starts.
    if (inside.length === 0 && path !== LOG_DATA) return null
    const names = new Set(inside.map((name) => `${path}/${name.slice(path.length + 1).split('/')[0]}`))
    const children = [...names].map((name) => this.files.get(name)?.file ?? this.folder(name))
    const folder = this.folders.get(path) ?? new TFolder()
    this.folders.set(path, folder)
    return Object.assign(folder, { path, children })
  }
}

function nameFile(file: TFile): void {
  file.name = file.path.replace(/^.*\//, '')
  file.extension = file.name.replace(/^.*\./, '')
  file.basename = file.name.replace(/\.[^.]*$/, '')
}

/** The terminal AIs, which go on while Obsidian reloads. */
class Broker implements AiTerminalDispatcher {
  readonly isPersistent = true
  readonly children: Child[] = []
  private readonly sessions = new Map<string, Child>()

  start(request: TerminalRunRequest, callbacks: TerminalRunCallbacks): TerminalRunHandle {
    const child = new Child({ command: request.binaryPath, args: [], env: request.envPatch })
    this.children.push(child)
    this.sessions.set(request.sessionId ?? '', child)
    return this.attach(request.sessionId ?? '', callbacks)
  }

  attach(sessionId: string, callbacks: TerminalRunCallbacks): TerminalRunHandle {
    const child = this.sessions.get(sessionId)
    if (!child) throw new Error(`No session ${sessionId}`)
    child.onExit = (exitCode, signal) => 
      callbacks.onExit({ status: exitCode === 0 ? 'succeeded' : 'stopped', exitCode, signal })
    return { pid: 4242, sessionId, write: () => undefined, stop: () => void child.killed.push('SIGTERM') }
  }

  detach(): void {
    for (const child of this.children) child.onExit = () => undefined
  }
}

/** What a row shows; `since` is when its timer started. */
export interface Row {
  path: string
  state: TaskInstance['state']
  since?: number
}

interface ViewInternals {
  handleFileRename: RenameListener
  watchLinkedAiRunExits(): void
  duplicateInstance(inst: TaskInstance, quiet: boolean): Promise<TaskInstance | undefined>
  resetTaskToIdle(inst: TaskInstance): Promise<void>
  deleteTask(inst: TaskInstance): Promise<void>
  taskTimeController: { transitionToRunningWithStart(inst: TaskInstance, time: string): Promise<void> }
  taskScheduleController: { moveTaskToDate(inst: TaskInstance, date: string): Promise<boolean> }
}

/** One Obsidian window on the vault. */
export class Obsidian {
  readonly vault: Vault
  private readonly device: Device
  private readonly broker = new Broker()
  private window: Window
  plugin: TaskChutePluginLike
  views: TaskChuteView[] = []

  constructor(private readonly mode: AiRunMode = 'headless') {
    const now = new Date(2026, 11, 16, 9, 0, 0).getTime()
    jest.useFakeTimers({ now, doNotFake: [...DATE_ONLY.doNotFake] })
    this.vault = new Vault()
    this.device = new Device(now)
    this.device.app = this.vault.app
    this.device.broker = this.broker
    this.device.mode = mode
    resetAiTaskObsidianLinkRuntimeOwnershipForTests()
    this.window = this.device.openWindow()
    this.plugin = this.createPlugin()
    // The logs tell a later entry from an earlier one by its time.
    this.vault.onWrite = () => this.advance(1)
  }

  get manager() {
    return this.window.manager
  }

  /** The AIs of this window; terminal ones outlive it. */
  get children(): Child[] {
    return this.mode === 'terminal' ? this.broker.children : this.window.children
  }

  /** The agents of the chats of this window. */
  get agents(): FakeAcpClient[] {
    return this.window.agents
  }

  get today(): string {
    const now = new Date()
    return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('-')
  }

  wait(minutes: number): void {
    this.advance(minutes * 60_000)
  }

  private advance(ms: number): void {
    this.device.clock.advance(ms)
    jest.setSystemTime(this.device.clock.time)
  }

  aiTask(name: string, taskId: string | undefined, more: Record<string, unknown> = {}): string {
    const path = `${TASKS}/${name}.md`
    this.vault.note(path, {
      tags: ['task'], target_date: this.today, ai_task: true, ai_task_host: 'claude', ...(taskId ? { taskId } : {}), ...more,
    })
    return path
  }

  /** An AI routine linked to the human task of that title, as `obsidian_sync` does it. */
  linkedRoutine(name: string, taskId: string, taskTitle: string): string {
    return this.aiTask(name, taskId, {
      ...this.daily,
      obsidian_sync: { enabled: true, taskTitle, matchType: 'exact' },
    })
  }

  humanTask(name: string, taskId: string): string {
    const path = `${TASKS}/${name}.md`
    this.vault.note(path, { tags: ['task'], target_date: this.today, taskId })
    return path
  }

  humanRoutine(name: string, taskId: string): string {
    const path = `${TASKS}/${name}.md`
    this.vault.note(path, { tags: ['task'], taskId, ...this.daily })
    return path
  }

  private get daily() {
    return { isRoutine: true, routine_type: 'daily', routine_interval: 1, routine_enabled: true, routine_start: this.today }
  }

  async openView(date = new Date()): Promise<TaskChuteView> {
    const leaf = { containerEl: document.createElement('div') } as unknown as WorkspaceLeaf
    const view = new TaskChuteView(leaf, this.plugin)
    view.containerEl = document.createElement('div')
    view.renderTaskList = jest.fn()
    view.currentDate = new Date(date.getFullYear(), date.getMonth(), date.getDate())
    const internals = view as unknown as ViewInternals
    internals.watchLinkedAiRunExits()
    this.vault.onRename(async (file, oldPath) => {
      if (this.views.includes(view)) await internals.handleFileRename(file, oldPath)
    })
    this.views.push(view)
    await view.reloadTasksAndRestore()
    return view
  }

  closeViews(): void {
    for (const view of this.views) (view as unknown as { unwatchLinkedAiRunExits(): void }).unwatchLinkedAiRunExits()
    this.views = []
  }

  /** The window goes away and comes back, with one view on today unless told otherwise. */
  async reload({ loseAiRuns = false, view = true, crash = false } = {}): Promise<void> {
    this.closeViews()
    this.vault.silence()
    if (!crash) this.window.manager.prepareForRendererReload()
    if (loseAiRuns) this.device.stored.clear()
    resetAiTaskObsidianLinkRuntimeOwnershipForTests()
    this.window = this.device.openWindow()
    this.plugin = this.createPlugin()
    if (view) await this.openView()
  }

  /** The manager of a release before LEV-572, kept over an update. */
  keepOlderManager(): void {
    const { manager } = this
    this.vault.silence('manager')
    Object.assign(manager, {
      linkTimer: undefined,
      hasRunOfOtherNote: undefined,
      hasTaskRunLifecycle: (taskPath: string) => manager.getActiveRunForTask(taskPath) !== undefined,
    })
  }

  get notes() {
    return this.device.notes
  }

  /** The log notes of the AI runs, by path. */
  aiLogs(): Record<string, string> {
    return Object.fromEntries(this.device.notes.files)
  }

  rows(view = this.views[0]): Row[] {
    return view.taskInstances
      .map((inst) => ({
        path: inst.task.path,
        state: inst.state,
        ...(inst.startTime ? { since: inst.startTime.getTime() } : {}),
      }))
      .sort((a, b) => a.path.localeCompare(b.path) || a.state.localeCompare(b.state))
  }

  row(path: string, view = this.views[0]): TaskInstance {
    const found = view.taskInstances.find((inst) => inst.task.path === path)
    if (!found) throw new Error(`No row for ${path}: ${JSON.stringify(this.rows(view))}`)
    return found
  }

  states(view = this.views[0]): Record<string, string> {
    return Object.fromEntries(this.rows(view).map(({ path, state }) => [path.slice(TASKS.length + 1, -3), state]))
  }

  timers(): RunningTaskRecord[] {
    const stored = this.vault.files.get(`${LOG_DATA}/running-task.json`)
    return stored ? (JSON.parse(stored.text) as RunningTaskRecord[]) : []
  }

  /** Where the AIs are and what they were told to do. */
  ais(): Array<[path: string, status: string]> {
    return this.manager.getRuns().map((run) => [run.taskPath.slice(TASKS.length + 1, -3), run.status])
  }

  /** A second row of the note, as "duplicate" in the row's menu makes it. */
  async duplicate(path: string): Promise<TaskInstance> {
    const second = await (this.views[0] as unknown as ViewInternals).duplicateInstance(this.row(path), true)
    if (!second) throw new Error('No second row')
    return second
  }

  async play(path: string, view = this.views[0]): Promise<void> {
    await view.startInstance(this.row(path, view))
    await flush()
  }

  /** A start time is typed into the row. */
  async type(row: TaskInstance, time: string): Promise<void> {
    await (this.views[0] as unknown as ViewInternals).taskTimeController.transitionToRunningWithStart(row, time)
    await flush()
  }

  /** Another device starts the timer of the row, whose AI is not on this one. */
  async startElsewhere(path: string, view = this.views[0], start = new Date()): Promise<void> {
    const { instanceId, task } = this.row(path, view)
    const timer: RunningTaskRecord = {
      date: this.today, taskTitle: task.name, taskPath: path, taskId: task.taskId, instanceId, startTime: start.toISOString(),
    }
    this.vault.put(`${LOG_DATA}/running-task.json`, JSON.stringify([...this.timers(), timer]))
    await view.reloadTasksAndRestore()
    await flush()
  }

  async stop(path: string, view = this.views[0]): Promise<void> {
    await view.stopInstance(this.row(path, view))
    await flush()
  }

  async reset(path: string): Promise<void> {
    await (this.views[0] as unknown as ViewInternals).resetTaskToIdle(this.row(path))
    await flush()
  }

  async delete(path: string): Promise<void> {
    await (this.views[0] as unknown as ViewInternals).deleteTask(this.row(path))
    await flush()
  }

  async moveToDate(path: string, date: string): Promise<void> {
    const { taskScheduleController } = this.views[0] as unknown as ViewInternals
    await taskScheduleController.moveTaskToDate(this.row(path), date)
    await flush()
  }

  /** What the day's log says was done. */
  log(day = this.today): Array<{ taskPath: string; taskTitle: string; durationSec: number }> {
    const stored = this.vault.files.get(`${LOG_DATA}/${this.today.slice(0, 7)}-tasks.json`)
    if (!stored) return []
    const { taskExecutions } = JSON.parse(stored.text) as {
      taskExecutions: Record<string, Array<{ taskPath: string; taskTitle: string; durationSec: number }>>
    }
    return (taskExecutions[day] ?? []).map(({ taskPath, taskTitle, durationSec }) => ({ taskPath, taskTitle, durationSec }))
  }

  private createPlugin(): TaskChutePluginLike {
    const plugin = {
      app: this.vault.app,
      settings: { slotKeys: {}, useOrderBasedSort: true, aiTaskEnabled: true, aiTaskRunMode: this.mode },
      saveSettings: async () => undefined,
      pathManager: {
        getTaskFolderPath: () => TASKS,
        getProjectFolderPath: () => 'TaskChute/Project',
        getLogDataPath: () => LOG_DATA,
        peekGroupFolderPath: (kind: string) => kind === 'log' ? LOG_DATA : TASKS,
        getReviewDataPath: () => 'TaskChute/Review',
        ensureFolderExists: async () => undefined,
        getLogYearPath: (year: string | number) => `${LOG_DATA}/${year}`,
        ensureYearFolder: async (year: string | number) => `${LOG_DATA}/${year}`,
        validatePath: () => ({ valid: true }),
      },
      routineAliasService: { getRouteNameFromAlias: (name: string) => name, loadAliases: async () => ({}) },
      manifest: { id: 'taskchute-plus' },
      _notify: () => undefined,
      aiTaskManager: this.window.manager,
    } as unknown as TaskChutePluginLike
    plugin.dayStateService = new DayStatePersistenceService(plugin)
    return plugin
  }
}
