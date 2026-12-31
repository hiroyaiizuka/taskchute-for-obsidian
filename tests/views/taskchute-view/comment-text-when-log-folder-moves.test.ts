/**
 * A comment whose log folder changes before it is written (the storage location
 * is changed in the settings) goes into neither folder on its own: its text is
 * back in the input it was written in, or offered to copy when that is gone.
 *
 * Real: the view, the comments controller, the path, day state and store services.
 * Fake: the vault, whose files take time.
 */
import { Notice, TFolder, type TFile } from 'obsidian'
import type { CommentsController } from '@/features/comments/CommentsController'
import type { TaskChuteView } from '@/features/core/views/TaskChuteView'
import { DayStateStoreService } from '@/services/DayStateStoreService'
import { PathService } from '@/services/PathService'
import type { DayState, TaskChutePluginLike, TaskInstance } from '@/types'
import { closeView, createPlugin, NoteVault, openView } from './noteEventsHarness'

const TODAY = '2026-12-16'
const WRITE_MS = 20
const SETTLE_MS = 2_000
const HERE = 'TaskChute/Log'
const THERE = 'Other/TaskChute/Log'

type Mounted = { mountComments(root: HTMLElement, area: HTMLElement): void; commentsController: CommentsController }

describe('A comment whose log folder changes before it is written', () => {
  let vault: NoteVault
  let view: TaskChuteView
  let plugin: TaskChutePluginLike
  let paths: PathService
  let root: HTMLElement

  const pass = (ms: number) => jest.advanceTimersByTimeAsync(ms)
  const day = (folder: string) => {
    const text = vault.files.get(`${folder}/2026-12-state.json`)?.text
    return text ? (JSON.parse(text) as { days: Record<string, DayState> }).days[TODAY] : undefined
  }
  const comments = (folder: string) => (day(folder)?.comments ?? []).map(({ text }) => text)
  const hidden = (folder: string) => (day(folder)?.hiddenRoutines ?? []).map((entry) => (typeof entry === 'string' ? entry : entry.path))
  const store = () => view.dayStateManager
  const hide = (path: string) => store().setHidden([...store().getHidden(TODAY), { path, instanceId: null }], TODAY)
  /** A save whose file is being written, so the next one waits behind it. */
  const startSave = async () => {
    hide('b.md')
    await pass(1)
  }
  const move = () => {
    plugin.settings.locationMode = 'specifiedFolder'
    plugin.settings.specifiedFolder = 'Other'
  }
  const input = () => root.querySelector<HTMLTextAreaElement>('.taskchute-day-comments-window__input textarea')!
  const add = (text: string) => {
    input().value = text
    input().dispatchEvent(new Event('input'))
    root.querySelector<HTMLButtonElement>('.taskchute-day-comments-window__input .taskchute-comment-composer__add')!.click()
  }
  const offered = () =>
    Array.from(document.querySelectorAll<HTMLTextAreaElement>('.taskchute-comment-entry-modal textarea')).map(({ value }) => value)
  const told = () => (Notice as unknown as jest.Mock).mock.calls.filter(([text]) => /log folder has changed/.test(String(text))).length

  beforeEach(async () => {
    jest.useFakeTimers({ now: new Date(2026, 11, 16, 13, 0, 0) })
    ;(Notice as unknown as jest.Mock).mockClear()
    vault = new NoteVault()
    for (const [folder, id] of [[HERE, 'here'], [THERE, 'there']]) {
      const stored = { comments: [{ id, at: 1, text: id, updatedAt: 1 }] }
      vault.write(`${folder}/2026-12-state.json`, JSON.stringify({ days: { [TODAY]: stored }, metadata: { version: '1.0', lastUpdated: '' } }))
    }
    const files = vault.app.vault
    const { modify, getAbstractFileByPath } = files
    // The path service tells folders from notes by their class.
    files.getAbstractFileByPath = (path: string) => {
      const found = getAbstractFileByPath(path)
      return found && 'children' in found ? Object.assign(Object.create(TFolder.prototype) as TFolder, found) : found
    }
    files.modify = async (file: TFile, text: string) => {
      await new Promise((resolve) => setTimeout(resolve, WRITE_MS))
      await modify(file, text)
    }
    plugin = createPlugin(vault)
    plugin.settings.dayCommentsEnabled = true
    paths = new PathService(plugin as never)
    plugin.pathManager = paths
    const opening = openView(vault, plugin)
    await pass(SETTLE_MS)
    view = await opening
    root = view.containerEl
    document.body.appendChild(root)
    const mounted = view as unknown as Mounted
    mounted.mountComments(root, root.createDiv())
    root.querySelector<HTMLButtonElement>('.taskchute-day-comments-button')!.click()
    await pass(50)
  })

  afterEach(async () => {
    await closeView(view)
    paths.dispose()
    document.body.empty()
    jest.useRealTimers()
  })

  test('waiting behind another save: the text is back in the input, and Add again saves it once in the folder now used', async () => {
    await startSave()
    add('mine')
    await pass(1)
    expect(input().value).toBe('')
    move()
    await pass(SETTLE_MS)

    expect(input().value).toBe('mine')
    expect([comments(HERE), comments(THERE)]).toEqual([['here'], ['there']])
    expect(told()).toBe(1)

    add(input().value)
    await pass(SETTLE_MS)
    expect([comments(HERE), comments(THERE)]).toEqual([['here'], ['there', 'mine']])
    expect(input().value).toBe('')
  })

  test('held while the list is read: the text is back in the input, before what was typed since', async () => {
    store().beginWriteBarrier()
    add('mine')
    await pass(1)
    input().value = 'typed since'
    input().dispatchEvent(new Event('input'))
    move()
    void store().endWriteBarrier()
    await pass(SETTLE_MS)

    expect(input().value).toBe('mine\ntyped since')
    expect([comments(HERE), comments(THERE)]).toEqual([['here'], ['there']])
  })

  test('held while the list is read, and another one added to the folder now used: only that one is saved there', async () => {
    store().beginWriteBarrier()
    add('mine')
    await pass(1)
    move()
    store().clear()
    await store().ensure(TODAY)
    add('second')
    await pass(1)
    void store().endWriteBarrier()
    await pass(SETTLE_MS)

    expect([comments(HERE), comments(THERE)]).toEqual([['here'], ['there', 'second']])
    expect(input().value).toBe('mine')
  })

  test('of a run the list no longer has: the text is offered to copy, and is in no other input', async () => {
    await startSave()
    await store().addCommentTo(TODAY, { text: 'mine', instanceId: 'gone' })
    move()
    await pass(SETTLE_MS)

    expect(offered()).toEqual(['mine'])
    expect(input().value).toBe('')
    expect([comments(HERE), comments(THERE)]).toEqual([['here'], ['there']])
  })

  test('a rewrite in the completion dialog: the new text is offered to copy', async () => {
    const controller = (view as unknown as Mounted).commentsController
    await startSave()
    controller.updateRunningComment(store().getComments({ dateKey: TODAY })[0], 'rewritten', () => undefined)
    await pass(1)
    move()
    await pass(SETTLE_MS)

    expect(offered()).toEqual(['rewritten'])
    expect([comments(HERE), comments(THERE)]).toEqual([['here'], ['there']])
  })

  test('a rewrite in the list: the new text stays in its editor', async () => {
    root.querySelector<HTMLButtonElement>('.taskchute-comment-edit')!.click()
    await pass(50)
    const editor = () => root.querySelector<HTMLTextAreaElement>('.taskchute-comment-editor__input')
    editor()!.value = 'rewritten'
    editor()!.dispatchEvent(new Event('input'))
    await startSave()
    root.querySelector<HTMLButtonElement>('.taskchute-comment-editor__buttons .mod-cta')!.click()
    await pass(1)
    move()
    await pass(SETTLE_MS)

    expect(editor()?.value).toBe('rewritten')
    expect([comments(HERE), comments(THERE)]).toEqual([['here'], ['there']])
  })

  test.each<[string, (path: string) => unknown]>([
    ['a task hidden', hide],
    ['a day saved as a whole', (path) => {
      store().getStateFor(TODAY).hiddenRoutines.push({ path, instanceId: null })
      return store().persist(TODAY).catch(() => undefined)
    }],
  ])('%s after the folder changed: it is told, and the list is read from the folder now used, where the next change is saved', async (_what, change) => {
    move()
    void change('b.md')
    await pass(SETTLE_MS)
    expect(told()).toBe(1)
    expect(store().getComments({ dateKey: TODAY }).map(({ text }) => text)).toEqual(['there'])

    void change('z.md')
    await pass(SETTLE_MS)
    expect([hidden(HERE), hidden(THERE)]).toEqual([[], ['z.md']])
    expect([comments(HERE), comments(THERE)]).toEqual([['here'], ['there']])
    expect(told()).toBe(1)
  })

  test('another window: a post shows in it once it has read the folder now used, and not in the day of the other folder', async () => {
    const other = new DayStateStoreService({
      dayStateService: plugin.dayStateService,
      getCurrentDateString: () => TODAY,
      getLogDataPath: () => paths.getLogDataPath(),
      parseDateString: () => new Date(2026, 11, 16),
    })
    const stop = other.watchComments(() => undefined)
    const shown = () => other.getComments({ dateKey: TODAY }).map(({ text }) => text).sort()
    await other.ensure(TODAY)
    move()
    store().clear()
    await store().ensure(TODAY)
    add('first')
    await pass(SETTLE_MS)
    expect(shown()).toEqual(['here'])

    other.clear()
    await other.ensure(TODAY)
    add('second')
    await pass(SETTLE_MS)
    expect(shown()).toEqual(['first', 'second', 'there'])
    expect(comments(THERE)).toEqual(['there', 'first', 'second'])
    stop()
  })

  test.each([
    ['the folder changed and the list still shows the other one', false],
    ['the folder changed and the list was read again', true],
  ])('a rewrite saved in the completion dialog after %s: the new text stays in its editor', async (_when, readAgain) => {
    await store().addCommentTo(TODAY, { text: 'while running', instanceId: 'run' })
    await pass(SETTLE_MS)
    const dialog = root.createDiv()
    const done = { instanceId: 'run', state: 'done', startTime: new Date(), task: { name: 'Work', path: 'Work.md', frontmatter: {} } } as unknown as TaskInstance
    view.taskCompletionController['renderRunningComments'](dialog, done, () => () => undefined)
    dialog.querySelector<HTMLButtonElement>('.taskchute-comment-edit')!.click()
    const editor = () => dialog.querySelector<HTMLTextAreaElement>('.taskchute-comment-editor__input')
    editor()!.value = 'rewritten'
    editor()!.dispatchEvent(new Event('input'))
    move()
    if (readAgain) void view.reloadTasksAndRestore({ runBoundaryCheck: true, clearDayStateCache: 'all' })
    if (readAgain) await pass(SETTLE_MS)
    dialog.querySelector<HTMLButtonElement>('.taskchute-comment-editor__buttons .mod-cta')!.click()
    await pass(SETTLE_MS)

    expect(editor()?.value).toBe('rewritten')
    expect([comments(HERE), comments(THERE)]).toEqual([['here', 'while running'], ['there']])
  })
})
