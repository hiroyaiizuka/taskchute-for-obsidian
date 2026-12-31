/**
 * Changes to the day made while the log folder is being chosen (Log and Logs
 * both hold files): each is saved in the folder its day was read from and stays
 * there, or the person is told it was not saved. No day goes into the other folder.
 *
 * Real: the view, the path, day state and store services. Fake: the vault, whose files take time.
 */
import { Notice, TFolder, type TFile } from 'obsidian'
import type { CommentsController } from '@/features/comments/CommentsController'
import type { TaskChuteView } from '@/features/core/views/TaskChuteView'
import { TaskRunComments } from '@/features/project/board/TaskRunComments'
import { PathService } from '@/services/PathService'
import type { DayState, TaskChutePluginLike, TaskInstance } from '@/types'
import { closeView, createPlugin, NoteVault, openView, row, TASKS } from './noteEventsHarness'

const TODAY = '2026-12-16'
const READ_MS = 5
const WRITE_MS = 20
const SETTLE_MS = 2_000
const month = (folder: string) => `TaskChute/${folder}/2026-12-state.json`

describe('Changes made while the log folder is being chosen', () => {
  let vault: NoteVault
  let view: TaskChuteView
  let plugin: TaskChutePluginLike
  let paths: PathService
  let settings: { ms: number; fails: boolean }
  const written: string[] = []

  const pass = (ms: number) => jest.advanceTimersByTimeAsync(ms)
  const day = (folder: string) => {
    const text = vault.files.get(month(folder))?.text
    return text ? (JSON.parse(text) as { days: Record<string, DayState> }).days[TODAY] : undefined
  }
  const hidden = (folder: string) => (day(folder)?.hiddenRoutines ?? []).map((entry) => (typeof entry === 'string' ? entry : entry.path))
  const comments = (folder: string) => (day(folder)?.comments ?? []).map(({ text }) => text)
  const copies = (folder: string) => (day(folder)?.duplicatedInstances ?? []).length
  const hide = (path: string) =>
    view.dayStateManager.setHidden([...view.dayStateManager.getHidden(TODAY), { path, instanceId: null }], TODAY)
  const duplicate = () =>
    (view as unknown as { duplicateInstance(inst: TaskInstance): Promise<unknown> }).duplicateInstance(row(view, `${TASKS}/Plan.md`))
  const choose = (name: string) => document.querySelector<HTMLButtonElement>(`button[data-folder-choice="${name}"]`)!.click()
  const told = () => (Notice as unknown as jest.Mock).mock.calls.filter(([text]) => /log folder has changed/.test(String(text))).length

  beforeEach(() => {
    jest.useFakeTimers({ now: new Date(2026, 11, 16, 13, 0, 0) })
    ;(Notice as unknown as jest.Mock).mockClear().mockImplementation(() => ({ hide: () => undefined }))
    written.length = 0
    settings = { ms: 3, fails: false }
    vault = new NoteVault()
    vault.write('TaskChute/Log/old.md', '')
    vault.write('TaskChute/Logs/old.md', '')
    const mine = { comments: [{ id: 'old', at: 1, text: 'old', updatedAt: 1 }] }
    vault.write(month('Log'), JSON.stringify({ days: { [TODAY]: mine }, metadata: { version: '1.0', lastUpdated: '' } }))
    vault.note(`${TASKS}/Plan.md`, { tags: ['task'], taskId: 'tc-plan', target_date: TODAY })
    const files = vault.app.vault
    const { read, modify, create, getAbstractFileByPath } = files
    // The path service tells folders from notes by their class.
    files.getAbstractFileByPath = (path: string) => {
      const found = getAbstractFileByPath(path)
      return found && 'children' in found ? Object.assign(Object.create(TFolder.prototype) as TFolder, found) : found
    }
    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
    files.read = async (file: TFile) => {
      const text = await read(file)
      await wait(READ_MS)
      return text
    }
    files.modify = async (file: TFile, text: string) => {
      await wait(WRITE_MS)
      if (file.path === month('Logs')) written.push(text)
      await modify(file, text)
    }
    files.create = async (path: string, text: string) => {
      await wait(WRITE_MS)
      if (path === month('Logs')) written.push(text)
      return create(path, text)
    }
  })

  afterEach(async () => {
    await closeView(view)
    paths.dispose()
    document.body.empty()
    jest.useRealTimers()
  })

  async function open(): Promise<void> {
    plugin = createPlugin(vault)
    plugin.settings.folderNames = { task: 'Task', project: 'Project' }
    plugin.saveSettings = async () => {
      const { ms, fails } = settings
      await new Promise((resolve) => setTimeout(resolve, ms))
      if (fails) throw new Error('settings not saved')
    }
    paths = new PathService(plugin as never)
    plugin.pathManager = paths
    paths.onFolderChosen(() => void plugin.dayStateService.clearCache?.())
    const opening = openView(vault, plugin)
    await pass(SETTLE_MS)
    view = await opening
  }

  /** The list shows the day of Log, and Log is no longer chosen: its choice could not be saved. */
  async function openAfterChoiceOfLogFailed(): Promise<void> {
    await open()
    settings = { ms: 300, fails: true }
    void paths.chooseFolderName('log', 'Log').catch(() => undefined)
    void view.reloadTasksAndRestore({ runBoundaryCheck: true, clearDayStateCache: 'all' })
    await pass(SETTLE_MS)
    settings = { ms: 50, fails: false }
    expect(view.dayStateManager.getComments({ dateKey: TODAY }).map(({ text }) => text)).toEqual(['old'])
    expect(plugin.dayStateService.isFolderHeld?.()).toBe(true)
  }

  const changes: Array<[string, () => unknown]> = [
    ['a task hidden', () => hide('b.md')],
    ['a task duplicated', duplicate],
    ['a comment rewritten', () => view.dayStateManager.updateComment('old', 'old2', TODAY)],
  ]

  test.each(changes)('%s while the choice of the other folder is saved is told as not saved, and the day stays out of that folder', async (_what, change) => {
    await openAfterChoiceOfLogFailed()

    void paths.chooseFolderName('log', 'Logs')
    void change()
    await pass(SETTLE_MS)

    expect(written.filter((text) => text.includes('"old'))).toEqual([])
    expect(comments('Log')).toEqual(['old'])
    expect(told()).toBe(1)
  })

  test('the choice of the other folder cannot be saved either: nothing is written there, and it is told', async () => {
    await openAfterChoiceOfLogFailed()
    settings = { ms: 50, fails: true }

    void paths.chooseFolderName('log', 'Logs').catch(() => undefined)
    hide('b.md')
    await pass(SETTLE_MS)

    expect(written).toEqual([])
    expect(told()).toBe(1)
  })

  test('the choice of the other folder never ends: the change is told as not saved instead of waiting', async () => {
    await openAfterChoiceOfLogFailed()
    settings = { ms: 1e9, fails: false }

    void paths.chooseFolderName('log', 'Logs')
    hide('b.md')
    await pass(SETTLE_MS)

    expect(written).toEqual([])
    expect(told()).toBe(1)
  })

  test('a task hidden and the folder of its day chosen when asked: it stays hidden after the next save', async () => {
    await openAfterChoiceOfLogFailed()

    hide('b.md')
    await pass(5)
    choose('Log')
    await pass(SETTLE_MS)
    hide('z.md')
    await pass(SETTLE_MS)

    expect(hidden('Log')).toEqual(['b.md', 'z.md'])
    expect(comments('Log')).toEqual(['old'])
    expect(told()).toBe(0)
  })

  test.each(['Log', 'Logs'])('with no folder chosen since the start, what asked for %s is there after the next save', async (folder) => {
    await open()

    void duplicate()
    await pass(5)
    choose(folder)
    await pass(SETTLE_MS)
    hide('z.md')
    await pass(SETTLE_MS)

    expect(copies(folder)).toBe(1)
    expect(hidden(folder)).toEqual(['z.md'])
    expect(comments('Log')).toEqual(['old'])
    expect(comments('Logs')).toEqual([])
  })

  describe('a comment rewritten in the list, begun while no folder is chosen', () => {
    const editor = () => view.containerEl.querySelector<HTMLTextAreaElement>('.taskchute-comment-editor__input')
    const save = async () => {
      view.containerEl.querySelector<HTMLButtonElement>('.taskchute-comment-editor__buttons .mod-cta')!.click()
      await pass(5)
    }
    const rewrite = async () => {
      await openAfterChoiceOfLogFailed()
      plugin.settings.dayCommentsEnabled = true
      const root = view.containerEl
      document.body.appendChild(root)
      const mounted = view as unknown as { mountComments(root: HTMLElement, area: HTMLElement): void; commentsController: CommentsController }
      mounted.mountComments(root, root.createDiv())
      root.querySelector<HTMLButtonElement>('.taskchute-day-comments-button')!.click()
      await pass(50)
      root.querySelector<HTMLButtonElement>('.taskchute-comment-edit')!.click()
      await pass(50)
      editor()!.value = 'rewritten'
      editor()!.dispatchEvent(new Event('input'))
      await save()
    }

    test('Save asks for the folder, and Save again saves it in the folder it was read from', async () => {
      await rewrite()
      choose('Log')
      await pass(SETTLE_MS)
      expect(editor()?.value).toBe('rewritten')
      expect(comments('Log')).toEqual(['old'])

      await save()
      await pass(SETTLE_MS)
      expect(comments('Log')).toEqual(['rewritten'])
      expect(editor()).toBeNull()
    })

    test('the other folder is chosen: the new text is offered to copy, and is in neither folder', async () => {
      await rewrite()
      choose('Logs')
      await pass(SETTLE_MS)
      expect(document.querySelector<HTMLTextAreaElement>('.taskchute-comment-entry-modal textarea')?.value).toBe('rewritten')
      expect([comments('Log'), comments('Logs')]).toEqual([['old'], []])
    })
  })

  test('a rewrite saved in the completion dialog while no folder is chosen: the new text stays in its editor, and Save again saves it', async () => {
    await openAfterChoiceOfLogFailed()
    view.containerEl.classList.add('taskchute-view-root')
    ;(view as unknown as { mountComments(root: HTMLElement, area: HTMLElement): void }).mountComments(view.containerEl, view.containerEl.createDiv())
    const dialog = document.body.createDiv()
    const done = { state: 'done', instanceId: 'run', startTime: new Date(), task: { name: 'Work', path: 'Work.md', frontmatter: {} } } as unknown as TaskInstance
    jest.spyOn(view['commentsController']!, 'commentsFor').mockImplementation(() => view.dayStateManager.getComments({ dateKey: TODAY }))
    view.taskCompletionController['renderRunningComments'](dialog, done, () => () => undefined)
    dialog.querySelector<HTMLButtonElement>('.taskchute-comment-edit')!.click()
    const editor = () => dialog.querySelector<HTMLTextAreaElement>('.taskchute-comment-editor__input')
    const save = () => dialog.querySelector<HTMLButtonElement>('.taskchute-comment-editor__buttons .mod-cta')!.click()
    editor()!.value = 'rewritten'
    editor()!.dispatchEvent(new Event('input'))
    save()
    await pass(5)
    expect(editor()?.value).toBe('rewritten')
    choose('Log')
    await pass(SETTLE_MS)
    expect(editor()?.value).toBe('rewritten')
    expect(comments('Log')).toEqual(['old'])

    save()
    await pass(SETTLE_MS)
    expect(comments('Log')).toEqual(['rewritten'])
    expect(editor()).toBeNull()
  })

  test.each(['Log', 'Logs'])('a comment added from the project screen with no folder chosen is saved once in %s, the one then chosen', async (folder) => {
    await open()
    Object.assign(plugin, { taskChuteViews: { getViews: () => [view] } })
    const posted = new TaskRunComments(plugin, { date: TODAY, instanceId: 'run' }, () => undefined).add('mine')
    await pass(5)
    choose(folder)
    await pass(SETTLE_MS)
    await posted

    expect(comments(folder).filter((text) => text === 'mine')).toEqual(['mine'])
    expect(comments(folder === 'Log' ? 'Logs' : 'Log')).not.toContain('mine')
    expect(comments('Log')).toContain('old')
  })

  test('a comment added from the project screen and no folder chosen when asked fails, for its input to keep the text', async () => {
    await open()
    Object.assign(plugin, { taskChuteViews: { getViews: () => [view] } })
    const posted = new TaskRunComments(plugin, { date: TODAY }, () => undefined).add('mine')
    const failed = expect(posted).rejects.toThrow()
    await pass(5)
    document.querySelector<HTMLElement>('.modal-close-button')?.click()
    await pass(SETTLE_MS)
    await failed
    expect([comments('Log'), comments('Logs')]).toEqual([['old'], []])
  })

  test('a write to the folder first chosen ends after the other one is chosen: neither month goes into the other', async () => {
    const theirs = { comments: [{ id: 'theirs', at: 1, text: 'theirs', updatedAt: 1 }] }
    const earlier = { comments: [{ id: 'earlier', at: 1, text: 'their earlier day', updatedAt: 1 }] }
    vault.write(month('Logs'), JSON.stringify({ days: { '2026-12-15': earlier, [TODAY]: theirs }, metadata: { version: '1.0', lastUpdated: '' } }))
    await open()
    const { modify } = vault.app.vault
    vault.app.vault.modify = async (file: TFile, text: string) => {
      if (file.path === month('Log')) await new Promise((resolve) => setTimeout(resolve, 3_000))
      await modify(file, text)
    }
    settings = { ms: 300, fails: true }
    void paths.chooseFolderName('log', 'Log').catch(() => undefined)
    void view.reloadTasksAndRestore({ runBoundaryCheck: true, clearDayStateCache: 'all' })
    await pass(100)
    hide('b.md')
    await pass(1_200)
    settings = { ms: 50, fails: false }
    void paths.chooseFolderName('log', 'Logs')
    await pass(3_000)
    hide('z.md')
    await pass(8_000)

    expect({ hidden: hidden('Log'), comments: comments('Log') }).toEqual({ hidden: ['b.md'], comments: ['old'] })
    expect({ hidden: hidden('Logs'), comments: comments('Logs') }).toEqual({ hidden: ['z.md'], comments: ['theirs'] })
    expect(vault.files.get(month('Logs'))?.text).toContain('their earlier day')
    expect(vault.files.get(month('Log'))?.text).not.toContain('their earlier day')
  })

  test('a save that does not end does not keep the list of the chosen folder from being read', async () => {
    await open()
    const { create } = vault.app.vault
    vault.app.vault.create = (path: string, text: string) => (path === month('Logs') ? new Promise<TFile>(() => undefined) : create(path, text))

    hide('b.md')
    await pass(5)
    choose('Logs')
    await pass(5_000)
    let read = false
    void view.reloadTasksAndRestore({ runBoundaryCheck: true }).then(() => { read = true })
    await pass(SETTLE_MS)

    expect(read).toBe(true)
  })
})
