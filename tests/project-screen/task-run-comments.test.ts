import { TaskRunComments, readRunComments } from '@/features/project/board/TaskRunComments'
import type { RunningCommentChange } from '@/features/comments/CommentsController'
import type { DayComment, DayState } from '@/types'

const DAY = '2026-12-22'
const copy = (state: DayState) => JSON.parse(JSON.stringify(state)) as DayState
const run = { instanceId: 'run-1', date: DAY }

function setUp(comments: DayComment[] = [], openLists = 0) {
  const days = new Map<string, DayState>()
  const emptyDay = (): DayState => ({
    hiddenRoutines: [],
    deletedInstances: [],
    duplicatedInstances: [],
    slotOverrides: { other: '8:00-12:00' },
    orders: {},
    comments: [],
  })
  days.set(DAY, { ...emptyDay(), comments })
  const key = (date: Date) =>
    `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
  const merged: string[] = []
  const dayStateService = {
    mergeExternalChange: (month: string) => Promise.resolve(void merged.push(month)),
    loadDay: (date: Date) => Promise.resolve(copy(days.get(key(date)) ?? emptyDay())),
    updateDay: (date: Date, mutate: (day: DayState) => DayState | void) => {
      const day = copy(days.get(key(date)) ?? emptyDay())
      const updated = mutate(day) ?? day
      days.set(key(date), copy(updated))
      return Promise.resolve(updated)
    },
    saveDay: (date: Date, state: DayState) => {
      days.set(key(date), copy(state))
      return Promise.resolve()
    },
  }
  const plugin = { dayStateService, taskChuteViews: { getViews: () => Array.from({ length: openLists }) } } as unknown as ConstructorParameters<typeof TaskRunComments>[0]
  const changes: RunningCommentChange[] = []
  const it = new TaskRunComments(plugin, run, (change) => void changes.push(change))
  return { plugin, it, changes, days, merged }
}

const texts = async (it: TaskRunComments) => (await it.list()).map((comment) => comment.text)

test('comments are read oldest first, of that run alone', async () => {
  const { plugin, it } = setUp([
    { id: 'b', at: 2000, text: 'second', updatedAt: 1, instanceId: 'run-1' },
    { id: 'a', at: 1000, text: 'first', updatedAt: 1, instanceId: 'run-1' },
    { id: 'c', at: 1500, text: 'of another run', updatedAt: 1, instanceId: 'run-2' },
    { id: 'd', at: 1600, text: 'of the day', updatedAt: 1 },
    { id: 'e', at: 1700, text: 'deleted', updatedAt: 1, deletedAt: 5, instanceId: 'run-1' },
  ])
  expect(await texts(it)).toEqual(['first', 'second'])
  const all = await readRunComments(plugin, [run, { instanceId: 'run-2', date: DAY }])
  expect(all.get('run-2')?.map((comment) => comment.text)).toEqual(['of another run'])
})

test('one added is saved with the day it belongs to, and told of', async () => {
  const { it, changes, days } = setUp()
  await it.add('  going well  ')
  expect(await texts(it)).toEqual(['going well'])
  expect(days.get(DAY)?.slotOverrides).toEqual({ other: '8:00-12:00' })
  expect(changes).toMatchObject([{ type: 'add', dateKey: DAY, comment: { text: 'going well', instanceId: 'run-1' } }])
  await it.add('   ')
  expect(changes).toHaveLength(1)
})

test('one deleted can be brought back as it was', async () => {
  const { it, changes } = setUp([{ id: 'a', at: 1000, text: 'first', updatedAt: 1, instanceId: 'run-1' }])
  const [comment] = await it.list()
  await it.remove(comment)
  expect(await it.list()).toEqual([])
  await it.restore(comment)
  expect(await it.list()).toMatchObject([{ id: 'a', at: 1000, text: 'first' }])
  expect(changes.map((change) => change.type)).toEqual(['delete', 'add'])
})

test('a write keeps what today\'s list saved since this was opened', async () => {
  const { it, days } = setUp()
  await it.list()
  days.set(DAY, { ...days.get(DAY)!, orders: { moved: 100 } })
  await it.add('note')
  expect(days.get(DAY)?.orders).toEqual({ moved: 100 })
})

test('what another device saved is read in before a write, unless an open list does it', async () => {
  const alone = setUp()
  await alone.it.add('note')
  expect(alone.merged).toEqual(['2026-12'])
  const beside = setUp([], 1)
  await beside.it.add('note')
  expect(beside.merged).toEqual([])
})
