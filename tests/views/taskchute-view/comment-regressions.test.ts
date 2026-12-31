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

test('the completion recap restores a failed edit and deletes the saved row on the first try', async () => {
  const { root } = await tab(true)
  await edit(root)
  jest.spyOn(vault.app.vault, 'modify').mockRejectedValueOnce(new Error('refused'))
  save(root)
  await jest.advanceTimersByTimeAsync(100)
  expect(saved()).toEqual([original])
  const copy = document.querySelector('.taskchute-comment-entry-modal')!
  expect(copy.querySelector('textarea')?.value).toBe(draft)
  copy.remove()

  const recap = root.querySelector('.taskchute-comment-recap')!
  const shown = recap.querySelector('.taskchute-comment-text')?.textContent
  jest.mocked(Notice).mockClear()
  recap.querySelector<HTMLButtonElement>('.taskchute-comment-delete')!.click()
  await jest.advanceTimersByTimeAsync(100)
  expect({ shown, disk: await reread() }).toEqual({
    shown: original.text,
    disk: [{ ...original, updatedAt: expect.any(Number), deletedAt: expect.any(Number) }],
  })
  expect(Notice).not.toHaveBeenCalledWith(changedElsewhereText())
})

test.each(['target', 'second'])('the completion recap keeps the open editor on %s when a save fails', async id => {
  const second = { ...original, id: 'second', at: at - 1000, text: 'second' }
  vault.write(month, JSON.stringify({ days: { [day]: { comments: [original, second] } } }))
  const { root } = await tab(true)
  const recap = root.querySelector<HTMLElement>('.taskchute-comment-recap')!
  const notes = recap.parentElement!.createEl('textarea')
  notes.value = 'completion notes'
  await edit(recap)
  const writing = gate()
  jest.spyOn(vault.app.vault, 'modify').mockImplementationOnce(async () => {
    await writing.wait
    throw new Error('refused')
  })
  save(recap)
  await jest.advanceTimersByTimeAsync(10)
  recap.querySelector<HTMLButtonElement>(`[data-comment-id="${id}"] .taskchute-comment-edit`)!.click()
  const input = editor(recap)!
  input.value = 'still writing'
  input.dispatchEvent(new Event('input'))
  writing.release()
  await jest.advanceTimersByTimeAsync(100)
  document.querySelector('.taskchute-comment-entry-modal')?.remove()
  expect(editor(recap)).toBe(input)
  expect(input.value).toBe('still writing')
  expect(notes.isConnected).toBe(true)
  expect(notes.value).toBe('completion notes')
  if (id === 'target') input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  expect(recap.querySelector('[data-comment-id="target"] .taskchute-comment-text')?.textContent).toBe(original.text)
})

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

async function wideTab() {
  const result = await tab()
  jest.spyOn(result.root, 'getBoundingClientRect').mockReturnValue({ width: 1000 } as DOMRect)
  result.view.renderTaskList()
  return result
}

const composer = (root: HTMLElement) => root.querySelector<HTMLTextAreaElement>('.taskchute-comment-composer textarea')!
function post(root: HTMLElement, text: string) {
  composer(root).value = text
  composer(root).dispatchEvent(new Event('input'))
  root.querySelector<HTMLButtonElement>('.taskchute-comment-composer__add')!.click()
}

