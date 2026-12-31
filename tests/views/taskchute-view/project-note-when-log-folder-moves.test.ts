/**
 * A change to a running task's comment that is not saved because the log folder
 * changed is not in the note of the task's project either (review of #554).
 *
 * Real: the view, the comments controller, the path, day state, store and
 * project note services. Fake: the vault, whose files take time.
 */
import { TFolder, type TFile } from 'obsidian'
import type { CommentsController } from '@/features/comments/CommentsController'
import type { TaskChuteView } from '@/features/core/views/TaskChuteView'
import { PathService } from '@/services/PathService'
import type { DayComment, DayState, TaskChutePluginLike } from '@/types'
import { closeView, createPlugin, NoteVault, openView, row, TASKS } from './noteEventsHarness'

jest.mock('@/ui/modals/ConfirmModal', () => ({ showConfirmModal: async () => true }))

const TODAY = '2026-12-16'
const WRITE_MS = 20
const SETTLE_MS = 2_000
const HERE = 'TaskChute/Log'
const THERE = 'Other/TaskChute/Log'
const WORK = `${TASKS}/Work.md`
const PROJECT = 'TaskChute/Project/Launch.md'
const AT = new Date(2026, 11, 16, 7).getTime()
const NOTE = `# Launch\n\n## ログ\n- [[${TODAY}]]\n    - Work\n        - 07:00 original\n`

type Mounted = { mountComments(root: HTMLElement, area: HTMLElement): void; commentsController: CommentsController }

