import { Notice, TFile, TFolder } from 'obsidian'
import { ensureRequiredFolders, initializeServices } from '@/app/serviceFactory'
import * as notes from '@/services/observedRename'
import { getCurrentLocale } from '@/i18n'
import { setObsidianLanguage } from '@tests/utils/locale'
import { parseFrontmatterFromContent } from '@/utils/taskFrontmatter'
import type { TaskChuteView } from '@/features/core/views/TaskChuteView'
import { Obsidian, TASKS } from '@tests/features/ai-task/renamedNoteHarness'
import { flush } from '@tests/features/ai-task/aiRunTurnsHarness'

const PATH = `${TASKS}/Work.md`
const LOG = 'TaskChute/Log'
const locale = getCurrentLocale()
let app: Obsidian
let dispose: (() => void) | undefined

beforeEach(() => {
  setObsidianLanguage('en')
  jest.mocked(Notice).mockClear()
  app = new Obsidian()
})

afterEach(() => {
  app.closeViews()
  dispose?.()
  dispose = undefined
  document.body.replaceChildren()
  setObsidianLanguage(locale)
  jest.useRealTimers()
  jest.restoreAllMocks()
})

async function setup() {
  app.vault.put(`${LOG}/seed.json`, '{}')
  app.vault.put('TaskChute/Review/seed.md', '')
  app.vault.put(PATH, [
    '---', 'tags: [task]', 'target_date: "2026-12-16"', 'reminder_time: "08:30"',
    'task_actions: [{"type":"open_url","url":"https://example.invalid/old"}]', '---', '## Prompt', 'Original body', '',
  ].join('\n'))
  const { vault, metadataCache } = app.plugin.app
  const get = vault.getAbstractFileByPath.bind(vault)
  const folders = new Map<string, TFolder>()
  vault.getAbstractFileByPath = (path) => {
    const file = get(path)
    if (!file || file instanceof TFile) return file
    // Obsidian keeps one object for a folder and updates its children.
    const folder = Object.assign(folders.get(path) ?? (Object.create(TFolder.prototype) as TFolder), file)
    folders.set(path, folder)
    return folder
  }
  // As in Obsidian, what is not changed stays as it was written.
  app.plugin.app.fileManager.processFrontMatter = async (file: TFile, change: (fields: Record<string, unknown>) => void) => {
    const entry = app.vault.files.get(file.path)
    if (!entry) throw new Error('ENOENT')
    const [, head, body] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(entry.text) ?? ['', '', entry.text]
    const fields: Record<string, unknown> = { ...parseFrontmatterFromContent(entry.text) }
    const old = { ...fields }
    change(fields)
    const kept = head.split('\n').filter((line) => line && fields[line.split(':')[0]] === old[line.split(':')[0]])
    const changed = Object.keys(fields).filter((key) => fields[key] !== old[key]).map((key) => `${key}: ${JSON.stringify(fields[key])}`)
    entry.text = ['---', ...kept, ...changed, '---', body].join('\n')
  }
  metadataCache.getFirstLinkpathDest = (path) =>
    app.vault.files.get(path)?.file ?? app.vault.files.get(`${path}.md`)?.file ?? null
  metadataCache.fileToLinktext = (file) => file.path.replace(/\.md$/, '')

  const forgotten: Array<(file: TFile, cache: unknown) => void> = []
  metadataCache.on = ((name: string, listener: (typeof forgotten)[number]) => {
    if (name === 'deleted') forgotten.push(listener)
    return {}
  }) as unknown as typeof metadataCache.on
  notes.watchNoteIds(Object.assign(app.plugin, { registerEvent: () => undefined }) as unknown as Parameters<typeof notes.watchNoteIds>[0])

  Object.assign(app.plugin.app.workspace, { layoutReady: true })
  const services = await initializeServices(app.plugin as Parameters<typeof initializeServices>[0])
  Object.assign(app.plugin, services)
  dispose = () => services.pathManager.dispose()
  await ensureRequiredFolders(services.pathManager)
  Object.assign(metadataCache, { offref: () => undefined })
  const reminder = jest.fn()
  Object.assign(app.plugin, {
    reminderManager: { buildTodaySchedules: jest.fn(), onTaskComplete: jest.fn(), onTaskReminderTimeChanged: reminder },
  })
  const manager = app.plugin.app.fileManager
  const write = manager.processFrontMatter.bind(manager)
  let lost = false
  jest.spyOn(manager, 'processFrontMatter').mockImplementation(async (file, change, options) => {
    await write(file, change, options)
    if (!lost && file.path === PATH && parseFrontmatterFromContent(text(PATH)!)?.taskId) {
      lost = true
      throw new Error('Lost response after saving the note ID')
    }
  })
  const view = await app.openView()
  await view.startInstance(app.row(PATH))
  await flush()
  expect(lost).toBe(true)
  const replace = () => {
    const { file, text: body } = app.vault.files.get(PATH)!
    const cache = metadataCache.getFileCache(file)
    app.vault.files.delete(PATH)
    for (const listener of forgotten) listener(file, cache)
    app.vault.put(PATH, body.replace('Original body', 'Replacement body'))
  }
  return { view, replace, reminder }
}

