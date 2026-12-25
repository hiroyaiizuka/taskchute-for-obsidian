/* global afterEach, document, expect, jest, process, test -- Jest supplies these in jsdom outside the default test glob. */
const { LogView } = require('@/features/log/views/LogView')
const { BackupRestoreModal } = require('@/features/log/modals/BackupRestoreModal')
const { DayStatePersistenceService } = require('@/services/DayStatePersistenceService')
const { TFolder } = require('obsidian')
const { setup, a, b, month, initial, setImmediate: tick } = require('./day-state.harness.cjs')

const now = Date.parse('2026-05-02T08:00:00Z')
const prior = 'Tasks/prior.md'
const after = 'Tasks/after.md'
const root = 'TaskChute/Log/backups'
const backup = root + '/' + month + '/2026-05-02T04-00-00-000Z.state.json'

function data(text) {
  const file = initial()
  const at = now - 86400000
  const second = now - 18000000
  const updatedAt = text === 'old' ? now - 3600000 : second
  file.metadata.lastUpdated = new Date(updatedAt).toISOString()
  file.days[a].comments = [{ id: 'a', text: 'first', at, updatedAt: at }]
  file.days[a].deletedInstances = [{
    path: prior, instanceId: 'temp-1', taskId: 't1', deletionType: 'temporary', deletedAt: at, timestamp: at,
  }]
  file.days[b].comments = [{ id: 'b', text, at: second, updatedAt }]
  return file
}

function installBackup(h) {
  h.vault.write(backup, JSON.stringify(data('backup')))
  const api = h.plugin.app.vault
  const lookup = api.getAbstractFileByPath
  api.getAbstractFileByPath = path => {
    const result = lookup(path)
    // The TFolder mock returns plain objects. Both backup lookups check instanceof.
    if (path === root || path === root + '/' + month) Object.setPrototypeOf(result, TFolder.prototype)
    if (path === root) {
      Object.setPrototypeOf(result.children[0], TFolder.prototype)
      result.children[0].name = month
    }
    return result
  }
}

async function restore(plugin) {
  const modal = jest.spyOn(BackupRestoreModal.prototype, 'open').mockImplementation(() => {})
  new LogView(plugin, document.createElement('div')).openRestoreModal()
  const dialog = modal.mock.contexts[0]
  dialog.selectedEntry = dialog.backups.get(month).find(entry => entry.path === backup)
  expect(dialog.selectedEntry).toBeDefined()
  dialog.showConfirmModal = async () => true
  await dialog.showConfirmation()
}

async function openViews(h) {
  const views = [h.open(), h.open()]
  h.plugin.app.workspace.getLeavesOfType = type =>
    type === 'taskchute-view' ? views.map(view => ({ view })) : []
  for (const [index, view] of views.entries()) {
    view.currentDate = view.parseDateString(index ? b : a)
    view.containerEl = document.createElement('div')
    view.taskList = view.containerEl.createDiv()
    view.mountComments(view.containerEl, view.taskList)
    view.commentsController.focusAfterRender = () => {}
    view.renderTaskList = view.restoreRunningTaskState = view.buildReminderSchedules = () => {}
    view.taskReloadCoordinator.scheduleBoundaryCheck = view.taskReloadCoordinator.checkBoundaryTasks = () => {}
    view.executionLogService.renameTaskPath = view.runningTasksService.renameTaskPath = async () => {}
    jest.spyOn(view, 'handleFileRename')
    jest.spyOn(view.dayStateManager, 'persist')
    jest.spyOn(view, 'reloadTasksAndRestore')
    view.setupEventListeners()
    await view.loadTasks({})
  }
  return views
}

const promises = spy => spy.mock.results.map(call => call.value)

async function renameWithSave(h, views, name) {
  let tail = Promise.resolve()
  const api = h.plugin.app.vault
  for (const [object, key] of [[api, 'read'], [api, 'modify'], [api.adapter, 'write']]) {
    const run = object[key]
    object[key] = (...args) => {
      tail = tail.then(() => run(...args))
      return tail
    }
  }
  const rename = () => h.vault.rename(prior, after)
  const submit = () => views[1].commentsController.submitDay('added')
  const gate = h.pause('read')
  const first = name === 'AFifo' ? rename : submit
  const second = name === 'AFifo' ? submit : rename
  await first()
  await gate.at
  await second()
  await tick()
  gate.resume()
  for (const view of views) {
    expect(view.handleFileRename).toHaveBeenCalledWith(expect.objectContaining({ path: after }), prior)
    await Promise.all(promises(view.handleFileRename))
  }
  await tail
}

