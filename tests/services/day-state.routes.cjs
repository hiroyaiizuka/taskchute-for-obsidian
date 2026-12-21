/* global afterEach, describe, document, expect, jest, process, test -- Jest supplies these in jsdom outside the default test glob. */
const { LogView } = require('@/features/log/views/LogView')
const { BackupRestoreModal } = require('@/features/log/modals/BackupRestoreModal')
const { setImmediate } = require('node:timers/promises')
const { TFolder } = require('obsidian')

async function submit(view) {
  const persist = jest.spyOn(view.dayStateManager, 'persist')
  await view.commentsController.submitDay('from composer')
  expect(persist).toHaveBeenCalledTimes(1)
  await persist.mock.results[0].value
}

function chooseBackup(h, month, data) {
  const root = 'TaskChute/Log/backups'
  const file = root + '/' + month + '/2026-05-01T01-00-00-000Z.state.json'
  h.vault.write(file, data)
  const api = h.plugin.app.vault
  const lookup = api.getAbstractFileByPath
  api.getAbstractFileByPath = path => {
    const result = lookup(path)
    if (path === root) {
      // The shared TFolder mock returns plain objects. listBackups checks instanceof.
      Object.setPrototypeOf(result, TFolder.prototype)
      Object.setPrototypeOf(result.children[0], TFolder.prototype)
      result.children[0].name = month
    }
    return result
  }
  const modal = jest.spyOn(BackupRestoreModal.prototype, 'open').mockImplementation(() => {})
  new LogView(h.plugin, document.createElement('div')).openRestoreModal()
  const dialog = modal.mock.contexts[0]
  const entry = dialog.backups.get(month)[0]
  expect(entry.path).toBe(file)
  return dialog.callbacks.onRestore(entry.monthKey, entry.path)
}

module.exports = ({ setup, a, b, month, backup, oldPath, newPath, preserved }) => {
  describe('view routes', () => {
    afterEach(() => {
      jest.restoreAllMocks()
      jest.useRealTimers()
    })

    test.each(['rename read', 'save write', 'restore write'])('%s', async route => {
      const restoring = route === 'restore write'
      const today = restoring ? a : b
      jest.useFakeTimers({ now: new Date(today + 'T12:00:00') })
      const h = setup()
      h.plugin.settings.dayCommentsEnabled = true
      const views = [h.open(), h.open()]
      h.plugin.app.workspace.getLeavesOfType = type =>
        type === 'taskchute-view' ? views.map(view => ({ view })) : []
      for (const [index, view] of views.entries()) {
        const date = index === 0 ? today : restoring ? b : a
        view.currentDate = new Date(date + 'T12:00:00')
        view.containerEl = document.createElement('div')
        view.taskList = view.containerEl.createDiv()
        view.mountComments(view.containerEl, view.taskList)
        await view.ensureDayStateForCurrentDate()
        jest.spyOn(view, 'reloadTasksAndRestore')
      }
      const before = h.read()
      function rename() {
        h.vault.rename(oldPath, newPath)
        const file = h.plugin.app.vault.getAbstractFileByPath(newPath)
        return Promise.all(views.map(view => view.handleFileRename(file, oldPath)))
      }
      const readFirst = route === 'rename read'
      const gate = readFirst ? h.pause('read', 2) : h.pause('write')
      const first = restoring ? chooseBackup(h, month, backup()) : readFirst ? rename() : submit(views[0])
      await Promise.race([gate.at, first.then(() => { throw new Error('Missed ' + route) })])
      const second = route === 'save write' ? rename() : submit(views[0])
      await setImmediate()
      const paused = h.read()
      gate.resume()
      await Promise.all([first, second])
      const after = h.read()
      process.stdout.write(JSON.stringify({ route, before, paused, writes: h.writes, after }) + '\n')
      for (const view of views) {
        expect(view.reloadTasksAndRestore).toHaveBeenCalledWith(restoring
          ? { clearDayStateCache: 'all' } : { runBoundaryCheck: true })
        await view.reloadTasksAndRestore.mock.results[0].value
      }
      expect(after[today].comments.map(c => c.text)).toContain('from composer')
      if (restoring) {
        expect(after[b].comments.map(c => c.text)).toEqual(['restored'])
      } else {
        preserved(after, true)
      }
    })
  })
}