test('deleting an unconfirmed post lets the same text be posted with a new id', async () => {
  const { root, view } = await wideTab()
  const files = vault.app.vault
  const modify = files.modify.bind(files)
  const reads = jest.spyOn(files, 'read')
  jest.spyOn(files, 'modify').mockImplementationOnce(async (file, data) => {
    await modify(file, data)
    reads.mockRejectedValueOnce(new Error('cannot verify'))
    throw new Error('lost reply')
  })
  post(root, draft)
  await jest.advanceTimersByTimeAsync(100)
  expect(composer(root).value).toBe(draft)
  const first = saved()!.find(c => c.text === draft)!

  view.dayStateManager.clear(day)
  await view.dayStateManager.ensure(day)
  view.renderTaskList()
  const items = Array.from(root.querySelectorAll('.taskchute-comment-text'))
  const item = items.find(el => el.textContent === draft)!.closest('li')!
  item.querySelector<HTMLButtonElement>('.taskchute-comment-delete')!.click()
  await jest.advanceTimersByTimeAsync(100)
  const deleted = saved()!.find(c => c.id === first.id)!
  expect(deleted.deletedAt).toBeDefined()

  post(root, draft)
  await jest.advanceTimersByTimeAsync(100)
  const comments = await reread()
  expect(comments).toEqual([
    original, deleted,
    { ...original, id: expect.any(String), at: expect.any(Number), updatedAt: expect.any(Number), text: draft },
  ])
  expect(comments![2].id).not.toBe(first.id)
  expect(composer(root).value).toBe('')
})

describe.each(['post', 'edit', 'delete'])('saving a running comment: %s', action => {
  test.each(['before', 'after', 'remote', 'unknown'])('write fails %s', async failure => {
    const { view, root } = await wideTab()
    if (action === 'edit') await edit(root)
    const files = vault.app.vault
    const read = files.read.bind(files)
    const modify = files.modify.bind(files)
    let unreadable = false
    jest.spyOn(files, 'read').mockImplementation(async file => {
      if (unreadable && file.path === month) throw new Error('cannot verify')
      return read(file)
    })
    jest.spyOn(files, 'modify').mockImplementationOnce(async (file, data) => {
      expect(file.path).toBe(month)
      if (failure !== 'before') await modify(file, data)
      if (failure === 'remote') {
        const changed = JSON.parse(data) as MonthlyDayStateFile
        changed.days[day].comments!.push({ ...original, id: 'remote', text: 'remote' })
        vault.files.get(month)!.text = JSON.stringify(changed)
      }
      unreadable = failure === 'unknown'
      throw new Error('write failed')
    })
    jest.mocked(Notice).mockClear()
    vault.noteWrites.length = 0
    if (action === 'post') post(root, draft)
    else if (action === 'edit') save(root)
    else root.querySelector<HTMLButtonElement>('.taskchute-comment-delete')!.click()
    await jest.advanceTimersByTimeAsync(100)
    const confirmed = failure === 'after' || failure === 'remote'
    const first = {
      notified: jest.mocked(Notice).mock.calls.length > 0,
      project: projectWrites().length,
      draft: action === 'edit' ? editor(root)?.value ?? '' : composer(root).value,
      visible: view.dayStateManager.getComments({ instanceId: original.instanceId }).map(c => c.text).sort(),
    }
    unreadable = false
    const store = view.dayStateManager
    await store.addCommentAndPersist({ text: 'later' }, tomorrow)
    const beforeRetry = saved()
    if (!confirmed) {
      if (action === 'post') post(root, composer(root).value)
      else if (action === 'edit') save(root)
      else root.querySelector<HTMLButtonElement>('.taskchute-comment-delete')?.click()
      await jest.advanceTimersByTimeAsync(100)
    }
    const result = action === 'delete' ? [] : action === 'edit' ? [draft] : ['original', draft]
    if (failure === 'remote') result.push('remote')
    const visible = (comments: typeof beforeRetry) => comments?.filter(c => !c.deletedAt).map(c => c.text).sort()
    expect({ first, beforeRetry: visible(beforeRetry), disk: visible(await reread()), project: projectWrites().length }).toEqual({
      first: {
        notified: !confirmed, project: confirmed ? 1 : 0, draft: !confirmed && action !== 'delete' ? draft : '',
        visible: confirmed ? result.sort() : ['original'],
      },
      beforeRetry: failure === 'before' ? ['original'] : result.sort(),
      disk: result.sort(), project: 1,
    })
    expect(saved(tomorrow)?.map(c => c.text)).toEqual(['keep', 'later'])
  })
})

