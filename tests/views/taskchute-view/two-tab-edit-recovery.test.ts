import type { CommentsController, RunningCommentChange } from '@/features/comments/CommentsController'
import type { TaskChuteView } from '@/features/core/views/TaskChuteView'
import DayStatePersistenceService from '@/services/DayStatePersistenceService'
import { DayStateUnreadableError } from '@/services/dayState/DayStateUnreadableError'
import type { MonthlyDayStateFile, TaskChutePluginLike, TaskInstance } from '@/types'
import { closeView, createPlugin, NoteVault, openView } from './noteEventsHarness'

jest.mock('@/ui/modals/ConfirmModal', () => ({ showConfirmModal: async () => true }))

const day = '2026-12-16'
const file = 'TaskChute/Log/2026-12-state.json'
const draft = 'my unfinished rewrite'
const other = { id: 'other', at: 2, updatedAt: 2, text: 'keep me', instanceId: 'other-run' }

type Mounted = {
  mountComments(root: HTMLElement, area: HTMLElement): void
  commentsController: CommentsController
  syncRunningCommentToProject(change: RunningCommentChange): Promise<void>
}

describe.each(['day', 'running'])('recover a %s comment edit', (kind) => {
  const original = { id: 'target', at: 1, updatedAt: 1, text: 'original', ...(kind === 'running' ? { instanceId: 'run' } : {}) }
  let vault: NoteVault
  let plugin: TaskChutePluginLike
  const views: TaskChuteView[] = []

  beforeEach(() => {
    jest.useFakeTimers({ now: new Date(2026, 11, 16, 7) })
    vault = new NoteVault()
    vault.write(file, JSON.stringify({ days: { [day]: { comments: [original, other] } } }))
    plugin = createPlugin(vault)
    plugin.settings.dayCommentsEnabled = true
  })

  afterEach(async () => {
    for (const view of views.splice(0)) {
      await closeView(view)
      view.containerEl.remove()
    }
    jest.useRealTimers()
  })

  const saved = () => (JSON.parse(vault.files.get(file)!.text) as MonthlyDayStateFile).days[day].comments
  const reread = async () => (await new DayStatePersistenceService(plugin).loadDay(new Date(2026, 11, 16))).comments

  async function tab() {
    const view = await openView(vault, plugin)
    views.push(view)
    const root = view.containerEl
    document.body.appendChild(root)
    root.classList.add('taskchute-view-root')
    const mounted = view as unknown as Mounted
    const project = jest.spyOn(mounted, 'syncRunningCommentToProject').mockResolvedValue(undefined)
    mounted.mountComments(root, root.createDiv())
    if (kind === 'day') {
      root.querySelector<HTMLButtonElement>('.taskchute-day-comments-button')!.click()
    } else {
      const running = { state: 'running', instanceId: 'run', task: { name: 'Work', frontmatter: {} } } as TaskInstance
      jest.spyOn(view.taskListRenderer, 'render').mockImplementation(() => {
        const panel = mounted.commentsController.renderPanel(running)
        view.taskList.replaceChildren(...(panel ? [panel] : []))
      })
      mounted.commentsController.togglePanel(running)
    }
    await jest.advanceTimersByTimeAsync(50)
    const editor = () => root.querySelector<HTMLTextAreaElement>('.taskchute-comment-editor__input')
    return {
      store: view.dayStateManager,
      project,
      editor,
      redraw: () => view.renderTaskList(),
      edit: async () => {
        root.querySelector<HTMLButtonElement>('.taskchute-comment-edit')!.click()
        await jest.advanceTimersByTimeAsync(50)
        const input = editor()!
        expect(input.value).toBe(original.text)
        input.value = draft
        input.dispatchEvent(new Event('input'))
        input.setSelectionRange(3, 3)
      },
      remove: () => root.querySelector<HTMLButtonElement>('.taskchute-comment-delete')!.click(),
      save: () => root.querySelector<HTMLButtonElement>('.taskchute-comment-editor__buttons .mod-cta')?.click(),
    }
  }

  test.each([false, true])('delete in another tab, redraw before save: %s', async (redraw) => {
    const a = await tab()
    const b = await tab()
    await a.edit()
    b.remove()
    await jest.advanceTimersByTimeAsync(100)
    const deleted = saved()
    expect(deleted).toEqual([{ ...original, deletedAt: expect.any(Number), updatedAt: expect.any(Number) }, other])
    if (redraw) a.redraw()
    const before = a.editor()?.value
    a.save()
    await jest.advanceTimersByTimeAsync(50)
    a.save()
    await jest.advanceTimersByTimeAsync(100)
    expect({ before, after: a.editor()?.value, disk: saved(), fresh: await reread(), updates: a.project.mock.calls })
      .toEqual({ before: draft, after: draft, disk: deleted, fresh: deleted, updates: [] })
    expect(document.activeElement).toBe(a.editor())
    expect(a.editor()?.selectionStart).toBe(3)
  })

  test('a refused save keeps the draft without notifying the project', async () => {
    const a = await tab()
    await a.edit()
    const service = plugin.dayStateService as DayStatePersistenceService
    jest.spyOn(service, 'updateDay').mockRejectedValueOnce(new DayStateUnreadableError('2026-12'))
    jest.spyOn(service, 'saveDay').mockRejectedValueOnce(new DayStateUnreadableError('2026-12'))
    a.save()
    await jest.advanceTimersByTimeAsync(100)
    expect({ draft: a.editor()?.value, disk: saved(), updates: a.project.mock.calls })
      .toEqual({ draft, disk: [original, other], updates: [] })
  })

  test('a refused vault write can be retried with the same text', async () => {
    const a = await tab()
    await a.edit()
    const modify = jest.spyOn(vault.app.vault, 'modify').mockRejectedValueOnce(new DayStateUnreadableError('2026-12'))
    a.save()
    await jest.advanceTimersByTimeAsync(100)
    expect(saved()).toEqual([original, other])
    expect(a.editor()?.value).toBe(draft)
    expect(a.project).not.toHaveBeenCalled()
    a.save()
    await jest.advanceTimersByTimeAsync(100)
    expect(modify).toHaveBeenCalledTimes(2)
    expect(await reread()).toEqual([{ ...original, text: draft, updatedAt: expect.any(Number) }, other])
    expect(a.editor()).toBeNull()
    expect(a.project).toHaveBeenCalledTimes(kind === 'running' ? 1 : 0)
  })

  test.each([false, true])('both held posts survive a day reload, with a pending deletion: %s', async (remove) => {
    const { store } = await tab()
    store.beginWriteBarrier()
    const target = remove ? store.deleteComment(original.id, day) : original
    const first = await store.addCommentTo(day, { text: 'first', instanceId: original.instanceId })
    store.clear(day)
    await store.ensure(day)
    const second = await store.addCommentTo(day, { text: 'second', instanceId: original.instanceId })
    expect(saved()).toEqual([original, other])
    await store.endWriteBarrier()

    const expected = [target, other, first, second]
    expect({ disk: saved(), fresh: await reread() }).toEqual({ disk: expected, fresh: expected })
  })

  test('a barrier leaves the rewrite in the editor for an explicit retry', async () => {
    const a = await tab()
    await a.edit()
    a.store.beginWriteBarrier()
    a.save()
    await jest.advanceTimersByTimeAsync(50)
    await a.store.endWriteBarrier()
    expect(saved()).toEqual([original, other])
    expect(a.editor()?.value).toBe(draft)
    expect(a.project).not.toHaveBeenCalled()
    a.save()
    await jest.advanceTimersByTimeAsync(50)
    expect(a.editor()).toBeNull()
    expect(saved()?.[0].text).toBe(draft)
  })

  test('a save cannot discard more typing while it waits for the file', async () => {
    const a = await tab()
    await a.edit()
    const modify = vault.app.vault.modify.bind(vault.app.vault)
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    jest.spyOn(vault.app.vault, 'modify').mockImplementationOnce(async (note, data) => {
      await gate
      await modify(note, data)
    })
    a.save()
    await jest.advanceTimersByTimeAsync(50)
    const input = a.editor()
    if (input) {
      input.value = 'even more'
      input.dispatchEvent(new Event('input'))
    }
    expect(a.project).not.toHaveBeenCalled()
    release()
    await jest.advanceTimersByTimeAsync(50)
    expect(saved()?.[0].text).toBe(draft)
    expect(a.editor()?.value).toBe('even more')
    a.save()
    await jest.advanceTimersByTimeAsync(50)
    expect(saved()?.[0].text).toBe('even more')
    expect(a.editor()).toBeNull()
  })

  test('a deletion ahead of the edit in the same queue wins even before the other tab redraws', async () => {
    const a = await tab()
    const b = await tab()
    await a.edit()
    b.store.deleteComment(original.id, day)
    a.save()
    await jest.advanceTimersByTimeAsync(100)
    expect(saved()).toEqual([{ ...original, deletedAt: expect.any(Number), updatedAt: expect.any(Number) }, other])
    expect(a.project).not.toHaveBeenCalled()
    expect(a.editor()?.value).toBe(draft)
  })

  test('an awaited post survives a rejected write and an error after writing without duplicates', async () => {
    const { store } = await tab()
    const input = { text: 'post', instanceId: original.instanceId }
    const modify = vault.app.vault.modify.bind(vault.app.vault)
    const writes = jest.spyOn(vault.app.vault, 'modify')
      .mockRejectedValueOnce(new Error('rejected before writing'))
      .mockImplementationOnce(async (note, data) => {
        await modify(note, data)
        throw new Error('rejected after writing')
      })
    await expect(store.addCommentAndPersist(input, day)).rejects.toThrow('rejected before writing')
    expect(saved()).toEqual([original, other])
    const posted = await store.addCommentAndPersist(input, day)
    expect(posted?.text).toBe(input.text)
    expect(posted?.instanceId).toBe(original.instanceId)
    expect(writes).toHaveBeenCalledTimes(2)
    expect(await reread()).toEqual([original, other, posted])
  })

  test('without updateDay neither write falls back to a whole day save', async () => {
    const a = await tab()
    await a.edit()
    plugin.dayStateService.updateDay = undefined
    const save = jest.spyOn(plugin.dayStateService, 'saveDay')
    a.save()
    await expect(a.store.addCommentAndPersist({ text: 'post' }, day)).rejects.toThrow()
    expect(save).not.toHaveBeenCalled()
    expect(a.editor()?.value).toBe(draft)
    expect(a.project).not.toHaveBeenCalled()
    expect(await reread()).toEqual([original, other])
  })

  test('a normal save changes only its own record', async () => {
    const a = await tab()
    await a.edit()
    a.save()
    await jest.advanceTimersByTimeAsync(100)
    expect(a.editor()).toBeNull()
    expect(await reread()).toEqual([{ ...original, text: draft, updatedAt: expect.any(Number) }, other])
    expect(a.project).toHaveBeenCalledTimes(kind === 'running' ? 1 : 0)
  })
})
