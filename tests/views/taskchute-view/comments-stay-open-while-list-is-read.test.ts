/**
 * The comments of a running task stay open, with the text being written, when
 * the list is read again. Starting a task whose note has no ID writes one to
 * the note, and that reads the list again (#554).
 *
 * Real: the view, the comments controller, the path, day state and timer services.
 * Fake: the vault.
 */
import { TFolder } from 'obsidian'
import type { CommentsController } from '@/features/comments/CommentsController'
import type { TaskChuteView } from '@/features/core/views/TaskChuteView'
import { PathService } from '@/services/PathService'
import type { DayState, TaskInstance } from '@/types'
import { closeView, createPlugin, NoteVault, openView, row, TASKS } from './noteEventsHarness'

const TODAY = '2026-12-16'
const WORK = `${TASKS}/Work.md`

type Mounted = {
  mountComments(root: HTMLElement, area: HTMLElement): void
  commentsController: CommentsController
}

describe('The open comments of a running task', () => {
  let vault: NoteVault
  let view: TaskChuteView
  let paths: PathService
  let panels: string[]
  /** Runs each time the row is drawn as not running. */
  let whenIdle: (() => void) | undefined

  const pass = (ms: number) => jest.advanceTimersByTimeAsync(ms)
  const input = () => view.containerEl.querySelector<HTMLTextAreaElement>('.taskchute-task-comments-popover textarea')
  /** Every way the row was drawn, oldest first. */
  const drawn = () => panels.filter((state, i) => state !== panels[i - 1])

  async function open(frontmatter: Record<string, unknown>) {
    vault = new NoteVault()
    vault.note(WORK, { tags: ['task'], target_date: TODAY, ...frontmatter })
    const files = vault.app.vault
    const { getAbstractFileByPath } = files
    // Obsidian hands out the same folder object every time, and a class of its own.
    const folders = new Map<string, TFolder>()
    files.getAbstractFileByPath = (path: string) => {
      const found = getAbstractFileByPath(path)
      if (!found || !('children' in found)) return found
      const same = folders.get(path) ?? (Object.create(TFolder.prototype) as TFolder)
      folders.set(path, same)
      return Object.assign(same, found)
    }
    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
    const { adapter } = files
    for (const at of [files, adapter]) {
      const read = at.read as (from: unknown) => Promise<string>
      Object.assign(at, { read: (from: unknown) => wait(3).then(() => read(from)) })
    }
    const { modify } = files
    files.modify = (file, text) => wait(5).then(() => modify(file, text))
    const plugin = createPlugin(vault)
    paths = new PathService(plugin as never)
    plugin.pathManager = paths
    const opening = openView(vault, plugin)
    await pass(3_000)
    view = await opening
    const root = view.containerEl
    root.classList.add('taskchute-view-root')
    document.body.appendChild(root)
    // Wide enough for the comments popover.
    root.getBoundingClientRect = () => ({ width: 1000 }) as DOMRect
    const mounted = view as unknown as Mounted
    mounted.mountComments(root, root.createDiv())
    const controller = mounted.commentsController
    panels = []
    const render = controller.renderPanel.bind(controller)
    controller.renderPanel = (inst: TaskInstance) => {
      const panel = render(inst)
      panels.push(panel ? 'open' : 'closed')
      if (inst.state === 'idle') whenIdle?.()
      return panel
    }
    await view.startInstance(row(view, WORK))
    controller.togglePanel(row(view, WORK))
    await pass(50)
    input()!.value = 'half written'
    input()!.dispatchEvent(new Event('input'))
    input()!.focus()
    panels = []
  }
  const add = () => view.containerEl.querySelector<HTMLButtonElement>('.taskchute-task-comments-popover .taskchute-comment-composer__add')?.click()
  const saved = () => {
    const [, state] = [...vault.files].find(([path]) => path.endsWith('2026-12-state.json'))!
    return (JSON.parse(state.text) as { days: Record<string, DayState> }).days[TODAY].comments ?? []
  }

  beforeEach(() => {
    whenIdle = undefined
    jest.useFakeTimers({ now: new Date(2026, 11, 16, 13, 0, 0) })
  })

  afterEach(async () => {
    await closeView(view)
    paths.dispose()
    document.body.empty()
    jest.useRealTimers()
  })

  test('stay open when its note gets its ID', async () => {
    await open({})
    await pass(3_000)
    expect(vault.frontmatter(WORK).taskId).toEqual(expect.any(String))
    expect(drawn()).toEqual(['open'])
    expect(input()?.value).toBe('half written')
    expect(document.activeElement).toBe(input())
  })

  test('stay open when its note is changed elsewhere', async () => {
    await open({ taskId: 'tc-work' })
    vault.note(WORK, { tags: ['task'], target_date: TODAY, taskId: 'tc-work', estimate: 30 })
    await pass(3_000)
    expect(drawn()).toEqual(['open'])
    expect(input()?.value).toBe('half written')
    expect(document.activeElement).toBe(input())
  })

  test.each([0, 1, 4])('take a text added while the list is read once, %i ms after the row is drawn', async (after) => {
    await open({})
    const run = row(view, WORK).instanceId
    let added = 0
    whenIdle = () => {
      whenIdle = undefined
      setTimeout(() => {
        added += 1
        add()
      }, after)
    }
    await pass(5_000)
    expect(added).toBe(1)
    expect(saved().map(({ text, instanceId }) => ({ text, instanceId }))).toEqual([{ text: 'half written', instanceId: run }])
    expect(Array.from(view.containerEl.querySelectorAll('.taskchute-task-comments-popover .taskchute-comment-text'), (el) => el.textContent)).toEqual(['half written'])
    expect(input()?.value).toBe('')
  })

  test('close once the list says that it does not run', async () => {
    await open({ taskId: 'tc-work' })
    const timers = [...vault.files.keys()].find((path) => path.endsWith('running-task.json'))!
    vault.write(timers, '[]')
    vault.note(WORK, { tags: ['task'], target_date: TODAY, taskId: 'tc-work', estimate: 30 })
    await pass(3_000)
    expect(row(view, WORK).state).toBe('idle')
    expect(input()).toBeNull()
  })
})
