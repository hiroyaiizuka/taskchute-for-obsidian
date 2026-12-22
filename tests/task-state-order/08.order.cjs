const { DayStatePersistenceService } = require('@/services/DayStatePersistenceService')
const { fixture, flush } = require('./views.cjs')
const observe = require('./observe.cjs')

test.each(['before', 'missed', 'delivered', 'pair-before', 'pair-missed', 'pair-delivered'])(
  'retry after recovery %s', async order => {
    const { app, base, month } = fixture()
    const path = app.humanTask('Work', 'tc-work')
    const state = base + '/' + month + '-state.json'
    const other = new Date('2026-12-15T09:00:00Z')
    const setup = new DayStatePersistenceService(app.plugin)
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
    const views = [await app.openView()]
    if (order.startsWith('pair')) views.push(await app.openView())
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
    const merge = jest.spyOn(app.plugin.dayStateService, 'mergeExternalChange')
    if (order.endsWith('delivered')) {
      for (const watcher of watchers) watcher(vault.files.get(state).file)
      await new Promise(resolve => setTimeout(resolve, 550))
      await flush()
      expect(merge).toHaveBeenCalledWith(month)
    }
    trace.push(['retry', merge.mock.calls.length])
    const result = await attempt(views.at(-1))
    trace.push(['saved', !!result, writes])
    const fresh = new DayStatePersistenceService(app.plugin)
    const saved = (await fresh.loadDay(new Date())).duplicatedInstances.map(r => r.instanceId)
    const kept = (await fresh.loadDay(other)).hiddenRoutines.map(r => r.path)
    observe('08-' + order, trace, {
      protected: !denied && !writes.includes(false), accepted: !!result,
      persisted: saved.length === 1 && saved[0] === result?.instanceId, kept,
    }, { protected: true, accepted: true, persisted: true, kept: ['kept.md'] })
  })
