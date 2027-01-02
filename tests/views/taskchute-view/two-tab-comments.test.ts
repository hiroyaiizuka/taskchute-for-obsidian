import type { TaskChuteView } from '@/features/core/views/TaskChuteView'
import DayStatePersistenceService from '@/services/DayStatePersistenceService'
import type { DayState, MonthlyDayStateFile, TaskChutePluginLike } from '@/types'
import { closeView, createPlugin, NoteVault, openView } from './noteEventsHarness'

const day = '2026-12-16'
const file = 'TaskChute/Log/2026-12-state.json'
const morning = { id: 'morning', at: 1, text: 'Morning note', updatedAt: 1 }
const texts = (state: DayState) => state.comments?.map(c => c.text).sort()

describe('comments in two TaskChute tabs', () => {
  let vault: NoteVault
  let plugin: TaskChutePluginLike
  const views: TaskChuteView[] = []

  beforeEach(() => {
    jest.useFakeTimers({ now: new Date(2026, 11, 16, 7) })
    vault = new NoteVault()
    vault.write(file, JSON.stringify({ days: { [day]: { comments: [morning] } } }))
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

  const saved = () => (JSON.parse(vault.files.get(file)!.text) as MonthlyDayStateFile).days[day]
  const reread = () => new DayStatePersistenceService(plugin).loadDay(new Date(2026, 11, 16))

  async function tab(draft: string) {
    const view = await openView(vault, plugin)
    views.push(view)
    const root = view.containerEl
    document.body.appendChild(root)
    root.classList.add('taskchute-view-root')
    const mounted = view as unknown as { mountComments(root: HTMLElement, area: HTMLElement): void }
    mounted.mountComments(root, root.createDiv())
    root.querySelector<HTMLButtonElement>('.taskchute-day-comments-button')!.click()
    await jest.advanceTimersByTimeAsync(50)
    const input = () => root.querySelector<HTMLTextAreaElement>('.taskchute-comment-composer textarea')!
    input().value = draft
    input().dispatchEvent(new Event('input'))
    return {
      store: view.dayStateManager,
      input,
      send: () => root.querySelector<HTMLButtonElement>('.taskchute-comment-composer__add')!.click(),
      shown: () => Array.from(root.querySelectorAll('.taskchute-comment-text'), el => el.textContent).sort(),
    }
  }

  test.each([[1, 0], [2, 0], [1, 3000], [2, 3000]])('tab %i posts first, gap %i ms', async (first, gap) => {
    const tabs = [await tab('one'), await tab('two')]
    tabs[first - 1].send()
    if (gap) await jest.advanceTimersByTimeAsync(gap)
    tabs[2 - first].send()
    await jest.advanceTimersByTimeAsync(2000)

    const expected = ['Morning note', 'one', 'two']
    expect({ disk: texts(saved()), fresh: texts(await reread()), tabs: tabs.map(t => t.shown()) })
      .toEqual({ disk: expected, fresh: expected, tabs: [expected, expected] })
    for (const t of tabs) expect(t.input().value).toBe('')
  })

  test('a post leaves the other tab’s draft and caret in place', async () => {
    const a = await tab('one')
    const b = await tab('draft')
    b.input().focus()
    b.input().setSelectionRange(2, 2)
    a.send()
    await jest.advanceTimersByTimeAsync(1000)
    expect(b.shown()).toEqual(['Morning note', 'one'])
    expect(b.input().value).toBe('draft')
    expect(document.activeElement).toBe(b.input())
    expect(b.input().selectionStart).toBe(2)
  })

  test('an incoming post keeps an unfinished rewrite and its focus', async () => {
    const a = await tab('one')
    const b = await tab('')
    const root = views[1].containerEl
    root.querySelector<HTMLButtonElement>('.taskchute-comment-edit')!.click()
    await jest.advanceTimersByTimeAsync(50)
    const editor = () => root.querySelector<HTMLTextAreaElement>('.taskchute-comment-editor__input')!
    editor().value = 'in progress'
    editor().dispatchEvent(new Event('input'))
    editor().setSelectionRange(4, 4)
    a.send()
    await jest.advanceTimersByTimeAsync(1000)
    expect(b.shown()).toEqual(['one'])
    expect(editor().value).toBe('in progress')
    expect(document.activeElement).toBe(editor())
    expect(editor().selectionStart).toBe(4)
    expect(texts(saved())).toEqual(['Morning note', 'one'])
  })

  test('a post cannot undo an edit or deletion, or replace other records', async () => {
    const a = await tab('')
    const b = await tab('two')
    a.store.setHidden([{ path: 'Diary.md', hiddenAt: 1, instanceId: null }], day)
    a.store.updateComment(morning.id, 'edited')
    const removed = a.store.addComment({ text: 'remove' })!
    a.store.deleteComment(removed.id)
    await jest.advanceTimersByTimeAsync(100)
    b.send()
    await jest.advanceTimersByTimeAsync(2000)
    expect(saved().comments).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: morning.id, text: 'edited' }),
      expect.objectContaining({ id: removed.id, deletedAt: expect.any(Number) }),
    ]))
    expect((await reread()).hiddenRoutines).toEqual([expect.objectContaining({ path: 'Diary.md' })])
    expect(a.shown()).toEqual(['edited', 'two'])
    expect(b.shown()).toEqual(a.shown())
  })

  test('a change to another record cannot erase a post still being saved', async () => {
    const a = await tab('')
    const b = await tab('')
    a.store.addComment({ text: 'one' })
    b.store.setHidden([{ path: 'Diary.md', hiddenAt: 1, instanceId: null }], day)
    await jest.advanceTimersByTimeAsync(2000)
    expect(texts(saved())).toEqual(['Morning note', 'one'])
    expect((await reread()).hiddenRoutines).toEqual([expect.objectContaining({ path: 'Diary.md' })])
  })

  test.each([1, 2])('both tabs hold posts, then tab %i releases first', async (first) => {
    const a = await tab('one')
    const b = await tab('two')
    a.store.beginWriteBarrier()
    b.store.beginWriteBarrier()
    a.send()
    b.send()
    await jest.advanceTimersByTimeAsync(100)
    expect(texts(saved())).toEqual(['Morning note'])
    const tabs = [a, b]
    await Promise.all([tabs[first - 1].store.endWriteBarrier(), tabs[2 - first].store.endWriteBarrier()])
    await jest.advanceTimersByTimeAsync(2000)
    const expected = ['Morning note', 'one', 'two']
    expect(texts(saved())).toEqual(expected)
    expect(texts(await reread())).toEqual(expected)
    expect(a.shown()).toEqual(expected)
    expect(b.shown()).toEqual(expected)
  })

  test('a failed redraw cannot undo the merged file or block another tab', async () => {
    const a = await tab('one')
    await tab('')
    const b = await tab('')
    a.store.beginWriteBarrier()
    a.send()
    await jest.advanceTimersByTimeAsync(100)
    const extra = { ...morning, id: 'extra', text: 'from disk' }
    vault.write(file, JSON.stringify({ days: { [day]: { comments: [morning, extra] } } }))
    const broken = views[1] as unknown as { commentsController: { renderDay(): void } }
    const redraw = jest.spyOn(broken.commentsController, 'renderDay').mockImplementationOnce(() => {
      throw new Error('redraw failed')
    })
    const save = jest.spyOn(plugin.dayStateService, 'saveDay')
    await a.store.endWriteBarrier()
    expect(redraw).toHaveBeenCalled()
    const expected = ['Morning note', 'from disk', 'one']
    expect(texts(saved())).toEqual(expected)
    expect(b.shown()).toEqual(expected)
    expect(save).not.toHaveBeenCalled()
  })

  test('a single tab defers a post until the write barrier ends', async () => {
    const a = await tab('one')
    a.store.beginWriteBarrier()
    a.send()
    await jest.advanceTimersByTimeAsync(100)
    expect(texts(saved())).toEqual(['Morning note'])
    await a.store.endWriteBarrier()
    expect(texts(await reread())).toEqual(['Morning note', 'one'])
  })
})
