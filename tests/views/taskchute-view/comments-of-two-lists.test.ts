/**
 * LEV-868: two lists of the same day. Each holds the day as it read it, and a
 * save writes all it holds, so a list must be told of the other's comments.
 */
import type { WorkspaceLeaf } from 'obsidian'
import { TaskChuteView } from '@/features/core/views/TaskChuteView'
import type { DayStateStoreService } from '@/services/DayStateStoreService'
import type { DayComment, MonthlyDayStateFile } from '@/types'
import { createPlugin, NoteVault, row, TASKS } from './noteEventsHarness'

const TODAY = '2026-12-16'
const STATE = 'TaskChute/Log/2026-12-state.json'
const ROUTINE = `${TASKS}/Morning review.md`
const before: DayComment = { id: 'before', at: 1, updatedAt: 1, text: 'before' }

/** Opened as Obsidian opens it: what passes comments between lists is set up in `onOpen`. */
async function open(vault: NoteVault, plugin: ReturnType<typeof createPlugin>): Promise<TaskChuteView> {
  const view = new TaskChuteView({ containerEl: document.createElement('div') } as unknown as WorkspaceLeaf, plugin)
  view.containerEl = document.createElement('div')
  view.containerEl.append(document.createElement('div'), document.createElement('div'))
  view.app = vault.app
  await TaskChuteView.prototype.onOpen.call(view)
  await jest.advanceTimersByTimeAsync(3_000)
  return view
}

const close = (view: TaskChuteView) => TaskChuteView.prototype.onClose.call(view)
const store = (view: TaskChuteView) => (view as unknown as { dayStateManager: DayStateStoreService }).dayStateManager
const texts = (view: TaskChuteView) => store(view).getComments({ dateKey: TODAY }).map(({ text }) => text).sort()

beforeEach(() => {
  jest.useFakeTimers({ now: new Date(2026, 11, 16, 9, 30) })
})

afterEach(() => {
  jest.restoreAllMocks()
  jest.useRealTimers()
})

test.each<[string, (list: DayStateStoreService) => unknown, string[]]>([
  ['written', (list) => list.addComment({ text: 'new' }, TODAY), ['before', 'new']],
  ['rewritten', (list) => list.updateComment('before', 'again', TODAY), ['again']],
  ['deleted', (list) => list.deleteComment('before', TODAY), []],
])('a comment %s in a second list stays so after that list is closed and the first one saves the day', async (_, change, expected) => {
  const vault = new NoteVault()
  vault.note(ROUTINE, {
    tags: ['task'],
    taskId: 'tc-review',
    isRoutine: true,
    routine_type: 'daily',
    routine_interval: 1,
    routine_enabled: true,
    routine_start: '2026-12-01',
  })
  vault.write(STATE, JSON.stringify({ days: { [TODAY]: { comments: [before] } } }))
  const plugin = createPlugin(vault)
  const first = await open(vault, plugin)
  const second = await open(vault, plugin)

  change(store(second))
  await jest.advanceTimersByTimeAsync(3_000)
  expect(texts(first)).toEqual(expected)
  await close(second)

  await (first as unknown as { deleteTask(inst: unknown): Promise<void> }).deleteTask(row(first, ROUTINE))
  await jest.advanceTimersByTimeAsync(3_000)
  const day = (JSON.parse(vault.files.get(STATE)?.text ?? '{}') as MonthlyDayStateFile).days[TODAY]
  expect(day.hiddenRoutines).toMatchObject([{ path: ROUTINE }])
  const kept = day.comments?.filter(({ deletedAt }) => deletedAt === undefined).map(({ text }) => text)
  expect(kept?.sort()).toEqual(expected)

  await close(first)
  const again = await open(vault, plugin)
  expect(texts(again)).toEqual(expected)
  await close(again)
})
