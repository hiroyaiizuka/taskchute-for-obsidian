import { TaskRunComments } from '@/features/project/board/TaskRunComments'
import { ProjectCommentsWindow } from '@/features/project/ui/ProjectCommentsWindow'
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
  const redraw = jest.fn()
  list.watchComments(redraw)
  const onChanged = jest.fn()
  const project = new TaskRunComments(
    Object.assign(plugin, { taskChuteViews: { getViews: () => [list] } }),
    { date, instanceId },
    onChanged,
  )
  const saved = () => (JSON.parse(vault.files.get(file)!.text) as MonthlyDayStateFile).days[date]
  const reread = () => new DayStatePersistenceService(plugin).loadDay(parseDate())
  return { vault, plugin, list, project, onChanged, redraw, saved, reread }
}

beforeEach(() => {
  jest.useFakeTimers({ now: parseDate() })
})

afterEach(() => {
  jest.restoreAllMocks()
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

test('a project post keeps a deletion and other records while the list saves', async () => {
  const { vault, list, project, saved, reread } = await setup()
  const modify = vault.app.vault.modify.bind(vault.app.vault)
  jest.spyOn(vault.app.vault, 'modify').mockImplementationOnce(async (note, data) => {
    list.deleteComment(morning.id, date)
    list.setHidden([{ path: 'Diary.md', hiddenAt: 1, instanceId: null }], date)
    await modify(note, data)
  })
  await project.add('project')
  await jest.advanceTimersByTimeAsync(100)
  for (const day of [saved(), await reread()]) {
    expect(day.comments).toContainEqual({ ...morning, updatedAt: expect.any(Number), deletedAt: expect.any(Number) })
    expect(texts(day)).toEqual(['morning', 'project'])
    expect(day.hiddenRoutines).toMatchObject([{ path: 'Diary.md' }])
  }
})

test('the list and the project can post the same text independently', async () => {
  const { list, project, onChanged, redraw, saved, reread } = await setup('run-1')
  await list.addCommentTo(date, { text: 'same', instanceId: 'run-1' })
  await project.add('same')
  await jest.advanceTimersByTimeAsync(100)

  const posts = list.getComments({ instanceId: 'run-1' })
  expect(posts.map(comment => comment.text)).toEqual(['same', 'same'])
  expect(new Set(posts.map(comment => comment.id)).size).toBe(2)
  expect(redraw).toHaveBeenCalledTimes(1)
  expect(onChanged).toHaveBeenCalledTimes(1)
  expect(texts(saved())).toEqual(['morning', 'same', 'same'])
  expect(texts(await reread())).toEqual(texts(saved()))
})

test.each(['modify rejected', 'write barrier', 'lost reply and unreadable'])('Today restores the input after %s and retries once', async failure => {
  const { vault, plugin, redraw, saved, reread } = await setup()
  plugin.settings.projectCommentsEnabled = true
  plugin.settings.dayCommentsEnabled = true
  const root = document.createElement('div')
  const note = vault.write('TaskChute/Project/Course.md', '')
  const reloadLists = jest.fn(async () => {
    await plugin.dayStateService.loadDay(parseDate())
  })
  const panel = new ProjectCommentsWindow({
    root, plugin, getProject: () => note, getCards: () => [], openCard: jest.fn(), reloadLists,
  })
  try {
    root.querySelector<HTMLButtonElement>('.taskchute-day-comments-button')!.click()
    root.querySelectorAll<HTMLButtonElement>('.ai-board-view-switch__segment')[1].click()
    await jest.advanceTimersByTimeAsync(0)
    const input = root.querySelector<HTMLTextAreaElement>('.taskchute-comment-input')!
    const send = () => root.querySelector<HTMLButtonElement>('.taskchute-comment-composer__add')!.click()
    input.value = 'retry me'
    input.dispatchEvent(new Event('input'))
    if (failure === 'modify rejected') {
      let fail!: (error: Error) => void
      jest.spyOn(vault.app.vault, 'modify').mockImplementationOnce(() => new Promise<void>((_, reject) => {
        fail = reject
      }))
      send()
      await jest.advanceTimersByTimeAsync(100)
      expect(reloadLists).not.toHaveBeenCalled()
      expect(redraw).not.toHaveBeenCalled()
      fail(new Error('disk full'))
    } else if (failure === 'lost reply and unreadable') {
      const files = vault.app.vault
      const modify = files.modify.bind(files)
      jest.spyOn(files, 'modify').mockImplementationOnce(async (target, data) => {
        await modify(target, data)
        jest.spyOn(files, 'read').mockRejectedValueOnce(new Error('readback failed'))
        throw new Error('reply lost')
      })
      send()
    } else {
      const add = DayStateStoreService.prototype.addCommentAndPersist
      jest.spyOn(DayStateStoreService.prototype, 'addCommentAndPersist').mockImplementationOnce(
        async function (this: DayStateStoreService, input, key) {
          this.beginWriteBarrier()
          try {
            return await add.call(this, input, key)
          } finally {
            await this.endWriteBarrier()
          }
        },
      )
      send()
    }
    await jest.advanceTimersByTimeAsync(100)
    expect(input.value).toBe('retry me')
    expect(reloadLists).not.toHaveBeenCalled()
    expect(redraw).not.toHaveBeenCalled()
    expect(texts(saved())).toEqual(failure === 'lost reply and unreadable' ? ['morning', 'retry me'] : ['morning'])

    send()
    await jest.advanceTimersByTimeAsync(100)
    expect(input.value).toBe('')
    expect(reloadLists).toHaveBeenCalledTimes(1)
    expect(redraw).toHaveBeenCalledTimes(1)
    expect(texts(saved())).toEqual(['morning', 'retry me'])
    expect(texts(await reread())).toEqual(texts(saved()))
    expect(Array.from(root.querySelectorAll('.taskchute-comment-text'), el => el.textContent).sort())
      .toEqual(['morning', 'retry me'])
  } finally {
    panel.destroy()
  }
})

test.each(['update', 'remove'])('a refused project %s never reaches the note or another save', async action => {
  const { vault, project, saved, onChanged } = await setup()
  jest.spyOn(vault.app.vault, 'modify').mockRejectedValueOnce(new Error('disk full'))
  const change = action === 'update' ? project.update(morning, 'rewrite') : project.remove(morning)
  const rejected = change.then(() => false, () => true)
  await jest.advanceTimersByTimeAsync(50)
  expect(await rejected).toBe(true)
  expect(onChanged).not.toHaveBeenCalled()
  await project.add('later')
  expect(saved().comments).toEqual([morning, expect.objectContaining({ text: 'later' })])
})

test('a project post with lost reply and failed readback is not duplicated on retry', async () => {
  const { vault, project, saved, onChanged } = await setup()
  const files = vault.app.vault
  const modify = files.modify.bind(files)
  const read = files.read.bind(files)
  let fail = false
  jest.spyOn(files, 'read').mockImplementation(async note => {
    if (fail && note.path === file) throw new Error('cannot read')
    return read(note)
  })
  jest.spyOn(files, 'modify').mockImplementationOnce(async (note, data) => {
    await modify(note, data)
    fail = true
    throw new Error('reply lost')
  })
  await expect(project.add('project')).rejects.toThrow()
  fail = false
  await project.add('project')
  expect(texts(saved())).toEqual(['morning', 'project'])
  expect(onChanged).toHaveBeenCalledTimes(1)
})

test.each(['update', 'remove'])('a project %s confirmed on retry reaches the note once', async action => {
  const { vault, project, saved, onChanged } = await setup()
  const files = vault.app.vault
  const modify = files.modify.bind(files)
  const writes = jest.spyOn(files, 'modify').mockImplementationOnce(async (note, data) => {
    await modify(note, data)
    jest.spyOn(files, 'read').mockRejectedValueOnce(new Error('readback failed'))
    throw new Error('reply lost')
  })
  const change = () => action === 'update' ? project.update(morning, 'rewrite') : project.remove(morning)
  await expect(change()).rejects.toThrow()
  expect(onChanged).not.toHaveBeenCalled()
  const after = saved()
  await change()
  expect(saved()).toEqual(after)
  expect(writes).toHaveBeenCalledTimes(1)
  expect(onChanged).toHaveBeenCalledTimes(1)
  expect(onChanged.mock.calls[0][0].type).toBe(action === 'remove' ? 'delete' : 'update')
})
