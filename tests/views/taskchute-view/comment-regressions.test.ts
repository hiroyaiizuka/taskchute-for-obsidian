import { Notice } from 'obsidian'
import { baseInstanceId } from '@/features/core/services/TaskLoaderService'
import type { TaskChuteView } from '@/features/core/views/TaskChuteView'
import { ProjectNoteSyncService } from '@/features/project/services/ProjectNoteSyncService'
import DayStatePersistenceService from '@/services/DayStatePersistenceService'
import type { MonthlyDayStateFile, TaskChutePluginLike } from '@/types'
import { changedElsewhereText } from '@/utils/changedElsewhere'
import { closeView, createPlugin, NoteVault, openView, row, TASKS } from './noteEventsHarness'

jest.mock('@/ui/modals/ConfirmModal', () => ({ showConfirmModal: async () => true }))

const day = '2026-12-16'
const tomorrow = '2026-12-17'
const month = 'TaskChute/Log/2026-12-state.json'
const log = 'TaskChute/Log/2026-12-tasks.json'
const work = `${TASKS}/Work.md`
const project = 'TaskChute/Project/Launch.md'
const unrelated = 'TaskChute/Project/Other.md'
const at = new Date(2026, 11, 16, 7).getTime()
const original = { id: 'target', at, updatedAt: at, instanceId: baseInstanceId(work, day), text: 'original' }
const other = { id: 'other', at, updatedAt: at, instanceId: baseInstanceId(`${TASKS}/Other.md`, tomorrow), text: 'keep' }
const initial = `# Launch\n\n## ログ\n- [[${day}]]\n    - Work\n        - 07:00 original\n`
const draft = 'revised'
const views: TaskChuteView[] = []
let vault: NoteVault
let plugin: TaskChutePluginLike

beforeEach(() => {
  jest.useFakeTimers({ now: at + 60000 })
  vault = new NoteVault()
  vault.write(month, JSON.stringify({ days: { [day]: { comments: [original] }, [tomorrow]: { comments: [other] } } }))
  vault.write(log, JSON.stringify({ taskExecutions: {}, dailySummary: {} }))
  vault.write(project, initial)
  vault.write(unrelated, '# Other')
  vault.note(work, { tags: ['task'], taskId: 'tc-work', target_date: day, project_path: project })
  vault.note(`${TASKS}/Other.md`, { tags: ['task'], taskId: 'tc-other', target_date: tomorrow, project_path: unrelated })
  vault.app.vault.process = async (file, edit) => {
    const next = edit(await vault.app.vault.read(file))
    vault.write(file.path, next)
    return next
  }
  plugin = createPlugin(vault)
})

afterEach(async () => {
  for (const view of views.splice(0)) {
    await closeView(view)
    view.containerEl.remove()
  }
  jest.restoreAllMocks()
  jest.useRealTimers()
})

const saved = (key = day) => (JSON.parse(vault.files.get(month)!.text) as MonthlyDayStateFile).days[key].comments
const projectWrites = () => vault.noteWrites.filter(path => path.startsWith('TaskChute/Project/'))
const reread = async () => (await new DayStatePersistenceService(plugin).loadDay(new Date(at))).comments
const editor = (root: HTMLElement) => root.querySelector<HTMLTextAreaElement>('.taskchute-comment-editor__input')
const save = (root: HTMLElement) => root.querySelector<HTMLButtonElement>('.taskchute-comment-editor__buttons .mod-cta')!.click()

async function tab(completed = false) {
  const view = await openView(vault, plugin)
  views.push(view)
  const root = view.containerEl
  document.body.appendChild(root)
  root.classList.add('taskchute-view-root')
  view['mountComments'](root, root.createDiv())
  const inst = row(view, work)
  inst.state = completed ? 'done' : 'running'
  inst.startTime = new Date(at)
  if (completed) {
    const dialog = root.createDiv()
    view.taskCompletionController['renderRunningComments'](dialog, inst, () => () => {})
  } else {
    view['commentsController']!.togglePanel(inst)
  }
  await jest.advanceTimersByTimeAsync(50)
  return { view, root }
}

async function edit(root: HTMLElement) {
  root.querySelector<HTMLButtonElement>('.taskchute-comment-edit')!.click()
  await jest.advanceTimersByTimeAsync(50)
  const input = editor(root)!
  expect(input.value).toBe(original.text)
  input.value = draft
  input.dispatchEvent(new Event('input'))
}

