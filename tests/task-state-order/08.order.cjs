const { DayStatePersistenceService } = require('@/services/DayStatePersistenceService')
const { TaskChuteView } = require('@/features/core/views/TaskChuteView')
const { fixture, flush } = require('./views.cjs')
const observe = require('./observe.cjs')

test.each(['before', 'missed', 'delivered', 'pair-before', 'pair-missed', 'pair-delivered', 'screen', 'service'])(
  'retry after recovery %s', async order => {
    const { app, base, month } = fixture()
    const path = app.humanTask('Work', 'tc-work')
    const state = base + '/' + month + '-state.json'
    const other = new Date('2026-12-15T09:00:00Z')
    const setup = new DayStatePersistenceService({ ...app.plugin })
    await setup.updateDay(other, day => { day.hiddenRoutines.push({ path: 'kept.md', instanceId: null }) })
    const vault = app.vault
    const trace = []
    const listeners = []
    let ready = false
    const read = vault.adapter.read
    vault.adapter.read = async p => {
      if (p === state) {
        trace.push(ready ? 'parsed-input' : 'read-error')
        if (!ready) throw new Error('temporary read failure')
      }
      return read(p)
    }
    const writes = []
    const put = vault.put.bind(vault)
    vault.put = (p, text) => {
      if (p === state) writes.push(ready)
      return put(p, text)
    }
    const on = vault.app.vault.on
    vault.app.vault.on = (name, callback) => {
      if (name === 'modify') listeners.push(callback)
      return on(name, callback)
    }
    async function open() {
      const view = new TaskChuteView({ containerEl: document.createElement('div') }, app.plugin)
      view.containerEl = document.createElement('div')
      view.renderTaskList = jest.fn()
      view.currentDate = new Date()
      app.views.push(view)
      await view.reloadTasksAndRestore({ runBoundaryCheck: true, clearDayStateCache: 'all' })
      return view
    }
    const parent = app.plugin.dayStateService
    const handle = v => v.dayStateFiles ?? app.plugin.dayStateService
    const views = [await open()]
    if (order.startsWith('pair')) views.push(await open())
    const previous = views.map(handle)
    trace.push(['shared-with-parent', ...previous.map(h => h === parent)])
    const attempt = view => view.duplicateInstance(app.row(path, view), true)
    const denied = await attempt(views[0])
    trace.push(['unreadable', !!denied, writes.length])
    expect(trace).toContain('read-error')
    function recover() {
      ready = true
      trace.push(['recovered', listeners.length])
    }
    if (order.endsWith('before')) recover()
    const watchers = []
    for (const view of views) {
      view.taskKeyboardController.initialize = jest.fn()
      const count = listeners.length
      view.setupEventListeners()
      expect(listeners.length).toBeGreaterThan(count)
      watchers.push(listeners[count])
    }
    if (!ready) recover()
    const merges = [...new Set(previous)].map(h => jest.spyOn(h, 'mergeExternalChange'))
    if (order.endsWith('delivered')) {
      for (const watcher of watchers) watcher(vault.files.get(state).file)
      await new Promise(resolve => setTimeout(resolve, 550))
      await flush()
      for (const merge of merges) expect(merge).toHaveBeenCalledWith(month)
    }
    let target = views.at(-1)
    if (order === 'screen' || order === 'service') {
      app.closeViews()
      if (order === 'service') app.plugin.dayStateService = new DayStatePersistenceService(app.plugin)
      target = await open()
      expect(target).not.toBe(views[0])
      expect(app.plugin.dayStateService === parent).toBe(order === 'screen')
    }
    trace.push(['retry', merges.map(m => m.mock.calls.length), {
      sameParent: app.plugin.dayStateService === parent, sameView: target === views[0],
      sameHandle: handle(target) === previous[0],
    }])
    const result = await attempt(target)
    trace.push(['saved', !!result, writes])
    const fresh = new DayStatePersistenceService(app.plugin)
    const saved = (await fresh.loadDay(new Date())).duplicatedInstances.map(r => r.instanceId)
    const kept = (await fresh.loadDay(other)).hiddenRoutines.map(r => r.path)
    trace.push(['readback', result?.instanceId, saved, kept])
    observe('08-' + order, trace, {
      protected: !denied && !writes.includes(false), accepted: !!result,
      persisted: saved.length === 1 && saved[0] === result?.instanceId, kept,
    }, { protected: true, accepted: true, persisted: true, kept: ['kept.md'] })
  })