const text = (path: string) => app.vault.files.get(path)?.text ?? null
const snapshot = (path = PATH) => ({
  note: text(path),
  timers: text(`${LOG}/running-task.json`),
  day: text(`${LOG}/2026-12-state.json`),
  month: text(`${LOG}/2026-12-tasks.json`),
})
const runs = () => JSON.parse(snapshot().month!).taskExecutions[app.today] ?? []
const settled = async (view: TaskChuteView) => {
  await flush()
  await view.executionLogService.ensureReconciled()
}

async function editBeforeReload(view: TaskChuteView) {
  const done = view.taskInstances.find(r => r.state === 'done')!
  expect(done.task.taskId).toBeUndefined()
  view.taskList = document.body.createDiv()
  view.taskListRenderer.render()
  await settled(view)
  jest.mocked(Notice).mockClear()
  view.taskList.querySelector<HTMLElement>('.task-item.completed .task-time-stop')!.click()
  const input = document.querySelector<HTMLInputElement>('.taskchute-time-popup-input')!
  expect(input.value).toBe('09:10')
  input.value = '09:09'
  document.querySelector<HTMLButtonElement>('.taskchute-time-popup-btn-save')!.click()
  await settled(view)
  expect(Notice).toHaveBeenCalledWith(expect.stringContaining('Updated times'))
}

async function operate(menu: HTMLElement, op: string) {
  if (op === 'delete') {
    menu.querySelector<HTMLElement>('.delete-item')!.click()
    const modal = document.querySelector<HTMLElement>('.taskchute-confirm-modal')!
    expect(modal.textContent).toContain('goes to the trash')
    modal.querySelector<HTMLButtonElement>('.mod-warning')!.click()
    return
  }
  const actions = op === 'actions'
  Array.from(menu.querySelectorAll<HTMLElement>('.tooltip-item'))
    .find(el => el.textContent?.includes(actions ? 'Actions' : '⏰'))!.click()
  await flush()
  const dialog = document.querySelector<HTMLElement>(actions ? '.task-actions-modal' : '.taskchute-reminder-settings-modal')!
  const input = dialog.querySelector<HTMLInputElement>('input')!
  const value = actions ? 'https://example.invalid/new' : '12:34'
  input.value = value
  input.dispatchEvent(new Event('input'))
  dialog.querySelector<HTMLButtonElement>('.form-button.create')!.click()
  await flush()
  return { dialog, input, value }
}