async function editWithRestore(h, views, name) {
  const view = views[0]
  const edit = async text => {
    const comment = view.dayStateManager.getComments({ dateKey: a })[0]
    view.commentsController.saveEdit(comment, text)
    await tick()
  }
  let restored
  const restoreMonth = h.files.restoreMonth.bind(h.files)
  const requested = jest.spyOn(h.files, 'restoreMonth').mockImplementation(async (...args) => {
    await restoreMonth(...args)
    restored = h.read()
  })
  if (name === 'Cserial') {
    await restore(h.plugin)
    await edit('edited')
  } else {
    const gate = h.pause('write')
    await edit('earlier')
    await gate.at
    if (name === 'CqueueSlow') await edit('edited')
    const restoring = restore(h.plugin)
    await tick()
    expect(requested).toHaveBeenCalledTimes(1)
    gate.resume()
    if (name === 'CqueueSlow') {
      const delayed = h.pause('write')
      await delayed.at
      await tick()
      delayed.resume()
    }
    await restoring
  }
  for (const current of views) {
    expect(current.reloadTasksAndRestore).toHaveBeenCalledWith({ clearDayStateCache: 'all' })
  }
  return restored
}

function expectRestored(days, edited = false) {
  const original = data('backup').days
  const first = original[a].comments[0]
  expect(days?.[a]?.comments).toEqual(edited
    ? [expect.objectContaining({ id: first.id, at: first.at, text: 'edited' })]
    : [first])
  expect(days[a].deletedInstances).toEqual(original[a].deletedInstances)
  expect(days[b]?.comments).toEqual(original[b].comments)
}

afterEach(() => jest.restoreAllMocks())

test.each(['AFifo', 'BFifo', 'CqueueSlow', 'Cprior', 'Cserial'])('%s', async name => {
  jest.useFakeTimers({ now })
  const h = setup()
  h.plugin.settings.dayCommentsEnabled = true
  if (name === 'AFifo') h.plugin.settings.backupIntervalHours = 12
  h.put(data('old'))
  h.vault.note(prior, { taskId: 't1' })
  installBackup(h)
  const views = await openViews(h)
  const before = h.read()
  const renaming = name.endsWith('Fifo')
  let restored
  if (renaming) await renameWithSave(h, views, name)
  else restored = await editWithRestore(h, views, name)
  const saves = views.flatMap(view => promises(view.dayStateManager.persist))
  expect(saves).toHaveLength(name === 'CqueueSlow' ? 2 : 1)
  await Promise.all(saves)
  await tick()
  for (let n = 0; n < 5 && jest.getTimerCount(); n++) {
    await jest.advanceTimersByTimeAsync(500)
    await tick()
  }
  await Promise.all(views.flatMap(view => promises(view.reloadTasksAndRestore)))
  const final = h.read()
  const fresh = new DayStatePersistenceService(h.plugin)
  const reread = {}
  for (const key of [a, b]) reread[key] = await fresh.loadDay(fresh.getDateFromKey(key))
  const log = await new LogView(h.plugin, document.createElement('div')).loadDayComments(b)
  process.stdout.write(JSON.stringify({ name, before, writes: h.writes, final, reread, log }) + '\n')
  if (!renaming) {
    expectRestored(restored)
    for (const days of [final, reread]) expectRestored(days, name !== 'Cprior')
    expect(log.map(c => c.text)).toEqual(['backup'])
    return
  }
  const expected = {
    one: ['first'],
    two: ['old', 'added'],
    deletion: [{ ...data('old').days[a].deletedInstances[0], path: after }],
  }
  for (const days of [final, reread]) {
    expect({
      one: days[a].comments.map(c => c.text), two: days[b].comments.map(c => c.text),
      deletion: days[a].deletedInstances,
    }).toEqual(expected)
  }
  expect(log.map(c => c.text)).toEqual(expected.two)
})