describe("A running task's comment that is refused because the log folder changed", () => {
  let vault: NoteVault
  let view: TaskChuteView
  let plugin: TaskChutePluginLike
  let paths: PathService
  let root: HTMLElement
  let run: string

  const pass = (ms: number) => jest.advanceTimersByTimeAsync(ms)
  const store = () => view.dayStateManager
  const comments = (folder: string) => {
    const file = JSON.parse(vault.files.get(`${folder}/2026-12-state.json`)!.text) as { days: Record<string, DayState> }
    return (file.days[TODAY]?.comments ?? []).filter((comment) => !comment.deletedAt).map(({ text }) => text)
  }
  const note = () => vault.files.get(PROJECT)!.text
  const written = () => store().getComments({ dateKey: TODAY, instanceId: run })[0]
  const controller = () => (view as unknown as Mounted).commentsController
  const panel = () => root.querySelector<HTMLElement>('.taskchute-task-comments-popover')
  const input = () => panel()?.querySelector<HTMLTextAreaElement>('.taskchute-day-comments-window__input textarea')
  const kept = () => [
    input()?.value ?? '',
    ...Array.from(document.querySelectorAll<HTMLTextAreaElement>('.taskchute-comment-entry-modal textarea')).map(({ value }) => value),
  ].filter(Boolean)
  const add = (text: string) => {
    input()!.value = text
    input()!.dispatchEvent(new Event('input'))
    panel()!.querySelector<HTMLButtonElement>('.taskchute-day-comments-window__input .taskchute-comment-composer__add')!.click()
  }
  const remove = (comment: DayComment) => void controller().deleteRunningComment(comment, () => undefined)
  /** A save whose file is being written, so the next one waits behind it. */
  const startSave = async () => {
    store().setHidden([{ path: 'b.md', instanceId: null }], TODAY)
    await pass(1)
  }
  const move = () => {
    plugin.settings.locationMode = 'specifiedFolder'
    plugin.settings.specifiedFolder = 'Other'
  }

  beforeEach(async () => {
    jest.useFakeTimers({ now: new Date(2026, 11, 16, 13, 0, 0) })
    vault = new NoteVault()
    vault.note(WORK, { tags: ['task'], taskId: 'tc-work', target_date: TODAY, project_path: PROJECT })
    vault.write(PROJECT, NOTE)
    for (const folder of [HERE, THERE]) {
      vault.write(`${folder}/2026-12-state.json`, JSON.stringify({ days: { [TODAY]: {} }, metadata: { version: '1.0', lastUpdated: '' } }))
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
    files.process = async (file, edit) => {
      const next = edit(await files.read(file))
      vault.write(file.path, next)
      return next
    }
    plugin = createPlugin(vault)
    paths = new PathService(plugin as never)
    plugin.pathManager = paths
    const opening = openView(vault, plugin)
    await pass(SETTLE_MS)
    view = await opening
    root = view.containerEl
    document.body.appendChild(root)
    // Wide enough for the comments popover.
    root.getBoundingClientRect = () => ({ width: 1000 }) as DOMRect
    ;(view as unknown as Mounted).mountComments(root, root.createDiv())
    const inst = row(view, WORK)
    await view.startInstance(inst)
    inst.startTime = new Date(AT)
    run = inst.instanceId
    await store().addCommentTo(TODAY, { text: 'original', instanceId: run, at: AT })
    await pass(SETTLE_MS)
    controller().togglePanel(row(view, WORK))
    await pass(50)
    expect([comments(HERE), note()]).toEqual([['original'], NOTE])
  })

  afterEach(async () => {
    await closeView(view)
    paths.dispose()
    document.body.empty()
    jest.useRealTimers()
  })

  describe('added', () => {
    afterEach(() => {
      expect([comments(HERE), comments(THERE), note()]).toEqual([['original'], [], NOTE])
      expect(kept()).toEqual(['mine'])
    })

    test('after the folder changed', async () => {
      move()
      add('mine')
      await pass(SETTLE_MS)
    })

    test('while it waits behind another save', async () => {
      await startSave()
      add('mine')
      await pass(1)
      move()
      await pass(SETTLE_MS)
    })

    test('while the list is read', async () => {
      store().beginWriteBarrier()
      add('mine')
      await pass(1)
      move()
      void store().endWriteBarrier()
      await pass(SETTLE_MS)
    })

    test('while the list is read, which then reads the folder now used', async () => {
      store().beginWriteBarrier()
      add('mine')
      await pass(1)
      move()
      store().clear()
      await store().ensure(TODAY)
      store().setHidden([{ path: 'z.md', instanceId: null }], TODAY)
      await pass(1)
      void store().endWriteBarrier()
      await pass(SETTLE_MS)
    })
  })

  describe('deleted', () => {
    afterEach(() => expect([comments(HERE), comments(THERE), note()]).toEqual([['original'], [], NOTE]))

    test('after the folder changed', async () => {
      move()
      remove(written())
      await pass(SETTLE_MS)
    })

    test('while it waits behind another save', async () => {
      await startSave()
      remove(written())
      await pass(1)
      move()
      await pass(SETTLE_MS)
    })

    test('while the list is read', async () => {
      store().beginWriteBarrier()
      remove(written())
      await pass(1)
      move()
      void store().endWriteBarrier()
      await pass(SETTLE_MS)
    })
  })

  describe('rewritten', () => {
    afterEach(() => expect([comments(HERE), comments(THERE), note()]).toEqual([['original'], [], NOTE]))

    test.each([['after the folder changed', false], ['while it waits behind another save', true]])('in the completion dialog, %s', async (_when, waits) => {
      if (waits) await startSave()
      else move()
      controller().updateRunningComment(written(), 'rewritten', () => undefined)
      await pass(1)
      move()
      await pass(SETTLE_MS)
    })

    test.each([['after the folder changed', false], ['while it waits behind another save', true]])('in the list, %s', async (_when, waits) => {
      panel()!.querySelector<HTMLButtonElement>('.taskchute-comment-edit')!.click()
      await pass(50)
      const editor = panel()!.querySelector<HTMLTextAreaElement>('.taskchute-comment-editor__input')!
      editor.value = 'rewritten'
      editor.dispatchEvent(new Event('input'))
      if (waits) await startSave()
      else move()
      panel()!.querySelector<HTMLButtonElement>('.taskchute-comment-editor__buttons .mod-cta')!.click()
      await pass(1)
      move()
      await pass(SETTLE_MS)
    })
  })

  test('an earlier save does not confirm a post held for the next reload', async () => {
    await startSave()
    store().beginWriteBarrier()
    add('mine')
    await pass(SETTLE_MS)
    const before = note()
    const { modify } = vault.app.vault
    vault.app.vault.modify = async () => { throw new Error('disk full') }
    await store().endWriteBarrier().catch(() => undefined)
    vault.app.vault.modify = modify
    await pass(SETTLE_MS)
    expect({ before, after: note(), disk: comments(HERE), kept: kept() }).toEqual({
      before: NOTE, after: NOTE, disk: ['original'], kept: ['mine'],
    })
  })

  test('a saved post stays out of the input when a failed hide is discarded on a folder change', async () => {
    const { modify } = vault.app.vault
    vault.app.vault.modify = async () => { throw new Error('locked') }
    store().beginWriteBarrier()
    store().setHidden([{ path: 'b.md', instanceId: null }], TODAY)
    await store().endWriteBarrier().catch(() => undefined)
    vault.app.vault.modify = modify
    add('mine')
    await pass(SETTLE_MS)
    move()
    store().clear()
    await store().ensure(TODAY)
    store().beginWriteBarrier()
    await store().endWriteBarrier()
    await pass(SETTLE_MS)
    if (input()?.value) add(input()!.value)
    await pass(SETTLE_MS)
    expect([comments(HERE), comments(THERE), kept(), note()]).toEqual([
      ['original', 'mine'], [], [], NOTE + '        - 13:00 mine\n',
    ])
  })

  describe('that is not refused is in the project note once', () => {
    const line = '        - 13:00 mine\n'

    test('waiting behind another save', async () => {
      await startSave()
      add('mine')
      await pass(SETTLE_MS)
      expect([comments(HERE), note()]).toEqual([['original', 'mine'], NOTE + line])
    })

    test('while the list is read, also when a save from before the read ends during it', async () => {
      await startSave()
      store().beginWriteBarrier()
      add('mine')
      await pass(SETTLE_MS)
      expect(note()).toBe(NOTE)
      const saving = store().endWriteBarrier()
      await pass(SETTLE_MS)
      await saving
      expect([comments(HERE), note()]).toEqual([['original', 'mine'], NOTE + line])
    })

    test('when the folder changes while it is being written', async () => {
      add('mine')
      await pass(5)
      move()
      await pass(SETTLE_MS)
      expect([comments(HERE), comments(THERE), note()]).toEqual([['original', 'mine'], [], NOTE + line])
    })

    test('a failed write after reading the list puts the text back and leaves the note alone', async () => {
      const quiet = (['error', 'warn'] as const).map((name) => jest.spyOn(console, name).mockImplementation(() => undefined))
      vault.app.vault.modify = async () => { throw new Error('disk full') }
      store().beginWriteBarrier()
      add('mine')
      await pass(1)
      await store().endWriteBarrier().catch(() => undefined)
      await pass(SETTLE_MS)
      expect([note(), comments(HERE), kept()]).toEqual([NOTE, ['original'], ['mine']])
      quiet.forEach((spy) => spy.mockRestore())
    })

    test('at once, also with another change of the day still waiting after a failed save, and once when it is rewritten', async () => {
      const quiet = (['error', 'warn'] as const).map((name) => jest.spyOn(console, name).mockImplementation(() => undefined))
      const { modify } = vault.app.vault
      vault.app.vault.modify = async () => { throw new Error('locked') }
      store().beginWriteBarrier()
      store().setHidden([{ path: 'b.md', instanceId: null }], TODAY)
      await pass(1)
      await store().endWriteBarrier().catch(() => undefined)
      await pass(SETTLE_MS)
      vault.app.vault.modify = modify

      add('mine')
      await pass(SETTLE_MS)
      expect([comments(HERE), note()]).toEqual([['original', 'mine'], NOTE + line])

      const mine = store().getComments({ dateKey: TODAY, instanceId: run }).find(({ text }) => text === 'mine')!
      controller().updateRunningComment(mine, 'rewritten', () => undefined)
      await pass(SETTLE_MS)
      store().beginWriteBarrier()
      void store().endWriteBarrier()
      await pass(SETTLE_MS)
      expect([comments(HERE), note()]).toEqual([['original', 'rewritten'], NOTE + line.replace('mine', 'rewritten')])
      quiet.forEach((spy) => spy.mockRestore())
    })

    test('and not at all when it is deleted while the list is read, before the save that added it has ended', async () => {
      add('mine')
      await pass(1)
      store().beginWriteBarrier()
      const mine = store().getComments({ dateKey: TODAY, instanceId: run }).find(({ text }) => text === 'mine')!
      remove(mine)
      await pass(SETTLE_MS)
      void store().endWriteBarrier()
      await pass(SETTLE_MS)
      expect([comments(HERE), note()]).toEqual([['original'], NOTE])
    })
  })
})
