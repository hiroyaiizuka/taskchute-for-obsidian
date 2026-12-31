/**
 * What a row shows and what its log holds right after ■, with nothing read again.
 * Real: the view, its timers, the log and the folder names. Fake: the vault.
 */

import { TFile, TFolder, WorkspaceLeaf } from 'obsidian'
import { TaskChuteView } from '@/features/core/views/TaskChuteView'
import type { ExecutionLogService } from '@/features/log/services/ExecutionLogService'
import { PathService } from '@/services/PathService'
import type { TaskChutePluginLike, TaskInstance } from '@/types'
import { closeView, createPlugin, NoteVault, type Frontmatter } from './noteEventsHarness'

const NOTE = 'TaskChute/Task/Plan.md'
const FIELDS = { tags: ['task'], target_date: '2026-12-16', project: '[[Atlas]]', estimatedMinutes: 90 }
const WITH_ID = { ...FIELDS, taskId: 'id-plan' }

type Entry = { taskPath?: string; estimatedMinutes?: number; project?: string | null; project_path?: string | null; durationSec?: number }

let vault: NoteVault
let view: TaskChuteView
let paths: PathService

const pass = (ms: number) => jest.advanceTimersByTimeAsync(ms)
const row = (): TaskInstance => view.taskInstances.find((inst) => inst.task.path === NOTE)!
const drawn = () => view.taskList.querySelector<HTMLElement>('.task-item')!
const press = () => drawn().querySelector<HTMLElement>('.play-stop-button')!.click()

function logged(): Entry[] {
  const lines = [...vault.files].filter(([path]) => path.endsWith('.jsonl')).flatMap(([, file]) => file.text.trim().split('\n'))
  return lines.map((line) => (JSON.parse(line) as { payload?: Entry }).payload ?? {}).filter((entry) => entry.taskPath === NOTE && entry.durationSec)
}

/** A task of 90 minutes, started here three minutes ago. */
async function openRunning(fields: Frontmatter): Promise<void> {
  vault = new NoteVault()
  // Obsidian hands out the same object for a folder every time.
  const folders = new Map<string, TFolder>()
  const find = vault.app.vault.getAbstractFileByPath.bind(vault.app.vault)
  vault.app.vault.getAbstractFileByPath = (path) => {
    const found = find(path)
    if (!found || found instanceof TFile) return found
    const folder = folders.get(path) ?? new TFolder()
    folders.set(path, folder)
    return Object.assign(folder, found)
  }
  vault.write('TaskChute/Log/old.md', '')
  for (const name of ['Atlas', 'Beta']) vault.note(`TaskChute/Project/${name}.md`, {})
  vault.note(NOTE, fields)

  const plugin: TaskChutePluginLike = createPlugin(vault)
  plugin.settings.folderNames = { task: 'Task', project: 'Project', log: 'Log' }
  plugin.settings.estimateEnabled = true
  paths = new PathService(plugin as unknown as ConstructorParameters<typeof PathService>[0])
  plugin.pathManager = paths
  view = new TaskChuteView({ containerEl: document.createElement('div') } as unknown as WorkspaceLeaf, plugin)
  Object.assign(view, { registerDomEvent: undefined, registerEvent: () => undefined, app: vault.app })
  view.taskList = document.body.createDiv({ cls: 'task-list' })
  view.currentDate = new Date(2026, 11, 16)
  await Promise.all([view.reloadTasksAndRestore({ runBoundaryCheck: true, clearDayStateCache: 'all' }), pass(500)])
  press()
  await pass(3 * 60_000)
  expect(row().state).toBe('running')
}

beforeEach(() => jest.useFakeTimers({ now: new Date(2026, 11, 16, 10, 0, 0) }))
afterEach(async () => {
  await closeView(view)
  paths.dispose()
  document.body.empty()
  jest.useRealTimers()
})

const expectEstimate = () => {
  expect(row()).toMatchObject({ state: 'done', estimatedMinutes: 90 })
  expect(drawn().querySelector('.tc-estimate')?.textContent).toBe('01:30')
  expect(drawn().querySelector('.tc-estimate-actual')?.textContent).toBe('→ 00:03')
}

test('the estimate stays beside the measured time, on the row and in the log', async () => {
  await openRunning(WITH_ID)
  press()
  await pass(300)
  expectEstimate()
  expect(logged()).toEqual([expect.objectContaining({ estimatedMinutes: 90, project: '[[Atlas]]' })])
})

test('the estimate stays on the row when the log cannot be written', async () => {
  await openRunning(WITH_ID)
  const write = vault.adapter.write
  vault.adapter.write = async (path, text) => {
    if (path.endsWith('.jsonl')) throw new Error('EIO')
    return write(path, text)
  }
  press()
  await pass(300)
  expectEstimate()
  expect(logged()).toEqual([])
})

test('editing the times of the run just finished keeps its estimate in the log', async () => {
  await openRunning(WITH_ID)
  press()
  await pass(300)
  const { executionLogService } = view as unknown as { executionLogService: ExecutionLogService }
  await Promise.all([executionLogService.saveTaskLog(row(), 1800, { preserveProject: true }), pass(300)])
  expect(logged().at(-1)).toMatchObject({ durationSec: 1800, estimatedMinutes: 90 })
})

test('a project changed in the note is on the row and in the log', async () => {
  await openRunning(WITH_ID)
  vault.note(NOTE, { ...WITH_ID, project: '[[Beta]]' }, undefined, { indexed: false })
  press()
  await pass(300)
  expect(row().task).toMatchObject({ projectPath: 'TaskChute/Project/Beta.md', projectTitle: 'Beta' })
  expect(drawn().textContent).toContain('Beta')
  expect(logged()).toEqual([expect.objectContaining({ project_path: 'TaskChute/Project/Beta.md' })])
})

test('a project taken off the note is off the row, and the log says there is none', async () => {
  await openRunning(WITH_ID)
  vault.note(NOTE, { ...WITH_ID, project: undefined }, undefined, { indexed: false })
  press()
  await pass(300)
  expect(row().task.projectPath).toBeUndefined()
  expect(logged()).toEqual([expect.objectContaining({ project: null, project_path: null })])
})

test.each([
  ['gets one at the start', undefined],
  ['is given one from outside meanwhile', { ...FIELDS, taskId: 'id-outside' }],
])('a note without an ID that %s keeps its estimate and project in the log', async (_, later) => {
  await openRunning(FIELDS)
  if (later) {
    vault.note(NOTE, later)
    await pass(700)
  }
  press()
  await pass(300)
  expectEstimate()
  expect(logged()).toEqual([expect.objectContaining({ estimatedMinutes: 90, project_path: 'TaskChute/Project/Atlas.md' })])
})