describe.each(['original', 'renamed', 'replacement'])('lost ID response on %s', which => {
  const operations = ['actions', 'reminder', 'delete']
  if (which === 'replacement') operations.push('delete without edit')
  test.each(operations)('%s', async operation => {
    const edit = operation !== 'delete without edit'
    const op = edit ? operation : 'delete'
    const { view, replace, reminder } = await setup()
    const started = snapshot()
    const id = parseFrontmatterFromContent(started.note!)?.taskId
    const running = view.taskInstances.find(r => r.state === 'running')!
    const original = running.task.file!
    expect(id).toBeTruthy()
    expect(notes.lateIds.get(original)).toBeUndefined()
    const [timer] = JSON.parse(started.timers!)
    expect(timer.taskId ?? timer.noteId).toBeUndefined()
    app.wait(10)
    await view['createTaskListRendererHost']().stopInstance(running)
    await settled(view)
    expect(Notice).toHaveBeenCalledWith(expect.stringContaining('Completed Work'))
    expect(runs()).toMatchObject([{ taskId: id, durationSec: 600 }])
    Object.assign(view, { registerDomEvent: undefined })
    if (edit) await editBeforeReload(view)
    const durationSec = edit ? 540 : 600
    expect(runs()).toMatchObject([{ taskId: id, durationSec }])
    const path = which === 'renamed' ? `${TASKS}/Moved.md` : PATH
    if (which === 'renamed') await app.vault.rename(PATH, path)
    if (which === 'replacement') replace()
    await view.reloadTasksAndRestore()
    await flush()
    const row = view.taskInstances.find(r => r.state === 'done')!
    const current = app.vault.files.get(path)!.file
    expect(row.instanceId).toBe(running.instanceId)
    expect(row.task.taskId).toBe(id)
    expect(row.task.file).toBe(current)
    expect(current === original).toBe(which !== 'replacement')
    expect(runs()).toMatchObject([{ taskId: id, startTime: '09:00:00', stopTime: edit ? '09:09:00' : '09:10:00', durationSec }])
    const before = snapshot(path)
    const trash = jest.spyOn(app.plugin.app.fileManager, 'trashFile')
    reminder.mockClear()
    jest.mocked(Notice).mockClear()
    const item = document.body.createDiv()
    view.taskListRenderer['actions'].renderSettingsButton(item, row)
    item.querySelector<HTMLButtonElement>('.settings-task-button')!.click()
    const display = await operate(document.querySelector<HTMLElement>('.task-settings-tooltip')!, op)
    await settled(view)
    const clicked = snapshot(path)
    await view.reloadTasksAndRestore()
    await flush()
    const reread = snapshot(path)
    expect(reread.timers).toBe('[]')
    if (which === 'replacement') {
      expect(reread.note).toBe(before.note)
      expect(clicked).toEqual(before)
      expect(reread).toEqual(before)
      expect(trash).not.toHaveBeenCalled()
      expect(reminder).not.toHaveBeenCalled()
      expect(runs()).toMatchObject([{ taskId: id, durationSec }])
      if (op === 'delete') {
        expect(Notice).toHaveBeenCalledWith('Could not confirm that this note belongs to the task. The original record was kept.')
      } else {
        expect(Notice).toHaveBeenCalledWith(expect.stringMatching(/could not confirm/i))
        expect(display!.dialog.isConnected).toBe(true)
        expect(display!.dialog.textContent).toMatch(/original note/i)
        expect(display!.input.value).toBe(display!.value)
      }
    } else if (op === 'delete') {
      expect(trash).toHaveBeenCalledTimes(1)
      expect(trash).toHaveBeenCalledWith(original)
      expect(reread.note).toBeNull()
      expect(runs()).toEqual([])
    } else {
      expect(reread.note).toContain(display!.value)
      expect(reread.month).toBe(before.month)
      expect(reread.day).toBe(before.day)
      expect(reminder).toHaveBeenCalledTimes(op === 'reminder' ? 1 : 0)
    }
  })
})
