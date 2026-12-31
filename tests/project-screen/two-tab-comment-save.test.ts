import { TaskRunComments } from '@/features/project/board/TaskRunComments'
import DayStatePersistenceService from '@/services/DayStatePersistenceService'
import { DayStateStoreService } from '@/services/DayStateStoreService'
import type { DayState, MonthlyDayStateFile } from '@/types'
import { createPlugin, NoteVault } from '@tests/views/taskchute-view/noteEventsHarness'

const date = '2026-12-16'
const file = 'TaskChute/Log/2026-12-state.json'
const morning = { id: 'morning', at: 1, updatedAt: 1, text: 'morning' }
const parseDate = () => new Date(2026, 11, 16)
const texts = (day: DayState) => day.comments?.map(comment => comment.text).sort()

async function setup(instanceId?: string) {
  const vault = new NoteVault()
  vault.write(file, JSON.stringify({ days: { [date]: { comments: [morning] } } }))
  const plugin = createPlugin(vault)
  const list = new DayStateStoreService({
    dayStateService: plugin.dayStateService,
    getCurrentDateString: () => date,
    getLogDataPath: () => plugin.pathManager.getLogDataPath(),
    parseDateString: parseDate,
  })
  await list.ensure(date)
  list.watchComments(() => undefined)
  const onChanged = jest.fn()
  const project = new TaskRunComments(
    Object.assign(plugin, { taskChuteViews: { getViews: () => [list] } }),
    { date, instanceId },
    onChanged,
  )
  const saved = () => (JSON.parse(vault.files.get(file)!.text) as MonthlyDayStateFile).days[date]
  const reread = () => new DayStatePersistenceService(plugin).loadDay(parseDate())
  return { vault, list, project, onChanged, saved, reread }
}

beforeEach(() => {
  jest.useFakeTimers({ now: parseDate() })
})

afterEach(() => {
  jest.useRealTimers()
})

test.each([undefined, 'run-1'])('a list post during the project write survives for %s', async (instanceId) => {
  const { vault, list, project, onChanged, saved, reread } = await setup(instanceId)
  const modify = vault.app.vault.modify.bind(vault.app.vault)
  jest.spyOn(vault.app.vault, 'modify').mockImplementationOnce(async (note, data) => {
    await list.addCommentTo(date, { text: 'list', instanceId })
    await modify(note, data)
  })
  await project.add('project')
  await jest.advanceTimersByTimeAsync(100)

  const expected = ['list', 'morning', 'project']
  expect({ disk: texts(saved()), fresh: texts(await reread()) }).toEqual({ disk: expected, fresh: expected })
  const posted = saved().comments?.find(comment => comment.text === 'project')
  expect(posted?.instanceId).toBe(instanceId)
  expect(onChanged).toHaveBeenCalledTimes(1)
  expect(onChanged).toHaveBeenCalledWith({ type: 'add', dateKey: date, comment: posted })
})