test.each(['Escape', 'other editor'])('a failed edit can be copied after %s during save', async action => {
  const { root, view } = await wideTab()
  await view.dayStateManager.addCommentAndPersist({ text: 'second', instanceId: original.instanceId }, day)
  view.renderTaskList()
  await edit(root)
  const writing = gate()
  jest.spyOn(vault.app.vault, 'modify').mockImplementationOnce(async () => {
    await writing.wait
    throw new Error('refused')
  })
  save(root)
  await jest.advanceTimersByTimeAsync(10)
  if (action === 'Escape') editor(root)!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  else root.querySelector<HTMLButtonElement>('.taskchute-comment-edit')!.click()
  writing.release()
  await jest.advanceTimersByTimeAsync(100)
  expect(editor(root)?.value).toBe(action === 'Escape' ? undefined : 'second')
  expect(document.querySelector<HTMLTextAreaElement>('.taskchute-comment-entry-modal textarea')?.value).toBe(draft)
  expect(saved()?.map(c => c.text)).toEqual(['original', 'second'])
  document.body.querySelector('.taskchute-comment-entry-modal')?.remove()
})

test('a refused post held for reload stays out of later saves and the project note', async () => {
  const { root, view } = await wideTab()
  const store = view.dayStateManager
  const files = vault.app.vault
  const modify = files.modify.bind(files)
  files.modify = async () => { throw new Error('disk full') }
  store.beginWriteBarrier()
  post(root, draft)
  await jest.advanceTimersByTimeAsync(1)
  vault.noteWrites.length = 0
  await store.endWriteBarrier().catch(() => undefined)
  files.modify = modify
  await jest.advanceTimersByTimeAsync(100)
  store.beginWriteBarrier()
  await store.endWriteBarrier()
  expect({ text: composer(root).value, disk: saved(), writes: projectWrites() }).toEqual({
    text: draft, disk: [original], writes: [],
  })
})

test('reload held post with lost reply and remote append stays single', async () => {
  const { root, view } = await wideTab()
  const store = view.dayStateManager
  const files = vault.app.vault
  const modify = files.modify.bind(files)
  jest.spyOn(files, 'modify').mockImplementationOnce(async (file, data) => {
    await modify(file, data)
    const changed = JSON.parse(data) as MonthlyDayStateFile
    changed.days[day].comments!.push({ ...original, id: 'remote', text: 'remote' })
    vault.files.get(month)!.text = JSON.stringify(changed)
    throw new Error('reply lost')
  })
  store.beginWriteBarrier()
  post(root, draft)
  await jest.advanceTimersByTimeAsync(1)
  vault.noteWrites.length = 0
  await store.endWriteBarrier().catch(() => undefined)
  await jest.advanceTimersByTimeAsync(100)
  const text = composer(root).value
  if (text) post(root, text)
  await jest.advanceTimersByTimeAsync(100)
  expect({ text, disk: saved()?.map(c => c.text).sort(), writes: projectWrites().length }).toEqual({
    text: '', disk: ['original', 'remote', draft].sort(), writes: 1,
  })
})

test('a readback confirming only one held post leaves the other day unsaved', async () => {
  const { root, view } = await wideTab()
  const store = view.dayStateManager
  const files = vault.app.vault
  const modify = files.modify.bind(files)
  jest.spyOn(files, 'modify').mockImplementationOnce(async (file, data) => {
    const changed = JSON.parse(data) as MonthlyDayStateFile
    changed.days[tomorrow].comments = [other]
    await modify(file, JSON.stringify(changed))
    throw new Error('reply lost')
  })
  store.beginWriteBarrier()
  post(root, draft)
  const next = await store.addCommentTo(tomorrow, { text: 'not saved' })
  await jest.advanceTimersByTimeAsync(1)
  vault.noteWrites.length = 0
  await store.endWriteBarrier().catch(() => undefined)
  await jest.advanceTimersByTimeAsync(100)
  expect(await store.wasKept(next!)).toBe(false)
  expect(composer(root).value).toBe('')
  expect(projectWrites()).toEqual([project])
  store.beginWriteBarrier()
  await store.endWriteBarrier()
  expect(saved()?.map(c => c.text)).toEqual(['original', draft])
  expect(saved(tomorrow)).toEqual([other])
})