test('the completion recap keeps the draft if another tab deletes the comment', async () => {
  const { view, root } = await tab(true)
  const second = await tab(true)
  await edit(root)
  second.root.querySelector<HTMLButtonElement>('.taskchute-comment-delete')!.click()
  await jest.advanceTimersByTimeAsync(100)
  const deleted = saved()
  expect(deleted).toEqual([{ ...original, deletedAt: expect.any(Number), updatedAt: expect.any(Number) }])
  const sync = jest.spyOn(ProjectNoteSyncService.prototype, 'syncRunningTaskComment')
  jest.mocked(Notice).mockClear()
  vault.noteWrites.length = 0
  const input = editor(root)!
  expect(input.value).toBe(draft)
  for (let attempt = 1; attempt <= 2; attempt++) {
    save(root)
    await jest.advanceTimersByTimeAsync(100)
    expect(Notice).toHaveBeenCalledTimes(attempt)
    expect(Notice).toHaveBeenLastCalledWith(changedElsewhereText())
    view.renderTaskList()
    expect(editor(root)).toBe(input)
    expect(input.value).toBe(draft)
    expect(saved()).toEqual(deleted)
    expect(await reread()).toEqual(deleted)
    expect(sync).not.toHaveBeenCalled()
    expect(projectWrites()).toEqual([])
  }
})

test('the completion recap leaves a newer edit in place', async () => {
  const { root } = await tab(true)
  const second = await tab(true)
  await edit(root)
  await edit(second.root)
  editor(second.root)!.value = 'newer'
  save(second.root)
  await jest.advanceTimersByTimeAsync(100)
  expect(editor(second.root)).toBeNull()
  const newer = saved()
  expect(newer).toEqual([{ ...original, text: 'newer', updatedAt: expect.any(Number) }])
  vault.noteWrites.length = 0
  save(root)
  await jest.advanceTimersByTimeAsync(100)
  expect(editor(root)?.value).toBe(draft)
  expect(saved()).toEqual(newer)
  expect(await reread()).toEqual(newer)
  expect(projectWrites()).toEqual([])
})

test.each([original.text, '  '])('the completion recap accepts an unchanged or blank value: "%s"', async text => {
  const { root } = await tab(true)
  await edit(root)
  editor(root)!.value = text
  vault.noteWrites.length = 0
  save(root)
  await jest.advanceTimersByTimeAsync(100)
  expect(editor(root)).toBeNull()
  const deleted = { ...original, deletedAt: expect.any(Number), updatedAt: expect.any(Number) }
  expect(saved()).toEqual([text.trim() ? original : deleted])
  expect(projectWrites()).toEqual(text.trim() ? [] : [project])
})

function gate() {
  let release!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  return { wait, release }
}

test.each(['stay', 'reload', 'next day', 'other row', 'reject'])('running edit during a delayed write: %s', async (action) => {
  const { view, root } = await tab()
  await edit(root)
  const files = vault.app.vault
  const modify = files.modify.bind(files)
  const writing = gate()
  const writes = jest.spyOn(files, 'modify').mockImplementationOnce(async (file, data) => {
    await writing.wait
    if (action === 'reject') throw new Error('write refused')
    await modify(file, data)
  })
  const sync = jest.spyOn(ProjectNoteSyncService.prototype, 'syncRunningTaskComment')
  vault.noteWrites.length = 0
  save(root)
  await jest.advanceTimersByTimeAsync(50)
  expect(writes.mock.calls[0][0].path).toBe(month)
  expect(saved()).toEqual([original])
  expect(sync).not.toHaveBeenCalled()

  const reading = gate()
  let loading: Promise<void> | undefined
  if (action === 'reload' || action === 'next day' || action === 'other row') {
    if (action !== 'reload') view.currentDate = new Date(2026, 11, 17)
    const read = files.read.bind(files)
    jest.spyOn(files, 'read').mockImplementation(async file => {
      if (file.path === log && view.taskInstances.length === 0) await reading.wait
      return read(file)
    })
    loading = view.loadTasks()
    await jest.advanceTimersByTimeAsync(50)
    expect(view.taskInstances).toEqual([])
    if (action === 'other row') {
      reading.release()
      await loading
      expect(view.taskInstances.map(inst => inst.instanceId)).toEqual([other.instanceId])
    }
  }
  writing.release()
  await jest.advanceTimersByTimeAsync(100)
  reading.release()
  await loading
  await jest.advanceTimersByTimeAsync(100)
  const refused = action === 'reject'
  const expected = refused ? [original] : [{ ...original, text: draft, updatedAt: expect.any(Number) }]
  expect({
    disk: saved(), fresh: await reread(), next: saved(tomorrow),
    updates: sync.mock.calls.map(([inst]) => inst.instanceId), writes: projectWrites(),
    note: vault.body(project), otherNote: vault.body(unrelated),
  }).toEqual({
    disk: expected, fresh: expected, next: [other],
    updates: refused ? [] : [original.instanceId], writes: refused ? [] : [project],
    note: refused ? initial : initial.replace('original', draft), otherNote: '# Other',
  })
  if (refused) expect(editor(root)?.value).toBe(draft)
})
